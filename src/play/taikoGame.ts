// osu!taiko gameplay as stable plays it: don (centre) and kat (rim) notes judged GREAT / GOOD / MISS, big notes hit
// with both keys of their colour for double score, drumrolls and dendens (swells) for bonus score, the HP bar that
// fills from empty and must end at least half full, and ScoreV1. The windows, HP and score maths are ports of
// lazer's stable-compatible code (TaikoHitWindows, TaikoHealthProcessor, TaikoLegacyScoreSimulator; MIT).
import { hitsounds, objectSoundEvents } from '../audio/hitsounds';
import { difficultyRange } from '../osu/difficulty/objects';
import { controlPointAt, objectEndTime, redLineAt, svAt } from '../osu/timing';
import type { Beatmap, HitObject } from '../osu/types';
import { drawJudgement, LaneGame } from './laneGame';
import { scoreMultiplier, type ModId } from './mods';
import { accuracyOf } from './scores';
import { drawText } from './stdGame';

/** Keys 0–3: left kat (rim), left don (centre), right don, right kat. */
const isCentre = (lane: number) => lane === 1 || lane === 2;
/** How soon after the first hit of a big note the second key must follow. */
const STRONG_WINDOW = 30;

/** Stable's taiko hit windows (ms either side): GREAT, GOOD, and the early press that is a miss. */
export function taikoWindows(od: number) {
  const w = (a: number, b: number, c: number) => Math.floor(difficultyRange(od, a, b, c)) - 0.5;
  return { great: w(50, 35, 20), ok: w(120, 80, 50), miss: w(135, 95, 70) };
}

/** Stable's "difficulty multiplier" for taiko (circle size counts as 2), from the map without mods. */
export function taikoStars(bm: Beatmap): number {
  const objs = bm.hitObjects;
  if (!objs.length) return 0;
  const breaks = bm.events.breaks.reduce((s, b) => s + Math.round(b.end) - Math.round(b.start), 0);
  const drain = Math.trunc((Math.round(objs[objs.length - 1].time) - Math.round(objs[0].time) - breaks) / 1000);
  const ratio = drain !== 0 ? Math.min(16, Math.max(0, (objs.length / drain) * 8)) : 16;
  const d = bm.difficulty;
  return Math.round(((d.hpDrainRate + d.overallDifficulty + 2 + ratio) / 38) * 5);
}

/** A GREAT (300) or GOOD (150) with the combo before it: the combo bonus grows every 10 combo up to 100, kiai adds 20%. */
export function taikoHitScore(base: 300 | 150, combo: number, stars: number, modMultiplier: number, kiai: boolean): number {
  const multiplier = Math.floor(Math.trunc(base / 35) * 2 * (stars + 1) * modMultiplier);
  return Math.floor((base + Math.floor(Math.min(100, combo) / 10) * multiplier) * (kiai ? 1.2 : 1));
}

/** Hits a denden needs. */
export function swellRequired(duration: number, od: number): number {
  return Math.max(1, Math.floor((duration / 1000) * difficultyRange(od, 3, 5, 7.5) * 1.65));
}

/** The spacing of a drumroll's hits, kept between 60 and 120 ms like stable. */
export function rollTickDelay(beatLength: number, tickRate: number, formatVersion: number): number {
  let d = formatVersion >= 8 && (tickRate === 3 || tickRate === 6 || tickRate === 1.5) ? beatLength / 6 : beatLength / 8;
  if (!(d > 0)) return 100;
  while (d < 60) d *= 2;
  while (d > 120) d /= 2;
  return d;
}

interface TaikoObject {
  o: HitObject;
  kind: 'hit' | 'roll' | 'swell';
  start: number;
  end: number;
  kat: boolean;
  strong: boolean;
  skipped: boolean;
  judged: boolean;
  result: 300 | 100 | 0;
  judgedAt: number;
  /** The key that hit it, for the big note's second key. */
  hitLane: number;
  /** What the hit scored, which a big note's second key scores again. */
  gain: number;
  strongDone: boolean;
  // drumrolls
  delay: number;
  hittableEnd: number;
  rolled: Set<number>;
  // dendens
  required: number;
  hits: number;
  lastCentre: boolean | null;
}

export class TaikoGame extends LaneGame {
  readonly windows: { great: number; ok: number; meh: number };
  readonly missWindow: number;
  readonly objs: TaikoObject[];
  /** Touch shows the tap zones (set by the player on a touch). */
  touchUi = false;
  private readonly stars: number;
  private readonly modMultiplier: number;
  private readonly hpHit: number;
  private readonly hpMiss: number;
  private readonly speedMod: number;
  private scoreV1 = 0;
  private first = 0;
  private lastStrong: TaikoObject | null = null;
  private popup: { text: string; colour: string; at: number; big: boolean } | null = null;
  private keyAt = [-Infinity, -Infinity, -Infinity, -Infinity];
  private autoUp = [0, 0, 0, 0];
  private autoSide = 0;

  constructor(source: Beatmap, mods: ModId[], opts: { startTime: number; test: boolean }) {
    super(source, mods, opts, 4);
    const d = this.bm.difficulty;
    const w = taikoWindows(d.overallDifficulty);
    this.windows = { great: w.great, ok: w.ok, meh: w.ok };
    this.missWindow = w.miss;
    this.stars = taikoStars(source);
    this.modMultiplier = scoreMultiplier(mods);
    this.speedMod = mods.includes('HR') ? 1.4 : mods.includes('EZ') ? 0.8 : 1;

    const objects = this.bm.hitObjects;
    this.objs = objects.map((o, i) => {
      const start = o.time;
      const end = objectEndTime(this.bm, o);
      const kind = o.kind === 'slider' ? 'roll' : o.kind === 'spinner' ? 'swell' : 'hit';
      const g: TaikoObject = {
        o,
        kind,
        start,
        end,
        kat: (o.hitSound & (2 | 8)) !== 0,
        strong: (o.hitSound & 4) !== 0,
        skipped: opts.test && start < opts.startTime,
        judged: false,
        result: 0,
        judgedAt: 0,
        hitLane: -1,
        gain: 0,
        strongDone: false,
        delay: 0,
        hittableEnd: end,
        rolled: new Set(),
        required: kind === 'swell' ? swellRequired(end - start, d.overallDifficulty) : 0,
        hits: 0,
        lastCentre: null,
      };
      if (g.skipped) g.judged = true;
      if (kind === 'roll') {
        g.delay = rollTickDelay(redLineAt(this.bm, start).beatLength, d.sliderTickRate, this.bm.formatVersion);
        // The roll stays hittable a tick past its end unless the next object is too close (stable's SliderTaiko).
        const next = objects[i + 1]?.time;
        if (next === undefined || next - (end + Math.trunc(g.delay)) > Math.trunc(g.delay)) g.hittableEnd = end + Math.trunc(g.delay);
      }
      return g;
    });
    const played = this.objs.filter((g) => !g.skipped);
    this.span(played);
    const hits = played.filter((g) => g.kind === 'hit').length;
    this.mapMaxCombo = hits;
    // The bar fills from empty; a perfect play fills it (TaikoHealthProcessor).
    this.health = hits ? 0 : 1;
    this.hpHit = 1 / (3 * Math.max(1, hits) * difficultyRange(d.hpDrainRate, 0.5, 0.75, 0.98));
    this.hpMiss = difficultyRange(d.hpDrainRate, 0.0018, 0.0075, 0.012);
  }

  get score(): number {
    return this.scoreV1;
  }

  get accuracy(): number {
    return accuracyOf(this.counts, 1);
  }

  get finished(): boolean {
    return this.objs.every((g) => g.judged);
  }

  // ------------------------------------------------------------------ input

  press(lane: number, t: number) {
    if (!this.pressKey(lane, t)) return;
    this.keyAt[lane] = performance.now();
    this.hit(lane, t);
  }

  release(lane: number) {
    this.keys[lane] = false;
  }

  private hit(lane: number, t: number) {
    const centre = isCentre(lane);
    // A big note's other key of the same colour, right after the first.
    const s = this.lastStrong;
    if (s && !s.strongDone && s.hitLane !== lane && isCentre(s.hitLane) === centre && Math.abs(t - s.judgedAt) <= STRONG_WINDOW) {
      s.strongDone = true;
      this.scoreV1 += s.gain;
      if (s.result === 300) this.counts.nGeki++;
      else this.counts.nKatu++;
      if (this.popup) this.popup.big = true;
      return;
    }
    for (let i = this.first; i < this.objs.length; i++) {
      const g = this.objs[i];
      if (g.judged) continue;
      if (g.kind === 'hit') {
        const err = t - g.start;
        if (err < -this.missWindow) break;
        if (err > this.windows.ok) continue;
        const w = this.windows;
        const value = g.kat === centre || Math.abs(err) > w.ok ? 0 : Math.abs(err) <= w.great ? 300 : 100;
        if (value) {
          this.errors.push({ error: err, value, at: performance.now() });
          this.sound(g);
        } else this.drum(centre, t);
        this.judge(g, value, t, lane);
        return;
      }
      if (t < g.start) break;
      if (g.kind === 'roll') {
        if (t < g.hittableEnd) return this.roll(g, t, centre);
        continue;
      }
      if (t <= g.end) return this.swell(g, t, centre);
    }
    this.drum(centre, t);
  }

  /** A drumroll hit: one per tick slot, 300 (600 for a big roll), with kiai's bonus only. */
  private roll(g: TaikoObject, t: number, centre: boolean) {
    this.drum(centre, t);
    const slot = Math.floor((t - g.start) / g.delay);
    if (g.rolled.has(slot)) return;
    g.rolled.add(slot);
    this.scoreV1 += Math.floor((g.strong ? 600 : 300) * (this.kiai(g.start) ? 1.2 : 1));
  }

  /** A denden hit: don and kat must alternate; 300 each, and the last one is worth a combo-multiplied 600. */
  private swell(g: TaikoObject, t: number, centre: boolean) {
    this.drum(centre, t);
    if (g.lastCentre === centre) return;
    g.lastCentre = centre;
    g.hits++;
    this.scoreV1 += 300;
    if (g.hits < g.required) return;
    this.scoreV1 += 2 * taikoHitScore(300, this.combo, this.stars, this.modMultiplier, this.kiai(g.end));
    g.judged = true;
    g.result = 300;
    g.judgedAt = t;
    this.popup = { text: '良', colour: '#ffcc22', at: t, big: true };
  }

  private sound(g: TaikoObject) {
    if (this.playSounds) objectSoundEvents(this.bm, g.o)[0]?.play(0);
  }

  /** The drum's own sound for a hit that isn't on a note. */
  private drum(centre: boolean, t: number) {
    if (this.playSounds) hitsounds.playHit(this.bm, t, centre ? 0 : 8, 0, 0, 0, 0);
  }

  private kiai(time: number): boolean {
    return controlPointAt(this.bm, time).kiai;
  }

  // ------------------------------------------------------------------ simulation

  update(t: number) {
    if (this.failed) return;
    while (this.first < this.objs.length && this.objs[this.first].judged) this.first++;
    for (let i = this.first; i < this.objs.length; i++) {
      const g = this.objs[i];
      if (g.start > t) break;
      if (g.judged) continue;
      if (g.kind === 'hit') {
        if (this.auto) {
          const side = (this.autoSide ^= 1);
          const lane = g.kat ? (side ? 3 : 0) : side ? 2 : 1;
          this.autoPress(lane, t);
          this.judge(g, 300, g.start, lane);
          if (g.strong) {
            this.autoPress(3 - lane, t);
            this.hit(3 - lane, g.start);
          }
        } else if (t - g.start > this.windows.ok) this.judge(g, 0, g.start + this.windows.ok, -1);
      } else if (g.kind === 'roll') {
        if (this.auto) {
          const last = Math.floor((Math.min(t, g.hittableEnd - 1) - g.start) / g.delay);
          for (let k = 0; k <= last; k++) {
            if (g.rolled.has(k)) continue;
            const lane = (this.autoSide ^= 1) ? 2 : 1;
            this.autoPress(lane, t);
            this.roll(g, g.start + (k + 0.5) * g.delay, true);
          }
        }
        if (t >= g.hittableEnd) {
          g.judged = true;
          g.judgedAt = t;
        }
      } else {
        if (this.auto) {
          // Evenly over the first 80% of the denden.
          const due = Math.min(g.required, Math.ceil(((t - g.start) / Math.max(1, (g.end - g.start) * 0.8)) * g.required));
          while (!g.judged && g.hits < due) {
            const centre = g.hits % 2 === 0;
            this.autoPress(centre ? ((this.autoSide ^= 1) ? 2 : 1) : (this.autoSide ^= 1) ? 3 : 0, t);
            this.swell(g, t, centre);
          }
        }
        if (!g.judged && t > g.end) {
          g.judged = true;
          g.judgedAt = t;
        }
      }
    }
    for (let k = 0; k < 4; k++) if (this.auto && this.keys[k] && t >= this.autoUp[k]) this.keys[k] = false;
    this.logHp(t);
    // Taiko fails at the end, when the bar isn't at least half full.
    if (this.canFail && t >= this.lastTime && this.finished && this.health < 0.5) this.fail();
  }

  private autoPress(lane: number, t: number) {
    if (!this.keys[lane]) this.keyCounts[lane]++;
    this.keys[lane] = true;
    this.keyAt[lane] = performance.now();
    this.autoUp[lane] = t + 60;
  }

  private judge(g: TaikoObject, value: 300 | 100 | 0, t: number, lane: number) {
    g.judged = true;
    g.result = value;
    g.judgedAt = t;
    g.hitLane = lane;
    const c = this.counts;
    if (value === 0) {
      c.nMiss++;
      this.breakCombo();
      this.setHealth(this.health - this.hpMiss);
      this.popup = { text: '不可', colour: '#8899ff', at: t, big: false };
      return;
    }
    if (value === 300) c.n300++;
    else c.n100++;
    g.gain = taikoHitScore(value === 300 ? 300 : 150, this.combo, this.stars, this.modMultiplier, this.kiai(g.start));
    this.scoreV1 += g.gain;
    this.addCombo();
    this.setHealth(this.health + this.hpHit * (value === 300 ? 3 : 1.1));
    if (value !== 300) this.imperfect();
    if (g.strong) this.lastStrong = g;
    this.popup = value === 300 ? { text: '良', colour: '#ffcc22', at: t, big: false } : { text: '可', colour: '#ffffff', at: t, big: false };
  }

  // ------------------------------------------------------------------ drawing

  private layout(w: number, h: number) {
    const laneH = h * 0.19;
    const top = h * 0.2;
    const drumW = Math.min(w * 0.2, laneH * 1.7);
    return { laneH, top, cy: top + laneH / 2, drumW, hitX: drumW + laneH * 0.62, r: laneH * 0.3, u: h / 480 };
  }

  /** Screen pixels per ms for an object at `time`: the slider velocity there, like stable. */
  private speed(time: number, u: number): number {
    const d = this.bm.difficulty;
    return ((d.sliderMultiplier * 100 * svAt(this.bm, time)) / Math.max(1, redLineAt(this.bm, time).beatLength)) * u * this.speedMod;
  }

  draw(ctx: CanvasRenderingContext2D, w: number, h: number, t: number) {
    const L = this.layout(w, h);
    const { top, laneH, cy, drumW, hitX, r, u } = L;
    ctx.save();
    ctx.fillStyle = 'rgba(0,0,0,0.75)';
    ctx.fillRect(0, top, w, laneH);
    ctx.fillStyle = 'rgba(255,255,255,0.18)';
    ctx.fillRect(0, top - 2, w, 2);
    ctx.fillRect(0, top + laneH, w, 2);

    ctx.beginPath();
    ctx.rect(drumW, top, w - drumW, laneH);
    ctx.clip();
    // Bar lines
    const red = redLineAt(this.bm, t);
    if (red.beatLength > 0) {
      const bar = red.beatLength * Math.max(1, red.meter);
      ctx.fillStyle = 'rgba(255,255,255,0.3)';
      for (let k = Math.floor((t - 1000 - red.time) / bar); k < 10000; k++) {
        const time = red.time + k * bar;
        const x = hitX + (time - t) * this.speed(time, u);
        if (x > w) break;
        if (x >= drumW) ctx.fillRect(x - 1, top, 2, laneH);
      }
    }
    // The hit target, flashing with the last hit
    ctx.strokeStyle = 'rgba(255,255,255,0.5)';
    ctx.lineWidth = 3 * u;
    ctx.beginPath();
    ctx.arc(hitX, cy, r * 1.05, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(hitX, cy, r * 1.5, 0, Math.PI * 2);
    ctx.stroke();

    for (let i = this.objs.length - 1; i >= Math.max(0, this.first - 20); i--) this.drawObject(ctx, this.objs[i], t, L, w);
    ctx.globalAlpha = 1;
    if (this.flashlight) {
      const g = ctx.createLinearGradient(hitX + laneH * 1.2, 0, hitX + laneH * 2.4, 0);
      g.addColorStop(0, 'rgba(0,0,0,0)');
      g.addColorStop(1, 'rgba(0,0,0,1)');
      ctx.fillStyle = g;
      ctx.fillRect(drumW, top, w - drumW, laneH);
    }
    ctx.restore();

    this.drawDrum(ctx, L);
    const p = this.popup;
    if (p) drawJudgement(ctx, p.text, p.colour, hitX, top - laneH * 0.32 - Math.min(1, (t - p.at) / 400) * 10 * u, laneH * (p.big ? 0.42 : 0.32), t - p.at);
    if (this.touchUi) this.drawTouch(ctx, w, h);
  }

  private drawObject(ctx: CanvasRenderingContext2D, g: TaikoObject, t: number, L: ReturnType<TaikoGame['layout']>, w: number) {
    if (g.skipped) return;
    const { cy, hitX, r, u, laneH } = L;
    const v = this.speed(g.start, u);
    let x0 = hitX + (g.start - t) * v;
    const x1 = hitX + (g.end - t) * v;
    if (x0 > w + r * 2 || x1 < -r * 2) return;
    const rad = r * (g.strong ? 1.45 : 1);
    // Hidden: notes fade out on their way to the target.
    const alpha = this.hidden ? Math.max(0, Math.min(1, (x0 - hitX - laneH * 1.2) / (laneH * 1.5))) : 1;
    ctx.globalAlpha = alpha;
    if (g.kind === 'hit') {
      let y = cy;
      if (g.judged && g.result) {
        // Hit notes jump up and fade.
        const age = t - g.judgedAt;
        if (age > 250) return;
        x0 = hitX;
        y = cy - (age / 250) * laneH * 0.9;
        ctx.globalAlpha = 1 - age / 250;
      }
      this.note(ctx, x0, y, rad, g.kat ? '#448aca' : '#eb452c', u);
    } else if (g.kind === 'roll') {
      ctx.fillStyle = '#fcb806';
      ctx.beginPath();
      ctx.arc(x1, cy, rad * 0.9, -Math.PI / 2, Math.PI / 2);
      ctx.lineTo(x0, cy + rad * 0.9);
      ctx.arc(x0, cy, rad * 0.9, Math.PI / 2, -Math.PI / 2);
      ctx.closePath();
      ctx.fill();
      this.note(ctx, x0, cy, rad, '#fcb806', u);
    } else {
      // The denden waits on the target until it's done.
      const age = g.judged ? t - g.judgedAt : 0;
      if (age > 300) return;
      const x = Math.max(hitX, x0);
      ctx.globalAlpha = alpha * (1 - age / 300);
      this.note(ctx, x, cy, rad * 1.1, '#ffffff', u);
      if (t >= g.start) {
        ctx.globalAlpha = 1 - age / 300;
        drawText(ctx, String(Math.max(0, g.required - g.hits)), x, cy, rad, '#333');
      }
    }
    ctx.globalAlpha = 1;
  }

  private note(ctx: CanvasRenderingContext2D, x: number, y: number, rad: number, colour: string, u: number) {
    ctx.fillStyle = colour;
    ctx.beginPath();
    ctx.arc(x, y, rad, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = Math.max(2, 3.5 * u);
    ctx.stroke();
  }

  /** The drum on the left: each half of the face (don) and rim (kat) lights up when hit; the combo sits on it. */
  private drawDrum(ctx: CanvasRenderingContext2D, L: ReturnType<TaikoGame['layout']>) {
    const { top, laneH, cy, drumW } = L;
    const now = performance.now();
    ctx.save();
    ctx.fillStyle = 'rgba(20,20,30,0.9)';
    ctx.fillRect(0, top, drumW, laneH);
    const cx = drumW / 2;
    const R = laneH * 0.42;
    const lit = (lane: number) => Math.max(this.keys[lane] ? 0.9 : 0, 0.9 - (now - this.keyAt[lane]) / 150);
    for (const [lane, from, to, outer] of [[0, Math.PI / 2, Math.PI * 1.5, true], [3, -Math.PI / 2, Math.PI / 2, true], [1, Math.PI / 2, Math.PI * 1.5, false], [2, -Math.PI / 2, Math.PI / 2, false]] as const) {
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.arc(cx, cy, outer ? R : R * 0.68, from, to);
      ctx.closePath();
      ctx.fillStyle = outer ? '#2a2f3a' : '#e8dcc0';
      ctx.fill();
      const a = lit(lane);
      if (a > 0) {
        ctx.globalAlpha = a;
        ctx.fillStyle = outer ? '#55aaff' : '#ff5533';
        ctx.fill();
        ctx.globalAlpha = 1;
      }
    }
    ctx.restore();
    if (this.combo > 0) drawText(ctx, String(this.combo), cx, cy, laneH * 0.3, '#fff');
  }

  /** The tap zones on a touch screen: a drum at the bottom, face for don and rim for kat. */
  private drawTouch(ctx: CanvasRenderingContext2D, w: number, h: number) {
    const { cx, cy, R } = this.touchDrum(w, h);
    ctx.save();
    ctx.globalAlpha = 0.25;
    ctx.fillStyle = '#448aca';
    ctx.beginPath();
    ctx.arc(cx, cy, R, Math.PI, 0);
    ctx.fill();
    ctx.fillStyle = '#eb452c';
    ctx.beginPath();
    ctx.arc(cx, cy, R * 0.6, Math.PI, 0);
    ctx.fill();
    ctx.globalAlpha = 0.5;
    ctx.fillStyle = '#fff';
    ctx.fillRect(cx - 1, cy - R, 2, R);
    ctx.restore();
  }

  private touchDrum(w: number, h: number) {
    return { cx: w / 2, cy: h, R: Math.min(w * 0.48, h * 0.55) };
  }

  laneAt(x: number, y: number, w: number, h: number): number {
    const { cx, cy, R } = this.touchDrum(w, h);
    const inner = Math.hypot(x - cx, y - cy) <= R * 0.6;
    return x < cx ? (inner ? 1 : 0) : inner ? 2 : 3;
  }
}
