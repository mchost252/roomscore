/**
 * pendingMediaQueue — durable storage for attachments picked while offline.
 *
 * Problem: picking a photo calls Cloudinary directly with `fetch`. That bypasses
 * the api layer's offline queue entirely, so with no connection the upload
 * rejected instantly and the sheet showed "failed to fetch" instead of the
 * message appearing with a clock. The user lost the photo they had just picked.
 *
 * What this does instead: the picker stages a local file, the message is written
 * optimistically (so it shows the normal clock icon), and the upload+send pair is
 * persisted here. It runs as soon as the device is back online.
 *
 * Entries survive an app restart — the local file URI is a cache path, which is
 * why `copyToCacheDirectory` is enabled on the document picker.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { isNetworkOffline, subscribeNetworkStatus } from './api';

const STORAGE_KEY = 'pending_media_v1';

export interface PendingMediaEntry {
  /** Stable local id, used to match the optimistic message. */
  localId: string;
  kind: 'room' | 'dm';
  /** Room id, or friend id for a DM. */
  conversationId: string;
  /** Local file URI, replayed into the uploader on retry. */
  fileUri: string;
  mediaType: 'image' | 'file';
  mediaName?: string;
  mediaSize?: number;
  /** Caption typed at pick time. */
  caption: string;
  /** Reply target, when the message was a reply. */
  replyToId?: string | null;
  /** Cloudinary folder. */
  folder: string;
  createdAt: number;
  attempts: number;
  uploadedUrl?: string;
  blockedByRoomLock?: boolean;
}

type Sender = (entry: PendingMediaEntry, mediaUrl: string) => Promise<void>;
type Uploader = (
  fileUri: string,
  folder: string,
  mediaType: 'image' | 'file',
  mediaName?: string,
) => Promise<string>;

let entries: PendingMediaEntry[] = [];
let hydrated = false;
let flushing = false;
let networkUnsub: (() => void) | null = null;
let sender: Sender | null = null;
let uploader: Uploader | null = null;

const listeners = new Set<() => void>();
const emit = () => listeners.forEach(l => l());

async function persist() {
  await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(entries));
  emit();
}

async function hydrate() {
  if (hydrated) return;
  hydrated = true;
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEY);
    entries = raw ? JSON.parse(raw) : [];
  } catch {
    entries = [];
  }
  emit();
}

/**
 * Registers how to finish a pending message. Kept out of this module so the
 * upload and send services do not have to be imported here.
 */
export function configurePendingMedia(opts: { upload: Uploader; send: Sender }) {
  uploader = opts.upload;
  sender = opts.send;
}

export async function enqueuePendingMedia(entry: Omit<PendingMediaEntry, 'attempts' | 'createdAt'>) {
  await hydrate();
  entries.push({ ...entry, attempts: 0, createdAt: Date.now() });
  await persist();
  // Try immediately: the device may have come back online between the picker's
  // network check and this call.
  void flushPendingMedia();
}

export async function getPendingMedia(): Promise<PendingMediaEntry[]> {
  await hydrate();
  return [...entries];
}

export async function discardPendingMedia(localId: string) {
  await hydrate();
  entries = entries.filter(e => e.localId !== localId);
  await persist();
}

/**
 * Uploads and sends everything queued, one entry at a time and in order.
 * A network failure stops the run and leaves the rest queued for next time.
 */
export async function flushPendingMedia(): Promise<void> {
  await hydrate();
  if (flushing || isNetworkOffline() || !sender || !uploader) return;

  flushing = true;
  try {
    while (entries.length > 0 && !isNetworkOffline()) {
      const entry = entries[0];
      if (entry.blockedByRoomLock) break;
      let mediaUrl = entry.uploadedUrl;
      try {
        if (!mediaUrl) {
          mediaUrl = await uploader!(entry.fileUri, entry.folder, entry.mediaType, entry.mediaName);
          entries[0] = { ...entry, uploadedUrl: mediaUrl };
          await persist();
        }
        await sender!(entry, mediaUrl);
        entries.shift();
        await persist();
      } catch (error: any) {
        if (error?.response?.data?.code === 'ROOM_CHAT_LOCKED') {
          entries[0] = {
            ...entry,
            ...(mediaUrl ? { uploadedUrl: mediaUrl } : {}),
            blockedByRoomLock: true,
          };
          await persist();
          break;
        }
        // Network-level failures stay queued. A rejected upload (file gone,
        // too large) is dropped after a few tries so it cannot block the rest.
        const isNetworkError = !error?.response && (error?.code || error?.message);
        if (isNetworkError || entry.attempts < 3) {
          entries[0] = {
            ...entry,
            ...(mediaUrl ? { uploadedUrl: mediaUrl } : {}),
            attempts: entry.attempts + 1,
          };
          await persist();
          break;
        }
        entries.shift();
        await persist();
      }
    }
  } finally {
    flushing = false;
  }
}

export async function resumePendingMediaForConversation(conversationId: string): Promise<void> {
  await hydrate();
  let changed = false;
  entries = entries.map(entry => {
    if (entry.kind !== 'room' || entry.conversationId !== conversationId || !entry.blockedByRoomLock) {
      return entry;
    }
    changed = true;
    return { ...entry, blockedByRoomLock: false };
  });
  if (changed) await persist();
  void flushPendingMedia();
}

/** Starts listening for reconnects. Safe to call more than once. */
export function startPendingMediaWatch() {
  if (networkUnsub) return;
  void hydrate().then(() => {
    networkUnsub = subscribeNetworkStatus(offline => {
      if (!offline) void flushPendingMedia();
    });
    if (!isNetworkOffline()) void flushPendingMedia();
  });
}

export function onPendingMediaChange(listener: () => void) {
  listeners.add(listener);
  void hydrate().then(emit);
  return () => {
    listeners.delete(listener);
  };
}
