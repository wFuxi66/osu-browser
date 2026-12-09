// osu!mania gameplay as stable plays it: notes judged MAX / 300 / 200 / 100 / 50 / MISS, hold notes judged at the
// head and again at the release (leniency ×1.5, capped at 50 after a missed head or an early release), HP from the
// judgements alone, and ScoreV1 (1,000,000 for a perfect play, with the bonus that drops on bad hits). Scroll speed
// is stable's 1–40 (F3/F4), scaled by the BPM and slider velocity. The windows and HP maths are ports of lazer's
// stable-compatible code (ManiaHitWindows, ManiaHealthProcessor, LegacyDrainingHealthProcessor; MIT).
import { objectSoundEvents } from '../audio/hitsounds';
import { redLineAt, svAt } from '../osu/timing';
import type { Beatmap, BreakPeriod, HitObject } from '../osu/types';
import { drawJudgement, LaneGame } from './laneGame';
import type { ModId } from './mods';
import { accuracyOf } from './scores';
import { drawGlyphs } from './stdGame';

export type ManiaResult = 320 | 300 | 200 | 100 | 50 | 0;

/** Stable's windows (ms either side) for a map made for mania; Hard Rock / Easy tighten / widen them by 1.4. */
export function maniaWindows(od: number, multiplier = 1) {
  const inv = Math.max(0, Math.min(10, 10 - od));
  const w = (ms: number) => Math.floor(ms * multiplier) + 0.5;
  return { perfect: w(16), great: w(34 + 3 * inv), good: w(67 + 3 * inv), ok: w(97 + 3 * inv), meh: w(121 + 3 * inv), miss: w(158 + 3 * inv) };
}

type Windows = ReturnType<typeof maniaWindows>;

export function maniaResult(err: number, w: Windows): ManiaResult {
  const e = Math.abs(err);
  return e <= w.perfect ? 320 : e <= w.great ? 300 : e <= w.good ? 200 : e <= w.ok ? 100 : e <= w.meh ? 50 : 0;
}

/** Stable's mania mod multipliers: Easy, No Fail and Half Time halve the score; the rest leave it. */
export function maniaScoreMultiplier(mods: ModId[]): number {
  let k = 1;
  if (mods.includes('EZ')) k *= 0.5;
  if (mods.includes('NF') && !mods.includes('V2')) k *= 0.5;
  if (mods.includes('HT')) k *= 0.5;
  return k;
}

/** HitBonusValue, HitBonus and HitPunishment per judgement (osu! wiki, ScoreV1 for osu!mania). */
const BONUS: Record<ManiaResult, [number, number, number]> = { 320: [32, 2, 0], 300: [32, 1, 0], 200: [16, 0, 8], 100: [8, 0, 24], 50: [4, 0, 44], 0: [0, 0, Infinity] };

/** One judgement's ScoreV1: `unit` is 500,000 × mods ÷ judgements; `bonus` (0–100, from 100) rises on MAX/300s. */
export function maniaScoreStep(bonus: number, value: ManiaResult, unit: number): { bonus: number; gain: number } {
  const [bonusValue, up, down] = BONUS[value];
  const b = Math.max(0, Math.min(100, bonus + up - down));
  return { bonus: b, gain: unit * (value / 320) + unit * ((bonusValue * Math.sqrt(b)) / 320) };
}

const hpGain = (value: ManiaResult, hp: number): number =>
  value === 320 ? 0.0055 - hp * 0.0005 : value === 300 ? 0.005 - hp * 0.0005 : value === 200 ? 0.004 - hp * 0.0004 : 0;

/** The miss penalties: a hold note's head and tail each cost half a note's. */
function hpLoss(value: ManiaResult, hp: number, partOfHold: boolean): number {
  if (value === 0) return (hp + 1) * (partOfHold ? 0.00375 : 0.0075);
  return value === 50 ? (hp + 1) * 0.0016 : 0;
}

/**
 * Stable's "HpMultiplierNormal": how much each hit heals, raised until a perfect play keeps its health up
 * (LegacyDrainingHealthProcessor, with mania's zero drain).
 */
export function maniaHpMultiplier(objs: { start: number; end: number; hold: boolean }[], breaks: BreakPeriod[], hp: number): number {
  const range = (a: number, b: number, c: number) => (hp > 5 ? b + ((c - b) * (hp - 5)) / 5 : hp < 5 ? b + ((b - a) * (hp - 5)) / 5 : b);
  const lowestEver = range(0.975, 0.8, 0.3);
  const lowestEnd = range(0.99, 0.9, 0.4);
  const recoveryNeeded = range(0.04, 0.02, 0);
  let drop = 0.00025;
  let multiplier = 1;
  if (!objs.length) return 1;
  for (let iteration = 0; iteration < 10000; iteration++) {
    let cur = 1;
    let uncapped = 1;
    let last = objs[0].start;
    let brk = 0;
    let fail = false;
    const reduce = (x: number) => {
      uncapped = Math.max(0, uncapped - x);
      cur = Math.max(0, cur - x);
    };
    const increase = (x: number) => {
      uncapped += x;
      cur = Math.max(0, Math.min(1, cur + x));
    };
    for (const h of objs) {
      while (brk < breaks.length && breaks[brk].end <= h.start) {
        last = h.start;
        brk++;
      }
      reduce(drop * (h.start - last));
      last = h.end;
      if (cur <= lowestEver) {
        fail = true;
        drop *= 0.96;
        break;
      }
      const reduction = drop * (h.end - h.start);
      const overkill = Math.max(0, reduction - cur);
      reduce(reduction);
      const gain = multiplier * hpGain(320, hp);
      if (h.hold) {
        increase(gain);
        increase(gain);
      }
      if (overkill > 0 && cur - overkill <= lowestEver) {
        fail = true;
        drop *= 0.96;
        break;
      }
      if (!h.hold) increase(gain);
    }
    if (!fail && cur < lowestEnd) {
      fail = true;
      drop *= 0.94;
      multiplier *= 1.01;
    }
    if (!fail && (uncapped - 1) / objs.length < recoveryNeeded) {
      fail = true;
      drop *= 0.96;
      multiplier *= 1.01;
    }
    if (!fail || !Number.isFinite(multiplier)) break;
  }
  return Number.isFinite(multiplier) ? multiplier : 1;
}

// ------------------------------------------------------------------ scroll speed (stable's 1–40, kept in this browser)

const SPEED_KEY = 'osu-web-editor:mania-scroll-speed';
let speed = (() => {
  try {
    const v = Number(localStorage.getItem(SPEED_KEY));
    return v >= 1 && v <= 40 ? Math.round(v) : 20;
  } catch {
    return 20;
  }
})();

const speedListeners = new Set<() => void>();

export const maniaSpeed = {
  get: () => speed,
  /** For the pause menu and test bar's readout, which F3/F4 change too. */
  subscribe(l: () => void) {
    speedListeners.add(l);
    return () => speedListeners.delete(l);
  },
  set(v: number) {
    speed = Math.max(1, Math.min(40, Math.round(v)));
    try {
      localStorage.setItem(SPEED_KEY, String(speed));
    } catch {
      /* storage unavailable */
    }
    for (const l of speedListeners) l();
  },
};

interface ManiaObject {
  o: HitObject;
  col: number;
  start: number;
  end: number;
  hold: boolean;
  skipped: boolean;
  /** The head's (or note's) judgement, null while pending. */
  head: ManiaResult | null;
  tail: ManiaResult | null;
  holding: boolean;
  /** Released before the end: the tail can be at most a 50. */
  broken: boolean;
  judgedAt: number;
}

export class ManiaGame extends LaneGame {
  readonly columns: number;
  readonly windows: { great: number; ok: number; meh: number };
  private readonly w: Windows;
  private readonly objs: ManiaObject[];
  private readonly unit: number;
  private readonly hp: number;
  private readonly hpMultiplier: number;
  /** The scroll position (ms at the main BPM and 1× SV) at each timing point. */
  private readonly scroll: { time: number; pos: number; k: number }[] = [];
  private scoreV1 = 0;
  private bonus = 100;
  private judged = 0;
  private readonly judgeable: number;
  private first = 0;
  private popup: { value: ManiaResult; at: number } | null = null;
  private speedShownAt = -Infinity;
  private autoUp: number[];

  constructor(source: Beatmap, mods: ModId[], opts: { startTime: number; test: boolean }) {
    const columns = Math.max(1, Math.min(10, Math.round(source.difficulty.circleSize)));
    super(source, mods, opts, columns);
    this.columns = columns;
    this.autoUp = Array<number>(columns).fill(0);
    // Mania's mods change the windows rather than OD; Double Time and Half Time keep them the same in real time.
    const difficulty = mods.includes('HR') ? 1.4 : mods.includes('EZ') ? 1 / 1.4 : 1;
    this.w = maniaWindows(source.difficulty.overallDifficulty, this.rate / difficulty);
    this.windows = { great: this.w.great, ok: this.w.ok, meh: this.w.meh };
    this.hp = this.bm.difficulty.hpDrainRate;

    this.objs = this.bm.hitObjects.map((o) => {
      const hold = o.kind === 'hold';
      const g: ManiaObject = {
        o,
        col: Math.min(columns - 1, Math.max(0, Math.floor((o.x * columns) / 512))),
        start: o.time,
        end: hold ? o.endTime : o.time,
        hold,
        skipped: opts.test && o.time < opts.startTime,
        head: null,
        tail: null,
        holding: false,
        broken: false,
        judgedAt: 0,
      };
      return g;
    });
    const played = this.objs.filter((g) => !g.skipped);
    this.span(played);
    this.judgeable = played.reduce((n, g) => n + (g.hold ? 2 : 1), 0);
    this.mapMaxCombo = this.judgeable;
    this.unit = (1000000 * maniaScoreMultiplier(mods) * 0.5) / Math.max(1, this.judgeable);
    this.hpMultiplier = maniaHpMultiplier(played, this.breaks, this.hp);
    this.buildScroll();
  }

  get score(): number {
    return Math.round(this.scoreV1);
  }

  get accuracy(): number {
    return accuracyOf(this.counts, 3);
  }

  get finished(): boolean {
    return this.judged >= this.judgeable;
  }

  private done(g: ManiaObject): boolean {
    return g.skipped || (g.head !== null && (!g.hold || g.tail !== null));
  }

  // ------------------------------------------------------------------ input

  /** The column's next object that still needs a judgement. */
  private next(col: number): ManiaObject | null {
    for (let i = this.first; i < this.objs.length; i++) {
      const g = this.objs[i];
      if (g.col === col && !this.done(g)) return g;
    }
    return null;
  }

  press(col: number, t: number) {
    if (!this.pressKey(col, t)) return;
    const g = this.next(col);
    if (!g) return;
    // Like stable, a key plays its column's next note's hitsounds, hit or not.
    if (this.playSounds && g.start - t < 1000) objectSoundEvents(this.bm, g.o)[0]?.play(0);
    if (g.head === null) {
      const err = t - g.start;
      if (err < -this.w.miss) return;
      if (g.hold) g.holding = true;
      this.judge(g, maniaResult(err, this.w), t, err, false);
    } else if (g.hold && !g.holding && (t - g.end) / 1.5 <= this.w.meh) {
      // Grabbing the hold again partway: the tail still counts, at most as a 50.
      g.holding = true;
    }
  }

  release(col: number, t: number) {
    this.keys[col] = false;
    if (this.auto) return;
    const g = this.objs.find((x, i) => i >= this.first && x.col === col && x.holding);
    if (!g) return;
    g.holding = false;
    const err = (t - g.end) / 1.5;
    if (err < -this.w.miss) {
      // Let go too early: a combo break, and the tail can now only be a 50.
      g.broken = true;
      this.breakCombo();
      return;
    }
    this.judge(g, maniaResult(err, this.w), t, err * 1.5, true);
  }

  // ------------------------------------------------------------------ simulation

  update(t: number) {
    if (this.failed) return;
    while (this.first < this.objs.length && this.done(this.objs[this.first]) && !this.objs[this.first].holding) this.first++;
    for (let i = this.first; i < this.objs.length; i++) {
      const g = this.objs[i];
      if (g.start > t) break;
      if (this.done(g)) continue;
      if (this.auto) {
        // Autoplay lets go of a note shortly after hitting it, and of a hold at its end.
        if (g.head === null) {
          this.autoKey(g.col, g.hold ? Infinity : t + 60);
          g.holding = g.hold;
          this.judge(g, 320, g.start, 0, false);
        }
        if (g.hold && t >= g.end) {
          g.holding = false;
          this.autoUp[g.col] = t + 30;
          this.judge(g, 320, g.end, 0, true);
        }
        continue;
      }
      if (g.head === null) {
        if (t - g.start > this.w.meh) this.judge(g, 0, g.start + this.w.meh, null, false);
      } else if (g.hold && (t - g.end) / 1.5 > this.w.meh) {
        // Never released in time (or held too long): the tail is missed.
        g.holding = false;
        this.judge(g, 0, t, null, true);
      }
    }
    if (this.auto) for (let c = 0; c < this.columns; c++) if (t >= this.autoUp[c]) this.keys[c] = false;
    this.logHp(t);
  }

  private autoKey(col: number, until: number) {
    if (!this.keys[col]) this.keyCounts[col]++;
    this.keys[col] = true;
    this.autoUp[col] = until;
  }

  private judge(g: ManiaObject, value: ManiaResult, t: number, err: number | null, tail: boolean) {
    // A hold's tail is at most a 50 after a missed head or letting go early.
    if (tail && value > 50 && (g.head === 0 || g.broken)) value = 50;
    if (tail) g.tail = value;
    else g.head = value;
    g.judgedAt = t;
    this.judged++;
    if (err !== null && value > 0) this.errors.push({ error: err, value: value >= 300 ? 300 : value >= 100 ? 100 : 50, at: performance.now() });
    const c = this.counts;
    if (value === 320) c.nGeki++;
    else if (value === 300) c.n300++;
    else if (value === 200) c.nKatu++;
    else if (value === 100) c.n100++;
    else if (value === 50) c.n50++;
    else c.nMiss++;
    const step = maniaScoreStep(this.bonus, value, this.unit);
    this.bonus = step.bonus;
    this.scoreV1 += step.gain;
    if (value === 0) this.breakCombo();
    else this.addCombo();
    if (value < 300) this.imperfect();
    this.setHealth(this.health + this.hpMultiplier * hpGain(value, this.hp) - hpLoss(value, this.hp, g.hold));
    if (this.health <= 0 && this.canFail) this.fail();
    this.popup = { value, at: t };
  }

  // ------------------------------------------------------------------ scrolling

  private buildScroll() {
    const bm = this.bm;
    const reds = bm.timingPoints.filter((p) => p.uninherited && p.beatLength > 0);
    // The main BPM is the one that lasts longest; others scroll faster or slower than it.
    let main = reds[0]?.beatLength ?? 500;
    let longest = -1;
    reds.forEach((r, i) => {
      const d = (reds[i + 1]?.time ?? Math.max(this.lastTime, r.time)) - (i === 0 ? Math.min(r.time, this.firstTime) : r.time);
      if (d > longest) {
        longest = d;
        main = r.beatLength;
      }
    });
    const k = (time: number) => (svAt(bm, time) * main) / Math.max(1, redLineAt(bm, time).beatLength);
    const times = [...new Set(bm.timingPoints.map((p) => p.time))].sort((a, b) => a - b);
    let time = -1e7;
    let pos = 0;
    let cur = k(times[0] ?? 0);
    this.scroll.push({ time, pos, k: cur });
    for (const t of times) {
      pos += (t - time) * cur;
      time = t;
      cur = k(t);
      this.scroll.push({ time, pos, k: cur });
    }
  }

  private posAt(time: number): number {
    const s = this.scroll;
    let lo = 0;
    let hi = s.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (s[mid].time <= time) lo = mid;
      else hi = mid - 1;
    }
    return s[lo].pos + (time - s[lo].time) * s[lo].k;
  }

  changeSpeed(by: number) {
    maniaSpeed.set(maniaSpeed.get() + by);
    this.speedShownAt = performance.now();
  }

  // ------------------------------------------------------------------ drawing

  private layout(w: number, h: number) {
    const colW = Math.min((w * 0.9) / this.columns, h * (this.touchUi ? 0.2 : 0.085));
    return { colW, left: (w - colW * this.columns) / 2, judgeY: (h * 402) / 480, noteH: Math.max(6, colW * 0.32) };
  }

  private colour(col: number): string {
    const n = this.columns;
    if (n % 2 === 1 && col === (n - 1) / 2) return '#ffcc22';
    return (col < n / 2 ? col : n - 1 - col) % 2 === 0 ? '#e8e8f0' : '#58b8ff';
  }

  draw(ctx: CanvasRenderingContext2D, w: number, h: number, t: number) {
    const { colW, left, judgeY, noteH } = this.layout(w, h);
    const n = this.columns;
    const width = colW * n;
    // Stable's scroll speed: a note takes 11485 / speed ms to cross the screen at the main BPM.
    const pxPerMs = (h * maniaSpeed.get()) / 11485;
    const now = this.posAt(t);
    const yAt = (time: number) => judgeY - (this.posAt(time) - now) * pxPerMs;

    ctx.save();
    ctx.fillStyle = 'rgba(0,0,0,0.8)';
    ctx.fillRect(left, 0, width, h);
    ctx.fillStyle = 'rgba(255,255,255,0.12)';
    for (let c = 0; c <= n; c++) ctx.fillRect(left + c * colW - 0.5, 0, 1, h);
    ctx.fillStyle = 'rgba(255,255,255,0.5)';
    ctx.fillRect(left - 2, 0, 2, h);
    ctx.fillRect(left + width, 0, 2, h);

    ctx.beginPath();
    ctx.rect(left, 0, width, judgeY);
    ctx.clip();
    // Bar lines
    const red = redLineAt(this.bm, t);
    if (red.beatLength > 0) {
      const bar = red.beatLength * Math.max(1, red.meter);
      ctx.fillStyle = 'rgba(255,255,255,0.35)';
      for (let k = Math.floor((t - 1000 - red.time) / bar), i = 0; i < 64; k++, i++) {
        const y = yAt(red.time + k * bar);
        if (y < 0) break;
        if (y <= judgeY) ctx.fillRect(left, y - 1, width, 2);
      }
    }
    for (let i = Math.max(0, this.first - 30); i < this.objs.length; i++) {
      const g = this.objs[i];
      const y0 = yAt(g.start);
      if (y0 < -noteH * 2 && yAt(g.end) < 0) {
        if (g.start > t) break;
        continue;
      }
      if (g.skipped) continue;
      const x = left + g.col * colW;
      const colour = this.colour(g.col);
      const missed = g.head === 0 || g.broken;
      if (g.hold) {
        if (g.tail !== null && g.tail > 0) continue;
        // A held note's head stays on the line and its body shrinks into it.
        const yHead = g.holding ? judgeY : y0;
        const yEnd = yAt(g.end);
        if (yEnd > h + noteH) continue;
        ctx.globalAlpha = missed || (g.tail === 0 && !g.holding) ? 0.35 : g.holding ? 0.95 : 0.7;
        ctx.fillStyle = colour;
        ctx.fillRect(x + colW * 0.14, yEnd, colW * 0.72, yHead - yEnd);
        ctx.globalAlpha = missed ? 0.4 : 1;
        ctx.fillRect(x + 2, yEnd - noteH * 0.5, colW - 4, noteH * 0.5);
        if (!g.holding || t < g.start) ctx.fillRect(x + 2, yHead - noteH, colW - 4, noteH);
        ctx.globalAlpha = 1;
      } else {
        if (g.head !== null && g.head > 0) continue;
        ctx.globalAlpha = g.head === 0 ? 0.4 : 1;
        ctx.fillStyle = colour;
        ctx.fillRect(x + 2, y0 - noteH, colW - 4, noteH);
        ctx.globalAlpha = 1;
      }
    }
    // Hidden covers the bottom of the stage, Flashlight the top.
    if (this.hidden) this.cover(ctx, left, width, judgeY * 0.5, judgeY * 0.72, judgeY);
    if (this.flashlight) this.cover(ctx, left, width, judgeY * 0.55, judgeY * 0.3, 0);
    ctx.restore();

    // Judgement line and the keys
    ctx.fillStyle = '#fff';
    ctx.fillRect(left, judgeY - 1, width, 3);
    for (let c = 0; c < n; c++) {
      const x = left + c * colW;
      ctx.fillStyle = this.keys[c] ? this.colour(c) : 'rgba(255,255,255,0.12)';
      ctx.globalAlpha = this.keys[c] ? 0.85 : 1;
      ctx.fillRect(x + 3, judgeY + 6, colW - 6, h - judgeY - 12);
      if (this.keys[c]) {
        // A light beam up the column while it's held.
        const g = ctx.createLinearGradient(0, judgeY, 0, judgeY - h * 0.35);
        g.addColorStop(0, 'rgba(255,255,255,0.25)');
        g.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = g;
        ctx.fillRect(x, judgeY - h * 0.35, colW, h * 0.35);
      }
      ctx.globalAlpha = 1;
    }

    const cx = left + width / 2;
    const k = h / 768;
    if (this.combo > 0) {
      const bump = 1 + 0.2 * Math.max(0, 1 - (performance.now() - this.comboChangedAt) / 120);
      drawGlyphs(ctx, 'combo', String(this.combo), cx, (h * 111) / 480, 0.9 * k * bump, 'center');
    }
    const p = this.popup;
    if (p) {
      const [text, colour] = RESULT_TEXT[p.value];
      drawJudgement(ctx, text, colour, cx, (h * 325) / 480, 40 * k, t - p.at);
    }
    const since = performance.now() - this.speedShownAt;
    if (since < 1500) {
      ctx.globalAlpha = Math.min(1, (1500 - since) / 300);
      drawJudgement(ctx, `Scroll speed: ${maniaSpeed.get()}`, '#fff', cx, h * 0.5, 26 * k, 100);
      ctx.globalAlpha = 1;
    }
  }

  /** Darkens the stage from `clear` (see-through) past `dark` (black) to `to`. */
  private cover(ctx: CanvasRenderingContext2D, left: number, width: number, clear: number, dark: number, to: number) {
    const g = ctx.createLinearGradient(0, clear, 0, dark);
    g.addColorStop(0, 'rgba(0,0,0,0)');
    g.addColorStop(1, 'rgba(0,0,0,1)');
    ctx.fillStyle = g;
    ctx.fillRect(left, Math.min(clear, to), width, Math.abs(to - clear));
  }

  laneAt(x: number, _y: number, w: number, h: number): number {
    const { colW, left } = this.layout(w, h);
    return Math.max(0, Math.min(this.columns - 1, Math.floor((x - left) / colW)));
  }
}

const RESULT_TEXT: Record<ManiaResult, [string, string]> = {
  320: ['MAX', '#ffffff'],
  300: ['300', '#ffdd44'],
  200: ['200', '#66dd44'],
  100: ['100', '#44aaff'],
  50: ['50', '#bbbbbb'],
  0: ['MISS', '#ff4444'],
};
