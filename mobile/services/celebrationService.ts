export type CelebrationPriority = 'urgent' | 'high' | 'medium' | 'low';

export interface CelebrationEvent {
  id: string;
  type: 'task_completed' | 'streak_milestone' | 'achievement_unlocked' | 'room_milestone';
  title: string;
  subtitle?: string;
  priority: CelebrationPriority;
}

type Listener = (event: CelebrationEvent) => void;
type DismissListener = () => void;

const listeners = new Set<Listener>();
const dismissListeners = new Set<DismissListener>();
const queue: CelebrationEvent[] = [];
let active = false;

/**
 * Emits the head of the queue.
 *
 * This previously only ever pushed an event at listeners and never told them it
 * had finished. Dismissal relied on the host calling complete() with the exact
 * id — and the host's effect re-ran on every `event` change, clearing the old
 * auto-dismiss timer before it could fire. A celebration whose id did not match
 * (or a dismiss that was swallowed) therefore left `active` stuck true, the
 * queue frozen, and the modal pinned on screen with no way out.
 *
 * Completing now clears the whole queue and notifies the host explicitly, so
 * there is no state the UI can get stuck in.
 */
function emitNext() {
  if (active || queue.length === 0) return;
  active = true;
  listeners.forEach(listener => listener(queue[0]));
}

function clearAll() {
  queue.length = 0;
  active = false;
  dismissListeners.forEach(listener => listener());
}

export const celebrationService = {
  enqueue(event: Omit<CelebrationEvent, 'id'>) {
    if (event.type === 'task_completed') {
      const existing = queue.findIndex(item => item.type === 'task_completed');
      if (existing !== -1) queue.splice(existing, 1);
    }
    queue.push({ ...event, id: `${event.type}-${Date.now()}-${Math.random()}` });
    emitNext();
  },
  complete(id: string) {
    const idx = queue.findIndex(e => e.id === id);
    if (idx === -1) {
      // The event is already gone (or never matched). Release the active lock
      // anyway so one stale id cannot wedge the queue permanently.
      if (active && queue.length === 0) clearAll();
      return;
    }
    queue.splice(idx, 1);
    clearAll();
  },
  /** Force-clears everything. Used as an escape hatch by the host. */
  reset() {
    clearAll();
  },
  subscribe(listener: Listener) {
    listeners.add(listener);
    emitNext();
    return () => {
      listeners.delete(listener);
    };
  },
  /** Notified when the active celebration is dismissed. */
  onDismiss(listener: DismissListener) {
    dismissListeners.add(listener);
    return () => {
      dismissListeners.delete(listener);
    };
  },
};

export default celebrationService;
