import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { music } from '../../audio/music';
import { beatLengthAt, redLineAt } from '../../osu/timing';
import { onFrame } from '../playback';
import { runAction } from '../shortcuts';
import { editor, useEditor } from '../store';
import { DEFAULT_PREFS } from '../../project/storage';
import { touchMods, usePhone, useTouch, useTouchMods } from '../../ui/touch';
import {
  CloneIcon, CopyIcon, DeleteIcon, FlipHIcon, FlipVIcon, MoreIcon, PasteIcon, PauseIcon, PlayIcon, PolygonIcon, ReverseIcon, RotateCcwIcon, RotateCwIcon, StreamIcon,
} from './icons';
import { nodeMenu } from '../playfield/stdPlayfield';
import { activePlayfield } from './menuState';

// Touch controls: time under the left thumb (play/pause and a jog strip), editing actions under the right one, which
// change with what is being done (placing, a selection, nothing). A tablet shows them over stable's layout; a phone has
// a layout of its own built from the same parts (PhoneCompose).

/** Strip pixels per beat-snap tick: one tick per notch of the strip. */
const TICK_PX = 16;

export function TouchBar() {
  const touch = useTouch();
  const phone = usePhone();
  if (!touch || phone) return null;
  return (
    <>
      <div className="ed-thumb-left">
        <AutoAdvance />
        <JogStrip />
        <PlayButton />
      </div>
      <ContextBar />
      <NodeMenuPopup />
    </>
  );
}

export function PlayButton() {
  const [playing, setPlaying] = useState(music.playing);
  useEffect(() => music.onChange(() => setPlaying(music.playing)), []);
  return (
    <button className="ed-thumb-play" onClick={() => runAction('pause')} title={playing ? 'Pause' : 'Play'}>
      {playing ? <PauseIcon /> : <PlayIcon />}
    </button>
  );
}

const ADVANCE_STEPS = [0, 1, 2, 4];

/** Cycles how many ticks placing a circle moves time forward (see editor.advanceAfterPlace). */
export function AutoAdvance() {
  const ed = useEditor();
  const n = ed.prefs.touchAutoAdvance;
  const next = () => ed.setPrefs({ touchAutoAdvance: ADVANCE_STEPS[(ADVANCE_STEPS.indexOf(n) + 1) % ADVANCE_STEPS.length] });
  return (
    <button className={`ed-thumb-advance ${n ? 'on' : ''}`} onClick={next} title="Ticks to move forward after placing a circle (sliders and spinners go to their end)">
      {n ? `+${n}` : 'Auto'}
      <small>{n ? (n === 1 ? 'tick' : 'ticks') : 'off'}</small>
    </button>
  );
}

/** A buzz for each tick the jog strip passes: stronger on beats, strongest on the first beat of a measure. */
function buzz(t: number) {
  const red = redLineAt(editor.bm, t);
  const beats = (t - red.time) / red.beatLength;
  const beat = Math.round(beats);
  if (Math.abs(beats - beat) > 0.01) navigator.vibrate?.(6);
  else navigator.vibrate?.(beat % Math.max(1, red.meter) === 0 ? 30 : 15);
}

/**
 * Vertical jog strip: dragging down moves forward in time one beat-snap tick per notch, like the mouse wheel (and
 * follows its invert preference). It stops when the finger lifts, and a tap on the top or bottom half steps one tick.
 */
export function JogStrip() {
  // 1 when dragging down moves forward.
  const forward = (): 1 | -1 => (editor.prefs.invertScroll ? -1 : 1);
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; y: number; acc: number; moved: boolean } | null>(null);

  // The notches scroll with the song, so the strip shows where time is going.
  useEffect(
    () =>
      onFrame((t) => {
        const el = ref.current;
        if (!el || !editor.hasProject) return;
        const tick = beatLengthAt(editor.bm, t) / editor.beatDivisor;
        el.style.backgroundPositionY = `${(((t / tick) * TICK_PX) % TICK_PX) * forward()}px`;
      }),
    [],
  );

  const step = (d: { acc: number }) => {
    while (Math.abs(d.acc) >= TICK_PX) {
      const dir = d.acc > 0 ? 1 : -1;
      editor.seekTick(dir);
      d.acc -= dir * TICK_PX;
      buzz(music.time);
    }
  };

  const down = (e: ReactPointerEvent) => {
    if (!editor.hasProject) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { id: e.pointerId, y: e.clientY, acc: 0, moved: false };
  };
  const move = (e: ReactPointerEvent) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const dy = (e.clientY - d.y) * forward();
    d.y = e.clientY;
    d.acc += dy;
    if (Math.abs(d.acc) > 6) d.moved = true;
    step(d);
  };
  const up = (e: ReactPointerEvent) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    drag.current = null;
    if (d.moved) return;
    const r = e.currentTarget.getBoundingClientRect();
    const lower = e.clientY > r.top + r.height / 2;
    editor.seekTick(lower === (forward() === 1) ? 1 : -1);
    buzz(music.time);
  };

  return (
    <div
      ref={ref}
      className="ed-jog"
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={() => (drag.current = null)}
    >
      <span className="ed-jog-arrow">▲</span>
      <span className="ed-jog-arrow">▼</span>
    </div>
  );
}

/** `needs`: what has to be selected. `stay`: the toolbox stays open, for what is tapped several times. */
type Tool = { id: string; label: string; icon?: ReactNode; needs?: 'object' | 'two objects' | 'slider' | 'one slider'; run?: () => void; on?: () => boolean; stay?: boolean };

/** Every tool a finger can reach. One without `run` does the action of the same name (see shortcuts.ts). */
const TOOLBOX: Tool[] = [
  { id: 'polygon', label: 'Polygon', icon: <PolygonIcon /> },
  { id: 'stream', label: 'Stream', icon: <StreamIcon />, needs: 'slider' },
  // The copy lands a measure on, usually off a small screen, so go there with it.
  { id: 'clone', label: 'Clone', icon: <CloneIcon />, needs: 'object', run: () => { editor.cloneSelection(); music.seek(editor.selectedObjects[0].time); } },
  { id: 'reverse', label: 'Reverse', icon: <ReverseIcon />, needs: 'object' },
  { id: 'copy', label: 'Copy', icon: <CopyIcon />, needs: 'object' },
  { id: 'paste', label: 'Paste', icon: <PasteIcon /> },
  { id: 'cut', label: 'Cut', needs: 'object' },
  { id: 'delete', label: 'Delete', icon: <DeleteIcon />, needs: 'object' },
  { id: 'selectAll', label: 'Select all' },
  { id: 'multi', label: 'Multi-select', run: () => touchMods.toggle('ctrl'), on: () => touchMods.get().ctrl, stay: true },
  { id: 'lock', label: 'Lock notes', on: () => editor.locked, stay: true },
  { id: 'gridSnap', label: 'Grid snap', on: () => editor.prefs.gridSnap, stay: true },
  { id: 'flipH', label: 'Flip H', icon: <FlipHIcon />, needs: 'object' },
  { id: 'flipV', label: 'Flip V', icon: <FlipVIcon />, needs: 'object' },
  { id: 'rotateCcw', label: 'Left 90°', icon: <RotateCcwIcon />, needs: 'object' },
  { id: 'rotateCw', label: 'Right 90°', icon: <RotateCwIcon />, needs: 'object' },
  { id: 'rotateBy', label: 'Rotate…', needs: 'object' },
  { id: 'scaleBy', label: 'Scale…', needs: 'object' },
  { id: 'nudgeBack', label: '◀ Tick', needs: 'object', stay: true },
  { id: 'nudgeForward', label: 'Tick ▶', needs: 'object', stay: true },
  { id: 'shorter', label: 'Shorter', needs: 'one slider', run: () => editor.nudgeSliderLength(-1), stay: true },
  { id: 'longer', label: 'Longer', needs: 'one slider', run: () => editor.nudgeSliderLength(1), stay: true },
  { id: 'completionator', label: 'Complete…', needs: 'slider', run: () => editor.openDialog('completionator') },
  { id: 'merger', label: 'Merge…', needs: 'two objects', run: () => editor.openDialog('merger') },
  { id: 'insertBreak', label: 'Break' },
  { id: 'addBookmark', label: '+ Bookmark' },
  { id: 'removeBookmark', label: '− Bookmark' },
  { id: 'aimod', label: 'AiMod' },
  { id: 'addTiming', label: '+ Red line' },
  { id: 'addInherited', label: '+ Green line' },
  { id: 'seekFirst', label: 'First note' },
  { id: 'seekLast', label: 'Last note' },
];
const TOOLS = new Map(TOOLBOX.map((t) => [t.id, t]));
/** A tablet has these in stable's own panels. */
const ON_TABLET = ['gridSnap', 'lock', 'insertBreak'];
/** As many as fit down the side of a small phone. */
const MAX_PINNED = 7;

const runTool = (t: Tool) => (t.run ? t.run() : runAction(t.id));

function usable(t: Tool): boolean {
  const sel = editor.selectedObjects;
  if (t.id === 'paste') return editor.canPaste;
  if (t.needs === 'object') return sel.length > 0;
  if (t.needs === 'two objects') return sel.filter((o) => o.kind === 'slider' || o.kind === 'circle').length > 1;
  if (t.needs === 'one slider') return sel.length === 1 && sel[0].kind === 'slider';
  return !t.needs || sel.some((o) => o.kind === 'slider');
}

/** The pinned tools that can do something right now, and the toolbox with all of them; `children` go in there too. */
export function ContextBar({ children }: { children?: ReactNode }) {
  const ed = useEditor();
  const mods = useTouchMods();
  const phone = usePhone();
  const [open, setOpen] = useState(false);
  const [pinning, setPinning] = useState(false);
  const [copied, setCopied] = useState('');
  const ref = useRef<HTMLDivElement>(null);
  const pl = ed.placing;
  const close = () => { setOpen(false); setPinning(false); };
  // The toolbox goes when the map is touched or something is being placed.
  useEffect(() => { if (pl) close(); }, [pl]);
  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) close(); };
    window.addEventListener('pointerdown', outside);
    return () => window.removeEventListener('pointerdown', outside);
  }, [open]);
  if (!ed.hasProject) return null;

  if (pl) {
    return (
      <div className="ed-ctx">
        <div className="ed-ctx-bar">
          <button className="accent" onClick={() => (pl.kind === 'spinner' ? ed.spinnerClick() : runAction('finishPlacing'))}>Finish</button>
          {/* The right click's repeat while placing a slider (a long press only aims on touch). */}
          {pl.kind === 'slider' && ed.bm.general.mode === 0 && (
            <button onClick={() => { pl.slides += 1; ed.emit(); }}>{pl.slides > 1 ? `Repeat +${pl.slides - 1}` : '+Repeat'}</button>
          )}
          <button onClick={() => activePlayfield.current?.cancel()}>Cancel</button>
        </div>
      </div>
    );
  }

  // Saved settings are read back unchecked.
  const saved = Array.isArray(ed.prefs.touchTools) ? ed.prefs.touchTools : DEFAULT_PREFS.touchTools;
  const pinned = [...new Set(saved)].filter((id) => TOOLS.has(id));
  const pin = (id: string) => {
    if (pinned.includes(id)) ed.setPrefs({ touchTools: pinned.filter((p) => p !== id) });
    else if (pinned.length < MAX_PINNED) ed.setPrefs({ touchTools: [...pinned, id] });
    else ed.toast(`${MAX_PINNED} tools fit on the side: take one off first.`);
  };
  const key = ed.selectedObjects.map((o) => o.id).join();
  let side = pinned.map((id) => TOOLS.get(id)!);
  if (!pinning) {
    side = side.filter(usable);
    const paste = TOOLS.get('paste')!;
    if (ed.canPaste && !side.includes(paste)) {
      // Copy turns into Paste until something else is selected: copy, move in time, paste, without deselecting.
      if (!key) side.push(paste);
      else if (copied === key) side = side.map((t) => (t.id === 'copy' ? paste : t));
    }
  }
  const tap = (t: Tool) => {
    if (pinning) return pin(t.id);
    runTool(t);
    if (t.id === 'copy') setCopied(key);
    if (!t.stay) setOpen(false);
  };
  return (
    <div className="ed-ctx" ref={ref}>
      {open && (
        <div className="ed-ctx-more">
          <div className="ed-ctx-head">
            <span>{pinning ? `Tap the tools to keep on the side (${pinned.length}/${MAX_PINNED})` : 'Toolbox'}</span>
            {pinning && <button onClick={() => ed.setPrefs({ touchTools: DEFAULT_PREFS.touchTools })}>Reset</button>}
            <button className={pinning ? 'accent' : ''} onClick={() => setPinning(!pinning)}>{pinning ? 'Done' : 'Choose'}</button>
          </div>
          <div className="ed-ctx-group">
            {!pinning && children}
            {/* What is on screen already isn't repeated, so the box stays small. */}
            {TOOLBOX.filter((t) => pinning || !(pinned.includes(t.id) || (!phone && ON_TABLET.includes(t.id)))).map((t) => (
              <button key={t.id} className={(pinning ? pinned.includes(t.id) : t.on?.()) ? 'on' : ''} disabled={!pinning && !usable(t)} onClick={() => tap(t)}>
                {t.icon}{t.label}
              </button>
            ))}
          </div>
        </div>
      )}
      <div className="ed-ctx-bar">
        {side.map((t) => (
          <button key={t.id} className={t.id === 'delete' ? 'danger' : !pinning && t.on?.() ? 'on' : ''} onClick={() => tap(t)}>{t.icon}{t.label}</button>
        ))}
        <button className={open || mods.ctrl || ed.locked ? 'on' : ''} onClick={() => (open ? close() : setOpen(true))}><MoreIcon />Toolbox</button>
      </div>
    </div>
  );
}

/** Red/white and delete for the slider control point just tapped (see StdPlayfield.openNodeMenu). */
export function NodeMenuPopup() {
  const ed = useEditor();
  const m = nodeMenu.current;
  if (!m || ed.tool !== 'select' || !ed.selection.has(m.sliderId)) return null;
  return (
    <div className="ed-node-menu" style={{ left: m.x, top: m.y }}>
      <button onClick={m.toggleRed}>{m.red ? 'Make white' : 'Make red'}</button>
      {m.canDelete && (
        <button className="danger" onClick={m.remove}>
          Delete node
        </button>
      )}
    </div>
  );
}

/** Timing screen on touch: sticky Shift and Ctrl for the arrows' bigger and finer steps (held keys on desktop). */
export function StepMods() {
  const touch = useTouch();
  const mods = useTouchMods();
  // Compose has no button to let go of them.
  useEffect(() => () => touchMods.clear(), []);
  if (!touch) return null;
  return (
    <div className="tm-mods">
      <button className={mods.shift ? 'on' : ''} onClick={() => touchMods.toggle('shift')}>Big steps</button>
      <button className={mods.ctrl ? 'on' : ''} onClick={() => touchMods.toggle('ctrl')}>Fine steps</button>
    </div>
  );
}
