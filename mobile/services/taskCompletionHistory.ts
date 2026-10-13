import { roomStorage } from '../db/roomDb';

const HISTORY_KEY = 'krios_task_completion_days';
const MAX_DAYS_PER_TASK = 120;

type HistoryMap = Record<string, string[]>;

function readHistory(): HistoryMap {
  try {
    const raw = roomStorage.getString(HISTORY_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function writeHistory(history: HistoryMap) {
  try {
    roomStorage.set(HISTORY_KEY, JSON.stringify(history));
  } catch {}
}

export function localDateKey(date: Date = new Date()): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

export const taskCompletionHistory = {
  mark(taskId: string, dateKey: string = localDateKey()) {
    if (!taskId) return;
    const history = readHistory();
    const days = Array.from(new Set([...(history[taskId] || []), dateKey])).sort();
    history[taskId] = days.slice(-MAX_DAYS_PER_TASK);
    writeHistory(history);
  },
  unmark(taskId: string, dateKey: string = localDateKey()) {
    if (!taskId) return;
    const history = readHistory();
    history[taskId] = (history[taskId] || []).filter(day => day !== dateKey);
    if (history[taskId].length === 0) delete history[taskId];
    writeHistory(history);
  },
  has(taskId: string, dateKey: string): boolean {
    if (!taskId) return false;
    return (readHistory()[taskId] || []).includes(dateKey);
  },
  /**
   * Read the whole map once. Callers that check many tasks should take a
   * snapshot per render instead of calling `has()` per task — `has()` parses
   * the stored JSON each time, which is far too costly inside list rendering.
   */
  snapshot(): HistoryMap {
    return readHistory();
  },
  days(taskId: string): string[] {
    if (!taskId) return [];
    return readHistory()[taskId] || [];
  },
  remove(taskId: string) {
    if (!taskId) return;
    const history = readHistory();
    delete history[taskId];
    writeHistory(history);
  },
  streak(taskId: string, from: Date = new Date()): number {
    const days = new Set(this.days(taskId));
    let streak = 0;
    const cursor = new Date(from);
    while (days.has(localDateKey(cursor))) {
      streak += 1;
      cursor.setDate(cursor.getDate() - 1);
    }
    return streak;
  },
  clear() {
    try {
      roomStorage.remove(HISTORY_KEY);
    } catch {}
  },
};

export default taskCompletionHistory;
