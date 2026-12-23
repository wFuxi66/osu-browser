// osu!taiko compose surface: a horizontal drum lane; notes are placed at the current (snapped) time.
import { music } from '../../audio/music';
import { getSliderPath } from '../../osu/curves';
import { objectEndTime, redLineAt, svAt, tickColour } from '../../osu/timing';
import { defaultSample, newObjectId, type HitObject } from '../../osu/types';
import { editor, shiftObjectTime, snapSliderLength } from '../store';
import { beatTicks } from './scrolling';
import { rightClickObject } from './rightClickObject';
import type { Modifiers } from './snapping';
import type { PlayfieldMode } from './types';

const isKat = (o: HitObject) => (o.hitSound & (2 | 8)) !== 0;
const isBig = (o: HitObject) => (o.hitSound & 4) !== 0;

export class TaikoMode implements PlayfieldMode {
  mods: Modifiers = { shift: false, alt: false, ctrl: false };
  private w = 0;
  /** Left edge of the lane, clear of the toolbox. */
  private x0 = 0;
  private laneY = 0;
  private laneH = 120;
  private hitX = 0;
  private box: { x0: number; x1: number; additive: boolean } | null = null;
  /** Selected notes being dragged along the lane: `anchor` is the pressed note's time before the drag. */
  private move: { x0: number; anchor: number; originals: Map<number, HitObject>; moved: boolean } | null = null;
  private hover = false;

  layout(w: number, h: number) {
    // The stage is a 768-osu!pixel tall screen; keep the lane between the toolbox (84) and the toggles (76).
    const u = h / 768;
    this.x0 = 86 * u;
    this.w = w - 78 * u;
    this.laneH = Math.min(150, h * 0.22);
    this.laneY = h * 0.42 - this.laneH / 2;
    this.hitX = this.x0 + Math.max(60, this.laneH * 0.75);
  }

  private speed(time: number) {
    const bm = editor.bm;
    // Taiko scroll speed follows BPM and SV: (slider px per beat) / (ms per beat), scaled to the lane.
    const pxPerBeat = bm.difficulty.sliderMultiplier * 100 * svAt(bm, time);
    return (pxPerBeat / Math.max(1, redLineAt(bm, time).beatLength)) * (this.laneH / 120) * 0.9;
  }

  private xAt(time: number, t: number) {
    return this.hitX + (time - t) * this.speed(time);
  }

  draw(ctx: CanvasRenderingContext2D, t: number) {
    const bm = editor.bm;
    const r = this.laneH * 0.28;
    ctx.save();
    ctx.fillStyle = 'rgba(0,0,0,0.7)';
    ctx.fillRect(this.x0, this.laneY, this.w - this.x0, this.laneH);
    ctx.strokeStyle = 'rgba(255,255,255,0.25)';
    ctx.strokeRect(this.x0, this.laneY, this.w - this.x0, this.laneH);
    ctx.beginPath();
    ctx.rect(this.x0, this.laneY - this.laneH, this.w - this.x0, this.laneH * 3);
    ctx.clip();
    const cy = this.laneY + this.laneH / 2;

    // Bar lines across the lane and beat snap ticks along its bottom, each from its own red line. Every time scrolls at
    // its own BPM and SV, so the slowest section says how far from the playhead can still be on screen.
    let slowest = this.speed(t);
    for (const tp of bm.timingPoints) slowest = Math.min(slowest, this.speed(tp.time));
    slowest = Math.max(0.01, slowest);
    ctx.lineWidth = 1;
    for (const { time, d, bar } of beatTicks(bm, editor.beatDivisor, t - (this.hitX - this.x0) / slowest, t + (this.w - this.hitX) / slowest)) {
      const x = this.xAt(time, t);
      if (x < this.x0 || x > this.w) continue;
      ctx.strokeStyle = bar ? 'rgba(255,255,255,0.35)' : tickColour(d);
      ctx.globalAlpha = bar ? 1 : 0.6;
      ctx.beginPath();
      ctx.moveTo(x, bar ? this.laneY : this.laneY + this.laneH * 0.85);
      ctx.lineTo(x, this.laneY + this.laneH);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;

    // Hit target
    ctx.strokeStyle = 'rgba(255,255,255,0.6)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(this.hitX, cy, r * 1.05, 0, Math.PI * 2);
    ctx.stroke();

    const objs = bm.hitObjects;
    for (let i = objs.length - 1; i >= 0; i--) this.drawObject(ctx, objs[i], t, cy, r);
    // The note a click would place, at the playhead (don or kat and its size from the hitsound toggles).
    const preview = this.hover && !this.move && !editor.placing ? this.newObject(-1) : null;
    if (preview) {
      ctx.globalAlpha = 0.45;
      this.drawObject(ctx, preview, t, cy, r);
      ctx.globalAlpha = 1;
    }
    if (this.box) {
      ctx.fillStyle = 'rgba(255,255,255,0.1)';
      ctx.fillRect(Math.min(this.box.x0, this.box.x1), this.laneY, Math.abs(this.box.x1 - this.box.x0), this.laneH);
    }
    ctx.restore();
  }

  private drawObject(ctx: CanvasRenderingContext2D, o: HitObject, t: number, cy: number, r: number) {
    const x0 = this.xAt(o.time, t);
    const x1 = this.xAt(objectEndTime(editor.bm, o), t);
    if (x1 < -r * 2 || x0 > this.w + r * 2) return;
    const big = isBig(o) ? 1.45 : 1;
    if (o.kind === 'slider') {
      ctx.fillStyle = '#fcb806';
      ctx.beginPath();
      ctx.arc(x1, cy, r * 0.85 * big, -Math.PI / 2, Math.PI / 2);
      ctx.lineTo(x0, cy + r * 0.85 * big);
      ctx.arc(x0, cy, r * 0.85 * big, Math.PI / 2, -Math.PI / 2);
      ctx.closePath();
      ctx.fill();
    } else if (o.kind === 'spinner') {
      ctx.fillStyle = '#7a7a7a';
      ctx.fillRect(x0, cy - 4, Math.max(0, x1 - x0), 8);
      ctx.fillStyle = '#ddd';
      ctx.beginPath();
      ctx.arc(x0, cy, r * 1.1, 0, Math.PI * 2);
      ctx.fill();
      return;
    } else {
      ctx.fillStyle = isKat(o) ? '#448aca' : '#eb452c';
      ctx.beginPath();
      ctx.arc(x0, cy, r * big, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = r * 0.12;
      ctx.stroke();
    }
    if (editor.selection.has(o.id)) {
      ctx.strokeStyle = '#ffd400';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(x0, cy, r * big * 1.15, 0, Math.PI * 2);
      ctx.stroke();
    }
  }

  private hitTest(x: number, y: number, t: number): HitObject | null {
    if (y < this.laneY || y > this.laneY + this.laneH) return null;
    const r = this.laneH * 0.28;
    let best: HitObject | null = null;
    let bestD = Infinity;
    for (const o of editor.bm.hitObjects) {
      const x0 = this.xAt(o.time, t);
      const x1 = this.xAt(objectEndTime(editor.bm, o), t);
      const d = x < x0 ? x0 - x : x > x1 ? x - x1 : 0;
      if (d <= r && d < bestD) {
        bestD = d;
        best = o;
      }
    }
    return best;
  }

  pointerDown(x: number, y: number, button: number) {
    const t = music.time;
    const hit = this.hitTest(x, y, t);
    if (button === 2) {
      if (editor.placing?.kind === 'spinner') editor.spinnerClick();
      else if (hit) rightClickObject(hit.id);
      // Like stable: the right button starts or ends a spinner, and toggles new combo while placing other objects.
      else if (editor.tool === 'spinner') editor.spinnerClick();
      else if (editor.tool !== 'select') editor.toggleNewCombo();
      return;
    }
    if (button !== 0) return;
    if (editor.tool === 'select') {
      if (hit) {
        if (this.mods.ctrl || this.mods.shift) {
          editor.toggleSelect(hit.id);
          return;
        }
        if (!editor.selection.has(hit.id)) editor.select([hit.id]);
        if (editor.locked) return;
        const originals = new Map<number, HitObject>();
        for (const o of editor.selectedObjects) originals.set(o.id, structuredClone(o));
        editor.beginChange();
        this.move = { x0: x, anchor: hit.time, originals, moved: false };
      } else {
        this.box = { x0: x, x1: x, additive: this.mods.ctrl || this.mods.shift };
        if (!this.box.additive) editor.clearSelection();
      }
      return;
    }
    this.place();
  }

  /** What a click places at the playhead with the current tool and hitsound toggles (spinners are clicked out). */
  private newObject(id = newObjectId()): HitObject | null {
    const time = Math.round(editor.snap(music.time));
    const pl = editor.placement;
    const sample = defaultSample();
    sample.normalSet = pl.normalSet;
    sample.additionSet = pl.additionSet;
    const hitSound = (pl.whistle ? 2 : 0) | (pl.finish ? 4 : 0) | (pl.clap ? 8 : 0);
    const base = { id, x: 256, y: 192, time, newCombo: pl.newCombo, comboSkip: 0, hitSound, sample };
    const bm = editor.bm;
    if (editor.tool === 'circle') return { ...base, kind: 'circle' as const };
    if (editor.tool !== 'slider') return null;
    const len = bm.difficulty.sliderMultiplier * 100 * svAt(bm, time);
    const s = {
      ...base,
      kind: 'slider' as const,
      curveType: 'L' as const,
      points: [{ x: 256 + Math.round(len), y: 192 }],
      slides: 1,
      length: len,
      edgeSounds: [hitSound, hitSound],
      edgeSets: [{ normal: 0 as const, addition: 0 as const }, { normal: 0 as const, addition: 0 as const }],
    };
    s.length = getSliderPath({ ...s, length: 0 }).rawLength;
    snapSliderLength(bm, s, editor.beatDivisor);
    return s;
  }

  private place() {
    if (editor.tool === 'spinner') return editor.spinnerClick();
    const o = this.newObject();
    if (!o) return;
    editor.addObject(o);
    editor.advanceAfterPlace(o);
  }

  pointerMove(x: number) {
    this.hover = true;
    const t = music.time;
    const m = this.move;
    if (m) {
      // Along the lane in the pressed note's own scroll speed, snapped to the beat divisor (Shift: unsnapped).
      const raw = m.anchor + (x - m.x0) / this.speed(m.anchor);
      const target = Math.round(this.mods.shift ? raw : editor.snap(raw));
      const delta = target - m.anchor;
      for (const o of editor.bm.hitObjects) {
        const orig = m.originals.get(o.id);
        if (!orig) continue;
        o.time = orig.time;
        if ((o.kind === 'spinner' || o.kind === 'hold') && 'endTime' in orig) o.endTime = orig.endTime;
        shiftObjectTime(o, delta);
      }
      if (delta !== 0) m.moved = true;
      editor.touch();
      return;
    }
    if (!this.box) return;
    this.box.x1 = x;
    const a = Math.min(this.box.x0, this.box.x1);
    const b = Math.max(this.box.x0, this.box.x1);
    editor.select(
      editor.bm.hitObjects.filter((o) => {
        const ox = this.xAt(o.time, t);
        return ox >= a && ox <= b;
      }).map((o) => o.id),
      this.box.additive,
    );
  }

  pointerUp() {
    this.box = null;
    const m = this.move;
    this.move = null;
    if (!m) return;
    if (m.moved) editor.endChange();
    else editor.cancelChange();
  }

  pointerLeave() {
    this.hover = false;
  }

  doubleClick(x: number, y: number) {
    const hit = this.hitTest(x, y, music.time);
    if (hit) music.seek(hit.time);
  }

  cancel() {
    if (!editor.placing) return false;
    editor.placing = null;
    editor.emit();
    return true;
  }
}
