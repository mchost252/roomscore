import axios, { AxiosInstance, AxiosError, InternalAxiosRequestConfig } from 'axios';
import { Platform } from 'react-native';
import NetInfo from '@react-native-community/netinfo';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { API_BASE_URL, API_TIMEOUT, TOKEN_KEY, REFRESH_TOKEN_KEY } from '../constants/config';
import { secureStorage } from './storage';

// Create axios instance
const api: AxiosInstance = axios.create({
  baseURL: `${API_BASE_URL}/api`,
  timeout: API_TIMEOUT,
  headers: {
    'Content-Type': 'application/json',
  },
});

// Retry configuration
const MAX_RETRIES = 3;
const RETRY_DELAY = 1500;

// Offline queue for mutations
interface QueuedRequest {
  id: string;
  config: InternalAxiosRequestConfig;
  resolve: (value: any) => void;
  reject: (reason?: any) => void;
  timestamp: number;
}

interface PersistedQueuedRequest {
  id: string;
  method?: string;
  url?: string;
  data?: unknown;
  params?: unknown;
  headers?: Record<string, string>;
  timestamp: number;
}

let offlineQueue: QueuedRequest[] = [];
let isOffline = false;
let queueHydration: Promise<void> | null = null;
let queueFlush: Promise<void> | null = null;
type NetworkListener = (offline: boolean) => void;
const networkListeners = new Set<NetworkListener>();
const OFFLINE_QUEUE_STORAGE_KEY = 'krios_api_offline_queue_v1';

// Token refresh mutex - prevents concurrent 401 handlers from racing
let refreshPromise: Promise<string | null> | null = null;
let sessionEpoch = 0;
let queueVersion = 0;
let queuePersistPromise: Promise<void> = Promise.resolve();
type AccessTokenListener = (token: string) => void;
const accessTokenListeners = new Set<AccessTokenListener>();

export const invalidateAuthSession = (): void => {
  sessionEpoch += 1;
  refreshPromise = null;
};

export const subscribeAccessToken = (listener: AccessTokenListener): (() => void) => {
  accessTokenListeners.add(listener);
  return () => accessTokenListeners.delete(listener);
};

const notifyAccessToken = (token: string): void => {
  accessTokenListeners.forEach(listener => {
    try { listener(token); } catch (error) {
      console.warn('[API] Access token listener failed:', error);
    }
  });
};

export const refreshAccessToken = async (): Promise<string | null> => {
  if (refreshPromise) return refreshPromise;
  const epoch = sessionEpoch;
  const current = (async () => {
    const refreshToken = await secureStorage.getItem(REFRESH_TOKEN_KEY);
    if (!refreshToken) return null;
    try {
      const response = await axios.post(`${API_BASE_URL}/api/auth/refresh`, { refreshToken }, { timeout: 10000 });
      if (epoch !== sessionEpoch) return null;
      const token = response.data?.token;
      if (!token) throw new Error('Refresh response did not include an access token');
      await secureStorage.setItem(TOKEN_KEY, token);
      notifyAccessToken(token);
      return token as string;
    } catch (error) {
      const status = (error as AxiosError)?.response?.status;
      if (epoch === sessionEpoch && (status === 400 || status === 401)) {
        await secureStorage.removeItem(TOKEN_KEY);
        await secureStorage.removeItem(REFRESH_TOKEN_KEY);
      }
      throw error;
    }
  })();
  refreshPromise = current;
  try {
    return await current;
  } finally {
    if (refreshPromise === current) refreshPromise = null;
  }
};

const toSerializableHeaders = (headers: any): Record<string, string> | undefined => {
  const source = typeof headers?.toJSON === 'function' ? headers.toJSON() : headers;
  if (!source || typeof source !== 'object') return undefined;
  const entries = Object.entries(source)
    .filter(([key, value]) => key.toLowerCase() !== 'authorization' && typeof value === 'string')
    .map(([key, value]) => [key, value as string] as const);
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
};

const serializeQueuedRequest = (item: QueuedRequest): PersistedQueuedRequest => ({
  id: item.id,
  method: item.config.method,
  url: item.config.url,
  data: item.config.data,
  params: item.config.params,
  headers: toSerializableHeaders(item.config.headers),
  timestamp: item.timestamp,
});

const persistOfflineQueue = async (): Promise<void> => {
  const version = queueVersion;
  const serialized = JSON.stringify(offlineQueue.map(serializeQueuedRequest));
  queuePersistPromise = queuePersistPromise
    .catch(() => undefined)
    .then(async () => {
      if (version !== queueVersion) return;
      try {
        await AsyncStorage.setItem(OFFLINE_QUEUE_STORAGE_KEY, serialized);
      } catch (error) {
        console.warn('[API] Failed to persist offline queue:', error);
      }
    });
  await queuePersistPromise;
};

const removeQueuedRequest = async (id: string): Promise<void> => {
  offlineQueue = offlineQueue.filter(item => item.id !== id);
  await persistOfflineQueue();
};

const flushOfflineQueue = async (): Promise<void> => {
  if (queueFlush || isOffline || offlineQueue.length === 0) return queueFlush || Promise.resolve();

  queueFlush = (async () => {
    while (!isOffline && offlineQueue.length > 0) {
      const item = offlineQueue[0];
      try {
        const response = await api({
          ...item.config,
          _isOfflineQueued: true,
        } as InternalAxiosRequestConfig);
        await removeQueuedRequest(item.id);
        item.resolve(response);
      } catch (error) {
        // Connection failures stay durable and will be retried after the next
        // NetInfo reconnection. A confirmed server error is returned to the
        // originating live caller and removed so it cannot block later work.
        if (isOffline || shouldRetry(error as AxiosError)) {
          await persistOfflineQueue();
          break;
        }
        await removeQueuedRequest(item.id);
        item.reject(error);
      }
    }
  })().finally(() => {
    queueFlush = null;
  });

  return queueFlush;
};

const hydrateOfflineQueue = (): Promise<void> => {
  if (queueHydration) return queueHydration;
  const version = queueVersion;
  queueHydration = (async () => {
    try {
      const raw = await AsyncStorage.getItem(OFFLINE_QUEUE_STORAGE_KEY);
      if (!raw) return;
      const stored = JSON.parse(raw) as PersistedQueuedRequest[];
      if (!Array.isArray(stored) || version !== queueVersion) return;
      offlineQueue = stored
        .filter(item => item && item.id && item.url)
        .map(item => ({
          id: item.id,
          config: {
            method: item.method,
            url: item.url,
            data: item.data,
            params: item.params,
            headers: item.headers,
            _isOfflineQueued: true,
          } as InternalAxiosRequestConfig,
          // Restored work has no originating promise to settle. The request is
          // still replayed, in order, as soon as the device reconnects.
          resolve: () => {},
          reject: () => {},
          timestamp: item.timestamp,
        }));
    } catch (error) {
      console.warn('[API] Failed to restore offline queue:', error);
    }
  })();
  return queueHydration;
};

const enqueueOfflineRequest = async (config: InternalAxiosRequestConfig): Promise<any> => {
  const id = `api_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  return new Promise((resolve, reject) => {
    offlineQueue.push({
      id,
      config: { ...config, _isOfflineQueued: true },
      resolve,
      reject,
      timestamp: Date.now(),
    });
    persistOfflineQueue();
  });
};

// Subscribe to network state - only on native platforms
if (Platform.OS !== 'web') {
  NetInfo.fetch().then(state => {
    isOffline = state.isConnected !== true;
    networkListeners.forEach(listener => listener(isOffline));
    if (!isOffline) void hydrateOfflineQueue().then(flushOfflineQueue);
  }).catch(error => {
    console.warn('[API] Failed to determine initial network state:', error);
  });
  NetInfo.addEventListener(state => {
    const wasOffline = isOffline;
    isOffline = !state.isConnected;
    networkListeners.forEach(listener => listener(isOffline));
    
    // Process queue when coming back online
    if (wasOffline && !isOffline) {
      console.log(`Processing ${offlineQueue.length} queued requests`);
      void hydrateOfflineQueue().then(flushOfflineQueue);
    }
  });
}

void hydrateOfflineQueue().then(() => {
  if (!isOffline) void flushOfflineQueue();
});

// Helper to check if request should be retried
const shouldRetry = (error: AxiosError): boolean => {
  if (error.code === 'ECONNABORTED') return true;
  if (!error.response) return true;
  if (error.response?.status >= 500) return true;
  if (error.response?.status === 429) return true;
  return false;
};

const isLogoutRequest = (config?: InternalAxiosRequestConfig): boolean =>
  Boolean(config?.url?.replace(/\/+$/, '').endsWith('/auth/logout'));

const isAuthRequest = (config?: InternalAxiosRequestConfig): boolean =>
  Boolean(config?.url && /\/auth\/(login|register|signup|refresh)$/.test(config.url.replace(/\/+$/, '')));

// Sleep helper
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

// Request interceptor - add auth token and logging
api.interceptors.request.use(
  async (config: InternalAxiosRequestConfig) => {
    // Log in development
    if (__DEV__) {
      console.log(`[API Request] ${config.method?.toUpperCase()} ${config.url}`, config.data);
    }

    // Do not let offline reads sit through retry delays and leave screens
    // looking blank. Callers can fall back to their local cache immediately.
    const method = (config.method || 'get').toLowerCase();
    if (isOffline && method === 'get') {
      const offlineError = new Error('You are offline. Showing saved data where available.');
      Object.assign(offlineError, { config, isOffline: true, code: 'OFFLINE' });
      throw offlineError;
    }

    // Queue writes immediately while offline. This avoids timeout delays and,
    // unlike the old in-memory queue, preserves the operation across restarts.
    if (
      isOffline &&
      ['post', 'put', 'delete', 'patch'].includes(method) &&
      !isAuthRequest(config) &&
      !(config as any).skipOfflineQueue &&
      !config._isOfflineQueued
    ) {
      const offlineError = new Error('You are offline. This change will sync when you reconnect.');
      Object.assign(offlineError, { config, isOffline: true, code: 'OFFLINE_QUEUED' });
      throw offlineError;
    }

    try {
      const token = (config as any).authToken || await secureStorage.getItem(TOKEN_KEY);
      if (token && config.headers) {
        config.headers.Authorization = `Bearer ${token}`;
      } else if (!token) {
        console.warn(
          `[API] No auth token found for ${config.method?.toUpperCase()} ${config.url} — request will be sent without Authorization header. ` +
          'If this is not a public endpoint, expect a 401.'
        );
      }
    } catch (error) {
      console.error('[API] Failed to read token from secure store:', error);
    }
    
    return config;
  },
  (error) => {
    return Promise.reject(error);
  }
);

// Response interceptor - handle token refresh, retries, and offline queue
api.interceptors.response.use(
  (response) => {
    if (__DEV__) {
      console.log(`[API Response] ${response.config.url}`, response.status, response.data);
    }
    return response;
  },
  async (error: AxiosError) => {
    const originalRequest = error.config as InternalAxiosRequestConfig & { 
      _retry?: boolean; 
      _retryCount?: number;
      _isOfflineQueued?: boolean;
    };
    
    if (!originalRequest) {
      return Promise.reject(error);
    }

    // Logout is best-effort. Never refresh or retry it: local credentials and
    // state are cleared by AuthContext even when the server is unreachable.
    if (isLogoutRequest(originalRequest)) {
      return Promise.reject(error);
    }

    // Login, registration, and token refresh must never wait in the offline
    // mutation queue. They require an immediate, user-visible offline error.
    if (isOffline && isAuthRequest(originalRequest)) {
      return Promise.reject({
        ...error,
        isOffline: true,
        message: 'You are offline. Connect to the internet and try again.',
      });
    }

    // Some local-first domains (currently direct messages) own a durable
    // outbox themselves. Do not also persist the same mutation here, or a
    // restart could replay it twice. Their caller receives the fast offline
    // signal and leaves the local operation pending for its own sync loop.
    if (isOffline && (originalRequest as any).skipOfflineQueue) {
      return Promise.reject({
        ...error,
        isOffline: true,
        message: 'You are offline. This change is waiting to sync.',
      });
    }

    // Handle offline state for mutations (POST, PUT, DELETE, PATCH)
    if (isOffline && originalRequest.method && 
        ['post', 'put', 'delete', 'patch'].includes(originalRequest.method.toLowerCase()) &&
        !(originalRequest as any).skipOfflineQueue &&
        !originalRequest._isOfflineQueued) {
      return enqueueOfflineRequest(originalRequest);
    }

    // Handle 401 - Token expired (with mutex to prevent concurrent refresh races)
    if (error.response?.status === 401 && !originalRequest._retry) {
      originalRequest._retry = true;
      try {
        const token = await refreshAccessToken();
        if (!token) throw new Error('No active session');
        if (originalRequest.headers) {
          originalRequest.headers.Authorization = `Bearer ${token}`;
        }
        return api(originalRequest);
      } catch (refreshError) {
        return Promise.reject(refreshError);
      }
    }

    // Handle retries for network/timeout errors
    if (shouldRetry(error) && (!originalRequest._retryCount || originalRequest._retryCount < MAX_RETRIES)) {
      originalRequest._retryCount = (originalRequest._retryCount || 0) + 1;
      const delay = RETRY_DELAY * originalRequest._retryCount;
      await sleep(delay);
      return api(originalRequest);
    }

    // Transform error for better handling
    const data = error.response?.data as { message?: string } | undefined;
    let errorMessage = data?.message || error.message || 'An error occurred';
    
    // Handle rate limiting with friendly message
    if (error.response?.status === 429) {
      const retryAfter = error.response.headers['retry-after'];
      const seconds = retryAfter ? parseInt(retryAfter) : 900; // default 15 min
      errorMessage = `Too many requests. Please wait ${Math.ceil(seconds / 60)} minute(s) and try again.`;
    }
    
    const customError = {
      ...error,
      isOffline: isOffline,
      retryCount: originalRequest._retryCount || 0,
      message: errorMessage,
      code: error.code || error.response?.status?.toString(),
    };

    return Promise.reject(customError);
  }
);

// Helper to clear offline queue (e.g., on logout)
export const clearOfflineQueue = async (): Promise<void> => {
  queueVersion += 1;
  const pending = [...offlineQueue];
  offlineQueue = [];
  pending.forEach(item => {
    try {
      item.reject({ code: 'SESSION_CLEARED', message: 'The authenticated session was cleared.' });
    } catch (error) {
      console.warn('[API] Failed to clear offline queue item:', error);
    }
  });
  try {
    await AsyncStorage.removeItem(OFFLINE_QUEUE_STORAGE_KEY);
  } catch (error) {
    console.warn('[API] Failed to clear offline queue:', error);
  }
};

// Helper to get offline queue status
export const getOfflineQueueStatus = () => ({
  isOffline,
  queueLength: offlineQueue.length,
});

export const subscribeNetworkStatus = (listener: NetworkListener) => {
  networkListeners.add(listener);
  listener(isOffline);
  return () => {
    networkListeners.delete(listener);
  };
};

export const isNetworkOffline = () => isOffline;

export default api;
