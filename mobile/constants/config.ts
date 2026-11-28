import Constants from 'expo-constants';
import { Platform } from 'react-native';

// ==================== CONFIGURATION ====================
// Local development should remain the default when the app is started from the
// workstation in dev mode. Production is only used when the app is explicitly
// configured for release or when a deployment URL is passed in.
const EXPLICIT_LOCAL_DEV = process.env.EXPO_PUBLIC_USE_LOCAL_DEV === 'true';
const DISABLE_LOCAL_DEV = process.env.EXPO_PUBLIC_USE_LOCAL_DEV === 'false';
const EXPLICIT_API_URL = Constants.expoConfig?.extra?.apiUrl || process.env.EXPO_PUBLIC_API_URL;
const EXPLICIT_SOCKET_URL = Constants.expoConfig?.extra?.socketUrl || process.env.EXPO_PUBLIC_SOCKET_URL;
const EXPLICIT_WEB_API_URL = process.env.EXPO_PUBLIC_WEB_API_URL || Constants.expoConfig?.extra?.webApiUrl;
const EXPLICIT_WEB_SOCKET_URL = process.env.EXPO_PUBLIC_WEB_SOCKET_URL || Constants.expoConfig?.extra?.webSocketUrl;
const USE_LOCAL_DEV = EXPLICIT_LOCAL_DEV || (!DISABLE_LOCAL_DEV && process.env.NODE_ENV === 'development');
const getUrlHostname = (value?: string): string | null => {
  if (!value) return null;
  try {
    return new URL(value).hostname.toLowerCase();
  } catch {
    return null;
  }
};
const isLocalHostUrl = (value?: string): boolean => {
  const hostname = getUrlHostname(value);
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]' || hostname === '10.0.2.2';
};
const isPrivateNetworkUrl = (value?: string): boolean => {
  const hostname = getUrlHostname(value);
  return Boolean(
    hostname &&
    (isLocalHostUrl(value) ||
      hostname.startsWith('192.168.') ||
      hostname.startsWith('10.') ||
      /^172\.(?:1[6-9]|2\d|3[01])\./.test(hostname) ||
      hostname.startsWith('169.254.') ||
      /^\[(?:fc|fd)[0-9a-f]{2}:/.test(hostname) ||
      hostname.startsWith('[fe80:')),
  );
};
const isWebPlatform = (): boolean => {
  if (Platform.OS === 'web') return true;
  if (typeof window !== 'undefined' && typeof document !== 'undefined') return true;
  return false;
};

// Local server URLs. Android Emulator reaches the host machine through 10.0.2.2.
// Physical devices use the host LAN address below (also set via .env as
// EXPO_PUBLIC_LOCAL_DEVICE_URL so you don't have to edit code when DHCP rotates
// the workstation IP).
const LOCAL_ANDROID_EMULATOR_URL = 'http://10.188.20.49:5000';
const LOCAL_DEVICE_URL = process.env.EXPO_PUBLIC_LOCAL_DEVICE_URL || 'http://10.188.20.49:5000';

const LOCAL_WEB_URL = 'http://localhost:5000';
const LOCAL_WEB_SOCKET_URL = 'http://localhost:5000';

// Production URLs
const PROD_API_URL = 'https://krios.fly.dev';
const PROD_SOCKET_URL = 'https://krios.fly.dev';

console.log('[Config] Platform detection:', {
  PlatformOS: Platform.OS,
  isWeb: isWebPlatform(),
  hasWindow: typeof window !== 'undefined',
  hasDocument: typeof document !== 'undefined',
  useLocalDev: USE_LOCAL_DEV,
});

const getApiUrl = (): string => {
  if (isWebPlatform()) {
    if (EXPLICIT_WEB_API_URL) return EXPLICIT_WEB_API_URL;
    if (isLocalHostUrl(EXPLICIT_API_URL)) return EXPLICIT_API_URL;
    if (USE_LOCAL_DEV) return LOCAL_WEB_URL;
    return EXPLICIT_API_URL && !isPrivateNetworkUrl(EXPLICIT_API_URL) ? EXPLICIT_API_URL : PROD_API_URL;
  }

  if (EXPLICIT_API_URL && (USE_LOCAL_DEV || !isPrivateNetworkUrl(EXPLICIT_API_URL))) return EXPLICIT_API_URL;

  return USE_LOCAL_DEV
    ? Platform.OS === 'android' ? LOCAL_ANDROID_EMULATOR_URL : LOCAL_DEVICE_URL
    : PROD_API_URL;
};

// AI Agent URLs
const LOCAL_AI_URL = process.env.EXPO_PUBLIC_LOCAL_AI_URL || 'http://10.188.20.49:3000/api/chat';
const LOCAL_WEB_AI_URL = 'http://localhost:3000/api/chat';
const LOCAL_AI_TASK_URL = process.env.EXPO_PUBLIC_LOCAL_AI_TASK_URL || 'http://10.188.20.49:3000/api/task-assist';
const LOCAL_WEB_AI_TASK_URL = 'http://localhost:3000/api/task-assist';

const getSocketUrl = (): string => {
  if (isWebPlatform()) {
    if (EXPLICIT_WEB_SOCKET_URL) return EXPLICIT_WEB_SOCKET_URL;
    if (isLocalHostUrl(EXPLICIT_SOCKET_URL)) return EXPLICIT_SOCKET_URL;
    if (USE_LOCAL_DEV) return LOCAL_WEB_SOCKET_URL;
    return EXPLICIT_SOCKET_URL && !isPrivateNetworkUrl(EXPLICIT_SOCKET_URL)
      ? EXPLICIT_SOCKET_URL
      : PROD_SOCKET_URL;
  }
  
  if (EXPLICIT_SOCKET_URL && (USE_LOCAL_DEV || !isPrivateNetworkUrl(EXPLICIT_SOCKET_URL))) return EXPLICIT_SOCKET_URL;
  
  return USE_LOCAL_DEV
    ? Platform.OS === 'android' ? LOCAL_ANDROID_EMULATOR_URL : LOCAL_DEVICE_URL
    : PROD_SOCKET_URL;
};

const getAiUrl = (): string => {
  const explicitUrl = process.env.EXPO_PUBLIC_AI_AGENT_URL || Constants.expoConfig?.extra?.aiAgentUrl;
  if (isWebPlatform()) {
    if (USE_LOCAL_DEV) return LOCAL_WEB_AI_URL;
    return explicitUrl && !isPrivateNetworkUrl(explicitUrl) ? explicitUrl : `${API_BASE_URL}/api/ai/agent`;
  }
  if (explicitUrl && (USE_LOCAL_DEV || !isPrivateNetworkUrl(explicitUrl))) return explicitUrl;
  return USE_LOCAL_DEV ? LOCAL_AI_URL : `${API_BASE_URL}/api/ai/agent`;
};

const getAiTaskUrl = (): string => {
  const explicitUrl = process.env.EXPO_PUBLIC_AI_TASK_ASSIST_URL || Constants.expoConfig?.extra?.aiTaskAssistUrl;
  if (isWebPlatform()) {
    if (USE_LOCAL_DEV) return LOCAL_WEB_AI_TASK_URL;
    return explicitUrl && !isPrivateNetworkUrl(explicitUrl) ? explicitUrl : `${API_BASE_URL}/api/ai/task-assist`;
  }
  if (explicitUrl && (USE_LOCAL_DEV || !isPrivateNetworkUrl(explicitUrl))) return explicitUrl;
  return USE_LOCAL_DEV ? LOCAL_AI_TASK_URL : `${API_BASE_URL}/api/ai/task-assist`;
};

export const API_BASE_URL = getApiUrl();
export const SOCKET_URL = getSocketUrl();
export const AI_AGENT_URL = getAiUrl();
export const AI_TASK_ASSIST_URL = getAiTaskUrl();
export const APP_BASE_URL = process.env.EXPO_PUBLIC_APP_BASE_URL || 'https://krios.app';
// A phone can have internet while the workstation hosting the local API is not
// reachable. In that mode, a 30-second timeout makes every cached screen feel
// broken. Production keeps the longer allowance; local development fails fast
// and lets the local-first services render their saved snapshot.
export const API_TIMEOUT = USE_LOCAL_DEV ? 4500 : 30000;

export const CLOUDINARY_CLOUD_NAME = 'dbdevaaxz';
export const CLOUDINARY_UPLOAD_PRESET = 'krios_unsigned';
export const CLOUDINARY_UPLOAD_URL = `https://api.cloudinary.com/v1_1/${CLOUDINARY_CLOUD_NAME}/image/upload`;
export const CLOUDINARY_DELETE_URL = `https://api.cloudinary.com/v1_1/${CLOUDINARY_CLOUD_NAME}/image/destroy`;

// Token storage keys
export const TOKEN_KEY = 'auth_token';
export const REFRESH_TOKEN_KEY = 'refresh_token';
// Whether the last login asked to be remembered across app launches.
export const REMEMBER_ME_KEY = 'auth_remember_me';

// API endpoints
export const API_ENDPOINTS = {
  // Auth
  LOGIN: '/api/auth/login',
  REGISTER: '/api/auth/register',
  LOGOUT: '/api/auth/logout',
  PROFILE: '/api/auth/profile',
  REFRESH: '/api/auth/refresh',
  
  // Rooms
  ROOMS: '/api/rooms',
  
  // Tasks
  TASKS: '/api/rooms',
  
  // Notifications
  NOTIFICATIONS: '/api/notifications',
  
  // Friends
  FRIENDS: '/api/friends',
  
  // Direct Messages
  DIRECT_MESSAGES: '/api/direct-messages',
} as const;

console.log('[Config] API Configuration:');
console.log('  - Environment:', USE_LOCAL_DEV ? 'LOCAL DEVELOPMENT' : 'PRODUCTION');
console.log('  - API URL:', API_BASE_URL);
console.log('  - Socket URL:', SOCKET_URL);
console.log('  - Timeout:', API_TIMEOUT / 1000, 'seconds');
