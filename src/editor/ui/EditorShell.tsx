import { useEffect, useRef, useState, type ReactNode } from 'react';
import { music } from '../../audio/music';
import { sliderEndPosition } from '../../osu/curves';
import { fmt } from '../../osu/info';
import { objectEndTime, pixelsPerBeat, svAt } from '../../osu/timing';
import { SAMPLE_SET_NAMES, type HitObject, type SampleSet, type Vec2 } from '../../osu/types';
import { onFrame } from '../playback';
import { expectedDistance } from '../playfield/snapping';
import { DIVISORS } from '../shortcuts';
import { editor, formatTimestamp, useEditor, type Tool } from '../store';
import { Dialogs } from './dialogs/Dialogs';
import { DesignScreen, DesignTimeline, DesignTopRight } from './DesignScreen';
import {
  BackIcon, CircleIcon, ClapIcon, DistanceSnapIcon, ExitIcon, FinishIcon, GridSnapIcon, LockIcon, MinusIcon, NewComboIcon, PauseIcon,
  PlayIcon, PlusIcon, RedoIcon, SaveIcon, SelectIcon, SliderIcon, SpinnerIcon, StopIcon, TestIcon, UndoIcon, WhistleIcon,
} from './icons';
import { MenuBar, PhoneMenu } from './MenuBar';
import { activePlayfield } from './menuState';
import { Playfield } from './Playfield';
import { SongProgress } from './SongProgress';
import { Timeline } from './Timeline';
import { AutoAdvance, ContextBar, JogStrip, NodeMenuPopup, PlayButton, TouchBar } from './TouchBar';
import { TimingScreen, TimingTopRight } from './TimingScreen';
import { StageBackground } from './StageBackground';
import { shortcutOf } from '../keybinds';
import { design } from '../storyboard/design';
import { usePhone, useTouch, useTouchMods } from '../../ui/touch';
import { inputBox } from '../../ui/prompt';

/** The stable editor layout: menu strip, then a full-window stage with the panels laid over the playfield. */
export function EditorShell() {
  const ed = useEditor();
  const phone = usePhone();
  return (
    <div className="ed">
      {!phone && <MenuBar />}
      <div className={`ed-stage screen-${ed.screen}`} data-wheel={ed.screen === 'timing' ? 'timing' : undefined}>
        {ed.screen === 'compose' && <Playfield />}
        {ed.screen === 'timing' && <StageBackground />}
        {ed.screen === 'timing' && <TimingScreen />}
        {ed.screen === 'design' && <DesignScreen />}
        <TopPanel />
        {ed.screen === 'compose' && (phone ? <PhoneCompose /> : <><ComposeLeft /><ComposeRight /><TouchBar /></>)}
        {!phone && ed.screen !== 'design' && <Tip />}
        {!(phone && ed.screen === 'compose') && <BottomBar />}
      </div>
      <Dialogs />
    </div>
  );
}

// ------------------------------------------------------------------ top panel

function TopPanel() {
  const ed = useEditor();
  // Phone: the tabs and the menu strip fold into one corner button; the timeline zooms with a pinch.
  const phone = usePhone();
  return (
    <div className="ed-top">
      {phone ? (
        <div className="ed-phone-corner">
          <button className="ed-phone-back" onClick={() => void ed.exitEditor()} title="Exit to song select" aria-label="Exit to song select"><BackIcon /><span>Exit</span></button>
          <PhoneMenu />
        </div>
      ) : (
        <>
          <div className="ed-row">
            <ScreenTabs />
            <QuickBar />
          </div>
          <ZoomButtons />
        </>
      )}
      <div className="ed-timeline">{ed.screen === 'design' ? <DesignTimeline /> : <Timeline />}</div>
      <div className="ed-top-right">
        {ed.screen === 'compose' && (phone ? <div className="ed-quick"><UndoButtons /><SaveButton /></div> : <ComposeTopRight />)}
        {ed.screen === 'timing' && <TimingTopRight />}
        {ed.screen === 'design' && <DesignTopRight />}
      </div>
    </div>
  );
}

function ScreenTabs() {
  const ed = useEditor();
  const tab = (label: string, active: boolean, onClick: () => void) => (
    <button className={active ? 'active' : ''} onClick={onClick}>{label}</button>
  );
  return (
    <div className="ed-tabs">
      {tab('compose', ed.screen === 'compose', () => ed.setScreen('compose'))}
      {tab('design', ed.screen === 'design', () => ed.setScreen('design'))}
      {tab('timing', ed.screen === 'timing', () => ed.setScreen('timing'))}
      {tab('song setup', ed.dialog === 'setup', () => ed.openDialog('setup'))}
    </div>
  );
}

/** Undo and redo for the screen you're on: Design keeps its own history. */
function UndoButtons() {
  const ed = useEditor();
  const on = ed.screen === 'design' ? design : ed;
  const key = (id: string) => shortcutOf(id, ed.prefs.keybinds);
  return (
    <>
      <button onClick={() => on.undo()} disabled={!on.canUndo} title={`Undo (${key('undo')})`} aria-label="Undo"><UndoIcon /></button>
      <button onClick={() => on.redo()} disabled={!on.canRedo} title={`Redo (${key('redo')})`} aria-label="Redo"><RedoIcon /></button>
    </>
  );
}

/** Lit while there are unsaved changes: nothing saves by itself. */
function SaveButton() {
  const ed = useEditor();
  return <button className={ed.dirty ? 'lit' : ''} onClick={() => void ed.save()} title={`Save (${shortcutOf('save', ed.prefs.keybinds)})${ed.dirty ? ': there are unsaved changes' : ''}`} aria-label="Save"><SaveIcon /></button>;
}

/** What a mapper reaches for all the time, always one click away (stable keeps these in its menus). */
function QuickBar() {
  const ed = useEditor();
  return (
    <div className="ed-quick">
      <UndoButtons />
      <SaveButton />
      <button onClick={() => void ed.exitEditor()} title="Exit to song select (Esc)" aria-label="Exit to song select"><ExitIcon /></button>
    </div>
  );
}

function ZoomButtons() {
  const ed = useEditor();
  const set = (v: number) => ed.setTimelineZoom(v, true);
  const z = ed.hasProject ? ed.bm.editor.timelineZoom : 1;
  return (
    <div className="ed-zoom">
      <button onClick={() => set(z * 1.25)} title="Zoom in (Alt + wheel on the timeline)"><PlusIcon /></button>
      <button onClick={() => set(z / 1.25)} title="Zoom out"><MinusIcon /></button>
    </div>
  );
}

function ComposeTopRight() {
  const ed = useEditor();
  const alt = useAltHeld();
  const mode = ed.bm.general.mode;
  return (
    <>
      {/* Like stable, holding Alt swaps the divisor slider for the distance spacing one. */}
      {alt && (mode === 0 || mode === 2) ? <DistanceSpacing /> : <BeatSnapDivisor />}
      <button className="ed-insert-break" onClick={() => ed.insertBreak()}>Insert Break Time</button>
      <PositionReadout />
    </>
  );
}

/** Alt held on the keyboard or on the touch bar. */
function useAltHeld() {
  const [held, setHeld] = useState(false);
  const touchAlt = useTouchMods().alt;
  useEffect(() => {
    const key = (e: KeyboardEvent) => setHeld(e.altKey);
    const blur = () => setHeld(false);
    window.addEventListener('keydown', key);
    window.addEventListener('keyup', key);
    window.addEventListener('blur', blur);
    return () => {
      window.removeEventListener('keydown', key);
      window.removeEventListener('keyup', key);
      window.removeEventListener('blur', blur);
    };
  }, []);
  return held || touchAlt;
}

/** "Beat Snap Divisor:" slider with stable's 1/1 … 1/16 stops. */
function BeatSnapDivisor() {
  const ed = useEditor();
  // 1/5, 1/7 and 1/9 (Shift + the number) sit on the stop below them.
  const i = Math.max(0, DIVISORS.findLastIndex((d) => d <= ed.beatDivisor));
  return (
    <SnapSlider
      label="Beat Snap Divisor:"
      value={`1/${ed.beatDivisor}`}
      f={i / (DIVISORS.length - 1)}
      set={(f) => ed.setBeatDivisor(DIVISORS[Math.round(f * (DIVISORS.length - 1))])}
    />
  );
}

/** "Distance Spacing:" slider over the 0.1x … 6x range, in 0.1x steps (Alt + wheel still goes finer with Shift). */
function DistanceSpacing() {
  const ed = useEditor();
  const ds = ed.bm.editor.distanceSpacing;
  return (
    <SnapSlider
      label="Distance Spacing:"
      value={`${fmt(ds, 2)}x`}
      f={(ds - 0.1) / 5.9}
      set={(f) => ed.setDistanceSpacing(Math.round((0.1 + f * 5.9) * 10) / 10)}
    />
  );
}

function SnapSlider({ label, value, f, set }: { label: string; value: string; f: number; set: (f: number) => void }) {
  const track = useRef<HTMLDivElement>(null);
  const setFrom = (clientX: number) => {
    const r = track.current!.getBoundingClientRect();
    set(Math.max(0, Math.min(1, (clientX - r.left) / r.width)));
  };
  const pct = `${Math.max(0, Math.min(1, f)) * 100}%`;
  return (
    <div className="ed-divisor">
      <div className="ed-divisor-label">{label}</div>
      <div
        className="ed-divisor-track"
        ref={track}
        onPointerDown={(e) => {
          (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
          setFrom(e.clientX);
        }}
        onPointerMove={(e) => e.buttons & 1 && setFrom(e.clientX)}
        data-wheel="divisor"
      >
        <div className="ed-divisor-fill" style={{ width: pct }} />
        <div className="ed-divisor-knob" style={{ left: pct }} />
      </div>
      <div className="ed-divisor-value">{value}</div>
    </div>
  );
}

function objectEnd(o: HitObject): Vec2 {
  return o.kind === 'slider' ? sliderEndPosition(o) : { x: o.x, y: o.y };
}

/** Top-right readout: cursor or selection position, plus distance snap ratios to the neighbours. */
function PositionReadout() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(
    () =>
      onFrame(() => {
        const el = ref.current;
        if (!el || !editor.hasProject) return;
        const sel = editor.selectedObjects;
        const lines: string[] = [];
        const bm = editor.bm;
        if (sel.length === 1 && sel[0].kind !== 'spinner' && bm.general.mode === 0) {
          const o = sel[0];
          lines.push(`x:${Math.round(o.x)} y:${Math.round(o.y)}`);
          const objs = bm.hitObjects.filter((x) => x.kind !== 'spinner');
          const idx = objs.indexOf(o);
          const ratio = (a: HitObject, b: HitObject) => {
            const from = objectEnd(a);
            const ds = bm.editor.distanceSpacing || 1;
            const expected = expectedDistance(objectEndTime(bm, a), b.time) / ds;
            return expected > 0 ? Math.hypot(b.x - from.x, b.y - from.y) / expected : 0;
          };
          if (idx > 0) lines.push(`Prev: ${fmt(ratio(objs[idx - 1], o), 2)}x`);
          if (idx >= 0 && idx < objs.length - 1) lines.push(`Next: ${fmt(ratio(o, objs[idx + 1]), 2)}x`);
          if (o.kind === 'slider') {
            // One span's length in beats (and osu!px), and the green line's velocity multiplier in effect there.
            const beats = o.length / pixelsPerBeat(bm, o.time);
            lines.push(`Length: ${fmt(beats, 2)} beats${o.slides > 1 ? ` ×${o.slides}` : ''} (${Math.round(o.length)}px)`);
            lines.push(`SV: ${fmt(svAt(bm, o.time), 2)}x`);
          }
          el.classList.add('selected');
        } else {
          const c = activePlayfield.current?.cursor;
          lines.push(c ? `x:${Math.round(c.x)} y:${Math.round(c.y)}` : '');
          el.classList.remove('selected');
        }
        const [pos, rest] = [...el.children];
        const more = lines.slice(1).join('\n');
        if (pos.textContent !== lines[0]) pos.textContent = lines[0];
        if (rest.textContent !== more) rest.textContent = more;
      }),
    [],
  );
  // Like stable, clicking the selected object's position lets you type exact coordinates.
  const edit = async () => {
    const sel = editor.selectedObjects;
    if (sel.length !== 1 || sel[0].kind === 'spinner' || editor.bm.general.mode !== 0) return;
    const o = sel[0];
    const r = await inputBox('Position', 'X and Y (playfield is 512 × 384):', `${Math.round(o.x)} ${Math.round(o.y)}`);
    const [x, y] = (r ?? '').split(/[\s,;]+/).filter(Boolean).map(Number);
    if (Number.isFinite(x) && Number.isFinite(y)) editor.nudgePosition(Math.round(x) - o.x, Math.round(y) - o.y);
  };
  return (
    <div className="ed-position" ref={ref}>
      <div onClick={() => void edit()} />
      <div />
    </div>
  );
}

// ------------------------------------------------------------------ compose side panels

const TOOL_ICONS: Record<Tool, () => ReactNode> = { select: SelectIcon, circle: CircleIcon, slider: SliderIcon, spinner: SpinnerIcon };

const TOOLS = (mode: number): Tool[] => (mode === 3 ? ['select', 'circle', 'slider'] : ['select', 'circle', 'slider', 'spinner']);

function toolLabel(mode: number, t: Tool): string {
  if (mode === 3) return { select: 'Select', circle: 'Note', slider: 'Hold', spinner: '' }[t];
  if (mode === 2) return { select: 'Select', circle: 'Fruit', slider: 'Juice Stream', spinner: 'Banana Shower' }[t];
  return { select: 'Select', circle: 'Circle', slider: 'Slider', spinner: 'Spinner' }[t];
}

function SampleDropdown({ label, value, onChange }: { label: string; value: number; onChange: (v: SampleSet) => void }) {
  return (
    <div className="ed-sample">
      <div className="ed-sample-label">{label}</div>
      <select value={value} onChange={(e) => onChange(Number(e.target.value) as SampleSet)}>
        {value === -1 && <option value={-1}>(mixed)</option>}
        {SAMPLE_SET_NAMES.map((n, i) => <option key={n} value={i}>{n[0].toUpperCase() + n.slice(1)}</option>)}
      </select>
    </div>
  );
}

function ComposeLeft() {
  const ed = useEditor();
  const mode = ed.bm.general.mode;
  const s = ed.selectionHitsoundState();
  return (
    <div className="ed-left">
      <SampleDropdown label="Sampleset" value={s.normalSet} onChange={(v) => ed.setSampleSet('normal', v)} />
      <SampleDropdown label="Additions" value={s.additionSet} onChange={(v) => ed.setSampleSet('addition', v)} />
      <div className="ed-tools">
        {TOOLS(mode).map((t, i) => {
          const Icon = TOOL_ICONS[t];
          return (
            <button key={t} className={`ed-tool ${ed.tool === t ? 'active' : ''}`} onClick={() => ed.setTool(t)} title={`${toolLabel(mode, t)} (${i + 1})`}>
              <Icon />
              <span>{toolLabel(mode, t)}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function Toggle({ on, onClick, top, bottom, icon, title }: { on: boolean; onClick: () => void; top: string; bottom?: string; icon: ReactNode; title: string }) {
  return (
    <button className={`ed-toggle ${on ? 'on' : ''} ${bottom ? 'two' : 'one'}`} onClick={onClick} title={title}>
      {bottom && <span>{top}</span>}
      {icon}
      <span>{bottom ?? top}</span>
    </button>
  );
}

function ComposeRight() {
  const ed = useEditor();
  const s = ed.selectionHitsoundState();
  const mode = ed.bm.general.mode;
  // No hover tooltips on a phone: the distance snap button shows its spacing instead of "Snap".
  const touch = useTouch();
  const ds = `${fmt(ed.bm.editor.distanceSpacing, 2)}x`;
  return (
    <div className="ed-right">
      {mode !== 3 && <Toggle on={s.newCombo} onClick={() => ed.toggleNewCombo()} top="New" bottom="Combo" icon={<NewComboIcon />} title="New Combo (Q)" />}
      <Toggle on={s.whistle} onClick={() => ed.toggleAddition(2)} top="Whistle" icon={<WhistleIcon />} title="Whistle (W)" />
      <Toggle on={s.finish} onClick={() => ed.toggleAddition(4)} top="Finish" icon={<FinishIcon />} title="Finish (E)" />
      <Toggle on={s.clap} onClick={() => ed.toggleAddition(8)} top="Clap" icon={<ClapIcon />} title="Clap (R)" />
      {mode === 0 && <Toggle on={ed.prefs.gridSnap} onClick={() => { ed.setPrefs({ gridSnap: !ed.prefs.gridSnap }); }} top="Grid" bottom="Snap" icon={<GridSnapIcon />} title="Grid Snap (T, hold Shift to toggle)" />}
      {(mode === 0 || mode === 2) && <Toggle on={ed.prefs.distanceSnap} onClick={() => { ed.setPrefs({ distanceSnap: !ed.prefs.distanceSnap }); }} top="Distance" bottom={touch ? ds : 'Snap'} icon={<DistanceSnapIcon />} title={`Distance Snap (Y, hold Alt to toggle) · ${fmt(ed.bm.editor.distanceSpacing, 2)}x (Alt + wheel)`} />}
      <Toggle on={ed.locked} onClick={() => { ed.locked = !ed.locked; ed.emit(); }} top="Lock" bottom="Notes" icon={<LockIcon />} title="Lock Notes (L)" />
    </div>
  );
}

// ------------------------------------------------------------------ phone

/**
 * Mapping on a phone held sideways. Height is what limits the playfield there, so nothing sits above or below it but
 * the timeline: time and tools are on the left, what applies to the next object or the selection on the right, and
 * the rest in the toolbox.
 */
function PhoneCompose() {
  const ed = useEditor();
  const [song, setSong] = useState(false);
  const time = useRef<HTMLButtonElement>(null);
  useEffect(() => onFrame((t) => void (time.current && (time.current.textContent = formatTimestamp(t)))), []);
  const mode = ed.bm.general.mode;
  const s = ed.selectionHitsoundState();
  const placing = ed.tool !== 'select';
  const snap = placing && (mode === 0 || mode === 2);
  const spacing = (d: number) => {
    if (!ed.prefs.distanceSnap) ed.setPrefs({ distanceSnap: true });
    ed.setDistanceSpacing(ed.bm.editor.distanceSpacing + d);
  };
  return (
    <>
      <div className="ph-side left">
        <div className="ph-col">
          {TOOLS(mode).map((t) => {
            const Icon = TOOL_ICONS[t];
            return <button key={t} className={`ed-tool ${ed.tool === t ? 'active' : ''}`} onClick={() => ed.setTool(t)} aria-label={toolLabel(mode, t)}><Icon /></button>;
          })}
          <button className="ed-tool" onClick={() => { music.pause(); ed.openDialog('test'); }} aria-label="Test play"><TestIcon />Test</button>
        </div>
        <div className="ph-col">
          <select className="ph-divisor" value={ed.beatDivisor} onChange={(e) => ed.setBeatDivisor(Number(e.target.value))} aria-label="Beat snap divisor">
            {[...new Set([...DIVISORS, ed.beatDivisor])].sort((a, b) => a - b).map((d) => <option key={d} value={d}>1/{d}</option>)}
          </select>
          <JogStrip />
          <PlayButton />
          <button className="ph-time" ref={time} onClick={() => setSong(!song)} title="Show the song bar" />
        </div>
      </div>
      <div className="ph-side right">
        <ContextBar>
          {(placing || ed.selection.size > 0) && (
            <>
              <SampleDropdown label="Sampleset" value={s.normalSet} onChange={(v) => ed.setSampleSet('normal', v)} />
              <SampleDropdown label="Additions" value={s.additionSet} onChange={(v) => ed.setSampleSet('addition', v)} />
            </>
          )}
          {placing && <AutoAdvance />}
          {snap && (
            <>
              <button onClick={() => spacing(-0.1)}>Spacing −</button>
              <button onClick={() => spacing(0.1)}>Spacing +</button>
            </>
          )}
        </ContextBar>
        {(placing || ed.selection.size > 0) && (
          <div className="ph-col">
            {mode !== 3 && <Toggle on={s.newCombo} onClick={() => ed.toggleNewCombo()} top="Combo" icon={<NewComboIcon />} title="New Combo" />}
            <Toggle on={s.whistle} onClick={() => ed.toggleAddition(2)} top="Whistle" icon={<WhistleIcon />} title="Whistle" />
            <Toggle on={s.finish} onClick={() => ed.toggleAddition(4)} top="Finish" icon={<FinishIcon />} title="Finish" />
            <Toggle on={s.clap} onClick={() => ed.toggleAddition(8)} top="Clap" icon={<ClapIcon />} title="Clap" />
            {snap && <Toggle on={ed.prefs.distanceSnap} onClick={() => ed.setPrefs({ distanceSnap: !ed.prefs.distanceSnap })} top={`${fmt(ed.bm.editor.distanceSpacing, 2)}x`} icon={<DistanceSnapIcon />} title="Distance Snap" />}
          </div>
        )}
      </div>
      <NodeMenuPopup />
      {song && (
        <div className="ed-bottom ph-song">
          <TimeDisplay />
          <div className="ed-progress"><SongProgress /></div>
          <div className="ed-transport">
            <SpeedButton />
            <button onClick={() => setSong(false)} aria-label="Close the song bar">✕</button>
          </div>
        </div>
      )}
    </>
  );
}

// ------------------------------------------------------------------ tips

const TIPS = [
  'Esc goes back to song select. If you have unsaved changes, you are asked whether to save them first.',
  'Nothing saves automatically: press Ctrl+S or the save button, which turns yellow while there are unsaved changes. If you are logged in, saving also syncs the map to your account.',
  'When copying objects (Ctrl+C), the clipboard will contain the current time location and combo numbers of selected objects. This is especially useful for writing map feedback!',
  'Distance snap is a handy tool for precise spacing calculations. Hold the “Alt” key to toggle it.',
  'Try synchronizing the most important sounds in a song to clicks in gameplay. This is especially important when deciding slider rhythms!',
  'Hold Shift to toggle grid snap and Alt to toggle distance snap while you place or drag objects.',
  'Alt + mouse wheel changes the distance spacing over the playfield, and zooms when the cursor is over the timeline.',
  'Ctrl + mouse wheel changes the beat snap divisor. Shift + 1 to 9 sets it directly.',
  'Double click an object in the timeline (or a slider end on the playfield) to jump to it.',
  'Click an edge of a selected slider in the timeline to give that edge its own hitsounds.',
  'F5 tests the map from the current time. F6 opens Timing Setup.',
  'Drag the end of a slider in the timeline to add or remove repeats.',
];

// Touch screens get these instead: the gestures that stand in for the mouse and keys.
const TOUCH_TIPS = [
  'Hold an object to add it to the selection or take it out, on the playfield or the timeline. Keep holding and drag to select more.',
  'Tap with two fingers to undo, with three to redo.',
  'Pinch the playfield to change the distance spacing, or the timeline to zoom it.',
  'Swipe with two fingers to seek. The jog strip steps one beat tick at a time.',
  'While placing a slider, double tap to make the last node red; +Repeat adds a repeat.',
  'Tap a node of a selected slider to make it red or delete it. Hold the slider to add a node.',
  'Nothing saves automatically: tap the save button, which turns yellow while there are unsaved changes.',
  'Every gesture is listed in Help → Show in-game help.',
];

function Tip() {
  const tips = useTouch() ? TOUCH_TIPS : TIPS;
  const [i, setI] = useState(() => Math.floor(Math.random() * TIPS.length));
  useEffect(() => {
    const t = setInterval(() => setI((n) => (n + 1) % TIPS.length), 20000);
    return () => clearInterval(t);
  }, []);
  return <div className="ed-tip" key={i}>{tips[i % tips.length]}</div>;
}

// ------------------------------------------------------------------ bottom bar

const PERCENT = new Intl.NumberFormat(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 });

function TimeDisplay() {
  const ref = useRef<HTMLSpanElement>(null);
  const pctRef = useRef<HTMLSpanElement>(null);
  const [editing, setEditing] = useState(false);
  useEffect(
    () =>
      onFrame((t) => {
        if (ref.current) ref.current.textContent = formatTimestamp(t);
        if (pctRef.current) {
          const d = music.duration;
          const pct = !d ? '' : t < 0 ? 'intro' : t > d ? 'outro' : `${PERCENT.format((t / d) * 100)}%`;
          if (pctRef.current.textContent !== pct) pctRef.current.textContent = pct;
        }
      }),
    [],
  );
  if (editing) {
    return (
      <input
        className="ed-time-input"
        autoFocus
        placeholder="00:00:000 (1,2,3) -"
        defaultValue={formatTimestamp(music.time)}
        onFocus={(e) => e.target.select()}
        onBlur={() => setEditing(false)}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Enter') {
            jumpToTimestamp((e.target as HTMLInputElement).value);
            setEditing(false);
          } else if (e.key === 'Escape') setEditing(false);
        }}
      />
    );
  }
  return (
    <div className="ed-time" onClick={() => setEditing(true)} title="Click to go to a time, or paste a timestamp like 00:12:345 (1,2,3) -">
      <span ref={ref} className="ed-time-value">00:00:000</span>
      <span ref={pctRef} className="ed-time-pct" />
    </div>
  );
}

/** Go to a pasted modding timestamp and select the objects it names, like stable's timestamp box. */
export function jumpToTimestamp(text: string) {
  const m = /(\d+):(\d{1,2})(?:[:.](\d{1,3}))?\s*(?:\(([^)]*)\))?/.exec(text.trim());
  if (!m) return;
  const t = Number(m[1]) * 60000 + Number(m[2]) * 1000 + Number((m[3] ?? '0').padEnd(3, '0'));
  music.seek(t, true);
  if (!m[4]) return;
  const bm = editor.bm;
  const ids: number[] = [];
  if (bm.general.mode === 3) {
    for (const part of m[4].split(',')) {
      const [time, col] = part.split('|').map(Number);
      const o = bm.hitObjects.find((x) => Math.abs(x.time - time) < 2 && editor.objectLabel(x).endsWith(`|${col}`));
      if (o) ids.push(o.id);
    }
  } else {
    const wanted = m[4].split(',').map((s) => s.trim());
    const after = bm.hitObjects.filter((o) => o.time >= t - 1);
    let k = 0;
    for (const o of after) {
      if (k >= wanted.length) break;
      if (editor.objectLabel(o) === wanted[k]) {
        ids.push(o.id);
        k++;
      }
    }
  }
  if (ids.length) {
    editor.setTool('select');
    editor.select(ids);
  }
}

const RATES = [0.25, 0.5, 0.75, 1, 1.5];

function SpeedButton() {
  const ed = useEditor();
  const i = RATES.findIndex((r) => Math.abs(music.rate - r) < 0.001);
  return (
    <button className={`ed-speed ${i === 3 ? '' : 'lit'}`} onClick={() => ed.setPlaybackRate(RATES[(i + RATES.length - 1) % RATES.length])} title="Playback rate">
      {Math.round(music.rate * 100)}%
    </button>
  );
}

function BottomBar() {
  const ed = useEditor();
  const [, force] = useState(0);
  useEffect(() => music.onChange(() => force((n) => n + 1)), []);
  const phone = usePhone();
  if (phone) {
    // Phone: undo, redo, test and save in thumb reach, and one speed button that steps 100 → 75 → 50 → 25 → 150%.
    return (
      <div className="ed-bottom">
        <TimeDisplay />
        <div className="ed-progress">
          <SongProgress />
        </div>
        <div className="ed-transport">
          <button onClick={() => music.toggle()} title={music.playing ? 'Pause' : 'Play'}>{music.playing ? <PauseIcon /> : <PlayIcon />}</button>
          <UndoButtons />
          <button className="ed-test" onClick={() => { music.pause(); ed.openDialog('test'); }} title="Test"><TestIcon /></button>
          <SaveButton />
          <SpeedButton />
        </div>
      </div>
    );
  }
  return (
    <div className="ed-bottom">
      <TimeDisplay />
      <div className="ed-progress">
        <SongProgress />
      </div>
      <div className="ed-transport">
        <button onClick={() => void music.play()} title="Play (X)" className={music.playing ? 'lit' : ''}><PlayIcon /></button>
        <button onClick={() => music.pause()} title="Pause (C / Space)"><PauseIcon /></button>
        <button onClick={() => music.stop()} title="Stop"><StopIcon /></button>
        <button className="ed-test" onClick={() => { music.pause(); ed.openDialog('test'); }} title={`Test (${shortcutOf('test', ed.prefs.keybinds)})`}><TestIcon /> Test</button>
      </div>
      <div className="ed-rate">
        <span className="ed-rate-label">Playback Rate</span>
        {RATES.map((r) => (
          <button key={r} className={Math.abs(music.rate - r) < 0.001 ? 'active' : ''} onClick={() => ed.setPlaybackRate(r)}>
            {r * 100}%
          </button>
        ))}
        {!RATES.some((r) => Math.abs(music.rate - r) < 0.001) && <span className="ed-rate-custom">{Math.round(music.rate * 100)}%</span>}
      </div>
    </div>
  );
}
