import { describe, expect, it } from 'vitest';
import { retimer } from './retime';

describe('retimer', () => {
  const a = { time: 1000, beatLength: 500 };
  const b = { time: 5000, beatLength: 400 };

  it('keeps times on their beat in the changed section only', () => {
    const map = retimer([{ from: a, to: { time: 1010, beatLength: 250 } }, { from: b, to: b }]);
    expect(map(1000)).toBe(1010);
    expect(map(2000)).toBe(1510); // beat 2 of the section
    expect(map(500)).toBe(760); // before the first red line: first section
    expect(map(5000)).toBe(5000);
    expect(map(5200.5)).toBe(5200.5); // unchanged sections keep exact times
  });

  it('moves a later section without touching the earlier one', () => {
    const map = retimer([{ from: a, to: a }, { from: b, to: { time: 5020, beatLength: 400 } }]);
    expect(map(4999)).toBe(4999);
    expect(map(4999.6)).toBe(5020); // within half a millisecond counts as on the line
    expect(map(5800)).toBe(5820);
  });

  it('is the identity with no red lines', () => {
    expect(retimer([])(123.4)).toBe(123.4);
  });
});
