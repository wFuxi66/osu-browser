import { preemptTime } from '../osu/processing';
import { objectEndTime } from '../osu/timing';
import type { Beatmap, BreakPeriod } from '../osu/types';

const MIN_GAP = 5000;
const GAP_BEFORE = 200;
/** Shortest break stable (and lazer's BreakPeriod.MIN_BREAK_DURATION) keeps. */
export const MIN_BREAK = 650;

/** How long before an object a break must end: the object's approach, at least 450ms. */
const gapAfter = (bm: Beatmap) => Math.max(450, preemptTime(bm.difficulty.approachRate));

/** Break periods for every gap of 5s or more between objects. */
export function autoBreaks(bm: Beatmap): BreakPeriod[] {
  const out: BreakPeriod[] = [];
  const objs = bm.hitObjects;
  const after = gapAfter(bm);
  let prevEnd = -Infinity;
  for (const o of objs) {
    if (Number.isFinite(prevEnd) && o.time - prevEnd >= MIN_GAP) {
      const start = Math.round(prevEnd + GAP_BEFORE);
      const end = Math.round(o.time - after);
      if (end - start >= MIN_BREAK) out.push({ start, end });
    }
    prevEnd = Math.max(prevEnd, objectEndTime(bm, o));
  }
  return out;
}

/** The room a break around `time` may fill: from the previous object's end to the next object's approach, or null inside an object. */
export function breakRoom(bm: Beatmap, time: number): { from: number; to: number } | null {
  let prevEnd = -Infinity;
  let next = Infinity;
  for (const o of bm.hitObjects) {
    const end = objectEndTime(bm, o);
    if (end <= time) prevEnd = Math.max(prevEnd, end);
    else if (o.time >= time) next = Math.min(next, o.time);
    else return null; // inside an object
  }
  return { from: prevEnd, to: next - gapAfter(bm) };
}

/** Insert Break Time: a break filling the gap around `time` between the surrounding objects, or null if it doesn't fit. */
export function breakAt(bm: Beatmap, time: number): BreakPeriod | null {
  const room = breakRoom(bm, time);
  if (!room || !Number.isFinite(room.from) || !Number.isFinite(room.to)) return null;
  const start = Math.round(room.from + GAP_BEFORE);
  const end = Math.round(room.to);
  return end - start >= MIN_BREAK ? { start, end } : null;
}

/**
 * Breaks with the objects placed inside them cut out: each keeps its longest free piece, or goes when that is shorter
 * than stable's minimum. Breaks no object touches stay as they are, so a loaded map's breaks aren't rewritten.
 */
export function fitBreaks(bm: Beatmap): BreakPeriod[] {
  const out: BreakPeriod[] = [];
  for (const br of bm.events.breaks) {
    let best: BreakPeriod | null = null;
    let cur = br.start;
    let cut = false;
    const after = gapAfter(bm);
    const consider = (a: number, b: number) => {
      if (!best || b - a > best.end - best.start) best = { start: a, end: b };
    };
    for (const o of bm.hitObjects) {
      const end = objectEndTime(bm, o);
      if (end <= br.start || o.time >= br.end) continue;
      cut = true;
      if (o.time - after > cur) consider(cur, o.time - after);
      cur = Math.max(cur, end + GAP_BEFORE);
    }
    if (!cut) out.push(br);
    else {
      if (cur < br.end) consider(cur, br.end);
      const b = best as BreakPeriod | null;
      if (b && b.end - b.start >= MIN_BREAK) out.push({ start: Math.round(b.start), end: Math.round(b.end) });
    }
  }
  return out;
}
