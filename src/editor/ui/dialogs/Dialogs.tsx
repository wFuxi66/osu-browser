import { useMemo, useState } from 'react';
import { music } from '../../../audio/music';
import { Check, OkCancel, WinDialog, WinTabs } from '../../../ui/win';
import { runAiMod } from '../../aimod';
import { ACTIONS, keyLabel, keysFor, type Keybinds } from '../../keybinds';
import { editor, formatTimestamp, useEditor } from '../../store';
import { Player } from '../../../play/Player';
import { useTouch } from '../../../ui/touch';
import { SetupDialog } from './SetupDialog';
import { TimingSetupDialog } from './TimingSetupDialog';
import {
  CompletionatorDialog,
  DifficultiesDialog,
  FilesDialog,
  MergerDialog,
  NotepadDialog,
  ObjectSettingsDialog,
  PolygonDialog,
  RotateDialog,
  ScaleDialog,
  StreamDialog,
} from './ToolDialogs';

export function Dialogs() {
  const ed = useEditor();
  switch (ed.dialog) {
    case 'setup': return <SetupDialog key={ed.pendingNewDifficulty ? 'new' : ed.diffIndex} />;
    case 'timingPoints': return <TimingSetupDialog />;
    case 'rotate': return <RotateDialog />;
    case 'scale': return <ScaleDialog />;
    case 'polygon': return <PolygonDialog />;
    case 'stream': return <StreamDialog />;
    case 'completionator': return <CompletionatorDialog />;
    case 'merger': return <MergerDialog />;
    case 'aimod': return <AiModDialog />;
    case 'difficulties': return <DifficultiesDialog />;
    case 'shortcuts': return <ShortcutsDialog />;
    case 'export': return <FilesDialog />;
    case 'osuText': return <NotepadDialog kind="osu" />;
    case 'osbText': return <NotepadDialog kind="osb" />;
    case 'objectSettings': return <ObjectSettingsDialog />;
    case 'test': return <Player mode="test" />;
    default: return null;
  }
}

const AIMOD_TABS = ['All', 'Compose', 'Design', 'Timing', 'Meta', 'Mapset'] as const;

// Like stable's, the AiMod window stays open while you map (see .win-modeless) and its list follows each edit.
function AiModDialog() {
  const ed = useEditor();
  const [tab, setTab] = useState<(typeof AIMOD_TABS)[number]>('All');
  const [distanceSnap, setDistanceSnap] = useState(false);
  const issues = useMemo(() => runAiMod(ed.project!, ed.bm, distanceSnap), [ed.contentRev, ed.diffIndex, distanceSnap, ed.bm.editor.distanceSpacing]); // eslint-disable-line react-hooks/exhaustive-deps
  const shown = issues.filter((i) => tab === 'All' || i.category === tab);
  const close = () => ed.openDialog(null);
  return (
    <WinDialog title="AiMod" width={640} className="win-modeless" onClose={close} footer={<div className="win-okcancel"><button onClick={close}>Close</button></div>}>
      <WinTabs tabs={AIMOD_TABS} value={tab} onChange={setTab}>
        <div className="win-list" style={{ height: 320 }}>
          <table>
            <thead><tr><th>Time</th><th>Type</th><th>Category</th><th>Description</th></tr></thead>
            <tbody>
              {shown.map((i, k) => (
                <tr
                  key={k}
                  onClick={() => {
                    if (i.time !== undefined) music.seek(i.time);
                    if (i.objectIds) editor.select(i.objectIds);
                  }}
                >
                  <td className="win-mono">{i.time !== undefined ? formatTimestamp(i.time) : ''}</td>
                  <td style={{ color: i.severity === 'error' ? '#c00' : i.severity === 'warning' ? '#b07000' : '#06c' }}>{{ error: 'Problem', warning: 'Warning', info: 'Note' }[i.severity]}</td>
                  <td>{i.category}</td>
                  <td style={{ whiteSpace: 'normal' }}>{i.message}</td>
                </tr>
              ))}
              {shown.length === 0 && <tr><td colSpan={4}>No problems were found in this map!</td></tr>}
            </tbody>
          </table>
        </div>
        <Check label="Check distance snap" checked={distanceSnap} onChange={setDistanceSnap} />
        <p className="win-muted">Click an entry to jump to it and select its objects.</p>
      </WinTabs>
    </WinDialog>
  );
}

// What the key bindings (Options → Input) can't show: the mouse, and keys that act while held.
const OTHER_CONTROLS: [string, [string, string][]][] = [
  ['Mouse', [
    ['Wheel', 'Seek'], ['Shift + Wheel', 'Seek 4x'], ['Ctrl + Wheel', 'Beat snap divisor'],
    ['Alt + Wheel', 'Distance snap (playfield) / zoom (timeline)'], ['Alt + Shift + Wheel', 'Distance snap, fine'], ['Ctrl + Alt + Wheel', 'Switch tool'],
    ['Double click', 'Jump to object / slider end'], ['Right click', 'Delete (select tool) / new combo or finish (placing)'],
  ]],
  ['Held keys', [
    ['Shift (hold)', 'Toggle grid snap while placing'], ['Alt (hold)', 'Toggle distance snap while placing'], ['Esc', 'Cancel, or back to song select (asks to save)'],
    ['T (Timing screen)', 'Tap tempo'], ['Shift / Ctrl on ‹ ›', '5x / fine steps'],
  ]],
];

// Touch screens: the gestures standing in for the mouse and the held keys (see src/ui/touch.ts).
const TOUCH_CONTROLS: [string, [string, string][]] = ['Touch', [
  ['Tap', 'Click: select, or place with a placement tool'], ['Drag (placing)', 'Aim; the object goes where the finger lifts'],
  ['Drag empty space (select)', 'Move the selection'], ['Long press an object', 'Add it to the selection, or take it out'],
  ['Tap a slider node', 'Make it red / white, or delete it'], ['Long press a selected slider', 'Add a node there'],
  ['Double tap', 'Jump to the object; red node while placing a slider'], ['Two-finger swipe', 'Seek'],
  ['Pinch (playfield)', 'Distance spacing'], ['Pinch (timeline)', 'Zoom'], ['Long press + drag', 'Add a box to the selection'],
  ['Two / three-finger tap', 'Undo / redo'], ['Jog strip', 'Drag to step through the beat ticks'],
  ['… button', 'Sticky Ctrl (multi-select), Alt (distance snap) and Shift'],
]];

function ShortcutsDialog() {
  const close = () => editor.openDialog(null);
  const touch = useTouch();
  const groups = [...bindingGroups(editor.prefs.keybinds), ...OTHER_CONTROLS];
  groups.splice(touch ? 0 : groups.length, 0, TOUCH_CONTROLS);
  return (
    <WinDialog title="osu! editor help" width={760} onClose={close} footer={<OkCancel okLabel="Close" onOk={close} onCancel={close} />}>
      <p className="win-muted">
        Letter keys follow your keyboard layout (on AZERTY, W is the key labelled W). Browsers keep Ctrl+W and sometimes Ctrl+N for themselves;
        Alt+W sets the normal addition set. Change any key in Options → Input.
      </p>
      <div className="help-grid">
        {groups.map(([group, list]) => (
          <div key={group} className="win-group">
            <b>{group}</b>
            <table>
              <tbody>
                {list.map(([k, v]) => (
                  <tr key={v}>
                    <td className="help-key">{k}</td>
                    <td>{v}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
      </div>
    </WinDialog>
  );
}

/** The keyboard shortcuts as currently bound, by group. */
function bindingGroups(binds: Keybinds): [string, [string, string][]][] {
  const groups = new Map<string, [string, string][]>();
  for (const x of ACTIONS) {
    // 55 column keys for 1K-10K would bury the editor's own; they're in Options → Input.
    if (x.group === 'osu!mania') continue;
    const keys = keysFor(x.id, binds);
    if (!groups.has(x.group)) groups.set(x.group, []);
    groups.get(x.group)!.push([keys.length ? keys.map(keyLabel).join(' or ') : '(none)', x.label]);
  }
  return [...groups];
}
