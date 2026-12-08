// Moving what sits on the ticks along with a timing change (F3 "Move already placed notes", F6 "Scale objects").
import type { Beatmap, TimingPoint } from '../osu/types';

type Red = Pick<TimingPoint, 'time' | 'beatLength'>;

/**
 * Where a time lands when red lines change (`from` → `to`): it keeps its beat position in the section of the old
 * red line it was in. Times before the first red line belong to the first section; unchanged sections keep exact times.
 */
export function retimer(changes: { from: Red; to: Red }[]): (t: number) => number {
  const pairs = changes.map(({ from, to }) => ({ from: { time: from.time, beatLength: from.beatLength }, to: { time: to.time, beatLength: to.beatLength } }));
  pairs.sort((a, b) => a.from.time - b.from.time);
  return (t) => {
    if (!pairs.length) return t;
    let pr = pairs[0];
    for (const x of pairs) if (x.from.time <= t + 0.5) pr = x;
    const { from, to } = pr;
    if (from.time === to.time && from.beatLength === to.beatLength) return t;
    return Math.round(to.time + ((t - from.time) * to.beatLength) / from.beatLength);
  };
}

/** Objects (with spinner and hold ends), the given green lines and breaks follow the new timing. */
export function retimeObjects(b: Beatmap, map: (t: number) => number, greens: TimingPoint[]) {
  for (const o of b.hitObjects) {
    if (o.kind === 'spinner' || o.kind === 'hold') o.endTime = map(o.endTime);
    o.time = map(o.time);
  }
  for (const tp of greens) tp.time = map(tp.time);
  b.events.breaks = b.events.breaks.map((br) => ({ start: map(br.start), end: map(br.end) }));
}

/** Bookmarks and the audio preview point follow the new timing. */
export function retimeMarkers(b: Beatmap, map: (t: number) => number) {
  b.editor.bookmarks = b.editor.bookmarks.map(map);
  if (b.general.previewTime >= 0) b.general.previewTime = map(b.general.previewTime);
}
