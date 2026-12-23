// Shared drawing for the compose views, mostly the scrolling ones (mania, catch, taiko).
import { redLineAt, tickColour, tickDivisorOf } from '../../osu/timing';
import type { Beatmap } from '../../osu/types';

/** Beat-divisor ticks in [tStart, tEnd], each measured from its own red line: `d` is the tick's divisor (1 = a beat). */
export function* beatTicks(bm: Beatmap, divisor: number, tStart: number, tEnd: number): Generator<{ time: number; d: number; bar: boolean }> {
  const reds = bm.timingPoints.filter((p) => p.uninherited);
  for (let i = 0; i < Math.max(1, reds.length); i++) {
    const red = reds[i] ?? redLineAt(bm, 0);
    const segEnd = reds[i + 1]?.time ?? Infinity;
    const step = red.beatLength / divisor;
    if (!(step > 0)) continue;
    const from = Math.max(tStart, i === 0 ? -Infinity : red.time);
    const to = Math.min(tEnd, segEnd);
    if (from > to) continue;
    const perBar = divisor * red.meter;
    for (let k = Math.ceil((from - red.time) / step); red.time + k * step <= to; k++) {
      const inBar = ((k % perBar) + perBar) % perBar;
      yield { time: red.time + k * step, d: tickDivisorOf(inBar, divisor), bar: inBar === 0 };
    }
  }
}

/** Horizontal beat snap lines between x0 and x1 for times in [tStart, tEnd]. */
export function drawBeatLines(
  ctx: CanvasRenderingContext2D,
  bm: Beatmap,
  divisor: number,
  tStart: number,
  tEnd: number,
  yAtTime: (time: number) => number,
  x0: number,
  x1: number,
) {
  for (const { time, d, bar } of beatTicks(bm, divisor, tStart, tEnd)) {
    const y = yAtTime(time);
    ctx.strokeStyle = tickColour(d);
    ctx.globalAlpha = bar ? 0.9 : d === 1 ? 0.6 : 0.35;
    ctx.lineWidth = bar ? 2 : 1;
    ctx.beginPath();
    ctx.moveTo(x0, y);
    ctx.lineTo(x1, y);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
}

/** The rectangle dragged over empty space to select, between two corners. */
export function drawSelectBox(ctx: CanvasRenderingContext2D, x0: number, y0: number, x1: number, y1: number) {
  ctx.fillStyle = 'rgba(255,255,255,0.08)';
  ctx.strokeStyle = 'rgba(255,255,255,0.7)';
  ctx.lineWidth = 1;
  ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
  ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
}
