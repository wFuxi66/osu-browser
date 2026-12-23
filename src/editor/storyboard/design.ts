// Visual storyboard editing (Design mode): selection, keyframing at the current time, element management
// and an undo history that spans the shared .osb and the difficulty's own storyboard.
import { music } from '../../audio/music';
import { redLineAt } from '../../osu/timing';
import {
  newSbId,
  parseOsb,
  propValue,
  serializeOsb,
  spriteStateAt,
  type Prop,
  type SbCommand,
  type SbCommandType,
  type SbElement,
  type SbEntry,
  type SbLayer,
  type SbSprite,
} from '../../osu/storyboard';
import { editor } from '../store';
import { storyboard, type SbRef, type SbSource } from './runtime';

export type KeyframeType = Exclude<SbCommandType, 'P'>;

/** Design tab options for new keyframes: Tweening (ease from the previous keyframe) and Easing In/Out. */
export const keyframeStyle = { tween: true, easing: 0 };

/**
 * Set a property's value at time t the way stable's design mode keyframes: edit a command that starts/ends
 * at t, split one that spans t, or tween from the previous keyframe (or into the next one).
 */
export function setKeyframe(el: SbSprite, type: KeyframeType, t: number, values: number[]) {
  t = Math.round(t);
  const v = () => values.slice();
  const cmds = el.commands.filter((c): c is SbCommand => c.type === type).sort((a, b) => a.start - b.start);
  if (!cmds.length) {
    if (type === 'M') {
      el.x = values[0];
      el.y = values[1];
    } else {
      el.commands.push({ type, easing: 0, start: t, end: t, from: v(), to: v() });
    }
    return;
  }
  const near = (a: number) => Math.abs(a - t) <= 1;
  const atEnd = cmds.filter((c) => near(c.end));
  const atStart = cmds.filter((c) => near(c.start));
  if (atEnd.length || atStart.length) {
    for (const c of atEnd) c.to = v();
    for (const c of atStart) c.from = v();
    return;
  }
  const inside = cmds.find((c) => c.start < t && t < c.end);
  if (inside) {
    const second: SbCommand = { ...inside, start: t, from: v(), to: inside.to };
    inside.end = t;
    inside.to = v();
    el.commands.splice(el.commands.indexOf(inside) + 1, 0, second);
    return;
  }
  const { tween, easing } = keyframeStyle;
  const before = [...cmds].reverse().find((c) => c.end < t);
  if (before) {
    el.commands.push(tween ? { type, easing, start: before.end, end: t, from: before.to.slice(), to: v() } : { type, easing: 0, start: t, end: t, from: v(), to: v() });
    return;
  }
  el.commands.push(tween ? { type, easing, start: t, end: cmds[0].start, from: v(), to: cmds[0].from.slice() } : { type, easing: 0, start: t, end: t, from: v(), to: v() });
}

/** Shift a sprite's whole motion (base position and every move command) by a delta. */
export function translateSprite(el: SbSprite, dx: number, dy: number) {
  el.x += dx;
  el.y += dy;
  const shift = (c: SbCommand) => {
    if (c.type === 'M') {
      c.from = [c.from[0] + dx, c.from[1] + dy];
      c.to = [c.to[0] + dx, c.to[1] + dy];
    } else if (c.type === 'MX') {
      c.from = [c.from[0] + dx];
      c.to = [c.to[0] + dx];
    } else if (c.type === 'MY') {
      c.from = [c.from[0] + dy];
      c.to = [c.to[0] + dy];
    }
  };
  for (const c of el.commands) {
    if (c.type === 'L' || c.type === 'T') c.commands.forEach(shift);
    else shift(c);
  }
}

/**
 * Put a sprite at (x, y) at time t. A sprite moved by MX/MY keeps its separate axes (keyframed per axis); one
 * moved only by loops/triggers can't take a keyframe without fighting them, so its whole path is shifted instead.
 */
export function setPositionAt(el: SbSprite, t: number, x: number, y: number, current: { x: number; y: number }) {
  const isMove = (c: SbEntry) => c.type === 'M' || c.type === 'MX' || c.type === 'MY';
  const has = (type: SbCommandType) => el.commands.some((c) => c.type === type);
  const groupMoves = el.commands.some((c) => (c.type === 'L' || c.type === 'T') && c.commands.some(isMove));
  if (has('M') || (!groupMoves && !has('MX') && !has('MY'))) setKeyframe(el, 'M', t, [x, y]);
  else if (groupMoves) translateSprite(el, Math.round(x - current.x), Math.round(y - current.y));
  else {
    // An axis without commands is static: its base value is the keyframe.
    if (x !== current.x) {
      if (has('MX')) setKeyframe(el, 'MX', t, [x]);
      else el.x = x;
    }
    if (y !== current.y) {
      if (has('MY')) setKeyframe(el, 'MY', t, [y]);
      else el.y = y;
    }
  }
}

/** Commands a design timeline lane shows (and drags). */
export const LANE_TYPES = {
  move: ['M', 'MX', 'MY'],
  scale: ['S', 'V'],
  fade: ['F'],
  rotate: ['R'],
  colour: ['C'],
  param: ['P'],
} as const satisfies Record<string, readonly SbCommandType[]>;

/** Top-level commands of these types that start or end at time `at` (a keyframe on the timeline). */
function commandsAt(el: SbSprite, types: readonly SbCommandType[], at: number): SbCommand[] {
  const near = (a: number) => Math.abs(a - at) <= 1;
  return el.commands.filter((c): c is SbCommand => c.type !== 'L' && c.type !== 'T' && types.includes(c.type) && (near(c.start) || near(c.end)));
}

/**
 * Move the keyframe at `from` to `to`: every command of these types that ends there is stretched and every one
 * that starts there follows, clamped so none runs backwards. Returns where it landed.
 */
export function moveKeyframe(el: SbSprite, types: readonly SbCommandType[], from: number, to: number): number {
  const near = (a: number) => Math.abs(a - from) <= 1;
  const cmds = commandsAt(el, types, from);
  let lo = -Infinity;
  let hi = Infinity;
  for (const c of cmds) {
    if (near(c.end) && !near(c.start)) lo = Math.max(lo, c.start);
    if (near(c.start) && !near(c.end)) hi = Math.min(hi, c.end);
  }
  to = Math.max(lo, Math.min(hi, to));
  for (const c of cmds) {
    if (near(c.start)) c.start = to;
    if (near(c.end)) c.end = to;
  }
  return to;
}

type HistoryEntry = { source: 'osb'; before: string; after?: string } | { source: 'diff' };

interface Drag {
  /** The grabbed sprite first, then the rest of the selection. */
  items: { ref: SbRef; snapshot: SbSprite }[];
  /** 'time': a keyframe dragged along the timeline. */
  mode: 'move' | 'scale' | 'rotate' | 'fade' | 'time';
  start: { x: number; y: number };
  t: number;
  /** Timeline drags: the lane's command types. */
  types?: readonly SbCommandType[];
}

const sameRef = (a: SbRef, b: SbRef) => a.source === b.source && a.index === b.index;

/** Storyboard-space lines a dragged sprite's position snaps to: the screen's centre and edges (widescreen too). */
const SNAP_X = [-107, 0, 320, 640, 747];
const SNAP_Y = [0, 240, 480];

function snapAxis(v: number, lines: number[], threshold: number): number {
  const l = lines.reduce((a, b) => (Math.abs(b - v) < Math.abs(a - v) ? b : a));
  return Math.abs(l - v) <= threshold ? l : v;
}

class DesignState {
  /** Storyboard new elements go to. */
  target: SbSource = 'osb';
  /** Selected elements; the last one is the primary (shown in the timeline and the sprite library). */
  selection: SbRef[] = [];
  get selected(): SbRef | null {
    return this.selection[this.selection.length - 1] ?? null;
  }
  /** Keyframe moves at the current time (stable's behaviour) instead of shifting the whole path. */
  autoKeyframe = true;
  showPlayfield = true;
  /** Design tab: what dragging a sprite changes (Transformation). */
  transform: 'move' | 'scale' | 'fade' | 'rotate' | 'colour' = 'move';
  /** Origin for new sprites. */
  newOrigin: 'TopLeft' | 'Centre' = 'TopLeft';
  /** Layer Toggles. */
  visibleLayers = new Set<SbLayer>(['Background', 'Fail', 'Pass', 'Foreground', 'Overlay']);
  showHitObjects = false;
  /** "Background Image/Video" behind the storyboard. */
  showBackground = true;
  private undoStack: HistoryEntry[] = [];
  private redoStack: HistoryEntry[] = [];
  private drag: Drag | null = null;
  /** The difficulty the history and selection belong to. */
  private owner: unknown = null;

  /** Another map or difficulty was opened: undoing there would write the previous one's storyboard into it. */
  private dropStale() {
    const now = editor.project?.difficulties[editor.diffIndex];
    if (this.owner === now) return;
    this.owner = now;
    this.undoStack = [];
    this.redoStack = [];
    this.selection = this.selection.filter((r) => storyboard.get(r));
  }

  get selectedElement(): SbElement | undefined {
    return this.selected ? storyboard.get(this.selected) : undefined;
  }

  select(ref: SbRef | null) {
    this.selection = ref ? [ref] : [];
    editor.emit();
  }

  isSelected(ref: SbRef): boolean {
    return this.selection.some((r) => sameRef(r, ref));
  }

  /** Ctrl/Shift-click: add a sprite to the selection or take it out. */
  toggleSelect(ref: SbRef) {
    this.selection = this.isSelected(ref) ? this.selection.filter((r) => !sameRef(r, ref)) : [...this.selection, ref];
    editor.emit();
  }

  /** Run an edit on every selected element (one undo step per storyboard source). */
  editAllSelected(fn: (el: SbElement) => void) {
    for (const source of ['osb', 'diff'] as SbSource[]) {
      const els = this.selection.filter((r) => r.source === source).map((r) => storyboard.get(r)!).filter(Boolean);
      if (els.length) this.edit(source, () => els.forEach(fn));
    }
  }

  /** Run an edit on one storyboard source as an undoable step and save it to the project. */
  edit(source: SbSource, fn: () => void) {
    this.dropStale();
    const before = source === 'osb' ? serializeOsb(storyboard.osb) : '';
    fn();
    for (const el of storyboard[source].elements) storyboard.invalidate(el);
    storyboard.save(source);
    this.undoStack.push(source === 'osb' ? { source, before } : { source });
    if (this.undoStack.length > 200) this.undoStack.shift();
    this.redoStack = [];
    editor.emit();
  }

  editSelected(fn: (el: SbElement) => void) {
    const ref = this.selected;
    const el = this.selectedElement;
    if (!ref || !el) return;
    this.edit(ref.source, () => fn(el));
  }

  get canUndo() {
    this.dropStale();
    return this.undoStack.length > 0;
  }
  get canRedo() {
    this.dropStale();
    return this.redoStack.length > 0;
  }

  undo() {
    this.dropStale();
    const e = this.undoStack.pop();
    if (!e) return;
    if (e.source === 'osb') {
      const now = serializeOsb(storyboard.osb);
      storyboard.osb = parseOsb(e.before);
      storyboard.save('osb');
      this.redoStack.push({ source: 'osb', before: e.before, after: now });
    } else {
      editor.undo();
      this.redoStack.push(e);
    }
    this.pruneSelection();
  }

  redo() {
    this.dropStale();
    const e = this.redoStack.pop();
    if (!e) return;
    if (e.source === 'osb') {
      storyboard.osb = parseOsb(e.after!);
      storyboard.save('osb');
    } else {
      editor.redo();
    }
    this.undoStack.push(e);
    this.pruneSelection();
  }

  private pruneSelection() {
    this.selection = this.selection.filter((r) => storyboard.get(r));
    editor.emit();
  }

  // ---------------------------------------------------------------- keyboard editing (Design tab)

  private clipboard: SbSprite[] = [];

  /** W/A/S/D: nudge the selected sprites by one osu!pixel (keyframed at the current time). */
  nudgeSelected(dx: number, dy: number) {
    const t = Math.round(music.time);
    this.editAllSelected((x) => {
      if (x.kind === 'sample') return;
      const s = spriteStateAt(storyboard.compiledFor(x), t);
      if (this.autoKeyframe && s) setPositionAt(x, t, Math.round(s.x + dx), Math.round(s.y + dy), s);
      else translateSprite(x, dx, dy);
    });
  }

  /** Ctrl+C / Ctrl+X: copy (or cut) the selected sprites. */
  copySelected(cut: boolean) {
    const els = this.selection.map((r) => storyboard.get(r)).filter((el): el is SbSprite => !!el && el.kind !== 'sample');
    if (!els.length) return;
    this.clipboard = structuredClone(els);
    if (cut) this.deleteSelected();
  }

  /** Ctrl+V: paste the copied sprites so the earliest command starts at the current time. */
  paste() {
    if (!this.clipboard.length) return;
    const els: SbSprite[] = this.clipboard.map((src) => ({ ...structuredClone(src), id: newSbId() }));
    const first = Math.min(...els.flatMap((el) => el.commands.map((c) => c.start)));
    const delta = Number.isFinite(first) ? Math.round(music.time) - first : 0;
    for (const c of els.flatMap((el) => el.commands)) {
      c.start += delta;
      if (c.type !== 'L') c.end += delta;
    }
    const source = this.target;
    const list = storyboard[source].elements;
    this.edit(source, () => list.push(...els));
    this.selection = els.map((el) => ({ source, index: list.indexOf(el) }));
    editor.emit();
  }

  // ---------------------------------------------------------------- keyframe control (Design tab)

  private get keyframeType(): KeyframeType {
    return ({ move: 'M', scale: 'S', fade: 'F', rotate: 'R', colour: 'C' } as const)[this.transform];
  }

  /** "+": add a keyframe for the active transformation at the current time, keeping the current value. */
  addKeyframe() {
    const el = this.selectedElement;
    if (!el || el.kind === 'sample') return;
    const t = Math.round(music.time);
    const c = storyboard.compiledFor(el);
    const v = (p: Prop, i = 0, fb = 0) => Math.round(propValue(c, p, t, i, fb) * 1000) / 1000;
    const type = this.keyframeType;
    const values =
      type === 'M' ? [v('x', 0, el.x), v('y', 0, el.y)]
      : type === 'S' ? [v('scale', 0, 1)]
      : type === 'F' ? [v('alpha', 0, 1)]
      : type === 'R' ? [v('rotation')]
      : [v('colour', 0, 255), v('colour', 1, 255), v('colour', 2, 255)];
    this.editSelected((x) => {
      if (x.kind === 'sample') return;
      const has = (k: SbCommandType) => x.commands.some((c) => c.type === k);
      // A sprite moved by MX/MY takes its move keyframes per axis.
      if (type === 'M' && !has('M') && (has('MX') || has('MY'))) {
        if (has('MX')) setKeyframe(x, 'MX', t, [values[0]]);
        if (has('MY')) setKeyframe(x, 'MY', t, [values[1]]);
      } else setKeyframe(x, type, t, values);
    });
  }

  /** "−": remove the active transformation's keyframe at the current time, joining the commands around it. */
  removeKeyframe() {
    const el = this.selectedElement;
    if (!el || el.kind === 'sample') return;
    const t = Math.round(music.time);
    const kt = this.keyframeType;
    this.editSelected((x) => {
      if (x.kind === 'sample') return;
      for (const type of kt === 'M' ? (['M', 'MX', 'MY'] as const) : [kt]) {
        const cmds = x.commands.filter((c): c is SbCommand => c.type === type);
        const near = (a: number) => Math.abs(a - t) <= 2;
        const ending = cmds.find((c) => near(c.end) && !near(c.start));
        const starting = cmds.find((c) => near(c.start) && !near(c.end));
        if (ending && starting) {
          ending.end = starting.end;
          ending.to = starting.to;
          x.commands = x.commands.filter((c) => c !== starting);
        } else {
          x.commands = x.commands.filter((c) => !(c.type === type && (near((c as SbCommand).start) || near((c as SbCommand).end))));
        }
      }
    });
  }

  /** "|◀" / "▶|": seek to the selected sprite's previous / next keyframe. */
  seekKeyframe(dir: 1 | -1) {
    const el = this.selectedElement;
    if (!el || el.kind === 'sample') return;
    const c = storyboard.compiledFor(el);
    const times = new Set<number>();
    for (const segs of Object.values(c.timelines)) for (const s of segs ?? []) times.add(Math.round(s.start)).add(Math.round(s.end));
    const t = music.time;
    const sorted = [...times].sort((a, b) => a - b);
    const target = dir > 0 ? sorted.find((x) => x > t + 1) : [...sorted].reverse().find((x) => x < t - 1);
    if (target !== undefined) music.seek(target);
  }

  /** Design → Move all elements in time: shift every command, loop, trigger and sample of both storyboards. */
  shiftAllInTime(ms: number) {
    const shiftEntry = (e: SbEntry) => {
      e.start += ms;
      if (e.type === 'T') e.end += ms;
      if (e.type !== 'L' && e.type !== 'T') e.end += ms;
    };
    for (const source of ['osb', 'diff'] as SbSource[]) {
      const els = storyboard[source].elements;
      if (!els.length) continue;
      this.edit(source, () => {
        for (const el of els) {
          if (el.kind === 'sample') el.time += ms;
          else el.commands.forEach(shiftEntry);
        }
      });
    }
  }

  // ---------------------------------------------------------------- element management

  /** Default lifetime for new sprites: four measures from now. */
  private defaultDuration(t: number) {
    const red = redLineAt(editor.bm, t);
    return red.beatLength > 0 ? Math.round(red.beatLength * red.meter * 4) : 4000;
  }

  addSprite(file: string, x = 320, y = 240, layer: SbLayer = 'Foreground', animation?: { frameCount: number; frameDelay: number }) {
    const t = Math.round(music.time);
    const el: SbSprite = {
      kind: animation ? 'animation' : 'sprite',
      id: newSbId(),
      layer,
      origin: this.newOrigin,
      file,
      x: Math.round(x),
      y: Math.round(y),
      frameCount: animation?.frameCount ?? 1,
      frameDelay: animation?.frameDelay ?? 0,
      loopForever: true,
      commands: [{ type: 'F', easing: 0, start: t, end: t + this.defaultDuration(t), from: [1], to: [1] }],
    };
    const source = this.target;
    this.edit(source, () => storyboard[source].elements.push(el));
    this.select({ source, index: storyboard[source].elements.indexOf(el) });
  }

  addSample(file: string) {
    const source = this.target;
    const el: SbElement = { kind: 'sample', id: newSbId(), time: Math.round(music.time), layer: 'Background', file, volume: 100 };
    this.edit(source, () => storyboard[source].elements.push(el));
    this.select({ source, index: storyboard[source].elements.indexOf(el) });
  }

  deleteSelected() {
    for (const source of ['osb', 'diff'] as SbSource[]) {
      const doomed = new Set(this.selection.filter((r) => r.source === source).map((r) => storyboard.get(r)));
      if (doomed.size) this.edit(source, () => (storyboard[source].elements = storyboard[source].elements.filter((el) => !doomed.has(el))));
    }
    this.select(null);
  }

  duplicateSelected() {
    const ref = this.selected;
    const el = this.selectedElement;
    if (!ref || !el) return;
    const copy = { ...structuredClone(el), id: newSbId() };
    this.edit(ref.source, () => storyboard[ref.source].elements.splice(ref.index + 1, 0, copy));
    this.select({ source: ref.source, index: ref.index + 1 });
  }

  /** Move within the source's element list (draw order inside a layer). */
  reorderSelected(delta: number) {
    const ref = this.selected;
    if (!ref) return;
    const els = storyboard[ref.source].elements;
    const to = Math.max(0, Math.min(els.length - 1, ref.index + delta));
    if (to === ref.index) return;
    this.edit(ref.source, () => els.splice(to, 0, ...els.splice(ref.index, 1)));
    this.select({ source: ref.source, index: to });
  }

  /** Move the selected element to the other storyboard (.osb ⇄ difficulty). */
  moveSelectedToOtherSource() {
    const ref = this.selected;
    const el = this.selectedElement;
    if (!ref || !el) return;
    const other: SbSource = ref.source === 'osb' ? 'diff' : 'osb';
    this.edit(ref.source, () => storyboard[ref.source].elements.splice(ref.index, 1));
    this.edit(other, () => storyboard[other].elements.push(el));
    this.select({ source: other, index: storyboard[other].elements.length - 1 });
  }

  // ---------------------------------------------------------------- dragging on the preview and the timeline

  /** Drag the selection (or just `ref` when it isn't selected) on the preview; `ref` is the grabbed sprite. */
  beginDrag(ref: SbRef, p: { x: number; y: number }, mode: Drag['mode'], types?: readonly SbCommandType[]) {
    const refs = [ref, ...(this.isSelected(ref) && mode !== 'time' ? this.selection.filter((r) => !sameRef(r, ref)) : [])];
    const items = refs.flatMap((r) => {
      const el = storyboard.get(r);
      return el && el.kind !== 'sample' ? [{ ref: r, snapshot: structuredClone(el) }] : [];
    });
    if (items.length && sameRef(items[0].ref, ref)) this.drag = { items, mode, start: p, t: Math.round(music.time), types };
  }

  /** Timeline: grab the selected sprite's keyframe at `time` in a lane of these command types. */
  beginKeyframeDrag(types: readonly SbCommandType[], time: number) {
    const ref = this.selected;
    if (ref) this.beginDrag(ref, { x: 0, y: 0 }, 'time', types);
    if (this.drag) this.drag.t = time;
  }

  get dragging() {
    return this.drag !== null;
  }

  /** Every sprite of the drag back to its pre-drag state (dragging recomputes from there each move). */
  private restoreDrag(d: Drag): SbSprite[] {
    return d.items.flatMap(({ ref, snapshot }) => {
      const el = storyboard.get(ref);
      if (!el || el.kind === 'sample') return [];
      Object.assign(el, { x: snapshot.x, y: snapshot.y, commands: structuredClone(snapshot.commands) });
      storyboard.invalidate(el);
      return [el];
    });
  }

  /** Move a timeline keyframe to `time`. */
  dragKeyframeTo(time: number) {
    const d = this.drag;
    if (!d || d.mode !== 'time') return;
    const [el] = this.restoreDrag(d);
    if (!el) return;
    moveKeyframe(el, d.types!, d.t, Math.round(time));
    storyboard.invalidate(el);
    editor.emit();
  }

  /** `snap`: storyboard-space distance within which a moved sprite snaps to the screen's centre and edges. */
  dragTo(p: { x: number; y: number }, snap = 0) {
    const d = this.drag;
    if (!d || d.mode === 'time') return;
    const els = this.restoreDrag(d);
    if (!els.length) return;
    const states = els.map((el) => spriteStateAt(storyboard.compiledFor(el), d.t));
    let dx = Math.round(p.x - d.start.x);
    let dy = Math.round(p.y - d.start.y);
    const lead = states[0];
    if (d.mode === 'move' && snap > 0 && lead) {
      dx = Math.round(snapAxis(lead.x + dx, SNAP_X, snap) - lead.x);
      dy = Math.round(snapAxis(lead.y + dy, SNAP_Y, snap) - lead.y);
    }
    // Scale and rotation follow the grabbed sprite, measured around its own origin.
    const k = lead ? Math.hypot(p.x - lead.x, p.y - lead.y) / (Math.hypot(d.start.x - lead.x, d.start.y - lead.y) || 1) : 1;
    const turn = lead ? Math.atan2(p.y - lead.y, p.x - lead.x) - Math.atan2(d.start.y - lead.y, d.start.x - lead.x) : 0;
    els.forEach((el, i) => {
      const state = states[i];
      const r3 = (v: number) => Math.round(v * 1000) / 1000;
      if (d.mode === 'move') {
        if (this.autoKeyframe && state) setPositionAt(el, d.t, Math.round(state.x + dx), Math.round(state.y + dy), state);
        else translateSprite(el, dx, dy);
      } else if (state && lead) {
        const c = storyboard.compiledFor(el);
        if (d.mode === 'scale') setKeyframe(el, 'S', d.t, [r3(Math.max(0.001, propValue(c, 'scale', d.t, 0, 1) * k))]);
        // Drag up to fade in, down to fade out.
        else if (d.mode === 'fade') setKeyframe(el, 'F', d.t, [r3(Math.max(0, Math.min(1, propValue(c, 'alpha', d.t, 0, 1) - dy / 200)))]);
        else setKeyframe(el, 'R', d.t, [r3(state.rotation + turn)]);
      }
      storyboard.invalidate(el);
    });
    editor.emit();
  }

  /** Finish a drag as one undo step (per storyboard source). Returns false if nothing changed. */
  endDrag(): boolean {
    const d = this.drag;
    this.drag = null;
    if (!d) return false;
    const changed = d.items.flatMap(({ ref, snapshot }) => {
      const el = storyboard.get(ref);
      if (!el || el.kind === 'sample') return [];
      if (JSON.stringify(el.commands) === JSON.stringify(snapshot.commands) && el.x === snapshot.x && el.y === snapshot.y) return [];
      // Record the undo step against the pre-drag state.
      const after = structuredClone(el);
      Object.assign(el, { x: snapshot.x, y: snapshot.y, commands: snapshot.commands });
      return [{ el, after, source: ref.source }];
    });
    for (const source of new Set(changed.map((c) => c.source))) {
      this.edit(source, () => {
        for (const c of changed) if (c.source === source) Object.assign(c.el, { x: c.after.x, y: c.after.y, commands: c.after.commands });
      });
    }
    return changed.length > 0;
  }

  cancelDrag() {
    const d = this.drag;
    this.drag = null;
    if (d) this.restoreDrag(d);
    editor.emit();
  }
}

export const design = new DesignState();
