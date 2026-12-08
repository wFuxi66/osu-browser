// The selection box's scale and rotate handles on the osu!standard playfield. Stable only has the Rotate/Scale
// dialogs (Ctrl+Shift+R, Ctrl+Shift+S); these do the same transforms by dragging, with the same playfield clamping.
import type { HitObject, Vec2 } from '../../osu/types';
import type { View } from '../render/draw';
import { PLAYFIELD_H, PLAYFIELD_W, playfieldBounds, rotateAbout } from '../store';

export interface Box {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** Screen position of a handle. sx/sy: the box side it pulls (-1 left/top, 1 right/bottom, 0 that axis stays). */
export interface Handle {
  x: number;
  y: number;
  sx: number;
  sy: number;
  rotate?: boolean;
}

/** Scaling never collapses the selection onto a line (a slider squashed flat has no direction left). */
const MIN_SCALE = 0.05;

/**
 * The box the handles go around, in osu!px: heads and slider tails, like the playfield clamping (and osu!lazer's
 * selection box); a lone slider uses its control points, which is what scaling it moves. Null when there is nothing to
 * transform: one circle, or only spinners.
 */
export function selectionBox(objs: HitObject[]): Box | null {
  const sel = objs.filter((o) => o.kind !== 'spinner');
  if (sel.length >= 2) return playfieldBounds(sel);
  const s = sel[0];
  if (s?.kind !== 'slider') return null;
  const xs = [s.x, ...s.points.map((p) => p.x)];
  const ys = [s.y, ...s.points.map((p) => p.y)];
  return { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) };
}

/**
 * Eight scale handles on the box grown by `pad` screen px (so they sit clear of the circles at its edges), and the rotate
 * handle `gap` px above it, or below it when that would leave the screen.
 */
export function boxHandles(b: Box, v: View, pad: number, gap: number): Handle[] {
  const xs = [v.ox + b.minX * v.scale - pad, v.ox + ((b.minX + b.maxX) / 2) * v.scale, v.ox + b.maxX * v.scale + pad];
  const ys = [v.oy + b.minY * v.scale - pad, v.oy + ((b.minY + b.maxY) / 2) * v.scale, v.oy + b.maxY * v.scale + pad];
  const out: Handle[] = [];
  for (let j = 0; j < 3; j++) for (let i = 0; i < 3; i++) if (i !== 1 || j !== 1) out.push({ x: xs[i], y: ys[j], sx: i - 1, sy: j - 1 });
  out.push({ x: xs[1], y: ys[0] - gap >= gap / 2 ? ys[0] - gap : ys[2] + gap, sx: 0, sy: 0, rotate: true });
  return out;
}

/**
 * Dragging scale handle `h` by `d` osu!px. The pivot is the opposite side (or corner) of the box. A side handle scales
 * one axis; a corner scales both by one factor, so the pattern keeps its shape. The pulled side stops at the playfield
 * edge, like the Scale dialog's cap.
 */
export function scaleTransform(b: Box, h: Handle, d: Vec2): (p: Vec2) => Vec2 {
  const ax = axis(h.sx, b.minX, b.maxX, PLAYFIELD_W);
  const ay = axis(h.sy, b.minY, b.maxY, PLAYFIELD_H);
  const ex = ax ? ax.edge - ax.pivot : 0;
  const ey = ay ? ay.edge - ay.pivot : 0;
  const len2 = ex * ex + ey * ey;
  // How far the pointer went along the pivot → handle direction, as a factor.
  const f = len2 ? 1 + (d.x * ex + d.y * ey) / len2 : 1;
  const k = Math.max(MIN_SCALE, Math.min(f, ax?.cap ?? Infinity, ay?.cap ?? Infinity));
  return (p) => ({
    x: ax ? Math.round(ax.pivot + (p.x - ax.pivot) * k) : p.x,
    y: ay ? Math.round(ay.pivot + (p.y - ay.pivot) * k) : p.y,
  });
}

function axis(s: number, lo: number, hi: number, size: number) {
  if (s === 0 || hi - lo < 1) return null;
  const edge = s > 0 ? hi : lo;
  const pivot = s > 0 ? lo : hi;
  // The largest factor keeping the pulled side in the playfield (or where it already is, when it is outside).
  const bound = s > 0 ? Math.max(size, edge) : Math.min(0, edge);
  return { edge, pivot, cap: (bound - pivot) / (edge - pivot) };
}

/** Dragging the rotate handle from `from` to `to` around `c`; `snap` (Shift) rounds the angle to 15°. */
export function rotateTransform(c: Vec2, from: Vec2, to: Vec2, snap: boolean): (p: Vec2) => Vec2 {
  let a = Math.atan2(to.y - c.y, to.x - c.x) - Math.atan2(from.y - c.y, from.x - c.x);
  if (snap) a = Math.round(a / (Math.PI / 12)) * (Math.PI / 12);
  return rotateAbout(c, a);
}
