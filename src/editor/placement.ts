// Placement and slider-length helpers (pure, so the editor and the tests share them).
import { autoCurveType, getSliderPath } from '../osu/curves';
import { objectEndTime, pixelsPerBeat, stepTick } from '../osu/timing';
import type { Beatmap, HitObject, HitSample, Slider, Vec2 } from '../osu/types';

export interface SliderShape {
  id: number;
  /** Head time, snapped like stable. */
  time: number;
  /** Head first, then the control points; consecutive duplicates make a red anchor. */
  vertices: Vec2[];
  /** 1 + the repeats added while placing. */
  slides: number;
  newCombo: boolean;
  hitSound: number;
  sample: HitSample;
}

/**
 * The slider a placement makes, like stable: its body stops at the last beat-divisor tick the drawn path reaches.
 * Returns null when the path is shorter than a pixel (nothing to play).
 */
export function sliderFromShape(bm: Beatmap, p: SliderShape, divisor: number): Slider | null {
  const verts = p.vertices;
  if (verts.length < 2) return null;
  const slides = Math.max(1, Math.round(p.slides));
  const edgeSets = Array.from({ length: slides + 1 }, () => ({ normal: 0 as const, addition: 0 as const }));
  const s: Slider = {
    id: p.id,
    kind: 'slider',
    x: verts[0].x,
    y: verts[0].y,
    time: p.time,
    newCombo: p.newCombo,
    comboSkip: 0,
    hitSound: p.hitSound,
    sample: p.sample,
    curveType: autoCurveType(verts),
    points: verts.slice(1),
    slides,
    length: 0,
    edgeSounds: Array.from({ length: slides + 1 }, () => p.hitSound),
    edgeSets,
  };
  if (getSliderPath(s).rawLength < 1) return null;
  snapSliderLength(bm, s, divisor);
  return s;
}

/**
 * Where the playhead moves on after placing `o`, like stable: a circle to the next beat-divisor tick (`ticks` of
 * them), a slider or a spinner to its own end. Null when the object doesn't move the playhead (a mania hold).
 */
export function nextPlacementTime(bm: Beatmap, o: HitObject, divisor: number, ticks = 1): number | null {
  if (o.kind === 'hold') return null;
  if (o.kind === 'circle') {
    let t = o.time;
    for (let i = 0; i < Math.max(1, Math.round(ticks)); i++) t = stepTick(bm, t, divisor, 1);
    return t;
  }
  return objectEndTime(bm, o);
}

/** How many whole divisor ticks of `tick` osu!px fit a path; points are whole osu!px, so one a hair short still fits. */
export function ticksThatFit(length: number, tick: number): number {
  return Math.max(1, Math.floor((length + Math.min(1, tick / 2)) / tick));
}

/**
 * Clamp a slider's length to a whole number of divisor ticks that fits its path. Like stable, everything that makes or
 * reshapes a slider goes through this, so its end is always on a tick; a length of 0 means the whole path.
 */
export function snapSliderLength(bm: Beatmap, s: Slider, divisor: number) {
  const raw = getSliderPath({ ...s, length: 0 }).rawLength;
  const tick = pixelsPerBeat(bm, s.time) / divisor;
  if (tick <= 0) return;
  s.length = Number((ticksThatFit(Math.min(s.length || raw, raw), tick) * tick).toFixed(6));
}
