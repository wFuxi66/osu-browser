import { describe, expect, it } from 'vitest';
import { sliderFromShape, nextPlacementTime, snapSliderLength } from './placement';
import { getSliderPath } from '../osu/curves';
import { objectEndTime, snapTime } from '../osu/timing';
import { createEmptyBeatmap, defaultSample, newObjectId, type Beatmap, type Circle, type Spinner } from '../osu/types';

/** A standard beatmap with a 500 ms red line at 1000 and a 1/4 divisor. */
function map(): Beatmap {
  const bm = createEmptyBeatmap();
  bm.editor.beatDivisor = 4;
  bm.timingPoints = [
    { time: 1000, beatLength: 500, meter: 4, sampleSet: 0, sampleIndex: 0, volume: 60, uninherited: true, kiai: false, omitFirstBarLine: false },
  ];
  return bm;
}

/** A placement shape starting at (100, 100): the head, then `points`. */
const shape = (points: { x: number; y: number }[], slides = 1) => ({
  id: newObjectId(),
  time: 1000,
  vertices: [{ x: 100, y: 100 }, ...points],
  slides,
  newCombo: false,
  hitSound: 0,
  sample: defaultSample(),
});

const place = (p: ReturnType<typeof shape>, bm = map()) => sliderFromShape(bm, p, bm.editor.beatDivisor);

const circle = (time: number): Circle => ({ id: newObjectId(), kind: 'circle', x: 100, y: 100, time, newCombo: false, comboSkip: 0, hitSound: 0, sample: defaultSample() });

describe('nextPlacementTime (stable auto-advance)', () => {
  it('moves a circle to the next beat-divisor tick', () => {
    const bm = map();
    const o = circle(1000);
    expect(nextPlacementTime(bm, o, bm.editor.beatDivisor)).toBe(1125);
    // Not where the object is: placing again can never replace it.
    expect(nextPlacementTime(bm, o, bm.editor.beatDivisor)! - o.time).toBeGreaterThanOrEqual(1);
  });

  it('moves on every time at a BPM whose ticks fall between milliseconds', () => {
    const bm = map();
    bm.timingPoints[0].beatLength = 60000 / 180;
    let t = 1000;
    const placed: number[] = [];
    for (let i = 0; i < 6; i++) {
      placed.push(Math.round(snapTime(bm, t, 4)));
      t = nextPlacementTime(bm, circle(placed[i]), 4)!;
    }
    expect(placed).toEqual([1000, 1083, 1167, 1250, 1333, 1417]);
  });

  it('steps several ticks on touch', () => {
    const bm = map();
    expect(nextPlacementTime(bm, circle(1000), 4, 2)).toBe(1250);
  });

  it('moves a slider to its end, repeats included', () => {
    const bm = map();
    const one = place(shape([{ x: 240, y: 100 }]))!;
    // 140 osu!px of path = one beat = 500 ms at 1.4x slider multiplier.
    expect(nextPlacementTime(bm, one, 4)).toBeCloseTo(1500, 6);
    const twice = place(shape([{ x: 240, y: 100 }], 2))!;
    expect(nextPlacementTime(bm, twice, 4)).toBeCloseTo(2000, 6);
  });

  it('moves a spinner to its end', () => {
    const bm = map();
    const o: Spinner = { id: newObjectId(), kind: 'spinner', x: 256, y: 192, time: 1000, endTime: 2500, newCombo: true, comboSkip: 0, hitSound: 0, sample: defaultSample() };
    expect(nextPlacementTime(bm, o, 4)).toBe(2500);
  });

  it('leaves the playhead alone for a mania hold', () => {
    const bm = map();
    expect(nextPlacementTime(bm, { id: 1, kind: 'hold', x: 64, y: 192, time: 1000, endTime: 2000, newCombo: false, comboSkip: 0, hitSound: 0, sample: defaultSample() }, 4)).toBeNull();
  });
});

describe('sliderFromShape (what a placement builds)', () => {
  it('ends the slider on the last divisor tick the drawn path reaches', () => {
    const bm = map();
    // 99.6 px of path, a 1/4 tick is 35 px: two ticks fit.
    const s = place(shape([{ x: 195, y: 130 }]))!;
    expect(s.length).toBeCloseTo(70, 6);
    expect(objectEndTime(bm, s)).toBeCloseTo(1250, 6);
  });

  it('never makes a slider shorter than one tick', () => {
    expect(place(shape([{ x: 110, y: 100 }]))!.length).toBeCloseTo(35, 6);
  });

  it('keeps a tick the path only misses by whole-pixel rounding', () => {
    // sqrt(2 * 99^2) = 140.007; one pixel in, 139.3 of the 140 px beat.
    expect(place(shape([{ x: 199, y: 198 }]))!.length).toBeCloseTo(140, 6);
  });

  it('gives a slider one edge set per span plus the tail, so repeats carry sounds', () => {
    const s = place({ ...shape([{ x: 200, y: 100 }], 3), hitSound: 2 })!;
    expect(s.slides).toBe(3);
    expect(s.edgeSounds).toEqual([2, 2, 2, 2]);
    expect(s.edgeSets).toHaveLength(4);
  });

  it('refuses a path shorter than a pixel', () => {
    expect(place(shape([{ x: 100, y: 100 }]))).toBeNull();
    expect(place(shape([]))).toBeNull();
  });

  it('auto-picks the curve type of the drawn points', () => {
    expect(place(shape([{ x: 200, y: 100 }]))!.curveType).toBe('L');
    const arc = place(shape([{ x: 200, y: 100 }, { x: 200, y: 200 }]))!;
    expect(arc.curveType).toBe('P');
    expect(getSliderPath(arc).length).toBeGreaterThan(1);
  });

  it('recalculating is stable: a snapped slider keeps its length, an unsnapped one drops to a tick', () => {
    const bm = map();
    const s = place(shape([{ x: 195, y: 130 }]))!;
    snapSliderLength(bm, s, bm.editor.beatDivisor);
    expect(s.length).toBeCloseTo(70, 6);
    s.length = 99.6;
    snapSliderLength(bm, s, bm.editor.beatDivisor);
    expect(s.length).toBeCloseTo(70, 6);
  });
});
