import { describe, expect, it } from 'vitest';
import type { TimingPoint } from '../osu/types';
import { metronomeBeats } from './metronome';

const red = (time: number, beatLength: number, meter = 4): TimingPoint => ({ time, beatLength, meter, sampleSet: 0, sampleIndex: 0, volume: 100, uninherited: true, kiai: false, omitFirstBarLine: false });

describe('metronomeBeats', () => {
  it('switches to the next red line inside one window and restarts the bar there', () => {
    const tps = [red(0, 500), red(1250, 400, 3)];
    expect(metronomeBeats(tps, 0, 2100)).toEqual([
      { time: 500, accent: false },
      { time: 1000, accent: false },
      { time: 1250, accent: true },
      { time: 1650, accent: false },
      { time: 2050, accent: false },
    ]);
  });

  it('accents every bar and counts the first red line back into the lead-in', () => {
    expect(metronomeBeats([red(1000, 250)], -100, 1000).map((b) => [b.time, b.accent])).toEqual([[0, true], [250, false], [500, false], [750, false], [1000, true]]);
  });

  it('skips a beat landing just before the next red line', () => {
    expect(metronomeBeats([red(0, 500), red(1000.5, 500)], 600, 1100).map((b) => b.time)).toEqual([1000.5]);
  });
});
