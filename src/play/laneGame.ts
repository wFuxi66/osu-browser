// What osu!taiko and osu!mania gameplay share: the play's state the HUD, the ranking screen and the player read
// (combo, counts, health, hit errors, key presses), breaks, Sudden Death / Perfect and failing.
import { hitsounds } from '../audio/hitsounds';
import { objectEndTime } from '../osu/timing';
import type { Beatmap, BreakPeriod } from '../osu/types';
import { isAuto, moddedBeatmap, rateOf, type ModId } from './mods';
import type { Counts } from './scores';
import type { ErrorMark } from './stdGame';

export abstract class LaneGame {
  readonly bm: Beatmap;
  readonly rate: number;
  readonly auto: boolean;
  /** Cinema only hides the playfield in osu!standard; elsewhere it plays like Autoplay. */
  readonly cinema = false;
  readonly hidden: boolean;
  readonly flashlight: boolean;
  readonly breaks: BreakPeriod[];
  /** Played by touch: taiko shows its tap zones, mania widens its columns for fingers (set by the player). */
  touchUi = false;
  /** First object's start and last object's end (of the part being played). */
  firstTime = 0;
  lastTime = 0;
  mapMaxCombo = 0;
  protected readonly test: boolean;
  protected readonly canFail: boolean;
  private readonly suddenDeath: boolean;
  private readonly perfect: boolean;

  combo = 0;
  maxCombo = 0;
  counts: Counts = { n300: 0, n100: 0, n50: 0, nMiss: 0, nGeki: 0, nKatu: 0 };
  health = 1;
  failed = false;
  errors: ErrorMark[] = [];
  hpLog: number[] = [];
  keys: boolean[];
  keyCounts: number[];
  comboChangedAt = -Infinity;
  /** Whether the player's hits make the sounds (autoplay's are scheduled ahead instead, for exact timing). */
  playSounds: boolean;
  private lastHpLog = -Infinity;

  constructor(source: Beatmap, readonly mods: ModId[], opts: { startTime: number; test: boolean }, lanes: number) {
    this.bm = moddedBeatmap(source, mods);
    this.rate = rateOf(mods);
    this.auto = isAuto(mods);
    this.hidden = mods.includes('HD');
    this.flashlight = mods.includes('FL');
    this.suddenDeath = mods.includes('SD');
    this.perfect = mods.includes('PF');
    this.test = opts.test;
    this.canFail = !opts.test && !this.auto && !mods.includes('NF');
    this.playSounds = !this.auto;
    this.breaks = this.bm.events.breaks;
    this.keys = Array<boolean>(lanes).fill(false);
    this.keyCounts = Array<number>(lanes).fill(0);
  }

  /** Sets firstTime and lastTime from the objects that are played. */
  protected span(played: { o: Beatmap['hitObjects'][number] }[]) {
    this.firstTime = played[0]?.o.time ?? 0;
    this.lastTime = played.reduce((m, g) => Math.max(m, objectEndTime(this.bm, g.o)), this.firstTime);
  }

  abstract get score(): number;
  abstract get accuracy(): number;
  abstract get finished(): boolean;
  abstract update(t: number): void;
  abstract press(lane: number, t: number): void;
  abstract release(lane: number, t: number): void;
  abstract draw(ctx: CanvasRenderingContext2D, w: number, h: number, t: number): void;
  /** The lane a touch at (x, y) presses, or -1. */
  abstract laneAt(x: number, y: number, w: number, h: number): number;

  inBreak(t: number): boolean {
    return this.breaks.some((b) => t >= b.start && t <= b.end);
  }

  protected pressKey(lane: number, t: number): boolean {
    if (this.keys[lane]) return false;
    this.keys[lane] = true;
    if (t >= this.firstTime - 2000 && !this.failed) this.keyCounts[lane]++;
    return !this.auto && !this.failed;
  }

  protected addCombo() {
    this.combo++;
    this.maxCombo = Math.max(this.maxCombo, this.combo);
    this.comboChangedAt = performance.now();
  }

  protected breakCombo() {
    if (this.combo >= 20) hitsounds.playGame('combobreak');
    if (this.combo > 0) this.comboChangedAt = performance.now();
    this.combo = 0;
    if (this.suddenDeath || this.perfect) this.fail();
  }

  /** Perfect fails on anything less than the best judgement. */
  protected imperfect() {
    if (this.perfect) this.fail();
  }

  protected setHealth(v: number) {
    this.health = Math.max(0, Math.min(1, v));
  }

  protected logHp(t: number) {
    if (t - this.lastHpLog >= 250 && t >= this.firstTime && t <= this.lastTime) {
      this.lastHpLog = t;
      this.hpLog.push(this.health);
    }
  }

  /** Sudden Death and Perfect fail even with No Fail; test mode and autoplay never do. */
  protected fail() {
    if (this.failed || this.auto || this.test) return;
    if (!this.canFail && !(this.suddenDeath || this.perfect)) return;
    this.failed = true;
    hitsounds.stopLoops();
  }
}

/** A judgement's name drawn in the middle of `x, y`, growing in then fading, like stable's. */
export function drawJudgement(ctx: CanvasRenderingContext2D, text: string, colour: string, x: number, y: number, size: number, age: number) {
  const life = 500;
  if (age < 0 || age > life) return;
  ctx.save();
  ctx.globalAlpha = Math.min(1, (life - age) / 150);
  const s = age < 80 ? 0.8 + (0.2 * age) / 80 : 1;
  ctx.font = `700 ${Math.round(size * s)}px Ubuntu, system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineWidth = size * 0.12;
  ctx.strokeStyle = 'rgba(0,0,0,0.6)';
  ctx.strokeText(text, x, y);
  ctx.fillStyle = colour;
  ctx.fillText(text, x, y);
  ctx.restore();
}
