import React, { createContext, useState, useContext, useEffect, useRef, ReactNode } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import axios from 'axios';
import api, {
  activateAuthSession,
  clearOfflineQueue,
  invalidateAuthSession,
  refreshAccessToken,
  subscribeAccessToken,
  subscribeNetworkStatus,
  subscribeSessionExpired,
  suspendAuthenticatedRequests,
} from '../services/api';
import { secureStorage, storage } from '../services/storage';
import { TOKEN_KEY, REFRESH_TOKEN_KEY, REMEMBER_ME_KEY, API_BASE_URL } from '../constants/config';
import { Platform } from 'react-native';
import { User, AuthResponse } from '../types';
import { getDeviceId, getDeviceName } from '../src/utils/deviceIdentity';
import syncEngine from '../services/syncEngine';
import messageService from '../services/messageService';
import sqliteService from '../services/sqliteService';
import { initRoomDb, roomStorage } from '../db/roomDb';
import notificationService from '../services/notificationService';
import taskService from '../services/taskService';
import taskCompletionHistory from '../services/taskCompletionHistory';
import roomActivityService from '../services/roomActivityService';
import personalContextService from '../services/personalContextService';
import trophyService from '../services/trophyService';
import { clearPendingMediaQueue } from '../services/pendingMediaQueue';
import { clearChatMemoryCache } from '../services/chatMemoryCache';

export interface AuthActionResult {
  success: boolean;
  message?: string;
  code?: string;
  email?: string;
  emailSent?: boolean;
  requiresVerification?: boolean;
  session?: { deviceName?: string | null; platform?: string | null; lastSeenAt?: string | null };
}

interface AuthContextType {
  user: User | null;
  loading: boolean;
  // `rememberMe` false means the session ends when the app closes.
  // `force` logs out any other active device before signing in.
  login: (email: string, password: string, rememberMe?: boolean, force?: boolean) => Promise<AuthActionResult>;
  signup: (name: string, email: string, password: string, username: string, inviterUsername?: string) => Promise<AuthActionResult>;
  register: (email: string, password: string, username: string, displayName?: string, inviterUsername?: string) => Promise<AuthActionResult>;
  verifyEmail: (email: string, code: string) => Promise<AuthActionResult>;
  resendVerification: (email: string) => Promise<AuthActionResult>;
  logout: () => Promise<void>;
  updateProfile: (updates: Partial<User>) => Promise<{ success: boolean; user?: User; message?: string }>;
  loadUser: (force?: boolean) => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};

interface AuthProviderProps {
  children: ReactNode;
}

export const AuthProvider: React.FC<AuthProviderProps> = ({ children }) => {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  // FIX: useRef so the cooldown persists across re-renders (was a plain `let` before)
  const lastLoadUserAttemptRef = useRef(0);
  const notificationCountsUnsubscribeRef = useRef<(() => void) | null>(null);
  const sessionEpochRef = useRef(0);
  const userRef = useRef<User | null>(null);
  const logoutRef = useRef<() => Promise<void>>(async () => {});
  const loggingOutRef = useRef(false);
  const LOAD_USER_COOLDOWN = 30000;

  // Helper: safely initialize all messaging services
  const initializeMessagingServices = async (userId: string, token: string) => {
    const initEpoch = sessionEpochRef.current;
    const isCurrent = () => sessionEpochRef.current === initEpoch && userRef.current?.id?.toString() === userId.toString();
    if (!isCurrent()) return;
    await taskService.setOwner(userId);
    await taskService.syncPersonalTasksFromServer();
    if (!isCurrent()) return;
    roomActivityService.initialize(userId);
    try {
      await sqliteService.initialize();
      await initRoomDb();
    } catch (err) {
      console.warn('[Auth] SQLite init failed (non-fatal):', err);
    }
    if (!isCurrent()) return;
    try {
      await syncEngine.initialize(userId.toString(), token);
    } catch (err) {
      console.warn('[Auth] SyncEngine init failed (non-fatal):', err);
    }
    if (!isCurrent()) return;
    try {
      await messageService.initialize(userId);
    } catch (err) {
      console.warn('[Auth] MessageService init failed (non-fatal):', err);
    }
    if (!isCurrent()) return;
    await notificationService.syncUnreadBadge();
    if (!isCurrent()) return;
    
    // Auto-register push token on login/init
    notificationService.registerNativeDevice()
      .then(registered => {
        if (!registered) console.warn('[Auth] Native push token registration did not complete.');
      })
      .catch(err => {
        console.warn('[Auth] Auto push token registration failed:', err);
      });

    notificationCountsUnsubscribeRef.current?.();
    notificationCountsUnsubscribeRef.current = syncEngine.on('notification:counts', (counts) => {
      notificationService.applyUnreadCounts(counts as {
        total: number;
        notifications: number;
        messages: number;
        friendRequests: number;
        rooms: number;
      }).catch((err) => console.warn('[Auth] Failed to update notification badge:', err));
    });
  };

  useEffect(() => {
    userRef.current = user;
  }, [user]);

  useEffect(() => subscribeAccessToken(token => {
    const activeUser = userRef.current;
    if (!activeUser) return;
    void syncEngine.initialize(activeUser.id.toString(), token).catch(error => {
      console.warn('[Auth] Could not re-authenticate realtime sync after token refresh:', error);
    });
  }), []);

  useEffect(() => subscribeSessionExpired(() => {
    // The API layer latches this event, so every mounted query can fail without
    // multiplying cleanup or navigation. AuthRedirect handles the single route
    // change after logout clears the user.
    void logoutRef.current();
  }), []);

  useEffect(() => subscribeNetworkStatus(async (offline) => {
    if (offline) return;
    const activeUser = userRef.current;
    if (!activeUser) return;
    const epoch = sessionEpochRef.current;
    try {
      const hasRefreshToken = await secureStorage.getItem(REFRESH_TOKEN_KEY);
      if (!hasRefreshToken) return;
      const token = await refreshAccessToken();
      if (token && epoch === sessionEpochRef.current) {
        await syncEngine.initialize(activeUser.id.toString(), token);
      }
    } catch (error) {
      console.warn('[Auth] Reconnect token recovery failed:', error);
    }
  }), []);

  // Check if user is authenticated
  const checkAuthStatus = async () => {
    const epoch = sessionEpochRef.current;
    try {
      // "Remember me" off means this session was only meant to last until the
      // app closed. The tokens are still on disk (so an in-app logout is clean),
      // but they are dropped here on cold start rather than silently reused.
      const remembered = await secureStorage.getItem(REMEMBER_ME_KEY);
      if (remembered === 'false') {
        await secureStorage.removeItem(TOKEN_KEY);
        await secureStorage.removeItem(REFRESH_TOKEN_KEY);
        await secureStorage.removeItem(REMEMBER_ME_KEY);
        await storage.removeItem('cached_user');
        setLoading(false);
        return;
      }

      let token = await secureStorage.getItem(TOKEN_KEY);
      if (!token) {
        const refreshToken = await secureStorage.getItem(REFRESH_TOKEN_KEY);
        if (refreshToken) {
          try {
            token = await refreshAccessToken();
          } catch (error) {
            console.warn('[Auth] Stored session could not be refreshed yet:', error);
          }
        }
      }
      if (token && epoch === sessionEpochRef.current) {
        activateAuthSession();
        const cachedUser = await storage.getJSON('cached_user');
        if (cachedUser && epoch === sessionEpochRef.current) {
          userRef.current = cachedUser;
          setUser(cachedUser);
          setLoading(false);
          await initializeMessagingServices(cachedUser.id, token);
        }
        if (epoch === sessionEpochRef.current) await loadUser(true);
      } else {
        setLoading(false);
      }
    } catch (error) {
      console.error('[Auth] Error checking auth status:', error);
      setLoading(false);
    }
  };

  useEffect(() => {
    console.log('[Auth] AuthProvider mounted');
    checkAuthStatus().catch((err) => {
      console.error('[Auth] Fatal error in checkAuthStatus:', err);
      setLoading(false);
    });
  }, []);

  // Get user's timezone
  const getUserTimezone = (): string => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    } catch (_e) {
      return 'UTC';
    }
  };

  const prepareNewSession = async () => {
    sessionEpochRef.current += 1;
    invalidateAuthSession();
    clearChatMemoryCache();
    await Promise.all([clearOfflineQueue(), clearPendingMediaQueue()]);
    syncEngine.disconnect(true);
    await trophyService.clearCache().catch(error => {
      console.warn('[Auth] Failed to clear trophy cache before account change:', error);
    });
  };

  const clearUserCaches = async () => {
    try {
      const keys = await AsyncStorage.getAllKeys();
      const privateKeys = keys.filter(key =>
         key.startsWith('krios_activity_') ||
         key.startsWith('@krios:aiNote:') ||
         key.startsWith('@krios:aiMilestones:') ||
         key === 'krios_notifications_cache' ||
         key.startsWith('krios_notifications_cache:'),
      );
      if (privateKeys.length > 0) await AsyncStorage.multiRemove(privateKeys);
    } catch (error) {
      console.warn('[Auth] Failed to clear user caches:', error);
    }
  };

  // Load user profile (debounced to prevent rate limiting)
  const loadUser = async (force = false) => {
    const now = Date.now();
    if (!force && now - lastLoadUserAttemptRef.current < LOAD_USER_COOLDOWN) {
      return;
    }
    lastLoadUserAttemptRef.current = now;
    const requestEpoch = sessionEpochRef.current;

    try {
      const response = await api.get('/auth/profile', { timeout: 5000 });
      if (requestEpoch !== sessionEpochRef.current) return;
      
      // Cache user data for next instant load
      await storage.setJSON('cached_user', response.data.user);
      
      userRef.current = response.data.user;
      setUser(response.data.user);
      setLoading(false);

      // loadUser may have refreshed an expired access token during startup.
      // Re-authenticate the realtime socket with the current token instead of
      // leaving it connected with the stale token used for cached startup.
      const currentToken = await secureStorage.getItem(TOKEN_KEY);
      if (currentToken && requestEpoch === sessionEpochRef.current) {
        await syncEngine.initialize(response.data.user.id.toString(), currentToken);
      }
    } catch (error: any) {
      console.error('[Auth] Failed to load user:', error.response?.data || error.message);
      
      // Only logout on explicit auth errors (401)
      if (requestEpoch === sessionEpochRef.current && error.response?.status === 401) {
        await storage.removeItem('cached_user');
        userRef.current = null;
        setLoading(false);
        await logout();
      } else if (requestEpoch === sessionEpochRef.current) {
        setLoading(false);
      }
    }
  };

  // Register
  const register = async (
    email: string,
    password: string,
    username: string,
    displayName = username,
    inviterUsername?: string,
  ) => {
    try {
      const timezone = getUserTimezone();
      
      const response = await axios.post(`${API_BASE_URL}/api/auth/register`, {
        email,
        password,
        username,
        displayName,
        inviterUsername,
        timezone,
      });

      if (response.data?.requiresVerification) {
        console.log('[Auth] Registration pending email verification');
        return {
          success: true,
          requiresVerification: true,
          email: response.data.email || email,
          emailSent: response.data.emailSent,
        };
      }

      const { token, refreshToken, user: newUser } = response.data;
      await prepareNewSession();
      await taskService.setOwner(newUser.id);

      await secureStorage.setItem(TOKEN_KEY, token);
      await secureStorage.setItem(REFRESH_TOKEN_KEY, refreshToken);
      activateAuthSession();
      // Cache user for next instant load
      await storage.setJSON('cached_user', newUser);

      userRef.current = newUser;
      setUser(newUser);

      // FIX: Initialize messaging services after registration (was missing before)
      await initializeMessagingServices(newUser.id, token);
      
      console.log('[Auth] Registration successful');
      return { success: true };
    } catch (error: any) {
      console.error('[Auth] Registration failed:', error.response?.data || error.message);
      
      let errorMessage = 'Registration failed';
      
      if (error.response?.data?.errors && error.response.data.errors.length > 0) {
        errorMessage = error.response.data.errors.map((e: any) => e.message).join('. ');
      } else if (error.response?.data?.message) {
        errorMessage = error.response.data.message;
      } else if (error.code === 'ERR_NETWORK') {
        errorMessage = 'Network error - cannot reach server';
      } else if (error.response?.status === 400) {
        errorMessage = 'Invalid input. Please check your email, username, and password.';
      } else if (error.response?.status === 500) {
        errorMessage = 'Server error. Please try again later.';
      }
      
      return { success: false, message: errorMessage };
    }
  };

  // Login
  const login = async (email: string, password: string, rememberMe = true, force = false) => {
    try {
      const timezone = getUserTimezone();

      const response = await axios.post<AuthResponse>(`${API_BASE_URL}/api/auth/login`, {
        email,
        password,
        timezone,
        deviceId: await getDeviceId(),
        deviceName: getDeviceName(),
        platform: Platform.OS,
        force,
      }, {
        timeout: 20000,
      });
      
      const { token, refreshToken, user: newUser } = response.data;
      await prepareNewSession();
      await taskService.setOwner(newUser.id);

      await secureStorage.setItem(TOKEN_KEY, token);
      await secureStorage.setItem(REFRESH_TOKEN_KEY, refreshToken);
      activateAuthSession();
      // Written with the tokens so a cold start reads the flag first.
      await secureStorage.setItem(REMEMBER_ME_KEY, rememberMe ? 'true' : 'false');
      // Cache user for next instant load
      await storage.setJSON('cached_user', newUser);

      userRef.current = newUser;
      setUser(newUser);
      
      // Initialize all messaging services
      await initializeMessagingServices(newUser.id, token);
      
      console.log('[Auth] Login successful');
      return { success: true };
    } catch (error: any) {
      console.error('[Auth] Login failed:', error.response?.data || error.message);
      
      if (error.response?.data?.code === 'SESSION_CONFLICT') {
        return {
          success: false,
          code: 'SESSION_CONFLICT',
          message: error.response.data.message || 'This account is already signed in on another device.',
          session: error.response.data.session,
        };
      }

      if (error.response?.data?.code === 'EMAIL_NOT_VERIFIED') {
        return {
          success: false,
          code: 'EMAIL_NOT_VERIFIED',
          email: error.response.data.email || email,
          message: error.response.data.message || 'Verify your email to continue.',
        };
      }

      let errorMessage = 'Login failed';
      
      if (error.code === 'ECONNABORTED' || error.message?.includes('timeout')) {
        errorMessage = 'Connection timed out. The server might be starting up. Please try again.';
      } else if (error.code === 'ERR_NETWORK' || error.message === 'Network Error' || !error.response) {
        errorMessage = 'Unable to connect. Please check your internet connection and try again.';
      } else if (error.response?.status === 429) {
        errorMessage = 'Too many login attempts. Please try again later.';
      } else if (error.response?.data?.errors && error.response.data.errors.length > 0) {
        errorMessage = error.response.data.errors.map((e: any) => e.message).join('. ');
      } else if (error.response?.data?.message) {
        errorMessage = error.response.data.message;
      } else if (error.response?.status === 401) {
        errorMessage = 'Invalid credentials. Please check your email and password.';
      } else if (error.response?.status === 500) {
        errorMessage = 'Server error. Please try again later.';
      }
      
      return { success: false, message: errorMessage };
    }
  };

  // Verify email (completes signup and signs the user in)
  const verifyEmail = async (email: string, code: string) => {
    try {
      const response = await axios.post(`${API_BASE_URL}/api/auth/verify-email`, {
        email,
        code,
        deviceId: await getDeviceId(),
        deviceName: getDeviceName(),
        platform: Platform.OS,
      }, {
        timeout: 20000,
      });

      if (response.data?.alreadyVerified) {
        return {
          success: false,
          code: 'ALREADY_VERIFIED',
          message: response.data.message || 'This email is already verified. Please sign in.',
        };
      }

      const { token, refreshToken, user: newUser } = response.data;
      await prepareNewSession();
      await taskService.setOwner(newUser.id);

      await secureStorage.setItem(TOKEN_KEY, token);
      await secureStorage.setItem(REFRESH_TOKEN_KEY, refreshToken);
      activateAuthSession();
      await secureStorage.setItem(REMEMBER_ME_KEY, 'true');
      await storage.setJSON('cached_user', newUser);

      userRef.current = newUser;
      setUser(newUser);

      await initializeMessagingServices(newUser.id, token);

      try {
        const pendingInviteCode = await AsyncStorage.getItem('@krios:pending-invite-code');
        if (pendingInviteCode) {
          const inviteResult = await messageService.acceptInviteLink(pendingInviteCode);
          if (!inviteResult.success) {
            console.warn('[Auth] Could not accept pending invite:', inviteResult.error);
          }
          await AsyncStorage.removeItem('@krios:pending-invite-code');
        }
      } catch (inviteError) {
        console.warn('[Auth] Could not process pending invite code:', inviteError);
      }

      console.log('[Auth] Email verified and signed in');
      return { success: true };
    } catch (error: any) {
      console.error('[Auth] Email verification failed:', error.response?.data || error.message);
      return {
        success: false,
        code: error.response?.data?.code,
        message: error.response?.data?.message || 'Could not verify that code. Please try again.',
      };
    }
  };

  // Resend the verification code
  const resendVerification = async (email: string) => {
    try {
      await axios.post(`${API_BASE_URL}/api/auth/resend-verification`, { email }, { timeout: 20000 });
      return { success: true };
    } catch (error: any) {
      return {
        success: false,
        code: error.response?.data?.code,
        message: error.response?.data?.message || 'Could not send a new code. Please try again.',
      };
    }
  };

  // Logout
  const logout = async () => {
    if (loggingOutRef.current) return;
    loggingOutRef.current = true;
    suspendAuthenticatedRequests();
    try {
    sessionEpochRef.current += 1;
    invalidateAuthSession();
    const token = await secureStorage.getItem(TOKEN_KEY).catch(() => null);
    const loggingOutUserId = userRef.current?.id ? String(userRef.current.id) : undefined;

    userRef.current = null;
    setUser(null);
    setLoading(false);
    roomActivityService.reset();
    notificationCountsUnsubscribeRef.current?.();
    notificationCountsUnsubscribeRef.current = null;
    syncEngine.disconnect(true);
    trophyService.disconnectSocket();
    messageService.disconnect();
    clearChatMemoryCache();
    roomStorage.remove('rooms_list_cache');
    roomStorage.remove('public_rooms_list_cache');
    roomStorage.remove('rooms_list_ts');
    taskCompletionHistory.clear();

    const requestConfig = {
      skipOfflineQueue: true,
      timeout: 3000,
      authToken: token || undefined,
    };
    const logoutRequest = token
      ? api.post('/auth/logout', undefined, requestConfig as any).catch(error => {
        console.warn('[Auth] Logout API error:', error?.message || error);
      })
      : Promise.resolve();
    const pushCleanup = notificationService.unregisterCurrentNativeDevice({
      skipOfflineQueue: true,
      timeout: 3000,
      authToken: token || undefined,
    }).catch(error => {
      console.warn('[Auth] Failed to unregister push device:', error?.message || error);
    });
    const localCleanup = Promise.all([
      clearOfflineQueue(),
      clearPendingMediaQueue(loggingOutUserId),
      secureStorage.removeItem(TOKEN_KEY),
      secureStorage.removeItem(REFRESH_TOKEN_KEY),
      secureStorage.removeItem(REMEMBER_ME_KEY),
      storage.removeItem('cached_user'),
      clearUserCaches(),
      trophyService.clearCache().catch(error => {
        console.warn('[Auth] Failed to clear trophy cache:', error);
      }),
      personalContextService.clear().catch(error => {
        console.warn('[Auth] Failed to clear personal context:', error);
      }),
      sqliteService.clearAllData({ preserveTasks: true }).catch(error => {
        console.warn('[Auth] Failed to clear SQLite on logout:', error);
      }),
    ]);

    await Promise.all([logoutRequest, pushCleanup, localCleanup]);
    } finally {
      loggingOutRef.current = false;
    }
  };
  logoutRef.current = logout;

  // Update profile
  const updateProfile = async (updates: Partial<User>) => {
    try {
      const response = await api.put('/auth/profile', updates);
      userRef.current = response.data.user;
      setUser(response.data.user);
      return { success: true, user: response.data.user };
    } catch (error: any) {
      return {
        success: false,
        message: error.response?.data?.message || 'Profile update failed',
      };
    }
  };

  // Signup (alias for register with different parameter order)
  const signup = async (
    name: string,
    email: string,
    password: string,
    username: string,
    inviterUsername?: string,
  ) => {
    return register(email, password, username, name, inviterUsername);
  };

  const value: AuthContextType = {
    user,
    loading,
    login,
    signup,
    register,
    verifyEmail,
    resendVerification,
    logout,
    updateProfile,
    loadUser,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};
