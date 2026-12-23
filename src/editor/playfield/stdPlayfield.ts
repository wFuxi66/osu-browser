// osu!standard / osu!catch compose playfield: rendering and mouse interaction.
import { music } from '../../audio/music';
import { autoCurveType, dist, getSliderPath, sliderPositionAtSpan } from '../../osu/curves';
import { comboColourIndex, sliderTickProgresses, stackedPosition } from '../../osu/processing';
import { beatLengthAt, pixelsPerBeat, sliderSpanDuration } from '../../osu/timing';
import { comboColours, sliderColours } from '../../skin/skin';
import { newObjectId, type HitObject, type Rgb, type Slider, type Vec2 } from '../../osu/types';
import {
  drawApproachCircle,
  drawFollowPoints,
  drawHitCircle,
  drawReverseArrow,
  drawSelectionRing,
  drawSkinSpinner,
  drawSliderBall,
  drawSliderBody,
  drawSliderEndCircle,
  drawSliderTick,
  strokePolyline,
  toScreen,
  type View,
} from '../render/draw';
import { sliderFromShape, snapSliderLength } from '../placement';
import { clampMoveToPlayfield, editor, PLAYFIELD_H, PLAYFIELD_W, transformObjects, translateObject } from '../store';
import { touchedRecently } from '../../ui/touch';
import { shortcutOf } from '../keybinds';
import { rightClickObject } from './rightClickObject';
import { drawSelectBox } from './scrolling';
import { clampToPlayfield, distanceSnapActive, distanceSnapCentre, gridSnapActive, snapPosition, type Modifiers } from './snapping';
import { boxHandles, rotateTransform, scaleTransform, selectionBox, type Box, type Handle } from './transformHandles';

type Drag =
  /** `pick`: the slider edge a click (no drag) targets for hitsounding. */
  | { kind: 'move'; start: Vec2; anchor: HitObject; anchorStart: Vec2; originals: Map<number, HitObject>; moved: boolean; pick?: { id: number; edge: number } }
  | { kind: 'box'; start: Vec2; end: Vec2; additive: boolean }
  /** `twin`: the other half of a red point, moved along with it (-1 for a white one). */
  | { kind: 'point'; slider: Slider; index: number; twin?: number; moved: boolean; pick?: { id: number; edge: number } }
  /** A selection box handle; `pivot` is where rotation turns around, `objs` the selection and `originals` their copies. */
  | { kind: 'transform'; handle: Handle; start: Vec2; box: Box; pivot: Vec2; objs: HitObject[]; originals: Map<number, HitObject>; moved: boolean }
  /** A desktop placement drag: the slider or spinner is in `editor.placing`, `from` is where the pointer went down. */
  | { kind: 'place'; from: Vec2; moved: boolean };

const SPINNER_RADIUS = 180;

/** Touch: the menu shown after tapping a slider's control point (screen position, stage-local CSS px). */
export interface NodeMenu {
  sliderId: number;
  x: number;
  y: number;
  red: boolean;
  canDelete: boolean;
  toggleRed(): void;
  remove(): void;
}
export const nodeMenu: { current: NodeMenu | null } = { current: null };

function closeNodeMenu() {
  if (!nodeMenu.current) return;
  nodeMenu.current = null;
  editor.emit();
}

export class StdPlayfield {
  hover: Vec2 | null = null;
  mods: Modifiers = { shift: false, alt: false, ctrl: false };
  private drag: Drag | null = null;
  private view: View = { scale: 1, ox: 0, oy: 0 };
  /** Slider whose control points show because the cursor is on it (or on one of its points). */
  private hoverSlider: Slider | null = null;

  // ------------------------------------------------------------------ helpers

  private fadeOutDuration() {
    return editor.prefs.showHitAnimations ? 240 : 700;
  }

  private comboColour(o: HitObject): Rgb {
    const cols = comboColours(editor.bm);
    return cols[comboColourIndex(o, editor.processed, cols.length)];
  }

  /** Alpha of an object at time t (0 = invisible). */
  private objectAlpha(o: HitObject, t: number, p = editor.processed): number {
    const end = p.info.get(o.id)?.endTime ?? o.time;
    const appear = o.time - p.preempt;
    if (t < appear) return 0;
    if (t < appear + p.fadeIn) return (t - appear) / p.fadeIn;
    if (t <= end) return 1;
    const fo = this.fadeOutDuration();
    if (t < end + fo) return 1 - (t - end) / fo;
    return 0;
  }

  visibleObjects(t: number): HitObject[] {
    return this.visibleScan(t).objects;
  }

  /**
   * Visible objects at `t`, with their index in the beatmap (follow points look at the next object in the map). The
   * scan starts from a binary search on the times, which are kept sorted, instead of walking the whole map, so a long
   * map doesn't cost a pass over thousands of objects every frame. A drag that moves objects in time leaves the array
   * unsorted until it ends, and then the scan falls back to starting at 0.
   *
   * The search looks back far enough for the longest object, not just one preempt: a slider can start more than a
   * preempt before the current time and still be playing (and fading out after its end), and it must stay on screen
   * until it is done.
   */
  private visibleScan(t: number): { objects: HitObject[]; indices: number[] } {
    const p = editor.processed;
    const fo = this.fadeOutDuration();
    const objs = editor.bm.hitObjects;
    const lookBack = Math.max(p.preempt, (Number.isFinite(p.maxDuration) ? p.maxDuration : 0) + fo);
    const start = !editor.changing || ascendingByTime(objs) ? firstAtOrAfter(objs, t - lookBack) : 0;
    const objects: HitObject[] = [];
    const indices: number[] = [];
    for (let i = start; i < objs.length; i++) {
      const o = objs[i];
      if (o.time - p.preempt > t) break;
      const end = p.info.get(o.id)?.endTime ?? o.time;
      if (end + fo < t) continue;
      objects.push(o);
      indices.push(i);
    }
    return { objects, indices };
  }

  private selectedSlider(): Slider | null {
    if (editor.selection.size !== 1) return null;
    const o = editor.selectedObjects[0];
    return o?.kind === 'slider' ? o : null;
  }

  // ------------------------------------------------------------------ drawing

  draw(ctx: CanvasRenderingContext2D, v: View, t: number) {
    const bm = editor.bm;
    const p = editor.processed;
    const r = p.radius * v.scale;

    // Playfield border + grid. Like stable, the grid is always shown (G changes its size); grid snap only decides
    // whether placing snaps to it.
    ctx.save();
    ctx.strokeStyle = 'rgba(255,255,255,0.25)';
    ctx.lineWidth = 1;
    ctx.strokeRect(v.ox, v.oy, PLAYFIELD_W * v.scale, PLAYFIELD_H * v.scale);
    if (editor.prefs.showGrid) {
      const g = editor.gridSize;
      ctx.strokeStyle = 'rgba(255,255,255,0.12)';
      ctx.beginPath();
      for (let x = g; x < PLAYFIELD_W; x += g) {
        ctx.moveTo(v.ox + x * v.scale, v.oy);
        ctx.lineTo(v.ox + x * v.scale, v.oy + PLAYFIELD_H * v.scale);
      }
      for (let y = g; y < PLAYFIELD_H; y += g) {
        ctx.moveTo(v.ox, v.oy + y * v.scale);
        ctx.lineTo(v.ox + PLAYFIELD_W * v.scale, v.oy + y * v.scale);
      }
      ctx.stroke();
      ctx.strokeStyle = 'rgba(255,255,255,0.22)';
      ctx.beginPath();
      ctx.moveTo(v.ox + 256 * v.scale, v.oy);
      ctx.lineTo(v.ox + 256 * v.scale, v.oy + PLAYFIELD_H * v.scale);
      ctx.moveTo(v.ox, v.oy + 192 * v.scale);
      ctx.lineTo(v.ox + PLAYFIELD_W * v.scale, v.oy + 192 * v.scale);
      ctx.stroke();
    }
    ctx.restore();

    this.drawReference(ctx, v, t);

    const visible = this.visibleScan(t);
    const shown = visible.objects;

    // Follow points between consecutive objects of the same combo.
    if (editor.prefs.showFollowPoints) {
      for (let i = 0; i < shown.length; i++) {
        const o = shown[i];
        const next = bm.hitObjects[visible.indices[i] + 1];
        if (!next || next.kind === 'spinner' || o.kind === 'spinner' || p.info.get(next.id)!.comboNumber === 1) continue;
        const oEnd = p.info.get(o.id)!.endTime;
        if (t > next.time || t < oEnd - p.preempt) continue;
        const a = o.kind === 'slider' ? p.info.get(o.id)!.endPos : { x: o.x, y: o.y };
        const sh = p.info.get(o.id)!.stackHeight * p.stackOffset;
        const nb = stackedPosition(next, p);
        const alpha = Math.min(1, (t - (oEnd - p.preempt)) / 300) * Math.min(1, (next.time - t) / 200 + 0.2);
        drawFollowPoints(ctx, toScreen(v, { x: a.x + sh, y: a.y + sh }), toScreen(v, nb), r, alpha * 0.7);
      }
    }

    // Draw back-to-front so earlier objects are on top.
    for (let i = shown.length - 1; i >= 0; i--) {
      const o = shown[i];
      const alpha = this.objectAlpha(o, t);
      if (alpha <= 0) continue;
      const selected = editor.selection.has(o.id);
      if (o.kind === 'spinner') this.drawSpinner(ctx, v, o, t, alpha, selected);
      else if (o.kind === 'slider') this.drawSlider(ctx, v, o, t, alpha, selected);
      else this.drawCircle(ctx, v, o, t, alpha, selected);
    }

    // Approach circles on top.
    for (const o of shown) {
      if (o.kind === 'spinner' || t > o.time) continue;
      const alpha = this.objectAlpha(o, t);
      const prog = Math.min(1, Math.max(0, (o.time - t) / p.preempt));
      const pos = toScreen(v, stackedPosition(o, p));
      drawApproachCircle(ctx, pos.x, pos.y, r * (1 + 3 * prog), this.comboColour(o), alpha * 0.9);
    }

    const sel = this.selectedSlider();
    if (sel && editor.tool === 'select') this.drawControlPoints(ctx, v, sel);
    this.updateHoverSlider(v, t);
    if (this.hoverSlider && this.hoverSlider !== sel) this.drawControlPoints(ctx, v, this.hoverSlider, 0.6);

    this.drawPlacement(ctx, v, t, r);
    // Moving objects with distance snap on: the circle the grabbed one snaps to, around the object before it.
    const d = this.drag;
    if (d?.kind === 'move' && d.moved && distanceSnapActive(this.mods)) drawDistanceGuide(ctx, v, distanceSnapCentre(d.anchor.time, new Set(d.originals.keys())));
    const handles = this.transformHandles(v, t);
    if (handles) drawTransformBox(ctx, handles);

    if (this.drag?.kind === 'box') {
      const a = toScreen(v, this.drag.start);
      const b = toScreen(v, this.drag.end);
      ctx.save();
      drawSelectBox(ctx, a.x, a.y, b.x, b.y);
      ctx.restore();
    }

    if (editor.liveMapping) this.drawLiveMappingHint(ctx, v);
  }

  /**
   * File → Open Difficulty → For Reference: the other difficulty's objects as faint outlines behind this one's, on its
   * own approach and fade timing. Only its visible window is drawn, found by a binary search like visibleScan.
   */
  private drawReference(ctx: CanvasRenderingContext2D, v: View, t: number) {
    const ref = editor.reference;
    if (!ref) return;
    const { bm, processed: p } = ref;
    const objs = bm.hitObjects;
    const fo = this.fadeOutDuration();
    const r = p.radius * v.scale;
    const lookBack = Math.max(p.preempt, (Number.isFinite(p.maxDuration) ? p.maxDuration : 0) + fo);
    ctx.save();
    ctx.strokeStyle = '#fff';
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (let i = firstAtOrAfter(objs, t - lookBack); i < objs.length; i++) {
      const o = objs[i];
      if (o.time - p.preempt > t) break;
      const alpha = this.objectAlpha(o, t, p) * 0.35;
      if (alpha <= 0) continue;
      ctx.globalAlpha = alpha;
      if (o.kind === 'spinner') {
        const c = toScreen(v, { x: 256, y: 192 });
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(c.x, c.y, SPINNER_RADIUS * v.scale, 0, Math.PI * 2);
        ctx.stroke();
        continue;
      }
      const sh = (p.info.get(o.id)?.stackHeight ?? 0) * p.stackOffset;
      const toS = (q: Vec2) => toScreen(v, { x: q.x + sh, y: q.y + sh });
      if (o.kind === 'slider') {
        const path = getSliderPath(o);
        // One translucent stroke, so the body doesn't darken where it crosses itself.
        ctx.globalAlpha = alpha * 0.5;
        ctx.lineWidth = r * 1.8;
        strokePolyline(ctx, path.points.map(toS));
        ctx.globalAlpha = alpha;
        const e = toS(path.positionAt(1));
        ctx.lineWidth = Math.max(1.5, r * 0.1);
        ctx.beginPath();
        ctx.arc(e.x, e.y, r * 0.9, 0, Math.PI * 2);
        ctx.stroke();
      }
      const h = toS(o);
      ctx.lineWidth = Math.max(1.5, r * 0.12);
      ctx.beginPath();
      ctx.arc(h.x, h.y, r * 0.9, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  }

  /** Says live mapping is on, and how to place, along the playfield's bottom edge. */
  private drawLiveMappingHint(ctx: CanvasRenderingContext2D, v: View) {
    const binds = editor.prefs.keybinds;
    const keys = [shortcutOf('hit1', binds), shortcutOf('hit2', binds)].filter(Boolean).join('/');
    const how = touchedRecently() ? 'tap the playfield' : `press ${keys || 'the hit keys'}`;
    const at = toScreen(v, { x: 256, y: PLAYFIELD_H });
    ctx.save();
    ctx.fillStyle = '#ff6060';
    ctx.font = '600 13px Segoe UI, sans-serif';
    ctx.textAlign = 'center';
    ctx.shadowColor = 'rgba(0,0,0,0.8)';
    ctx.shadowBlur = 3;
    ctx.fillText(`● Live mapping: ${how} while the song plays to place circles`, at.x, at.y - 8);
    ctx.restore();
  }

  private hitAnimation(t: number, endTime: number) {
    // Returns a scale factor for the "explode" after hit when hit animations are on.
    if (!editor.prefs.showHitAnimations || t <= endTime) return 1;
    return 1 + Math.min(1, (t - endTime) / 240) * 0.4;
  }

  private drawCircle(ctx: CanvasRenderingContext2D, v: View, o: HitObject, t: number, alpha: number, selected: boolean) {
    const p = editor.processed;
    const pos = toScreen(v, stackedPosition(o, p));
    const s = this.hitAnimation(t, o.time);
    const info = p.info.get(o.id);
    drawHitCircle(ctx, pos.x, pos.y, p.radius * v.scale * s, this.comboColour(o), alpha, String(info?.comboNumber ?? ''), selected);
  }

  private drawSlider(ctx: CanvasRenderingContext2D, v: View, o: Slider, t: number, alpha: number, selected: boolean) {
    const bm = editor.bm;
    const p = editor.processed;
    const info = p.info.get(o.id)!;
    const path = getSliderPath(o);
    const sh = info.stackHeight * p.stackOffset;
    const toS = (q: Vec2) => toScreen(v, { x: q.x + sh, y: q.y + sh });
    const r = p.radius * v.scale;
    const colour = this.comboColour(o);
    const { track, border } = sliderColours(bm, colour);
    let pts = path.points;
    let snaked = true;
    if (editor.prefs.snakingSliders && t < o.time) {
      const appear = o.time - p.preempt;
      const snake = Math.min(1, Math.max(0, (t - appear) / (p.preempt / 3)));
      pts = path.pathBetween(0, snake);
      snaked = snake >= 1;
    }
    drawSliderBody(ctx, pts.map(toS), r, track, border, alpha * 0.9, selected, path);

    // Ticks
    const span = sliderSpanDuration(bm, o);
    for (const tp of sliderTickProgresses(bm, o)) {
      const q = toS(path.positionAt(tp));
      drawSliderTick(ctx, q.x, q.y, r, alpha);
    }

    // End circles where a span still to come finishes (even spans end at the far end)
    const spanNow = t < o.time ? 0 : Math.min(o.slides - 1, Math.floor((t - o.time) / Math.max(1, span)));
    const moreSpans = spanNow < o.slides - 1;
    if (moreSpans || spanNow % 2 === 1) {
      const q = toS(path.positionAt(0));
      drawSliderEndCircle(ctx, q.x, q.y, r, colour, alpha);
    }
    if (snaked && (moreSpans || spanNow % 2 === 0)) {
      const q = toS(path.positionAt(1));
      drawSliderEndCircle(ctx, q.x, q.y, r, colour, alpha);
    }

    // Reverse arrows
    if (o.slides > 1) {
      const elapsedSpans = t < o.time ? 0 : Math.floor((t - o.time) / Math.max(1, span));
      const end = toS(path.positionAt(1));
      const nearEnd = toS(path.positionAt(Math.max(0, 1 - 5 / Math.max(1, path.length))));
      const start = toS(path.positionAt(0));
      const nearStart = toS(path.positionAt(Math.min(1, 5 / Math.max(1, path.length))));
      // Arrow at the end is visible while a repeat towards the head is still to come.
      if (elapsedSpans < o.slides - 1) drawReverseArrow(ctx, end, nearEnd, r, alpha);
      if (o.slides > 2 && elapsedSpans < o.slides - 2 && elapsedSpans >= 0) drawReverseArrow(ctx, start, nearStart, r, alpha);
    }

    // Head circle (hidden once the slider has started when hit animations are on)
    const head = toS({ x: o.x, y: o.y });
    if (!(editor.prefs.showHitAnimations && t > o.time + 240)) {
      const s = this.hitAnimation(t, o.time);
      const headAlpha = editor.prefs.showHitAnimations && t > o.time ? alpha * (1 - (t - o.time) / 240) : alpha;
      drawHitCircle(ctx, head.x, head.y, r * s, colour, headAlpha, String(info.comboNumber), false, true);
    }
    if (selected) {
      const e = toS(path.positionAt(1));
      // While one edge is targeted for hitsounding, only its end is ringed, in the timeline's edge colour.
      const edge = editor.selectedEdge?.id === o.id ? editor.selectedEdge.edge : null;
      if (edge === null) {
        drawSelectionRing(ctx, head.x, head.y, r);
        drawSelectionRing(ctx, e.x, e.y, r * 0.9);
      } else {
        const q = edge % 2 === 0 ? head : e;
        ctx.save();
        ctx.strokeStyle = '#3de8ff';
        ctx.lineWidth = Math.max(2, r * 0.12);
        ctx.beginPath();
        ctx.arc(q.x, q.y, r * 1.05, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
    }

    // Slider ball while active
    if (t >= o.time && t <= info.endTime && span > 0) {
      const at = (t - o.time) / span;
      const ball = toS(sliderPositionAtSpan(o, at));
      const ahead = toS(sliderPositionAtSpan(o, at + 0.01));
      // Animated skin balls roll about one turn per circumference travelled.
      const frame = Math.floor((at * o.length) / (2 * Math.PI * editor.processed.radius) * 10);
      drawSliderBall(ctx, ball, Math.atan2(ahead.y - ball.y, ahead.x - ball.x), r, colour, alpha, 1, frame);
    }
  }

  private drawSpinner(ctx: CanvasRenderingContext2D, v: View, o: HitObject & { kind: 'spinner' }, t: number, alpha: number, selected: boolean) {
    const c = toScreen(v, { x: 256, y: 192 });
    const R = SPINNER_RADIUS * v.scale;
    const prog = t < o.time ? 1 : Math.max(0, 1 - (t - o.time) / Math.max(1, o.endTime - o.time));
    // Spun at autoplay's 477 rpm while the song is inside it.
    const rotation = (Math.max(0, Math.min(t, o.endTime) - o.time) * 477 * Math.PI * 2) / 60000;
    if (drawSkinSpinner(ctx, c, v.scale, prog, alpha, SPINNER_RADIUS, rotation)) {
      if (selected) {
        ctx.save();
        ctx.strokeStyle = '#ffd400';
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.arc(c.x, c.y, R, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
      return;
    }
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.fillStyle = 'rgba(20,20,30,0.55)';
    ctx.beginPath();
    ctx.arc(c.x, c.y, R, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = selected ? '#ffd400' : '#fff';
    ctx.lineWidth = selected ? 4 : 2;
    ctx.stroke();
    ctx.strokeStyle = 'rgba(255,255,255,0.8)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(c.x, c.y, Math.max(2, R * prog), 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = '#fff';
    ctx.beginPath();
    ctx.arc(c.x, c.y, 6, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(c.x, c.y);
    ctx.lineTo(c.x + Math.sin(rotation) * R * 0.6, c.y - Math.cos(rotation) * R * 0.6);
    ctx.stroke();
    ctx.restore();
  }

  /** Like stable, hovering a slider with the select tool shows its control points; they stay while the cursor is on one. */
  private updateHoverSlider(v: View, t: number) {
    const p = this.hover;
    if (!p || editor.tool !== 'select' || this.drag) {
      this.hoverSlider = this.drag?.kind === 'point' ? this.hoverSlider : null;
      return;
    }
    const hit = this.hitTest(p, t);
    if (hit?.kind === 'slider') this.hoverSlider = hit;
    else if (!this.hoverSlider || !editor.bm.hitObjects.includes(this.hoverSlider) || this.hitControlPoint(p, v, this.hoverSlider) < 0) this.hoverSlider = null;
  }

  private drawControlPoints(ctx: CanvasRenderingContext2D, v: View, s: Slider, alpha = 1) {
    const verts = [{ x: s.x, y: s.y }, ...s.points];
    const sp = verts.map((q) => toScreen(v, q));
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = 'rgba(255,255,255,0.6)';
    ctx.lineWidth = 1;
    strokePolyline(ctx, sp);
    for (let i = 0; i < verts.length; i++) {
      const red = (i > 0 && verts[i - 1].x === verts[i].x && verts[i - 1].y === verts[i].y) ||
        (i < verts.length - 1 && verts[i + 1].x === verts[i].x && verts[i + 1].y === verts[i].y);
      const size = 7;
      ctx.fillStyle = red ? '#ff3b3b' : i === 0 ? '#ffd400' : '#fff';
      ctx.strokeStyle = '#000';
      ctx.fillRect(sp[i].x - size / 2, sp[i].y - size / 2, size, size);
      ctx.strokeRect(sp[i].x - size / 2, sp[i].y - size / 2, size, size);
    }
    ctx.restore();
  }

  /** The placement tools' preview under the cursor, with distance snap's circle, and the slider or spinner being placed. */
  private drawPlacement(ctx: CanvasRenderingContext2D, v: View, t: number, r: number) {
    const tool = editor.tool;
    const placing = editor.placing?.kind === 'slider' ? editor.placing : null;
    // A half-placed slider stays drawn without a cursor: on a touch screen the finger lifts between its points.
    if (tool === 'select' || (!this.hover && !placing)) return;
    const time = editor.snap(t);
    const firstPoint = !placing;
    const pos = !this.hover ? null : firstPoint ? this.snapHead(this.hover, time) : this.snapNonHead(this.hover);

    if (pos && firstPoint && distanceSnapActive(this.mods) && (tool === 'circle' || tool === 'slider')) drawDistanceGuide(ctx, v, distanceSnapCentre(time));

    if (tool === 'circle' && pos) {
      const s = toScreen(v, pos);
      drawHitCircle(ctx, s.x, s.y, r, { r: 200, g: 200, b: 200 }, 0.5, null, false);
    } else if (tool === 'slider') {
      if (placing) {
        // The preview is the slider as it will be placed: its body stops at the last divisor tick the path reaches.
        const verts = pos ? [...placing.vertices, pos] : placing.vertices;
        const preview = { x: verts[0].x, y: verts[0].y, curveType: autoCurveType(verts), points: verts.slice(1), length: 0, time: placing.time } as Slider;
        if (verts.length > 1) {
          if (getSliderPath(preview).rawLength >= 1) snapSliderLength(editor.bm, preview, editor.beatDivisor);
          drawSliderBody(ctx, getSliderPath(preview).points.map((q) => toScreen(v, q)), r, { r: 180, g: 180, b: 180 }, { r: 255, g: 255, b: 255 }, 0.6, false);
        }
        if (preview.length >= 1) {
          const end = toScreen(v, getSliderPath(preview).positionAt(1));
          drawHitCircle(ctx, end.x, end.y, r, { r: 200, g: 200, b: 200 }, 0.45, null, false);
          if (placing.slides > 1) {
            ctx.save();
            ctx.fillStyle = '#fff';
            ctx.font = '13px Segoe UI, sans-serif';
            ctx.textAlign = 'center';
            ctx.shadowColor = 'rgba(0,0,0,0.8)';
            ctx.shadowBlur = 3;
            ctx.fillText(`×${placing.slides}`, end.x, end.y - r - 6);
            ctx.restore();
          }
        }
        ctx.save();
        ctx.strokeStyle = 'rgba(255,255,255,0.6)';
        strokePolyline(ctx, verts.map((q) => toScreen(v, q)));
        ctx.restore();
        const h = toScreen(v, placing.vertices[0]);
        drawHitCircle(ctx, h.x, h.y, r, { r: 200, g: 200, b: 200 }, 0.7, null, false);
        // The points placed so far, red anchors in red, so a double tap's effect shows.
        const [head, ...rest] = placing.vertices;
        this.drawControlPoints(ctx, v, { ...preview, x: head.x, y: head.y, points: rest }, 0.9);
        if (touchedRecently()) {
          const top = toScreen(v, { x: 256, y: 0 });
          ctx.save();
          ctx.fillStyle = '#fff';
          ctx.font = '13px Segoe UI, sans-serif';
          ctx.textAlign = 'center';
          ctx.shadowColor = 'rgba(0,0,0,0.8)';
          ctx.shadowBlur = 3;
          const hint = placing.vertices.length < 2 ? 'Tap where the slider goes next.' : 'Tap: add a point · Double tap: make it red · Finish when done';
          ctx.fillText(hint, top.x, top.y + 14);
          ctx.restore();
        }
      } else if (pos) {
        const s = toScreen(v, pos);
        drawHitCircle(ctx, s.x, s.y, r, { r: 200, g: 200, b: 200 }, 0.5, null, false);
      }
    } else if (tool === 'spinner') {
      const c = toScreen(v, { x: 256, y: 192 });
      const pending = editor.placing?.kind === 'spinner' ? editor.placing : null;
      ctx.save();
      ctx.globalAlpha = pending ? 0.7 : 0.35;
      if (pending) {
        ctx.fillStyle = '#fff';
        ctx.font = '13px Segoe UI, sans-serif';
        ctx.textAlign = 'center';
        // A desktop drag previews the end it would get; touch seeks and clicks instead.
        const len = Math.round((pending.end ?? time) - pending.time);
        const hint = pending.end !== null ? (len > 0 ? `Spinner: ${len} ms. Release to place it.` : 'Drag to the right to set the spinner length.') : len > 0 ? `Spinner: ${len} ms. Click to end it here.` : 'Seek forward and click to end the spinner.';
        ctx.fillText(hint, c.x, c.y + 4);
      }
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(c.x, c.y, SPINNER_RADIUS * v.scale, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
  }

  /** Where an object's head goes: stacked onto a shown object under the point, else distance or grid snapped. */
  private snapHead(p: Vec2, time: number, exclude?: Set<number>): Vec2 {
    const t = music.time;
    const shown = this.visibleObjects(t).filter((o) => !exclude?.has(o.id) && this.objectAlpha(o, t) > 0.05);
    return snapPosition(p, this.mods, time, exclude, shown);
  }

  private snapNonHead(p: Vec2): Vec2 {
    if (gridSnapActive(this.mods)) {
      const g = editor.gridSize;
      return { x: Math.round(p.x / g) * g, y: Math.round(p.y / g) * g };
    }
    return { x: Math.round(p.x), y: Math.round(p.y) };
  }

  // ------------------------------------------------------------------ hit testing

  hitTest(p: Vec2, t: number): HitObject | null {
    const proc = editor.processed;
    const r = proc.radius;
    let best: HitObject | null = null;
    let bestDt = Infinity;
    for (const o of this.visibleObjects(t)) {
      if (this.objectAlpha(o, t) <= 0.05) continue;
      let hit = false;
      if (o.kind === 'spinner') hit = dist(p, { x: 256, y: 192 }) < SPINNER_RADIUS && dist(p, { x: 256, y: 192 }) > SPINNER_RADIUS - 20;
      else {
        const pos = stackedPosition(o, proc);
        hit = dist(p, pos) <= r;
        if (!hit && o.kind === 'slider') {
          const sh = proc.info.get(o.id)!.stackHeight * proc.stackOffset;
          const pts = getSliderPath(o).points;
          for (let i = 1; i < pts.length && !hit; i++) {
            if (distToSegment(p, { x: pts[i - 1].x + sh, y: pts[i - 1].y + sh }, { x: pts[i].x + sh, y: pts[i].y + sh }) <= r * 0.9) hit = true;
          }
        }
      }
      if (hit) {
        const dt = Math.abs(o.time - t);
        if (dt < bestDt) {
          bestDt = dt;
          best = o;
        }
      }
    }
    return best;
  }

  /**
   * The edge of `s` under `p` (0 the head, then each repeat, `slides` the tail), if any. Once it repeats, each end
   * holds several edges: the one nearest the playhead in time.
   */
  private edgeUnder(s: Slider, p: Vec2, t: number): { id: number; edge: number } | undefined {
    const proc = editor.processed;
    const sh = (proc.info.get(s.id)?.stackHeight ?? 0) * proc.stackOffset;
    const tail = getSliderPath(s).positionAt(1);
    const onHead = dist(p, { x: s.x + sh, y: s.y + sh }) <= proc.radius;
    const onTail = dist(p, { x: tail.x + sh, y: tail.y + sh }) <= proc.radius;
    const span = sliderSpanDuration(editor.bm, s);
    let best: number | null = null;
    for (let i = 0; i <= s.slides; i++) {
      if (!(i % 2 === 0 ? onHead : onTail)) continue;
      if (best === null || Math.abs(s.time + i * span - t) < Math.abs(s.time + best * span - t)) best = i;
    }
    return best === null ? undefined : { id: s.id, edge: best };
  }

  private hitControlPoint(p: Vec2, v: View, s: Slider): number {
    const verts = [{ x: s.x, y: s.y }, ...s.points];
    // A fingertip needs a bigger target than the cursor.
    const tol = (touchedRecently() ? 16 : 8) / v.scale;
    for (let i = verts.length - 1; i >= 0; i--) if (Math.abs(verts[i].x - p.x) <= tol && Math.abs(verts[i].y - p.y) <= tol) return i;
    return -1;
  }

  /**
   * The selection box's handles (transformHandles.ts): with the select tool, nothing being placed or dragged, and some of
   * the selection on screen. Bigger and further out for a fingertip.
   */
  private transformHandles(v: View, t: number): Handle[] | null {
    if (editor.tool !== 'select' || editor.placing || editor.locked || (this.drag && this.drag.kind !== 'transform')) return null;
    const sel = editor.selectedObjects;
    if (!sel.some((o) => this.objectAlpha(o, t) > 0.05)) return null;
    const b = selectionBox(sel);
    const touch = touchedRecently();
    return b && boxHandles(b, v, editor.processed.radius * v.scale + (touch ? 10 : 6), touch ? 48 : 24);
  }

  private hitHandle(p: Vec2, v: View): Handle | null {
    const s = toScreen(v, p);
    const tol = touchedRecently() ? 20 : 8;
    return this.transformHandles(v, music.time)?.find((h) => Math.abs(h.x - s.x) <= tol && Math.abs(h.y - s.y) <= tol) ?? null;
  }

  /** One undo step per handle drag; each move redoes the transform from the objects as they were when it began. */
  private startTransform(handle: Handle, p: Vec2) {
    const objs = editor.selectedObjects.filter((o) => o.kind !== 'spinner');
    const box = selectionBox(objs);
    if (!box) return;
    // Rotation turns around the Rotate dialog's "selection" pivot: the average of the heads and slider tails.
    const pivot = editor.rotationCentre();
    editor.beginChange();
    this.drag = { kind: 'transform', handle, start: p, box, pivot, objs, originals: new Map(objs.map((o) => [o.id, structuredClone(o)])), moved: false };
  }

  // ------------------------------------------------------------------ interaction

  pointerDown(p: Vec2, button: number, v: View, touchDrag = false) {
    const t = music.time;
    this.view = v;
    this.hover = p;
    closeNodeMenu();
    if (button === 2) {
      this.rightClick(p, v, t);
      return;
    }
    if (button !== 0) return;

    switch (editor.tool) {
      case 'circle':
        this.placeCircle(p);
        return;
      case 'spinner':
        // Desktop places a spinner by dragging it out in time; touch (and a spinner already half-placed) clicks.
        if (touchedRecently() || editor.placing) editor.spinnerClick();
        else this.startSpinnerDrag(p);
        return;
      case 'slider':
        // Desktop: press, drag to the end, release; or click point by point, as touch does.
        if (touchedRecently() || editor.placing) this.sliderClick(p);
        else this.startSliderDrag(p);
        return;
    }

    // Select tool
    const sel = this.selectedSlider();
    if (sel) {
      const idx = this.hitControlPoint(p, v, sel);
      if (idx >= 0) {
        if (this.mods.ctrl) {
          this.toggleRedAnchor(sel, idx);
          return;
        }
        // A click (no drag) on a point at one of its ends picks that edge, as off the point.
        const pick = this.edgeUnder(sel, p, t);
        if (!editor.locked) {
          editor.beginChange();
          this.drag = { kind: 'point', slider: sel, index: idx, moved: false, pick };
        } else if (pick) pickEdge(pick);
        return;
      }
      if (this.mods.ctrl && this.insertControlPoint(sel, p, true)) return;
    }
    const handle = this.hitHandle(p, v);
    if (handle) {
      this.startTransform(handle, p);
      return;
    }
    // A point of the hovered slider can be dragged straight away.
    const hov = this.hoverSlider;
    if (hov && hov !== sel && !this.mods.ctrl) {
      const idx = this.hitControlPoint(p, v, hov);
      if (idx >= 0) {
        editor.select([hov.id]);
        if (!editor.locked) {
          editor.beginChange();
          this.drag = { kind: 'point', slider: hov, index: idx, moved: false };
        }
        return;
      }
    }

    // On touch, dragging empty space moves the selection like a trackpad, so the finger doesn't cover it.
    const sel0 = touchDrag && !this.mods.ctrl && !this.mods.shift ? editor.selectedObjects : [];
    const hit = this.hitTest(p, t) ?? (sel0.length ? sel0[0] : null);
    if (hit) {
      // Only Ctrl toggles, like stable: Shift is held to flip grid snap for the drag, so it must not deselect.
      if (this.mods.ctrl) {
        editor.toggleSelect(hit.id);
        return;
      }
      // Like the timeline, clicking the head, a repeat or the tail of the one selected slider targets that edge for
      // hitsounding. It is picked on release, so dragging from it still just moves the slider.
      const pick = hit.kind === 'slider' && editor.selection.size === 1 && editor.selection.has(hit.id) ? this.edgeUnder(hit, p, t) : undefined;
      if (!editor.selection.has(hit.id)) editor.select([hit.id]);
      if (editor.locked) {
        if (pick) pickEdge(pick);
        return;
      }
      const originals = new Map<number, HitObject>();
      for (const o of editor.selectedObjects) originals.set(o.id, structuredClone(o));
      // Moving objects around changes neither their times nor their shapes, so the frame keeps the snapshot it has:
      // stack heights and slider tails are a frame stale, which no one can see, instead of reprocessing the map.
      editor.beginChange('freeze');
      this.drag = { kind: 'move', start: p, anchor: hit, anchorStart: { x: hit.x, y: hit.y }, originals, moved: false, pick };
    } else {
      this.drag = { kind: 'box', start: p, end: p, additive: this.mods.ctrl || this.mods.shift };
      if (!this.drag.additive) editor.clearSelection();
    }
  }

  pointerMove(p: Vec2) {
    this.hover = p;
    const d = this.drag;
    if (!d) return;
    if (d.kind === 'box') {
      d.end = p;
      const minX = Math.min(d.start.x, p.x), maxX = Math.max(d.start.x, p.x);
      const minY = Math.min(d.start.y, p.y), maxY = Math.max(d.start.y, p.y);
      const t = music.time;
      const ids = this.visibleObjects(t)
        .filter((o) => this.objectAlpha(o, t) > 0.05)
        .filter((o) => {
          const q = o.kind === 'spinner' ? { x: 256, y: 192 } : stackedPosition(o, editor.processed);
          return q.x >= minX && q.x <= maxX && q.y >= minY && q.y <= maxY;
        })
        .map((o) => o.id);
      editor.select(ids, d.additive);
    } else if (d.kind === 'move') {
      const target = { x: d.anchorStart.x + (p.x - d.start.x), y: d.anchorStart.y + (p.y - d.start.y) };
      const exclude = new Set(d.originals.keys());
      const snapped = this.snapHead(target, d.anchor.time, exclude);
      // Like stable, the selection stops at the playfield edge instead of leaving it.
      const { x: dx, y: dy } = clampMoveToPlayfield(d.originals.values(), snapped.x - d.anchorStart.x, snapped.y - d.anchorStart.y);
      if (dx !== 0 || dy !== 0) d.moved = true;
      for (const o of editor.bm.hitObjects) {
        const orig = d.originals.get(o.id);
        if (!orig || o.kind === 'spinner') continue;
        restorePosition(o, orig);
        translateObject(o, dx, dy);
      }
      editor.touch();
    } else if (d.kind === 'transform') {
      const fn = d.handle.rotate ? rotateTransform(d.pivot, d.start, p, this.mods.shift) : scaleTransform(d.box, d.handle, { x: p.x - d.start.x, y: p.y - d.start.y });
      for (const o of d.objs) restorePosition(o, d.originals.get(o.id)!);
      transformObjects(d.objs, fn);
      d.moved = true;
      editor.touch();
    } else if (d.kind === 'point') {
      const s = d.slider;
      // Like stable, only the head has to stay inside the playfield.
      const q = d.index === 0 ? clampToPlayfield(this.snapNonHead(p)) : this.snapNonHead(p);
      const verts = [{ x: s.x, y: s.y }, ...s.points];
      const old = verts[d.index];
      // Moving a red anchor moves both of its duplicate points (the hit test can land on either one). Decided once: a
      // white point dragged across its neighbour must not pick it up.
      const same = (i: number) => i > 0 && i < verts.length && verts[i].x === old.x && verts[i].y === old.y;
      const twin = (d.twin ??= same(d.index + 1) ? d.index + 1 : same(d.index - 1) ? d.index - 1 : -1);
      verts[d.index] = q;
      if (twin >= 0) verts[twin] = { ...q };
      s.x = verts[0].x;
      s.y = verts[0].y;
      s.points = verts.slice(1);
      refitLength(s);
      d.moved = true;
      editor.touch();
    } else if (d.kind === 'place') {
      // A slider's second vertex is the preview cursor itself, so the drawn preview already follows the pointer.
      if (dist(p, d.from) > 3) d.moved = true;
      if (editor.placing?.kind === 'spinner') {
        editor.placing.end = this.spinnerEnd(d.from, p);
        editor.emit();
      }
    }
  }

  pointerUp() {
    const d = this.drag;
    this.drag = null;
    if (!d) return;
    if (d.kind === 'place') {
      if (editor.placing?.kind === 'spinner') this.finishSpinnerDrag();
      // A click without a drag only places the head: more clicks add points and the right button ends it, like stable.
      else if (d.moved) this.finishSlider();
      return;
    }
    if (d.kind === 'move' || d.kind === 'point' || d.kind === 'transform') {
      if (d.moved) editor.endChange();
      else editor.cancelChange();
    }
    // A click on the body, off every edge, goes back to hitsounding the whole slider.
    if (d.kind === 'move' && !d.moved) pickEdge(d.pick ?? null);
    if (d.kind === 'point' && !d.moved) {
      // Touch keeps its node menu, except on the head, where the menu has nothing to offer.
      if (d.pick && (d.index === 0 || !touchedRecently())) pickEdge(d.pick);
      else if (touchedRecently()) this.openNodeMenu(d.slider, d.index);
    }
  }

  doubleClick(p: Vec2) {
    // Touch: a double tap while placing a slider makes the tapped node red, like clicking the same spot twice
    // with the mouse (a finger rarely lands on the exact same pixel, so the second tap's own node is dropped).
    const placing = editor.placing?.kind === 'slider' ? editor.placing : null;
    if (placing && touchedRecently()) {
      const vs = placing.vertices;
      const n = vs.length;
      if (n >= 2 && (vs[n - 1].x !== vs[n - 2].x || vs[n - 1].y !== vs[n - 2].y)) {
        vs.pop();
        if (n >= 3) vs.push({ ...vs[n - 2] });
        editor.emit();
      }
      return;
    }
    if (editor.tool !== 'select') return;
    const t = music.time;
    const hit = this.hitTest(p, t);
    // Like stable, double-clicking a slider end jumps to the end of the slider.
    for (const o of this.visibleObjects(t)) {
      if (o.kind !== 'slider' || this.objectAlpha(o, t) <= 0.05) continue;
      const info = editor.processed.info.get(o.id);
      if (info && dist(p, info.endPos) <= editor.processed.radius && (!hit || hit === o)) {
        music.seek(info.endTime);
        return;
      }
    }
    if (hit) music.seek(hit.time);
  }

  private rightClick(p: Vec2, v: View, t: number) {
    if (editor.placing?.kind === 'slider') {
      // Like stable, the right button ends a slider placed click by click. While the left one drags it out, whose release
      // ends it, it adds a repeat instead.
      if (this.drag?.kind !== 'place' && !touchedRecently()) return this.finishSlider();
      editor.placing.slides += 1;
      editor.emit();
      return;
    }
    if (editor.placing?.kind === 'spinner') {
      // A spinner being dragged out must not be ended by the right button; touch's click-seek-click still is.
      if (this.drag?.kind !== 'place') editor.spinnerClick();
      return;
    }
    // With nothing half-placed, it toggles new combo for the next object, like stable.
    if (editor.tool !== 'select') return editor.toggleNewCombo();
    const sel = this.selectedSlider();
    if (sel) {
      const idx = this.hitControlPoint(p, v, sel);
      if (idx > 0) {
        // Touch: the node's menu (with Delete) rather than deleting it outright.
        if (touchedRecently()) this.openNodeMenu(sel, idx);
        else this.deleteControlPoint(sel, idx);
        return;
      }
      // Touch: a long press on the selected slider's body adds a node (Ctrl+click on desktop).
      if (idx < 0 && touchedRecently() && this.insertControlPoint(sel, p)) return;
    }
    const hit = this.hitTest(p, t);
    if (hit) rightClickObject(hit.id);
    // Touch: holding, then dragging, adds a box to the selection (a plain drag moves what is selected).
    if (touchedRecently() && (!hit || editor.selection.has(hit.id))) this.drag = { kind: 'box', start: p, end: p, additive: true };
  }

  cancel() {
    if (editor.placing) {
      editor.placing = null;
      if (this.drag?.kind === 'place') this.drag = null;
      editor.emit();
      return true;
    }
    return false;
  }

  // ------------------------------------------------------------------ placement

  private placementTime() {
    return Math.round(editor.snap(music.time));
  }

  private placeCircle(p: Vec2) {
    const time = this.placementTime();
    const pos = clampToPlayfield(this.snapHead(p, time));
    const o: HitObject = {
      id: newObjectId(),
      kind: 'circle',
      x: pos.x,
      y: pos.y,
      time,
      newCombo: editor.placement.newCombo,
      comboSkip: 0,
      ...editor.placementSound(),
    };
    editor.addObject(o);
    editor.advanceAfterPlace(o);
  }

  /**
   * Live mapping: a circle at `p` (a tap) or the cursor, on the tick nearest the song's time, with the placement
   * panel's hitsounds and new combo and the usual stack, distance and grid snap (the playhead isn't advanced: it plays).
   */
  liveHit(p?: Vec2) {
    this.placeCircle(p ?? this.hover ?? { x: PLAYFIELD_W / 2, y: PLAYFIELD_H / 2 });
  }

  /** Desktop slider tool: the head is where the pointer went down; a drag's end is the tail, a click goes on with sliderClick. */
  private startSliderDrag(p: Vec2) {
    const time = this.placementTime();
    const pos = clampToPlayfield(this.snapHead(p, time));
    editor.placing = { kind: 'slider', vertices: [pos], time, slides: 1 };
    this.drag = { kind: 'place', from: p, moved: false };
    editor.emit();
  }

  private sliderClick(p: Vec2) {
    const time = this.placementTime();
    const placing = editor.placing?.kind === 'slider' ? editor.placing : null;
    if (!placing) {
      const pos = clampToPlayfield(this.snapHead(p, time));
      editor.placing = { kind: 'slider', vertices: [pos], time, slides: 1 };
      editor.emit();
      return;
    }
    const pos = clampToPlayfield(this.snapNonHead(p));
    const last = placing.vertices[placing.vertices.length - 1];
    if (placing.vertices.length > 1 && dist(last, pos) < 4) {
      // Clicking the last point again makes it a red anchor (or finishes if it already is one).
      const prev = placing.vertices[placing.vertices.length - 2];
      if (prev.x === last.x && prev.y === last.y) {
        placing.vertices.pop();
        this.finishSlider();
        return;
      }
      placing.vertices.push({ ...last });
    } else if (dist(last, pos) >= 1) {
      placing.vertices.push(pos);
    }
    editor.emit();
  }

  finishSlider() {
    const placing = editor.placing?.kind === 'slider' ? editor.placing : null;
    if (!placing) return;
    editor.placing = null;
    // The preview runs to the cursor, so finishing keeps that point (what you see is what you get).
    if (this.hover) {
      const pos = clampToPlayfield(this.snapNonHead(this.hover));
      if (dist(placing.vertices[placing.vertices.length - 1], pos) >= 4) placing.vertices.push(pos);
    }
    if (placing.vertices.length < 2) {
      editor.emit();
      return;
    }
    const shape = {
      id: newObjectId(),
      time: placing.time,
      vertices: placing.vertices,
      slides: placing.slides,
      newCombo: editor.placement.newCombo,
      ...editor.placementSound(),
    };
    const s = sliderFromShape(editor.bm, shape, editor.beatDivisor);
    if (!s) {
      editor.emit();
      return;
    }
    editor.addObject(s);
    editor.advanceAfterPlace(s);
  }

  /**
   * Desktop spinner tool: the pointer went down at the spinner's start; dragging right sets how long it lasts. One
   * beat's distance in the playfield (the map's own pixels per beat) adds one beat, snapped to the divisor.
   */
  private startSpinnerDrag(p: Vec2) {
    editor.placing = { kind: 'spinner', time: this.placementTime(), end: null };
    this.drag = { kind: 'place', from: p, moved: false };
    editor.emit();
  }

  private spinnerEnd(from: Vec2, to: Vec2): number {
    const p = editor.placing;
    if (p?.kind !== 'spinner') return 0;
    const bm = editor.bm;
    const beat = beatLengthAt(bm, p.time);
    const beats = (to.x - from.x) / Math.max(1, pixelsPerBeat(bm, p.time));
    return Math.round(Math.max(p.time, editor.snap(p.time + beats * beat)));
  }

  private finishSpinnerDrag() {
    const p = editor.placing;
    if (p?.kind !== 'spinner' || p.end === null || !editor.endSpinner(p.end)) {
      editor.placing = null;
      editor.emit();
    }
  }

  // ------------------------------------------------------------------ control point editing

  private openNodeMenu(s: Slider, idx: number) {
    const verts = [{ x: s.x, y: s.y }, ...s.points];
    const q = verts[idx];
    const same = (j: number) => j >= 0 && j < verts.length && j !== idx && verts[j].x === q.x && verts[j].y === q.y;
    const v = this.view;
    nodeMenu.current = {
      sliderId: s.id,
      x: v.ox + q.x * v.scale,
      y: v.oy + q.y * v.scale,
      red: same(idx - 1) || same(idx + 1),
      canDelete: idx > 0 && s.points.length > 1,
      toggleRed: () => {
        this.toggleRedAnchor(s, idx);
        closeNodeMenu();
      },
      remove: () => {
        this.deleteControlPoint(s, idx);
        closeNodeMenu();
      },
    };
    editor.emit();
  }

  private toggleRedAnchor(s: Slider, idx: number) {
    if (idx === 0) return;
    editor.commit(() => {
      const verts = [{ x: s.x, y: s.y }, ...s.points];
      const v = verts[idx];
      const nextSame = idx + 1 < verts.length && verts[idx + 1].x === v.x && verts[idx + 1].y === v.y;
      const prevSame = verts[idx - 1].x === v.x && verts[idx - 1].y === v.y;
      if (nextSame) verts.splice(idx + 1, 1);
      else if (prevSame) verts.splice(idx, 1);
      else if (idx < verts.length - 1) verts.splice(idx, 0, { ...v });
      s.points = verts.slice(1);
      retype(s);
      refitLength(s);
    });
  }

  /** Adds a point where the slider was clicked; `drag` keeps hold of it, as one undo step with its move. */
  private insertControlPoint(s: Slider, p: Vec2, drag = false): boolean {
    const verts = [{ x: s.x, y: s.y }, ...s.points];
    let bestI = -1;
    let bestD = Infinity;
    for (let i = 1; i < verts.length; i++) {
      const d = distToSegment(p, verts[i - 1], verts[i]);
      if (d < bestD) {
        bestD = d;
        bestI = i;
      }
    }
    // Also accept clicks on the rendered body.
    const onBody = getSliderPath(s).points.some((q) => dist(q, p) < editor.processed.radius);
    if (bestI < 0 || (bestD > 12 && !onBody)) return false;
    const insert = () => {
      // Where it was clicked: snapped to the grid, it could land on the next point and turn it red.
      verts.splice(bestI, 0, { x: Math.round(p.x), y: Math.round(p.y) });
      s.points = verts.slice(1);
      // Like stable, an anchor added to a straight slider makes a perfect curve; a fourth one makes it bezier.
      if (s.curveType !== 'C') s.curveType = verts.length === 3 ? 'P' : 'B';
      refitLength(s);
    };
    if (drag && !editor.locked) {
      editor.beginChange();
      insert();
      editor.touch();
      this.drag = { kind: 'point', slider: s, index: bestI, twin: -1, moved: true };
    } else editor.commit(insert);
    return true;
  }

  private deleteControlPoint(s: Slider, idx: number) {
    if (s.points.length <= 1) return;
    editor.commit(() => {
      s.points.splice(idx - 1, 1);
      retype(s);
      refitLength(s);
    });
  }
}

/** After its points change, a slider reaches as far along the new path as whole divisor ticks allow, like stable. */
function refitLength(s: Slider) {
  s.length = 0;
  snapSliderLength(editor.bm, s, editor.beatDivisor);
}

/** The curve type its points call for after an edit. Straight-line and Catmull sliders of old maps stay what they are. */
function retype(s: Slider) {
  if (s.curveType !== 'C' && !(s.curveType === 'L' && s.points.length > 1)) s.curveType = autoCurveType([{ x: s.x, y: s.y }, ...s.points]);
}

function pickEdge(pick: { id: number; edge: number } | null) {
  editor.selectedEdge = pick;
  editor.emit();
}

/** Distance snap's dashed circle: where an object at that time snaps to around the previous one. */
function drawDistanceGuide(ctx: CanvasRenderingContext2D, v: View, ds: { centre: Vec2; radius: number } | null) {
  if (!ds) return;
  const c = toScreen(v, ds.centre);
  ctx.save();
  ctx.strokeStyle = 'rgba(255,255,255,0.35)';
  ctx.setLineDash([6, 6]);
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.arc(c.x, c.y, ds.radius * v.scale, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();
}

/** Puts `o` back where `orig`, its copy from before the drag, was. */
function restorePosition(o: HitObject, orig: HitObject) {
  o.x = orig.x;
  o.y = orig.y;
  if (o.kind === 'slider' && orig.kind === 'slider') o.points = orig.points.map((q) => ({ ...q }));
}

/** The dashed selection box through the scale handles (hs[0] top left, hs[7] bottom right) and the rotate handle on its stem. */
function drawTransformBox(ctx: CanvasRenderingContext2D, hs: Handle[]) {
  const size = touchedRecently() ? 14 : 8;
  const [tl, br, rot] = [hs[0], hs[7], hs[8]];
  const stem = rot.y < tl.y ? hs[1] : hs[6];
  ctx.save();
  ctx.strokeStyle = 'rgba(255,255,255,0.5)';
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 4]);
  ctx.strokeRect(tl.x, tl.y, br.x - tl.x, br.y - tl.y);
  ctx.beginPath();
  ctx.moveTo(stem.x, stem.y);
  ctx.lineTo(rot.x, rot.y);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.fillStyle = '#fff';
  ctx.strokeStyle = '#000';
  for (const h of hs.slice(0, 8)) {
    ctx.fillRect(h.x - size / 2, h.y - size / 2, size, size);
    ctx.strokeRect(h.x - size / 2, h.y - size / 2, size, size);
  }
  ctx.beginPath();
  ctx.arc(rot.x, rot.y, size * 0.65, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

function distToSegment(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  if (l2 === 0) return dist(p, a);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2));
  return dist(p, { x: a.x + t * dx, y: a.y + t * dy });
}

/** First index whose object starts at or after `time`; the beatmap's objects are sorted by time. */
function firstAtOrAfter(objs: HitObject[], time: number): number {
  let lo = 0;
  let hi = objs.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (objs[mid].time < time) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Whether the objects are still in time order: a drag that moves them in time sorts the array only when it ends. */
function ascendingByTime(objs: HitObject[]): boolean {
  for (let i = 1; i < objs.length; i++) if (objs[i].time < objs[i - 1].time) return false;
  return true;
}
