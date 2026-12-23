import { useEffect, useRef } from 'react';
import { music } from '../../audio/music';
import { waveformFor, WAVEFORM_BUCKET_MS } from '../../audio/waveform';
import { comboColourIndex } from '../../osu/processing';
import { beatLengthAt, objectEndTime, pixelsPerBeat, sliderSpanDuration, snapTime, tickColour, tickDivisorOf } from '../../osu/timing';
import { SAMPLE_SET_NAMES, type HitObject, type Rgb, type SampleSet, type TimingPoint } from '../../osu/types';
import { comboColours, skins } from '../../skin/skin';
import { breakRoom, MIN_BREAK } from '../breaks';
import { onFrame } from '../playback';
import { fitCanvas } from './fitCanvas';
import { drawHitCircle, rgba, shade } from '../render/draw';
import { editor, shiftObjectTime } from '../store';
import { fmt } from '../../osu/info';
import { attachTouch, TAP_SLOP, touchMods, touchedRecently, undoTap } from '../../ui/touch';

/** Object row geometry as fractions of the timeline height. */
const OBJ_R = 0.32;
const OBJ_Y = 0.5;

type Drag =
  | { kind: 'move'; startTime: number; anchorTime: number; originals: Map<number, HitObject>; moved: boolean }
  | { kind: 'end'; obj: HitObject; original: HitObject; moved: boolean }
  // `base` is the selection the box adds to; `toggle` is the object a long press toggles if the finger doesn't move.
  | { kind: 'box'; t0: number; t1: number; base: number[]; x0?: number; toggle?: number }
  | { kind: 'scrub' }
  // A break's start or end edge, kept between `from` and `to` (the surrounding objects and breaks).
  | { kind: 'break'; index: number; edge: 'start' | 'end'; from: number; to: number; moved: boolean }
  | { kind: 'pan'; x0: number; t0: number; resume: boolean; samples: { x: number; t: number }[] };

/** How fast a flung timeline slows down (ms time constant), and the release speed (px/ms) below which it doesn't fling. */
const FLING_DECAY_MS = 325;
const FLING_MIN_V = 0.25;

type Mods = { ctrl: boolean; shift: boolean };

export function Timeline() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const dragRef = useRef<Drag | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current!;
    const ctx = canvas.getContext('2d')!;
    let w = 0;
    let h = 0;
    const ro = fitCanvas(canvas, ctx, (cw, ch) => ([w, h] = [cw, ch]));

    const off = onFrame((t) => {
      if (!editor.hasProject || w === 0) return;
      drawTimeline(ctx, w, h, t, dragRef.current);
    });

    const pxPerMs = () => (w / 5000) * editor.shownZoom;
    const timeAt = (x: number) => music.time + (x - w / 2) / pxPerMs();
    const local = (e: PointerEvent | MouseEvent) => {
      const r = canvas.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };

    type Hit = { obj: HitObject; part: 'body' | 'end' | 'edge'; edge?: number };
    const hitTest = (x: number, y: number, among?: (o: HitObject) => boolean): Hit | null => {
      const bm = editor.bm;
      const t = music.time;
      const ppm = pxPerMs();
      // A fingertip gets a wider target, and any height on the strip: it is too short to aim at the objects' row.
      const touch = touchedRecently();
      const r = touch ? Math.max(h * OBJ_R * 2, 20) : h * OBJ_R;
      const cy = h * OBJ_Y;
      if (!touch && Math.abs(y - cy) > r * 1.3) return null;
      // The closest head, tail or repeat wins: with the wider target, neighbours in a stream overlap.
      let best: Hit | null = null;
      let bestD = Infinity;
      const consider = (d: number, hit: Hit) => {
        if (d > bestD) return;
        bestD = d;
        best = hit;
      };
      for (const o of bm.hitObjects) {
        const x0 = w / 2 + (o.time - t) * ppm;
        const end = objectEndTime(bm, o);
        const x1 = w / 2 + (end - t) * ppm;
        if (x1 < x - r || x0 > x + r || (among && !among(o))) continue;
        if (o.kind !== 'circle' && Math.abs(x - x1) <= r) consider(Math.abs(x - x1), { obj: o, part: 'end', edge: o.kind === 'slider' ? o.slides : undefined });
        else if (Math.abs(x - x0) <= r) consider(Math.abs(x - x0), { obj: o, part: 'body', edge: 0 });
        else if (x >= x0 && x <= x1) {
          let hit: Hit = { obj: o, part: 'body' };
          if (o.kind === 'slider') {
            const span = sliderSpanDuration(bm, o);
            for (let i = 1; i < o.slides; i++) {
              const xe = w / 2 + (o.time + span * i - t) * ppm;
              if (Math.abs(x - xe) <= r * 0.6) hit = { obj: o, part: 'edge', edge: i };
            }
          }
          consider(r, hit);
        }
      }
      return best;
    };

    /** The break edge within reach of `x`, if any. */
    const breakEdgeAt = (x: number) => {
      const t = music.time;
      const ppm = pxPerMs();
      let best: { index: number; edge: 'start' | 'end' } | null = null;
      let bestD = touchedRecently() ? 14 : 5;
      editor.bm.events.breaks.forEach((br, index) => {
        for (const edge of ['start', 'end'] as const) {
          const d = Math.abs(x - (w / 2 + (br[edge] - t) * ppm));
          if (d > bestD) continue;
          bestD = d;
          best = { index, edge };
        }
      });
      return best as { index: number; edge: 'start' | 'end' } | null;
    };

    /** Starts dragging the break edge under `x`, like stable; an object in its row wins on a mouse. Returns whether it did. */
    const grabBreak = (x: number, y: number) => {
      if (editor.screen !== 'compose') return false;
      const at = breakEdgeAt(x);
      if (!at || (!touchedRecently() && Math.abs(y - h * OBJ_Y) <= h * OBJ_R && hitTest(x, y))) return false;
      const bm = editor.bm;
      const brs = bm.events.breaks;
      const br = brs[at.index];
      const room = breakRoom(bm, at.edge === 'start' ? br.end : br.start);
      if (!room) return false;
      const from = Math.max(0, room.from, brs[at.index - 1]?.end ?? 0);
      const to = Math.min(room.to, brs[at.index + 1]?.start ?? Infinity, music.duration || Infinity);
      editor.beginChange();
      dragRef.current = { kind: 'break', ...at, from, to, moved: false };
      return true;
    };

    const modsOf = (e: PointerEvent): Mods => {
      const t = touchMods.get();
      return { ctrl: e.ctrlKey || e.metaKey || t.ctrl, shift: e.shiftKey || t.shift };
    };

    const onDown = (e: PointerEvent) => {
      stopFling();
      if (!editor.hasProject || e.pointerType === 'touch') return;
      if (e.button === 0) canvas.setPointerCapture(e.pointerId);
      const { x, y } = local(e);
      if (editor.screen === 'compose') editor.leavePlacement(true);
      if (e.button === 0 && grabBreak(x, y)) return;
      pressAt(x, y, e.button, modsOf(e));
    };

    const pressAt = (x: number, y: number, button: number, m: Mods, hit = editor.screen === 'timing' ? null : hitTest(x, y)) => {
      // The timing view's timeline only seeks.
      if (editor.screen === 'timing') {
        if (button !== 0) return;
        dragRef.current = { kind: 'scrub' };
        music.seek(Math.round(snapTime(editor.bm, timeAt(x), editor.beatDivisor)));
        return;
      }
      if (button === 2) {
        if (hit) editor.deleteObject(hit.obj.id);
        else {
          // Right-click on a break removes it.
          const t = timeAt(x);
          const i = editor.bm.events.breaks.findIndex((br) => t >= br.start && t <= br.end);
          if (i >= 0) editor.commit((b) => b.events.breaks.splice(i, 1));
        }
        return;
      }
      if (button !== 0) return;
      const ctrl = m.ctrl;
      if (!hit) {
        if (!ctrl && !m.shift) editor.clearSelection();
        dragRef.current = { kind: 'box', t0: timeAt(x), t1: timeAt(x), base: [...editor.selection] };
        return;
      }
      if (ctrl) {
        editor.toggleSelect(hit.obj.id);
        return;
      }
      const alreadySelected = editor.selection.has(hit.obj.id);
      if (!alreadySelected) editor.select([hit.obj.id]);
      // Clicking an edge of an already selected slider targets that edge for hitsounding.
      // Clicking its body targets the whole slider again.
      if (alreadySelected && hit.obj.kind === 'slider' && editor.selection.size === 1) {
        editor.selectedEdge = hit.edge === undefined ? null : { id: hit.obj.id, edge: hit.edge };
        editor.emit();
      }
      if (editor.locked) return;
      if (hit.part === 'end') {
        editor.beginChange();
        dragRef.current = { kind: 'end', obj: hit.obj, original: structuredClone(hit.obj), moved: false };
      } else {
        const originals = new Map<number, HitObject>();
        for (const o of editor.selectedObjects) originals.set(o.id, structuredClone(o));
        editor.beginChange();
        dragRef.current = { kind: 'move', startTime: timeAt(x), anchorTime: hit.obj.time, originals, moved: false };
      }
    };

    const onMove = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return;
      const { x } = local(e);
      if (!dragRef.current) canvas.style.cursor = editor.screen === 'compose' && breakEdgeAt(x) ? 'ew-resize' : '';
      dragTo(x, modsOf(e).shift);
    };

    const dragTo = (x: number, shift: boolean) => {
      const d = dragRef.current;
      if (!d) return;
      const bm = editor.bm;
      const raw = timeAt(x);
      const snap = (t: number) => (shift ? Math.round(t) : Math.round(snapTime(bm, t, editor.beatDivisor)));
      if (d.kind === 'pan') {
        // The strip follows the finger exactly; it lands on a tick when let go (see settle).
        const now = performance.now();
        d.samples.push({ x, t: now });
        while (d.samples.length > 2 && now - d.samples[0].t > 100) d.samples.shift();
        music.seek(Math.round(Math.max(0, d.t0 - (x - d.x0) / pxPerMs())));
      } else if (d.kind === 'break') {
        const br = bm.events.breaks[d.index];
        const t = Math.min(Math.max(snap(raw), d.from), d.to);
        if (d.edge === 'start') br.start = Math.ceil(Math.min(t, br.end));
        else br.end = Math.floor(Math.max(t, br.start));
        d.moved = true;
        editor.touch();
      } else if (d.kind === 'scrub') {
        // Seeking already happened on press; moving the strip under the cursor would run away.
      } else if (d.kind === 'box') {
        if (d.toggle !== undefined) {
          if (Math.abs(x - d.x0!) <= TAP_SLOP) return;
          d.toggle = undefined;
        }
        d.t1 = raw;
        const a = Math.min(d.t0, d.t1);
        const b = Math.max(d.t0, d.t1);
        editor.select([...d.base, ...bm.hitObjects.filter((o) => o.time >= a && o.time <= b).map((o) => o.id)]);
      } else if (d.kind === 'move') {
        const target = snap(d.anchorTime + (raw - d.startTime));
        const delta = target - d.anchorTime;
        for (const o of bm.hitObjects) {
          const orig = d.originals.get(o.id);
          if (!orig) continue;
          o.time = orig.time;
          if ((o.kind === 'spinner' || o.kind === 'hold') && 'endTime' in orig) o.endTime = orig.endTime;
          shiftObjectTime(o, delta);
        }
        if (delta !== 0) d.moved = true;
        editor.touch();
      } else if (d.kind === 'end') {
        const o = d.obj;
        const target = snap(raw);
        if (o.kind === 'spinner' || o.kind === 'hold') {
          o.endTime = Math.max(o.time + 1, target);
          d.moved = true;
        } else if (o.kind === 'slider' && d.original.kind === 'slider') {
          if (bm.general.mode === 1) {
            // Taiko drumrolls: change the length.
            // To the nearest tick: times are rounded to 1ms, so rounding down could lose the tick under the cursor.
            const div = editor.beatDivisor;
            const ticks = Math.max(1, Math.round(((target - o.time) / o.slides / beatLengthAt(bm, o.time)) * div));
            o.length = Number(((ticks * pixelsPerBeat(bm, o.time)) / div).toFixed(6));
            o.points = [{ x: o.x + Math.round(o.length), y: o.y }];
          } else {
            // Dragging the tail adds/removes repeats, like stable.
            const span = sliderSpanDuration(bm, o);
            const slides = Math.max(1, Math.round((target - o.time) / Math.max(1, span)));
            if (slides !== o.slides) {
              const es = d.original.edgeSounds;
              const ss = d.original.edgeSets;
              o.slides = slides;
              o.edgeSounds = Array.from({ length: slides + 1 }, (_, i) => es[Math.min(i, es.length - 1)] ?? 0);
              o.edgeSets = Array.from({ length: slides + 1 }, (_, i) => ({ ...(ss[Math.min(i, ss.length - 1)] ?? { normal: 0, addition: 0 }) }));
            }
          }
          d.moved = true;
        }
        editor.touch();
      }
    };

    /** Ends the drag; a pan let go while moving keeps gliding when `fling` is set. */
    const finish = (fling: boolean) => {
      const d = dragRef.current;
      dragRef.current = null;
      if (!d) return;
      if (d.kind === 'break') {
        const brs = editor.bm.events.breaks;
        // A break dragged shorter than stable's minimum (e.g. one edge onto the other) is removed.
        if (d.moved && brs[d.index].end - brs[d.index].start < MIN_BREAK) brs.splice(d.index, 1);
        if (d.moved) editor.endChange();
        else editor.cancelChange();
      } else if (d.kind === 'move' || d.kind === 'end') {
        if (d.moved) editor.endChange();
        else editor.cancelChange();
      } else if (d.kind === 'box' && d.toggle !== undefined) {
        editor.toggleSelect(d.toggle);
      } else if (d.kind === 'pan' && d.resume) {
        void music.play();
      } else if (d.kind === 'pan') {
        const s = d.samples;
        const a = s[0];
        const b = s[s.length - 1];
        const v = fling && b && b !== a && performance.now() - b.t < 60 ? (b.x - a.x) / Math.max(1, b.t - a.t) : 0;
        if (Math.abs(v) >= FLING_MIN_V && !music.playing) startFling(v);
        else settle();
      }
    };
    const onUp = () => finish(false);

    /** Eases the paused timeline onto the nearest tick, unless Shift (no snapping) is held. */
    const settle = () => {
      if (music.playing || touchMods.get().shift) return;
      music.seek(Math.round(snapTime(editor.bm, music.time, editor.beatDivisor)), true);
    };

    let fling = 0;
    const stopFling = () => {
      cancelAnimationFrame(fling);
      fling = 0;
    };
    /** Keeps the timeline moving at `v` px/ms after the finger leaves it, slowing down until it stops. */
    const startFling = (v: number) => {
      let pos = music.time;
      let last = performance.now();
      const step = (now: number) => {
        const dt = Math.min(50, now - last);
        last = now;
        v *= Math.exp(-dt / FLING_DECAY_MS);
        pos -= (v * dt) / pxPerMs();
        const end = music.duration || Infinity;
        const hitEdge = pos <= 0 || pos >= end;
        pos = Math.max(0, Math.min(pos, end));
        music.seek(Math.round(pos));
        if (music.playing) return void (fling = 0);
        if (hitEdge || Math.abs(v) < 0.03) {
          fling = 0;
          settle();
          return;
        }
        fling = requestAnimationFrame(step);
      };
      fling = requestAnimationFrame(step);
    };

    const onDbl = (e: MouseEvent) => {
      if (touchedRecently()) return;
      const { x, y } = local(e);
      seekAt(x, y);
    };

    const seekAt = (x: number, y: number) => {
      const hit = hitTest(x, y);
      if (hit) music.seek(hit.obj.time);
      else music.seek(Math.round(snapTime(editor.bm, timeAt(x), editor.beatDivisor)));
    };

    // Touch: a tap selects one object (or toggles it with Multi-select on), dragging scrolls the timeline (and flings
    // it) unless it starts on a selected object, which moves the selection, a long press adds to the selection
    // (the object under the finger, or a box when the finger then drags), and a pinch zooms. Objects are close
    // together under a fingertip, so dragging only grabs what is already selected.
    let zoom0 = 1;
    const detachTouch = attachTouch(canvas, {
      press: (x, y, kind) => {
        if (!editor.hasProject) return;
        const m = { ...touchMods.get() };
        if (kind === 'tap' && editor.screen === 'compose') editor.leavePlacement(true);
        const timing = editor.screen === 'timing';
        if (kind === 'long' && !timing) {
          const t0 = timeAt(x);
          dragRef.current = { kind: 'box', t0, t1: t0, base: [...editor.selection], x0: x, toggle: hitTest(x, y)?.obj.id };
        } else if (kind === 'drag') {
          const grab = timing ? null : hitTest(x, y, (o) => editor.selection.has(o.id));
          if (grab) pressAt(x, y, 0, m, grab);
          else if (grabBreak(x, y)) return;
          else {
            // The song waits while the strip is held: playing on would pull it away from the finger.
            const resume = music.playing;
            if (resume) music.pause();
            dragRef.current = { kind: 'pan', x0: x, t0: music.time, resume, samples: [{ x, t: performance.now() }] };
          }
        } else pressAt(x, y, 0, m);
      },
      move: (x) => dragTo(x, touchMods.get().shift),
      release: () => finish(true),
      doubleTap: (x, y) => editor.hasProject && seekAt(x, y),
      multiTap: (n) => editor.hasProject && undoTap(n, () => editor.undo(), () => editor.redo()),
      pinch: {
        start: () => {
          finish(false);
          zoom0 = editor.shownZoom;
        },
        update: (_dx, scale) => editor.hasProject && editor.setTimelineZoom(zoom0 * scale),
        end: () => {},
      },
    });

    canvas.addEventListener('pointerdown', onDown);
    canvas.addEventListener('pointermove', onMove);
    canvas.addEventListener('pointerup', onUp);
    canvas.addEventListener('pointercancel', onUp);
    canvas.addEventListener('dblclick', onDbl);
    canvas.addEventListener('wheel', stopFling, { passive: true });
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    return () => {
      off();
      stopFling();
      ro.disconnect();
      detachTouch();
      canvas.removeEventListener('pointerdown', onDown);
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerup', onUp);
      canvas.removeEventListener('pointercancel', onUp);
      canvas.removeEventListener('dblclick', onDbl);
      canvas.removeEventListener('wheel', stopFling);
    };
  }, []);

  return <canvas ref={canvasRef} className="timeline-canvas" data-wheel="timeline" />;
}

function drawWaveform(ctx: CanvasRenderingContext2D, w: number, h: number, tStart: number, ppm: number) {
  const wf = waveformFor(music.blob!);
  if (!wf) return;
  const { peaks } = wf;
  const mid = h / 2;
  ctx.fillStyle = 'rgba(102,204,255,0.22)';
  ctx.beginPath();
  for (let x = 0; x < w; x++) {
    const a = Math.floor((tStart + x / ppm) / WAVEFORM_BUCKET_MS);
    const b = Math.max(a + 1, Math.floor((tStart + (x + 1) / ppm) / WAVEFORM_BUCKET_MS));
    let m = 0;
    for (let i = Math.max(0, a); i < Math.min(peaks.length, b); i++) if (peaks[i] > m) m = peaks[i];
    if (m > 0) ctx.rect(x, mid - m * mid * 0.9, 1, m * h * 0.9);
  }
  ctx.fill();
}


function drawTimeline(ctx: CanvasRenderingContext2D, w: number, h: number, t: number, drag: Drag | null) {
  const bm = editor.bm;
  const ppm = (w / 5000) * editor.shownZoom;
  const tStart = t - w / 2 / ppm;
  const tEnd = t + w / 2 / ppm;
  const X = (time: number) => w / 2 + (time - t) * ppm;
  const timingView = editor.screen === 'timing';
  ctx.clearRect(0, 0, w, h);

  // Kiai and break shading; a run of kiai points is one section.
  const tps = bm.timingPoints;
  ctx.fillStyle = 'rgba(255,140,0,0.12)';
  for (let i = 0; i < tps.length; i++) {
    if (!tps[i].kiai) continue;
    let j = i + 1;
    while (j < tps.length && tps[j].kiai) j++;
    const a = X(tps[i].time);
    ctx.fillRect(a, 0, X(j < tps.length ? tps[j].time : music.duration || tEnd) - a, h);
    i = j;
  }
  bm.events.breaks.forEach((br, i) => {
    const a = X(br.start);
    const b = X(br.end);
    // Red while a dragged break is too short to keep.
    ctx.fillStyle = drag?.kind === 'break' && drag.index === i && br.end - br.start < MIN_BREAK ? 'rgba(255,70,70,0.18)' : 'rgba(255,255,255,0.08)';
    ctx.fillRect(a, 0, b - a, h);
    if (timingView) return;
    // Its edges, which drag.
    ctx.fillStyle = 'rgba(255,255,255,0.35)';
    ctx.fillRect(a - 1, 0, 2, h);
    ctx.fillRect(b - 1, 0, 2, h);
  });

  if (editor.prefs.showWaveform && music.blob) drawWaveform(ctx, w, h, tStart, ppm);

  // Baseline and divisor ticks rising from it, coloured by snap like stable.
  const base = h - 1.5;
  ctx.fillStyle = 'rgba(255,255,255,0.8)';
  ctx.fillRect(0, base, w, 1.5);
  const divisor = editor.beatDivisor;
  const reds = tps.filter((p) => p.uninherited);
  for (let i = 0; i < reds.length; i++) {
    const red = reds[i];
    const segEnd = reds[i + 1]?.time ?? Infinity;
    const step = red.beatLength / divisor;
    if (!(step > 0)) continue;
    const from = Math.max(tStart, i === 0 ? -Infinity : red.time);
    const to = Math.min(tEnd, segEnd - 1);
    if (from > to) continue;
    const perBar = divisor * red.meter;
    for (let k = Math.ceil((from - red.time) / step); red.time + k * step <= to; k++) {
      const x = X(red.time + k * step);
      const kk = ((k % perBar) + perBar) % perBar;
      const d = tickDivisorOf(kk, divisor);
      const isBar = kk === 0 && !(k === 0 && red.omitFirstBarLine);
      const len = isBar ? h * 0.3 : d === 1 ? h * 0.22 : d === 2 ? h * 0.16 : h * 0.11;
      ctx.strokeStyle = tickColour(d);
      ctx.lineWidth = isBar ? 2 : 1.25;
      ctx.beginPath();
      ctx.moveTo(x, base);
      ctx.lineTo(x, base - len);
      ctx.stroke();
    }
  }

  if (timingView) drawTimingFlags(ctx, h, tps, X, w);
  else {
    // Timing points as short marks along the top.
    for (const tp of tps) {
      const x = X(tp.time);
      if (x < -2 || x > w + 2) continue;
      ctx.strokeStyle = tp.uninherited ? '#ff3c3c' : '#46d246';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h * 0.12);
      ctx.stroke();
    }
  }
  // Bookmarks stand taller than any beat tick, with a flag, so they don't read as a blue 1/4 tick.
  for (const b of bm.editor.bookmarks) {
    const x = X(b);
    ctx.strokeStyle = '#4aa8ff';
    ctx.fillStyle = '#4aa8ff';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x, h * 0.45);
    ctx.lineTo(x, h);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(x - 5, h * 0.45);
    ctx.lineTo(x + 5, h * 0.45);
    ctx.lineTo(x, h * 0.45 + 6);
    ctx.fill();
  }

  if (bm.general.previewTime >= 0) {
    ctx.fillStyle = '#ffd400';
    ctx.fillRect(X(bm.general.previewTime) - 1, 0, 2, h);
  }

  if (!timingView) drawObjects(ctx, h, t, tStart, tEnd, X);

  if (drag?.kind === 'box') {
    const a = X(Math.min(drag.t0, drag.t1));
    const b = X(Math.max(drag.t0, drag.t1));
    ctx.fillStyle = 'rgba(255,255,255,0.12)';
    ctx.fillRect(a, 0, b - a, h);
  }

  // Current time marker
  ctx.fillStyle = '#fff';
  ctx.fillRect(w / 2 - 1, 0, 2, h);
}

/** The slider edge that hitsound changes go to: a different colour from the orange selection. */
const EDGE_SEL = '#3de8ff';

function drawObjects(ctx: CanvasRenderingContext2D, h: number, t: number, tStart: number, tEnd: number, X: (time: number) => number) {
  const bm = editor.bm;
  // A spinner waiting for its end click spans from its start to now.
  if (editor.placing?.kind === 'spinner') {
    const a = X(editor.placing.time);
    ctx.fillStyle = 'rgba(255,255,255,0.25)';
    ctx.fillRect(a, h * (OBJ_Y - OBJ_R), X(t) - a, h * OBJ_R * 2);
  }
  const proc = editor.processed;
  const cols = comboColours(bm);
  const r = h * OBJ_R;
  const cy = h * OBJ_Y;
  const objs = bm.hitObjects;
  const ring = (x: number, rad: number, colour: string, width: number) => {
    ctx.strokeStyle = colour;
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.arc(x, cy, rad, 0, Math.PI * 2);
    ctx.stroke();
  };
  const disc = (x: number, rad: number, c: Rgb) => {
    const g = ctx.createRadialGradient(x, cy - rad * 0.3, rad * 0.1, x, cy, rad);
    g.addColorStop(0, rgba(shade(c, 0.3)));
    g.addColorStop(1, rgba(shade(c, -0.15)));
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, cy, rad, 0, Math.PI * 2);
    ctx.fill();
  };
  // Like stable, osu!standard circles in the timeline use the skin (hitcircle + overlay + number) when one is chosen.
  /** An edge's additions as letters under it, and its sample sets (normal:addition, when not auto) above it. */
  const sounds = (x: number, add: number, normal: SampleSet, addition: SampleSet) => {
    if (bm.general.mode === 1) return;
    const letters = `${add & 2 ? 'W' : ''}${add & 4 ? 'F' : ''}${add & 8 ? 'C' : ''}`;
    const set = (s: SampleSet) => (s ? SAMPLE_SET_NAMES[s][0].toUpperCase() : '');
    const sets = normal || addition ? `${set(normal)}${addition ? `:${set(addition)}` : ''}` : '';
    if (!letters && !sets) return;
    ctx.font = `700 ${Math.round(h * 0.13)}px Ubuntu, "Segoe UI", sans-serif`;
    ctx.textAlign = 'center';
    ctx.fillStyle = '#fff';
    ctx.textBaseline = 'top';
    if (letters) ctx.fillText(letters, x, cy + r + 1);
    ctx.fillStyle = 'rgba(255,255,255,0.7)';
    ctx.textBaseline = 'bottom';
    if (sets) ctx.fillText(sets, x, cy - r - 1);
  };
  const skinned = bm.general.mode === 0 && editor.prefs.skinnedTimeline && !!skins.current?.get('hitcircle');
  /** A circle on the timeline: skinned, or a shaded disc with a white ring; `highlight` rings it in that colour. */
  const circle = (x: number, rad: number, c: Rgb, label: string | null, highlight: string | null) => {
    if (skinned) {
      drawHitCircle(ctx, x, cy, rad, c, 1, label, false);
      if (highlight) ring(x, rad, highlight, 3);
      return;
    }
    disc(x, rad, c);
    ring(x, rad - 1.5, highlight ?? '#fff', highlight ? 4 : 2.5);
  };
  for (let i = objs.length - 1; i >= 0; i--) {
    const o = objs[i];
    const end = proc.info.get(o.id)?.endTime ?? o.time;
    if (end < tStart - 1000 || o.time > tEnd + 1000) continue;
    const x0 = X(o.time);
    const x1 = X(end);
    const sel = editor.selection.has(o.id);
    const colour: Rgb = bm.general.mode === 1
      ? (o.hitSound & 10 ? { r: 68, g: 138, b: 202 } : { r: 235, g: 69, b: 44 })
      : o.kind === 'spinner'
        ? { r: 200, g: 200, b: 200 }
        : cols[comboColourIndex(o, proc, cols.length)];
    const big = bm.general.mode === 1 && o.hitSound & 4 ? 1.2 : 1;
    if (o.kind !== 'circle') {
      // Body: a rounded bar in the combo colour, like stable's timeline sliders.
      ctx.fillStyle = rgba(colour, 0.55);
      ctx.beginPath();
      ctx.moveTo(x0, cy - r);
      ctx.lineTo(x1, cy - r);
      ctx.arc(x1, cy, r, -Math.PI / 2, Math.PI / 2);
      ctx.lineTo(x0, cy + r);
      ctx.arc(x0, cy, r, Math.PI / 2, -Math.PI / 2);
      ctx.closePath();
      ctx.fill();
      if (sel) {
        ctx.strokeStyle = '#ffa500';
        ctx.lineWidth = 3;
        ctx.stroke();
      }
      if (o.kind === 'slider') {
        const span = sliderSpanDuration(bm, o);
        for (let s = 1; s <= o.slides; s++) {
          const xe = X(o.time + span * s);
          const edgeSel = editor.selectedEdge?.id === o.id && editor.selectedEdge.edge === s;
          const rad = s === o.slides ? r * 0.92 : r * 0.6;
          circle(xe, rad, colour, null, edgeSel ? EDGE_SEL : null);
        }
      } else {
        circle(x1, r * 0.92, colour, null, sel ? '#ffa500' : null);
      }
    }
    // Head. While one edge of this slider is targeted for hitsounding, only that edge is ringed.
    const edge = editor.selectedEdge?.id === o.id ? editor.selectedEdge.edge : null;
    const number = o.kind !== 'spinner' ? proc.info.get(o.id)?.comboNumber : undefined;
    circle(x0, r * big * 0.92, colour, skinned && number ? String(number) : null, edge === 0 ? EDGE_SEL : sel && edge === null ? '#ffa500' : null);
    if (!skinned && (bm.general.mode === 0 || bm.general.mode === 2)) {
      const n = proc.info.get(o.id)?.comboNumber;
      if (n && o.kind !== 'spinner') {
        ctx.fillStyle = '#fff';
        ctx.font = `400 ${Math.round(r * 1.05)}px Ubuntu, "Segoe UI", sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.shadowColor = 'rgba(0,0,0,0.5)';
        ctx.shadowBlur = 3;
        ctx.fillText(String(n), x0, cy + 1);
        ctx.shadowBlur = 0;
      }
    }
    // Hitsounds on the head, and on each repeat and the tail when they are far enough apart to read.
    if (o.kind === 'slider') {
      const span = sliderSpanDuration(bm, o);
      const edges = X(o.time + span) - x0 >= h * 0.6 ? o.slides : 0;
      for (let s = 0; s <= edges; s++) {
        const es = o.edgeSets[s] ?? { normal: o.sample.normalSet, addition: o.sample.additionSet };
        sounds(X(o.time + span * s), o.edgeSounds[s] ?? o.hitSound, es.normal, es.addition);
      }
    } else sounds(x0, o.hitSound, o.sample.normalSet, o.sample.additionSet);
  }
}

/** Timing view: each timing point as a line with a flag showing its BPM (red) or slider velocity (green). */
function drawTimingFlags(ctx: CanvasRenderingContext2D, h: number, tps: TimingPoint[], X: (time: number) => number, w: number) {
  ctx.font = `400 ${Math.round(h * 0.2)}px Ubuntu, "Segoe UI", sans-serif`;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  for (const tp of tps) {
    const x = X(tp.time);
    if (x < -200 || x > w + 10) continue;
    const label = tp.uninherited ? `${fmt(60000 / tp.beatLength, 2)}` : `${fmt(-100 / tp.beatLength, 2)}X`;
    const fy = tp.uninherited ? h * 0.06 : h * 0.3;
    const fh = h * 0.3;
    const tw = ctx.measureText(label).width + h * 0.3;
    ctx.fillStyle = tp.uninherited ? '#e03030' : '#3a9a3a';
    ctx.fillRect(x - 1, 0, 2, h);
    ctx.fillStyle = tp.uninherited ? 'rgba(230,80,80,0.95)' : 'rgba(205,225,250,0.92)';
    ctx.beginPath();
    ctx.roundRect(x, fy, tw, fh, [0, fh / 2, fh / 2, 0]);
    ctx.fill();
    ctx.fillStyle = tp.uninherited ? '#fff' : '#334';
    ctx.fillText(label, x + h * 0.12, fy + fh / 2 + 1);
  }
}
