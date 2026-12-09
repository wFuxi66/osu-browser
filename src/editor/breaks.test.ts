import { describe, expect, it } from 'vitest';
import { parseOsu } from '../osu/parser';
import { breakRoom, fitBreaks } from './breaks';

// AR9: objects appear 600ms before they are hit.
function map(objects: string[], breaks: [number, number][]) {
  return parseOsu(`osu file format v14

[Difficulty]
ApproachRate:9
SliderMultiplier:1.4

[Events]
${breaks.map(([a, b]) => `2,${a},${b}`).join('\n')}

[TimingPoints]
0,500,4,2,0,60,1,0

[HitObjects]
${objects.join('\n')}
`);
}

describe('breaks', () => {
  it('gives the room between the previous object and the next approach', () => {
    const bm = map(['256,192,1000,1,0', '256,192,10000,1,0'], []);
    expect(breakRoom(bm, 5000)).toEqual({ from: 1000, to: 9400 });
  });

  it('keeps breaks no object touches, even ones stable would not make', () => {
    const bm = map(['256,192,1000,1,0', '256,192,10000,1,0'], [[1200, 9800]]);
    expect(fitBreaks(bm)).toEqual([{ start: 1200, end: 9800 }]);
  });

  it('cuts an object placed inside a break down to the longest free piece', () => {
    const bm = map(['256,192,1000,1,0', '256,192,3000,1,0', '256,192,10000,1,0'], [[1200, 9400]]);
    // The break starts 200ms after the object, like an automatic one.
    expect(fitBreaks(bm)).toEqual([{ start: 3200, end: 9400 }]);
  });

  it('removes a break left shorter than 650ms', () => {
    const bm = map(['256,192,1000,1,0', '256,192,1500,1,0', '256,192,2400,1,0'], [[1100, 2000]]);
    expect(fitBreaks(bm)).toEqual([]);
  });
});
