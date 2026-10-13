/**
 * Focus Sound Service — Audio playback for focus sessions
 *
 * Modern engine: expo-audio (AudioPlayer) with download-first remote tracks,
 * so each preset is saved to device on first play and replays offline.
 */
import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

// Lazy-load so a missing native module can never crash startup.
let AudioModule: any = null;
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  AudioModule = require('expo-audio');
} catch {}

export interface SoundOption {
  id: string;
  name: string;
  description: string;
  icon: string;
  source: any;         // { uri } for remote/local files
  isCustom?: boolean;
}

export interface SoundStatus {
  loading: boolean;
  playing: boolean;
  soundId: string | null;
  error: string | null;
}

// Bundled presets — Mixkit direct links (verified live, royalty-free).
// Each file is downloaded to the device on first play, then replays offline.
const BUNDLED_SOUNDS: SoundOption[] = [
  { id: 'silence', name: 'Silence', description: 'No sound', icon: 'volume-mute-outline', source: null },
  { id: 'forest', name: 'Forest', description: 'European forest ambience', icon: 'leaf-outline', source: { uri: 'https://assets.mixkit.co/active_storage/sfx/1213/1213-preview.mp3' } },
  { id: 'rain', name: 'Rain', description: 'Long rain ambience', icon: 'rainy-outline', source: { uri: 'https://assets.mixkit.co/active_storage/sfx/1247/1247-preview.mp3' } },
  { id: 'lofi', name: 'Lo-fi', description: 'Sleepy Cat chill', icon: 'musical-notes-outline', source: { uri: 'https://assets.mixkit.co/music/135/135.mp3' } },
  { id: 'whitenoise', name: 'Cosmic', description: 'Deep Focus drone', icon: 'sparkles-outline', source: { uri: 'https://assets.mixkit.co/active_storage/sfx/2744/2744-preview.mp3' } },
];

const PREFS_KEY = '@krios:focusSound';
const CUSTOM_SOUNDS_KEY = '@krios:customSounds';

class FocusSoundService {
  private player: any = null;
  private statusSub: any = null;
  private webEl: any = null;
  // Outgoing target currently being faded out (crossfade). Never more than
  // current + retiring sounding at once; a new play() cuts any fade in flight.
  private retiring: { target: any; isWeb: boolean } | null = null;
  // Monotonic token: every play() bumps it so stale status/crossfade callbacks
  // from an older transition can no longer touch state.
  private gen = 0;
  // True once the CURRENT target has actually been made audible (crossfade
  // started or raised to volume). False while still downloading/loading.
  private sounding = false;
  // Tracked effective volume per target so crossfades start from the target's
  // real volume (mid-fade), not the user preference.
  private volTracker = new Map<any, number>();
  private currentId: string = 'silence';
  private volume: number = 0.6;
  private customSounds: SoundOption[] = [];
  private status: SoundStatus = { loading: false, playing: false, soundId: null, error: null };
  private listeners = new Set<(s: SoundStatus) => void>();

  /** Subscribe to playback status (loading / playing / error). No immediate emit. */
  onStatus(cb: (s: SoundStatus) => void): () => void {
    this.listeners.add(cb);
    return () => { this.listeners.delete(cb); };
  }

  private setStatus(patch: Partial<SoundStatus>): void {
    this.status = { ...this.status, ...patch };
    this.listeners.forEach((cb) => {
      try { cb(this.status); } catch {}
    });
  }

  async initialize(): Promise<void> {
    if (AudioModule?.setAudioModeAsync) {
      try {
        await AudioModule.setAudioModeAsync({
          playsInSilentMode: true,
          shouldPlayInBackground: true,
          interruptionMode: 'duckOthers',
        });
      } catch {}
    }

    // Load preferences
    try {
      const prefs = await AsyncStorage.getItem(PREFS_KEY);
      if (prefs) {
        const p = JSON.parse(prefs);
        this.currentId = p.id || 'silence';
        this.volume = p.volume ?? 0.6;
      }
    } catch {}

    // Load custom sounds
    try {
      const raw = await AsyncStorage.getItem(CUSTOM_SOUNDS_KEY);
      if (raw) this.customSounds = JSON.parse(raw);
    } catch {}
  }

  getAllSounds(): SoundOption[] {
    return [...BUNDLED_SOUNDS, ...this.customSounds];
  }

  getCurrentSoundId(): string {
    return this.currentId;
  }

  getVolume(): number {
    return this.volume;
  }

  async setVolume(vol: number): Promise<void> {
    this.volume = Math.max(0, Math.min(1, vol));
    const target = this.player || this.webEl;
    if (target) this.setVol(target, this.volume);
    await this.savePrefs();
  }

  private setVol(target: any, v: number): void {
    if (!target) return;
    const vol = Math.max(0, Math.min(1, v));
    try { target.volume = vol; } catch {}
    this.volTracker.set(target, vol);
  }

  private getVol(target: any): number {
    const tracked = this.volTracker.get(target);
    return tracked == null ? this.volume : tracked;
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((r) => setTimeout(r, ms));
  }

  private disposeTarget(target: any, isWeb: boolean): void {
    if (!target) return;
    if (isWeb) {
      try { target.pause?.(); } catch {}
      try { target.src = ''; target.load?.(); } catch {}
    } else {
      try { target.remove?.(); } catch {}
    }
    this.volTracker.delete(target);
  }

  /** Stop any in-flight fade first so only one transition ever exists. */
  private killRetiring(): void {
    if (!this.retiring) return;
    this.disposeTarget(this.retiring.target, this.retiring.isWeb);
    this.retiring = null;
  }

  /** Hand the live target over to `retiring` WITHOUT stopping it — the old
   *  sound keeps playing while the next one downloads/loads. A target that
   *  never became audible (still downloading, volume 0) is disposed instead. */
  private detachCurrent(): { target: any; isWeb: boolean } | null {
    try { this.statusSub?.remove?.(); } catch {}
    this.statusSub = null;
    const target = this.player || this.webEl;
    const isWeb = !this.player && !!this.webEl;
    this.player = null;
    this.webEl = null;
    const sounding = this.sounding;
    this.sounding = false;
    if (!target) return null;
    if (!sounding) {
      this.disposeTarget(target, isWeb);
      return null;
    }
    return { target, isWeb };
  }

  /** Old target → 0 over `durationMs`; aborts if a newer play() took over. */
  private async fadeTargetOut(entry: { target: any; isWeb: boolean }, durationMs: number, gen: number): Promise<void> {
    const steps = 20;
    const startVol = this.getVol(entry.target);
    for (let i = steps; i >= 0; i--) {
      if (gen !== this.gen) return; // newer sound owns the transition now
      this.setVol(entry.target, (startVol * i) / steps);
      await this.sleep(durationMs / steps);
    }
    if (gen !== this.gen) return;
    this.disposeTarget(entry.target, entry.isWeb);
    if (this.retiring === entry) this.retiring = null;
  }

  /** Crossfade over ~800ms: new target 0 → user volume, old its real
   *  volume → 0, then the old target is released. */
  private async crossfade(entry: { target: any; isWeb: boolean }, newTarget: any, gen: number): Promise<void> {
    const steps = 16;
    const oldStart = this.getVol(entry.target);
    for (let i = 1; i <= steps; i++) {
      if (gen !== this.gen) return;
      this.setVol(newTarget, (this.volume * i) / steps);
      this.setVol(entry.target, (oldStart * (steps - i)) / steps);
      await this.sleep(50);
    }
    if (gen !== this.gen) return;
    this.setVol(newTarget, this.volume);
    this.disposeTarget(entry.target, entry.isWeb);
    if (this.retiring === entry) this.retiring = null;
  }

  private disposePlayer(): void {
    this.killRetiring();
    try { this.statusSub?.remove?.(); } catch {}
    this.statusSub = null;
    try { this.player?.remove?.(); } catch {}
    this.volTracker.delete(this.player);
    this.player = null;
    try { this.webEl?.pause?.(); } catch {}
    try {
      if (this.webEl) {
        this.webEl.src = '';
        this.webEl.load?.();
      }
    } catch {}
    this.volTracker.delete(this.webEl);
    this.webEl = null;
    this.sounding = false;
  }

  // Web backend: expo-audio's web player emits no error events and swallows
  // autoplay rejections, so silence was untraceable. Raw HTMLAudio gives us
  // real events (playing / waiting / error) on every browser.
  private async playWeb(source: any, soundId: string, gen: number): Promise<void> {
    this.setStatus({ loading: true, playing: false, soundId, error: null });
    try {
      const url = typeof source === 'string' ? source : source?.uri;
      if (!url) throw new Error('No audio source');
      const Ctor = (globalThis as any).Audio;
      const el = new Ctor(url);
      el.loop = true;
      el.volume = 0; // starts silent, fades up once it can actually play
      this.volTracker.set(el, 0);
      el.preload = 'auto';
      let fadeStarted = false;
      const startFade = () => {
        if (gen !== this.gen || fadeStarted) return;
        fadeStarted = true;
        this.sounding = true;
        if (this.retiring) this.crossfade(this.retiring, el, gen).catch(() => {});
        else this.setVol(el, this.volume);
      };
      el.onplaying = () => {
        if (gen !== this.gen) return;
        this.setStatus({ loading: false, playing: true, error: null });
        startFade();
      };
      el.onwaiting = () => {
        if (gen !== this.gen) return;
        this.setStatus({ loading: true });
      };
      el.onpause = () => {
        if (gen !== this.gen || this.webEl !== el) return;
        this.setStatus({ playing: false });
      };
      el.onerror = () => {
        if (gen !== this.gen) return;
        // New sound failed — release the old one so status matches reality.
        this.killRetiring();
        this.setStatus({ loading: false, playing: false, error: 'Could not load sound' });
      };
      this.webEl = el;
      this.currentId = soundId;
      await el.play();
      await this.savePrefs();
    } catch (err: any) {
      const blocked = err?.name === 'NotAllowedError';
      this.killRetiring();
      this.setStatus({
        loading: false,
        playing: false,
        error: blocked ? 'Tap play again to start audio' : (err?.message || 'Could not load sound'),
      });
    }
  }

  private sourceNeedsDownload(source: any): boolean {
    const uri = typeof source === 'string' ? source : source?.uri;
    return !!uri && uri.startsWith('http');
  }

  async play(soundId: string): Promise<void> {
    // Already sounding this exact track — don't restart it.
    if (soundId === this.currentId && (this.player || this.webEl) && this.status.playing) return;

    const gen = ++this.gen;
    this.killRetiring(); // cut any fade already in flight — one transition max

    const allSounds = this.getAllSounds();
    const option = allSounds.find(s => s.id === soundId);
    const silent = !AudioModule?.createAudioPlayer || soundId === 'silence' || !option || !option.source;

    // Hand the live target over first: it keeps sounding while we prepare
    // whatever comes next (the old bug: it was killed immediately, then a
    // late-finishing download could start a SECOND audible stream).
    const entry = this.detachCurrent();
    if (entry) this.retiring = entry;

    if (silent) {
      this.currentId = soundId;
      this.setStatus({ loading: false, playing: false, soundId, error: null });
      await this.savePrefs();
      if (this.retiring) await this.fadeTargetOut(this.retiring, 600, gen);
      return;
    }

    // Web goes through the raw-audio backend (see playWeb).
    if (Platform.OS === 'web') {
      await this.playWeb(option.source, soundId, gen);
      return;
    }

    this.setStatus({ loading: true, playing: false, soundId, error: null });

    try {
      // downloadFirst saves remote tracks to device storage on first play —
      // replays are instant and fully offline. Local files play directly.
      const player = AudioModule.createAudioPlayer(option.source, {
        downloadFirst: this.sourceNeedsDownload(option.source),
      });
      player.loop = true;
      this.setVol(player, 0); // silent until it can actually play, then fades up
      let fadeStarted = false;
      this.statusSub = player.addListener?.('playbackStatusUpdate', (st: any) => {
        if (!st || gen !== this.gen) return;
        if (st.isLoaded) {
          this.setStatus({ loading: !!st.isBuffering, playing: !!st.playing, error: null });
          const ready = !!st.playing && !st.isBuffering;
          if (ready && !fadeStarted) {
            fadeStarted = true;
            this.sounding = true;
            if (this.retiring) this.crossfade(this.retiring, player, gen).catch(() => {});
            else this.setVol(player, this.volume);
          }
        } else if (st.error) {
          // New sound failed — release the old one so status matches reality.
          this.killRetiring();
          this.setStatus({ loading: false, playing: false, error: String(st.error) });
        }
      });
      this.player = player;
      this.currentId = soundId;
      player.play();
      await this.savePrefs();
    } catch (err: any) {
      this.killRetiring();
      console.warn('[FocusSound] Playback failed:', err);
      this.setStatus({ loading: false, playing: false, error: err?.message || 'Could not load sound' });
    }
  }

  private hasTarget(): boolean {
    return !!this.player || !!this.webEl;
  }

  async stop(): Promise<void> {
    this.gen++; // invalidate any in-flight fade/loading callback
    this.killRetiring();
    if (this.player) {
      try { this.player.pause(); } catch {}
      try { await this.player.seekTo?.(0); } catch {}
    }
    if (this.webEl) {
      try { this.webEl.pause(); } catch {}
      try { this.webEl.currentTime = 0; } catch {}
    }
    this.sounding = false;
    this.setStatus({ loading: false, playing: false, soundId: null, error: null });
  }

  async pause(): Promise<void> {
    if (this.hasTarget() || this.retiring) {
      if (this.player) {
        try { this.player.pause(); } catch {}
      }
      if (this.webEl) {
        try { this.webEl.pause(); } catch {}
      }
      // The outgoing crossfade target must pause too, or it keeps sounding.
      if (this.retiring) {
        try { this.retiring.target.pause?.(); } catch {}
      }
      this.setStatus({ playing: false });
    }
  }

  async resume(): Promise<void> {
    // Resume the outgoing target only when there IS a current one (it is
    // mid-crossfade); a lone retiring target is on its way out anyway.
    if (this.retiring && (this.player || this.webEl)) {
      const t = this.retiring.target;
      if (this.retiring.isWeb) { try { await t.play(); } catch {} }
      else { try { t.play(); } catch {} }
    }
    if (this.player) {
      try { this.player.play(); } catch {}
      this.setStatus({ playing: true });
    } else if (this.webEl) {
      try {
        await this.webEl.play();
        this.setStatus({ playing: true });
      } catch (err: any) {
        this.setStatus({ playing: false, error: err?.name === 'NotAllowedError' ? 'Tap play again to start audio' : (err?.message || 'Could not play sound') });
      }
    }
  }

  async fadeOut(durationMs: number = 2000): Promise<void> {
    this.gen++;
    this.killRetiring(); // cut any transition so only this fade runs
    const gen = this.gen;
    const entry = this.detachCurrent();
    if (!entry) return;
    this.retiring = entry;
    await this.fadeTargetOut(entry, durationMs, gen);
    if (gen !== this.gen) return; // a newer sound took over mid-fade — don't stop it
    this.sounding = false;
    await this.stop();
  }

  async addCustomSound(uri: string, name: string): Promise<SoundOption> {
    const id = `custom_${Date.now()}`;
    const custom: SoundOption = {
      id,
      name,
      description: 'Custom',
      icon: 'headset-outline',
      source: { uri },
      isCustom: true,
    };
    this.customSounds.push(custom);
    await AsyncStorage.setItem(CUSTOM_SOUNDS_KEY, JSON.stringify(this.customSounds));
    return custom;
  }

  async removeCustomSound(id: string): Promise<void> {
    this.customSounds = this.customSounds.filter(s => s.id !== id);
    await AsyncStorage.setItem(CUSTOM_SOUNDS_KEY, JSON.stringify(this.customSounds));
    if (this.currentId === id) {
      this.currentId = 'silence';
      this.disposePlayer();
      this.setStatus({ loading: false, playing: false, soundId: null, error: null });
      await this.savePrefs();
    }
  }

  private async savePrefs(): Promise<void> {
    try {
      await AsyncStorage.setItem(PREFS_KEY, JSON.stringify({ id: this.currentId, volume: this.volume }));
    } catch {}
  }
}

export const focusSoundService = new FocusSoundService();
export default focusSoundService;
