import type { TimingPoint } from '../osu/types';

/**
 * Metronome beats in (from, to]: each red line counts its own beats from its offset, accenting the first beat of
 * every bar, up to the next red line. The first red line also counts backwards into the lead-in.
 */
export function metronomeBeats(timingPoints: TimingPoint[], from: number, to: number): { time: number; accent: boolean }[] {
  const reds = timingPoints.filter((t) => t.uninherited && t.beatLength > 0);
  const out: { time: number; accent: boolean }[] = [];
  reds.forEach((red, i) => {
    // A beat within a millisecond of the next red line is that line's own first beat.
    const end = Math.min(to, i + 1 < reds.length ? reds[i + 1].time - 1 : Infinity);
    const meter = red.meter || 4;
    const first = Math.ceil((from - red.time) / red.beatLength + 1e-6);
    for (let k = i === 0 ? first : Math.max(0, first); red.time + k * red.beatLength <= end; k++) {
      out.push({ time: red.time + k * red.beatLength, accent: ((k % meter) + meter) % meter === 0 });
    }
  });
  return out;
}
