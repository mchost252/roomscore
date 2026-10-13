import { io, Socket } from 'socket.io-client';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { SOCKET_URL } from '../constants/config';
import { secureStorage } from './storage';
import { TOKEN_KEY } from '../constants/config';
import api from './api';
import { isNetworkOffline } from './api';

/**
 * Trophy Service (mobile)
 *
 * Fetches the trophy catalog + per-user progress from the backend, caches
 * it, and listens for the `trophy:unlocked` socket event to surface real-
 * time unlocks.
 *
 * No dependency on the main syncEngine — the trophy socket is independent
 * and only needs to know the user's auth token.
 */

export type TrophyRarity = 'common' | 'rare' | 'epic' | 'legendary';
export type TrophyCategory =
  | 'beginning'
  | 'consistency'
  | 'task_master'
  | 'focused'
  | 'community'
  | 'communication'
  | 'growth'
  | 'learning'
  | 'legendary';

export interface Trophy {
  id: string;
  title: string;
  description: string;
  category: TrophyCategory;
  rarity: TrophyRarity;
  parentIcon: string;
  status?: 'stub' | null;
  criterion: any | null;
  progress: number; // 0..100
  unlockedAt: string | null;
  unlocked: boolean;
}

export interface TrophySummary {
  total: number;
  unlocked: number;
  byRarity: Record<TrophyRarity, number>;
}

export interface RarityMeta {
  id: TrophyRarity;
  label: string;
  color: string;
  glow: string;
}

export interface CategoryMeta {
  id: TrophyCategory;
  title: string;
  order: number;
  parentIcon: string;
}

export interface TrophyResponse {
  categories: Record<TrophyCategory, CategoryMeta>;
  rarity: Record<TrophyRarity, RarityMeta>;
  grouped: Array<CategoryMeta & { trophies: Trophy[] }>;
  trophies: Trophy[];
  summary: TrophySummary;
}

const CACHE_KEY_PREFIX = 'krios_trophies_cache_v1:';
const LEGACY_CACHE_KEY = 'krios_trophies_cache_v1';
const CACHE_TTL_MS = 60_000; // 1 minute

type UnlockListener = (trophies: Trophy[]) => void;
type AnyListener = () => void;
type CachedTrophies = { payload: TrophyResponse; cachedAt: number };
type InflightTrophies = { promise: Promise<TrophyResponse>; epoch: number };

function cacheKeyFor(userId: string): string {
  return `${CACHE_KEY_PREFIX}${encodeURIComponent(userId)}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isTrophyArray(value: unknown): value is Trophy[] {
  return Array.isArray(value) && value.every((trophy) =>
    isRecord(trophy)
    && typeof trophy.id === 'string'
    && typeof trophy.title === 'string'
    && typeof trophy.description === 'string'
    && typeof trophy.category === 'string'
    && typeof trophy.rarity === 'string'
    && typeof trophy.parentIcon === 'string'
    && typeof trophy.progress === 'number'
    && (typeof trophy.unlockedAt === 'string' || trophy.unlockedAt === null)
    && typeof trophy.unlocked === 'boolean',
  );
}

function isTrophyResponse(value: unknown): value is TrophyResponse {
  if (!isRecord(value) || !isTrophyArray(value.trophies) || !Array.isArray(value.grouped)) {
    return false;
  }
  if (!isRecord(value.categories) || !isRecord(value.rarity) || !isRecord(value.summary)) {
    return false;
  }
  const summary = value.summary;
  return (
    typeof summary.total === 'number'
    && typeof summary.unlocked === 'number'
    && isRecord(summary.byRarity)
    && Object.values(summary.byRarity).every((count) => typeof count === 'number')
  );
}

class TrophyService {
  private socket: Socket | null = null;
  private socketUserId: string | null = null;
  private socketRequestVersion = 0;
  private cachedByUser = new Map<string, CachedTrophies>();
  private inflightByUser = new Map<string, InflightTrophies>();
  private cacheEpochByUser = new Map<string, number>();
  private cacheGeneration = 0;
  private unlockListeners = new Set<UnlockListener>();
  private changeListeners = new Set<AnyListener>();

  /**
   * Connect the socket (idempotent). Should be called once after the user
   * is authenticated. The socket joins the user's personal room via
   * auth.token and listens for trophy:unlocked events.
   */
  async connectSocket(userId: string): Promise<void> {
    if (this.socket && this.socketUserId === userId) return;
    this.disconnectSocket();
    const requestVersion = this.socketRequestVersion;
    const token = await secureStorage.getItem(TOKEN_KEY);
    if (!token || requestVersion !== this.socketRequestVersion) return;

    this.socketUserId = userId;
    this.socket = io(SOCKET_URL, {
      auth: { token },
      transports: ['websocket', 'polling'],
      reconnection: true,
      reconnectionDelay: 2000,
      reconnectionDelayMax: 15000,
    });

    this.socket.on('trophy:unlocked', (data: { trophies: Trophy[] }) => {
      if (data?.trophies?.length) {
        this.unlockListeners.forEach((cb) => {
          try { cb(data.trophies); } catch (e) { /* swallow */ }
        });
        // Force a refetch next time the screen is opened.
        const cached = this.cachedByUser.get(userId);
        if (cached) cached.cachedAt = 0;
        this.changeListeners.forEach((cb) => {
          try { cb(); } catch (e) { /* swallow */ }
        });
      }
    });
  }

  disconnectSocket(): void {
    this.socketRequestVersion += 1;
    try { this.socket?.disconnect(); } catch {}
    this.socket = null;
    this.socketUserId = null;
  }

  /**
   * Subscribe to live unlock events.
   * Returns an unsubscribe function.
   */
  onUnlock(cb: UnlockListener): () => void {
    this.unlockListeners.add(cb);
    return () => this.unlockListeners.delete(cb);
  }

  /**
   * Subscribe to generic "trophies changed" events (e.g. after a refetch).
   */
  onChange(cb: AnyListener): () => void {
    this.changeListeners.add(cb);
    return () => this.changeListeners.delete(cb);
  }

  /**
   * Fetch the full trophy payload. Uses cache for 60s, dedupes concurrent
   * requests, and persists the result to AsyncStorage for offline reads.
   */
  async fetch(userId: string, force = false): Promise<TrophyResponse> {
    if (!userId) throw new Error('A user ID is required to load trophies.');
    if (force) this.invalidateCacheForUser(userId);

    const cached = this.cachedByUser.get(userId);
    if (!force && cached && Date.now() - cached.cachedAt < CACHE_TTL_MS) {
      return cached.payload;
    }
    const inflight = this.inflightByUser.get(userId);
    if (inflight && inflight.epoch === (this.cacheEpochByUser.get(userId) ?? 0)) {
      return inflight.promise;
    }

    const cacheEpoch = this.cacheEpochByUser.get(userId) ?? 0;
    const cacheGeneration = this.cacheGeneration;
    const request = Promise.resolve().then(async () => {
      try {
        const stale = await this.readStaleCache(userId, cacheEpoch, cacheGeneration);
        if (isNetworkOffline()) {
          if (stale) return stale;
          throw new Error('No internet connection is available to load trophies.');
        }
        const res = await api.get('/trophies', { timeout: 10000 });
        const payload: unknown = res.data?.data;
        if (!isTrophyResponse(payload)) {
          throw new Error('The server returned an invalid trophy response.');
        }
        if (
          (this.cacheEpochByUser.get(userId) ?? 0) === cacheEpoch
          && this.cacheGeneration === cacheGeneration
        ) {
          this.cachedByUser.set(userId, { payload, cachedAt: Date.now() });
          await AsyncStorage.setItem(cacheKeyFor(userId), JSON.stringify(payload)).catch(() => {});
        }
        return payload;
      } finally {
        if (this.inflightByUser.get(userId)?.promise === request) {
          this.inflightByUser.delete(userId);
        }
      }
    });
    this.inflightByUser.set(userId, { promise: request, epoch: cacheEpoch });

    try {
      return await request;
    } catch (err) {
      // Fall back to cache on failure.
      const stale = await this.readStaleCache(userId, cacheEpoch, cacheGeneration);
      if (stale) return stale;
      throw err;
    }
  }

  /**
   * Force the server to re-evaluate all trophies for the current user.
   * Returns any newly unlocked trophies.
   */
  async recompute(userId: string): Promise<Trophy[]> {
    if (!userId) throw new Error('A user ID is required to recompute trophies.');
    this.invalidateCacheForUser(userId);
    const res = await api.post('/trophies/recompute');
    const newlyUnlocked: unknown = res.data?.data?.newlyUnlocked;
    if (!isTrophyArray(newlyUnlocked)) {
      throw new Error('The server returned an invalid trophy recompute response.');
    }
    this.invalidateCacheForUser(userId);
    return newlyUnlocked;
  }

  /**
   * Just the unlocked trophies, newest first.
   */
  async fetchUnlocked(): Promise<Trophy[]> {
    const res = await api.get('/trophies/unlocked');
    const trophies: unknown = res.data?.data?.trophies;
    if (!isTrophyArray(trophies)) {
      throw new Error('The server returned an invalid unlocked trophies response.');
    }
    return trophies;
  }

  private async readStaleCache(
    userId: string,
    cacheEpoch?: number,
    cacheGeneration = this.cacheGeneration,
  ): Promise<TrophyResponse | null> {
    try {
      const raw = await AsyncStorage.getItem(cacheKeyFor(userId));
      if (!raw) return null;
      const parsed: unknown = JSON.parse(raw);
      if (!isTrophyResponse(parsed)) return null;
      if (
        this.cacheGeneration === cacheGeneration
        && (cacheEpoch === undefined || (this.cacheEpochByUser.get(userId) ?? 0) === cacheEpoch)
      ) {
        this.cachedByUser.set(userId, { payload: parsed, cachedAt: 0 });
      }
      return parsed;
    } catch {
      return null;
    }
  }

  /**
   * Get the currently cached snapshot without fetching from server.
   */
  async getCachedSnapshot(userId: string): Promise<TrophyResponse | null> {
    if (!userId) return null;
    const cached = this.cachedByUser.get(userId);
    if (cached) return cached.payload;
    return this.readStaleCache(userId);
  }

  private invalidateCacheForUser(userId: string): void {
    this.cacheEpochByUser.set(userId, (this.cacheEpochByUser.get(userId) ?? 0) + 1);
    const cached = this.cachedByUser.get(userId);
    if (cached) cached.cachedAt = 0;
  }

  async clearCache(): Promise<void> {
    this.disconnectSocket();
    this.cacheGeneration += 1;
    for (const userId of this.inflightByUser.keys()) {
      this.cacheEpochByUser.set(userId, (this.cacheEpochByUser.get(userId) ?? 0) + 1);
    }
    const pendingRequests = [...this.inflightByUser.values()].map(({ promise }) => promise);
    this.cachedByUser.clear();
    await Promise.allSettled(pendingRequests);
    this.inflightByUser.clear();
    this.cacheEpochByUser.clear();

    const keys = await AsyncStorage.getAllKeys();
    const cacheKeys = keys.filter(key => key === LEGACY_CACHE_KEY || key.startsWith(CACHE_KEY_PREFIX));
    if (cacheKeys.length > 0) await AsyncStorage.multiRemove(cacheKeys);
  }
}

const trophyService = new TrophyService();
export default trophyService;