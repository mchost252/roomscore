import AsyncStorage from '@react-native-async-storage/async-storage';
import api from './api';
import realtimeEvents from './realtimeEvents';

const CACHE_KEY = 'krios_personal_context_v1';
export type IntentionStatus = 'active' | 'paused' | 'archived';
export type RadarStatus = 'active' | 'snoozed' | 'completed' | 'dismissed';
export type RadarImportance = 'low' | 'normal' | 'high';

export interface Intention { id: string; title: string; description?: string | null; category?: string | null; status: IntentionStatus; source: 'user' | 'ai'; createdAt: string; updatedAt: string; }
export interface RadarItem { id: string; title: string; note?: string | null; status: RadarStatus; importance: RadarImportance; source: 'user' | 'ai'; remindAfter?: string | null; intentionId?: string | null; taskId?: string | null; intention?: Pick<Intention, 'id' | 'title' | 'status'> | null; createdAt: string; updatedAt: string; }
export interface PersonalContext { intentions: Intention[]; radar: RadarItem[]; }

type Listener = (context: PersonalContext) => void;
const listeners = new Set<Listener>();
let current: PersonalContext = { intentions: [], radar: [] };
let hydrated = false;
let realtimeBound = false;
async function persist() { await AsyncStorage.setItem(CACHE_KEY, JSON.stringify(current)); }
function publish() { listeners.forEach(listener => listener(current)); realtimeEvents.emit('personal-context:changed', current); }
async function hydrate() {
  if (hydrated) return current;
  hydrated = true;
  try { const saved = await AsyncStorage.getItem(CACHE_KEY); if (saved) current = JSON.parse(saved); } catch {}
  return current;
}
function bindRealtime() {
  if (realtimeBound) return;
  realtimeBound = true;
  realtimeEvents.on('intention:created', ({ intention }) => {
    if (!intention) return;
    current = { ...current, intentions: [intention, ...current.intentions.filter(item => item.id !== intention.id)] };
    persist().catch(() => {}); publish();
  });
  realtimeEvents.on('intention:updated', ({ intention }) => {
    if (!intention) return;
    current = { ...current, intentions: current.intentions.map(item => item.id === intention.id ? intention : item) };
    persist().catch(() => {}); publish();
  });
  realtimeEvents.on('intention:deleted', ({ intentionId }) => {
    current = { ...current, intentions: current.intentions.filter(item => item.id !== intentionId) };
    persist().catch(() => {}); publish();
  });
  realtimeEvents.on('radar:created', ({ radarItem }) => {
    if (!radarItem) return;
    current = { ...current, radar: [radarItem, ...current.radar.filter(item => item.id !== radarItem.id)] };
    persist().catch(() => {}); publish();
  });
  realtimeEvents.on('radar:updated', ({ radarItem }) => {
    if (!radarItem) return;
    current = { ...current, radar: current.radar.map(item => item.id === radarItem.id ? radarItem : item) };
    persist().catch(() => {}); publish();
  });
}

const personalContextService = {
  async getContext(force = false): Promise<PersonalContext> {
    await hydrate();
    try {
      const response = await api.get('/personal-context', { timeout: 5000 });
      const next = response.data as PersonalContext;
      if (Array.isArray(next.intentions) && Array.isArray(next.radar)) { current = { intentions: next.intentions, radar: next.radar }; await persist(); publish(); }
    } catch (error) { if (force) throw error; }
    return current;
  },
  async createIntention(input: Pick<Intention, 'title'> & Partial<Pick<Intention, 'description' | 'category' | 'source'>>) {
    const response = await api.post('/personal-context/intentions', input);
    const intention = response.data?.intention as Intention;
    if (intention) { current = { ...current, intentions: [intention, ...current.intentions.filter(item => item.id !== intention.id)] }; await persist(); publish(); }
    return { intention, duplicate: response.data?.duplicate === true };
  },
  async updateIntention(id: string, patch: Partial<Pick<Intention, 'title' | 'description' | 'category' | 'status'>>) {
    const response = await api.put(`/personal-context/intentions/${id}`, patch);
    const intention = response.data?.intention as Intention;
    if (intention) { current = { ...current, intentions: current.intentions.map(item => item.id === id ? intention : item) }; await persist(); publish(); }
    return intention;
  },
  async deleteIntention(id: string) {
    await api.delete(`/personal-context/intentions/${id}`);
    current = { ...current, intentions: current.intentions.filter(item => item.id !== id) };
    await persist(); publish();
  },
  async createRadar(input: Pick<RadarItem, 'title'> & Partial<Pick<RadarItem, 'note' | 'intentionId' | 'importance' | 'source' | 'remindAfter'>>) {
    const response = await api.post('/personal-context/radar', input);
    const radarItem = response.data?.radarItem as RadarItem;
    if (radarItem) { current = { ...current, radar: [radarItem, ...current.radar.filter(item => item.id !== radarItem.id)] }; await persist(); publish(); }
    return { radarItem, duplicate: response.data?.duplicate === true };
  },
  async updateRadar(id: string, patch: Partial<Pick<RadarItem, 'title' | 'note' | 'intentionId' | 'importance' | 'status' | 'remindAfter'>>) {
    const response = await api.put(`/personal-context/radar/${id}`, patch);
    const radarItem = response.data?.radarItem as RadarItem;
    if (radarItem) { current = { ...current, radar: current.radar.map(item => item.id === id ? radarItem : item) }; await persist(); publish(); }
    return radarItem;
  },
  async completeRadar(id: string) { return this.updateRadar(id, { status: 'completed', remindAfter: null }); },
  async dismissRadar(id: string) { return this.updateRadar(id, { status: 'dismissed', remindAfter: null }); },
  async snoozeRadar(id: string, until?: string) {
    const response = await api.post(`/personal-context/radar/${id}/snooze`, until ? { until } : {});
    const radarItem = response.data?.radarItem as RadarItem;
    if (radarItem) { current = { ...current, radar: current.radar.map(item => item.id === id ? radarItem : item) }; await persist(); publish(); }
    return radarItem;
  },
  async convertRadarToTask(id: string) {
    const response = await api.post(`/personal-context/radar/${id}/convert-to-task`);
    const radarItem = response.data?.radarItem as RadarItem;
    if (radarItem) { current = { ...current, radar: current.radar.map(item => item.id === id ? radarItem : item) }; await persist(); publish(); }
    return { task: response.data?.task, radarItem, converted: response.data?.converted === true };
  },
  async clear(): Promise<void> {
    current = { intentions: [], radar: [] };
    hydrated = true;
    await AsyncStorage.removeItem(CACHE_KEY).catch(() => undefined);
    publish();
  },
  subscribe(listener: Listener) { bindRealtime(); listeners.add(listener); listener(current); hydrate().then(() => listener(current)); return () => { listeners.delete(listener); }; },
};
export default personalContextService;
