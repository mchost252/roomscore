/**
 * Shared rule for "delete for everyone", matching the backend's 2-day window.
 *
 * The server enforces this regardless; the client uses it so the option can be
 * hidden up front rather than failing after the user has tapped through a
 * confirmation sheet.
 */

const DELETE_EVERYONE_WINDOW_MS = 2 * 24 * 60 * 60 * 1000;

export function canDeleteForEveryone(message: {
  created_at?: number | string | null;
  createdAt?: string | null;
}): boolean {
  const raw = message.created_at ?? message.createdAt;
  if (!raw) return false;

  const timestamp = typeof raw === 'number' ? raw : new Date(raw).getTime();
  if (!Number.isFinite(timestamp)) return false;

  return Date.now() - timestamp <= DELETE_EVERYONE_WINDOW_MS;
}

export const DELETE_EVERYONE_WINDOW_LABEL = '2 days';
