// Music playback with a smooth, high-resolution clock on top of HTMLAudioElement.
// HTMLAudioElement is used (instead of an AudioBufferSourceNode) so that playback rate changes keep pitch,
// matching the stable editor's 25/50/75% playback.
import { exactSong } from './songData';

type Listener = () => void;

/** How long a smooth seek takes to ease into place (out-quint, like lazer's editor). */
export const GLIDE_MS = 200;

/** How much of a glide is still to go, `k` of the way through its time (out-quint). */
export const glideLeft = (k: number) => (1 - k) ** 5;

/** Whether the system asks for less motion: smooth seeks and zooms then jump straight there. */
export const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
/** How long the clock may run ahead of every position the audio element reports before it steps back. */
const AHEAD_WINDOW_MS = 300;
const MAX_STEP_BACK_MS = 8;
/** Chrome reports about 20ms of progress after a seek, then stalls for 40ms before the audio really runs. */
const START_MS = 50;

// Browsers seek compressed audio only approximately: in VBR mp3s a seek can land a few hundred ms away from
// the requested time (measured in Edge), which leaves the objects out of sync with the music until the next
// seek. A WAV copy of the decoded song seeks to the exact sample, and playing it back matches the mp3 played
// from the start to within a few ms. The editor uses one (see songData.ts); the original file is what gets
// saved and exported.
class MusicClock {
  readonly el: HTMLAudioElement;
  private url: string | null = null;
  private anchorAudio = 0;
  private anchorPerf = 0;
  private lastReported = -1;
  /** How far the clock has been ahead of the element's reports, at least, since `since`. */
  private ahead = { min: Infinity, since: 0 };
  private pausedTime = 0;
  /** After a seek or play(), the clock doesn't run ahead of the element until the audio is really going (START_MS). */
  private starting = false;
  private glide: { from: number; start: number } | null = null;
  private listeners = new Set<Listener>();
  duration = 0;
  /** The currently loaded audio file. */
  blob: Blob | null = null;
  /** User-configurable latency compensation in ms (positive = hitsounds/visuals later). */
  offset = 0;
  private baseVolume = 1;
  private fadeLevel = 1;
  private fadeFrame = 0;
  /** iOS ignores `el.volume`, so there the element plays through this gain instead (see attach). */
  private gain: GainNode | null = null;

  constructor() {
    this.el = new Audio();
    this.el.preload = 'auto';
    this.el.preservesPitch = true;
    this.el.addEventListener('loadedmetadata', () => {
      this.duration = (this.el.duration || 0) * 1000;
      this.emit();
    });
    this.el.addEventListener('ended', () => {
      this.pausedTime = this.duration;
      this.emit();
    });
    this.el.addEventListener('pause', () => this.emit());
    this.el.addEventListener('play', () => this.emit());
  }

  onChange(l: Listener): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }

  private emit() {
    for (const l of this.listeners) l();
  }

  /** Loads an audio file. With `exact` (the editor), playback switches to an exact-seeking copy once it's decoded. */
  async load(blob: Blob | null, exact = false): Promise<void> {
    this.blob = blob;
    this.pause();
    cancelAnimationFrame(this.fadeFrame);
    this.fadeLevel = 1;
    this.output();
    if (this.url) URL.revokeObjectURL(this.url);
    this.url = null;
    this.duration = 0;
    this.pausedTime = 0;
    if (!blob) {
      this.el.removeAttribute('src');
      this.el.load();
      return;
    }
    this.url = URL.createObjectURL(blob);
    this.el.src = this.url;
    // Started right away, so the timeline's waveform shares this decode instead of starting its own.
    const copy = exact && !blob.type.includes('wav') ? exactSong(blob) : null;
    await this.metadata();
    if (copy) void this.switchToExactCopy(blob, copy);
  }

  private metadata(): Promise<void> {
    return new Promise<void>((resolve) => {
      const done = () => {
        this.el.removeEventListener('loadedmetadata', done);
        this.el.removeEventListener('error', done);
        resolve();
      };
      this.el.addEventListener('loadedmetadata', done);
      this.el.addEventListener('error', done);
    });
  }

  private async switchToExactCopy(blob: Blob, copy: Promise<{ wav: Blob | null }>) {
    let wav: Blob | null;
    try {
      wav = (await copy).wav;
    } catch {
      return; // undecodable here: keep playing the original
    }
    if (!wav) return;
    if (this.blob !== blob) return;
    const wasPlaying = this.playing;
    if (wasPlaying) this.pause();
    if (this.url) URL.revokeObjectURL(this.url);
    this.url = URL.createObjectURL(wav);
    this.el.src = this.url;
    await this.metadata();
    if (this.blob !== blob) return;
    this.el.currentTime = Math.max(0, this.pausedTime + this.offset) / 1000;
    if (wasPlaying) await this.play();
  }

  /** On browsers where an element's volume is read-only (iOS), routes the music through `ctx` so volume works. */
  attach(ctx: AudioContext) {
    if (this.gain) return;
    const probe = new Audio();
    probe.volume = 0.5;
    // Recent iOS reads the value back but still ignores it, so iOS (iPadOS says it's a Mac) is routed regardless.
    const ios = /iP(hone|ad|od)/.test(navigator.userAgent) || (/Mac/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
    if (probe.volume === 0.5 && !ios) return;
    // Web Audio follows the ringer switch on iOS, the element didn't: keep the music audible in silent mode.
    const session = (navigator as { audioSession?: { type: string } }).audioSession;
    if (session) session.type = 'playback';
    this.gain = ctx.createGain();
    ctx.createMediaElementSource(this.el).connect(this.gain).connect(ctx.destination);
    this.output();
  }

  private output() {
    const v = this.baseVolume * this.fadeLevel;
    if (this.gain) this.gain.gain.value = v;
    else this.el.volume = v;
    this.el.muted = v === 0; // iOS honours muted even before the music is routed through Web Audio
  }

  /** The volume from the settings (0–1); a fade scales it. */
  get volume(): number {
    return this.baseVolume;
  }

  set volume(v: number) {
    this.baseVolume = v;
    this.output();
  }

  /** Brings the volume up from silence over `ms`, so a song starting part-way through doesn't cut in. */
  fadeIn(ms: number) {
    this.fade((t) => t, ms);
  }

  /** Takes the volume down to silence over `ms`; loading another song restores it. */
  fadeOut(ms: number) {
    const from = Math.sqrt(this.fadeLevel);
    this.fade((t) => from * (1 - t), ms);
  }

  /** Ducks the volume to `low` and brings it back up over `ms`, while the song plays on (leaving a map). */
  dip(low: number, ms: number) {
    const from = Math.sqrt(this.fadeLevel);
    this.fade((t) => (t < 0.2 ? from + (low - from) * (t / 0.2) : low + (1 - low) * ((t - 0.2) / 0.8)), ms);
  }

  /** `curve` maps 0–1 through the fade to the level before squaring. */
  private fade(curve: (t: number) => number, ms: number) {
    cancelAnimationFrame(this.fadeFrame);
    const start = performance.now();
    const step = () => {
      const t = Math.min(1, (performance.now() - start) / ms);
      const k = curve(t);
      // Squared, as loudness follows amplitude roughly logarithmically: a linear ramp sounds like it jumps.
      this.fadeLevel = k * k;
      this.output();
      if (t < 1) this.fadeFrame = requestAnimationFrame(step);
    };
    step();
  }

  get playing(): boolean {
    return !this.el.paused && !this.el.ended;
  }

  get rate(): number {
    return this.el.playbackRate;
  }

  set rate(r: number) {
    this.el.playbackRate = r;
    this.el.defaultPlaybackRate = r;
    this.resync();
    this.emit();
  }

  /** Playing, but the audio hasn't started moving yet since the last seek or play(). */
  get waiting(): boolean {
    return this.playing && this.starting && (this.el.seeking || Math.abs(this.el.currentTime * 1000 - this.anchorAudio) < 1);
  }

  /** Current song time in ms. */
  get time(): number {
    if (!this.playing) return this.pausedTime;
    const now = performance.now();
    const reported = this.el.currentTime * 1000;
    if (this.starting) {
      const moved = reported - this.anchorAudio;
      if (this.el.seeking || Math.abs(moved) < START_MS) return this.anchorAudio + Math.max(0, moved) - this.offset;
      this.starting = false;
      this.resync();
    } else if (reported !== this.lastReported) {
      this.lastReported = reported;
      const predicted = this.anchorAudio + (now - this.anchorPerf) * this.el.playbackRate;
      // Re-anchor on each new report, but don't let the clock jump backwards by small jitter.
      if (Math.abs(predicted - reported) > 40 || reported > predicted) {
        this.anchorAudio = reported;
        this.anchorPerf = now;
        this.ahead = { min: Infinity, since: now };
      } else {
        // Reports are stale by a varying amount, so the clock reads ahead of most of them. If it stays ahead
        // of even the freshest one for a while (the audio took a moment to resume after a seek), step back,
        // in small steps so the time between two frames never goes backwards enough to look like a seek.
        this.ahead.min = Math.min(this.ahead.min, predicted - reported);
        if (now - this.ahead.since > AHEAD_WINDOW_MS) {
          if (this.ahead.min > 2) this.anchorAudio -= Math.min(this.ahead.min, MAX_STEP_BACK_MS);
          this.ahead = { min: Infinity, since: now };
        }
      }
    }
    return Math.min(this.anchorAudio + (now - this.anchorPerf) * this.el.playbackRate, this.duration || Infinity) - this.offset;
  }

  /** Song time to draw: `time`, except that it eases there after a smooth seek. */
  get displayTime(): number {
    const t = this.time;
    if (!this.glide) return t;
    const k = (performance.now() - this.glide.start) / GLIDE_MS;
    if (k >= 1 || this.playing) {
      this.glide = null;
      return t;
    }
    return t + (this.glide.from - t) * glideLeft(k);
  }

  private resync() {
    this.anchorAudio = this.el.currentTime * 1000;
    this.anchorPerf = performance.now();
    this.lastReported = this.anchorAudio;
    this.ahead = { min: Infinity, since: this.anchorPerf };
  }

  async play() {
    if (!this.url) return;
    if (this.pausedTime >= this.duration - 5) this.seek(0);
    this.el.currentTime = Math.max(0, this.pausedTime + this.offset) / 1000;
    this.resync();
    this.starting = true;
    const ctx = this.gain?.context;
    if (ctx && ctx.state !== 'running') void (ctx as AudioContext).resume(); // iOS suspends it in the background
    try {
      await this.el.play();
    } catch {
      return;
    }
    this.emit();
  }

  pause() {
    if (this.playing) this.pausedTime = this.time;
    this.el.pause();
    this.emit();
  }

  toggle() {
    if (this.playing) this.pause();
    else void this.play();
  }

  stop() {
    this.pause();
    this.seek(0);
  }

  /** Jumps to `ms`; with `smooth` while paused, only the drawn time eases there (see displayTime). */
  seek(ms: number, smooth = false) {
    this.glide = smooth && !this.playing && !reducedMotion() ? { from: this.displayTime, start: performance.now() } : null;
    const t = Math.max(0, Math.min(ms, this.duration || ms));
    this.pausedTime = t;
    this.el.currentTime = Math.max(0, t + this.offset) / 1000;
    this.resync();
    this.starting = true;
    this.emit();
  }
}

export const music = new MusicClock();
