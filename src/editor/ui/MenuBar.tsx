import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useCloud } from '../../App';
import { music } from '../../audio/music';
import { serializeBeatmap } from '../../osu/serializer';
import { cloud } from '../../project/cloud';
import { downloadBlob, downloadText, exportOsz, osuFilename, oszFilename } from '../../project/project';
import { options } from '../../ui/options';
import { enterFullscreen, leaveFullscreen } from '../../ui/TouchChrome';
import { confirmBox, inputBox } from '../../ui/prompt';
import { autoBreaks } from '../breaks';
import { DIVISORS } from '../shortcuts';
import { shortcutOf } from '../keybinds';
import { design } from '../storyboard/design';
import { editor, GRID_SIZES, useEditor } from '../store';
import { onMenuChange, openMenu, setOpenMenu } from './menuState';

interface Item {
  label: string;
  shortcut?: string;
  action?: () => void;
  checked?: boolean;
  disabled?: boolean;
  separator?: boolean;
  submenu?: Item[];
}

const sep: Item = { label: '', separator: true };

function useOpenMenu() {
  return useSyncExternalStore(onMenuChange, openMenu);
}

function MenuList({ items, onDone, sub }: { items: Item[]; onDone: () => void; sub?: boolean }) {
  const [hoverSub, setHoverSub] = useState<number | null>(null);
  return (
    <div className={`wm-list ${sub ? 'sub' : ''}`}>
      {items.map((it, i) =>
        it.separator ? (
          <div key={i} className="wm-sep" />
        ) : (
          <div
            key={i}
            className={`wm-item ${it.disabled ? 'disabled' : ''} ${hoverSub === i ? 'hot' : ''}`}
            onMouseEnter={() => setHoverSub(it.submenu ? i : null)}
            onClick={(e) => {
              e.stopPropagation();
              // Touch has no hover: tapping an item with a submenu opens it.
              if (it.submenu) setHoverSub(i);
              if (it.disabled || it.submenu) return;
              onDone();
              it.action?.();
            }}
          >
            <span className="wm-check">{it.checked ? '✓' : ''}</span>
            <span className="wm-label">{it.label}</span>
            <span className="wm-shortcut">{it.shortcut ?? ''}</span>
            <span className="wm-arrow">{it.submenu ? '▸' : ''}</span>
            {it.submenu && hoverSub === i && !it.disabled && <MenuList items={it.submenu} onDone={onDone} sub />}
          </div>
        ),
      )}
    </div>
  );
}

function Menu({ title, items }: { title: string; items: Item[] }) {
  const open = useOpenMenu() === title;
  const anyOpen = useOpenMenu() !== null;
  return (
    <div className="wm-menu">
      <button
        className={`wm-title ${open ? 'open' : ''}`}
        // Pointer events: a tap on a tablet may never send mousedown.
        onPointerDown={(e) => {
          e.stopPropagation();
          setOpenMenu(open ? null : title);
        }}
        onMouseEnter={() => anyOpen && setOpenMenu(title)}
      >
        {title}
      </button>
      {open && <MenuList items={items} onDone={() => setOpenMenu(null)} />}
    </div>
  );
}

const pct = (v: number) => `${Math.round(v * 100)}%`;

export function MenuBar() {
  const { menus, caption } = useMenus();
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const close = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && setOpenMenu(null);
    window.addEventListener('pointerdown', close);
    return () => window.removeEventListener('pointerdown', close);
  }, []);

  return (
    <div className="wm-bar" ref={ref}>
      {menus.map(([title, items]) => <Menu key={title} title={title} items={items} />)}
      <div className="wm-caption" title="Unsaved changes are marked with *">{caption}</div>
    </div>
  );
}

const PHONE_MENU = '☰';

/**
 * Phone layout: the menu strip and the screen tabs fold into one button in the top bar's corner, so their rows
 * go to the playfield. It names the screen you're on, and a dot marks unsaved changes.
 */
export function PhoneMenu() {
  const ed = useEditor();
  const { menus, caption } = useMenus();
  const open = useOpenMenu() === PHONE_MENU;
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // pointerdown: the playfield's touch handling swallows the mouse events a tap would send.
    const close = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && openMenu() === PHONE_MENU && setOpenMenu(null);
    window.addEventListener('pointerdown', close);
    return () => window.removeEventListener('pointerdown', close);
  }, []);

  const done = () => setOpenMenu(null);
  const screen = ed.dialog === 'setup' ? 'setup' : ed.screen;
  const tab = (label: string, active: boolean, go: () => void) => (
    <button className={active ? 'active' : ''} onClick={() => { done(); go(); }}>{label}</button>
  );
  const items: Item[] = menus.map(([label, submenu]) => ({ label, submenu }));
  if (document.fullscreenElement) items.unshift({ label: 'Leave fullscreen', action: leaveFullscreen }, sep);
  else if (document.fullscreenEnabled) items.unshift({ label: 'Fullscreen (more room)', action: () => void enterFullscreen() }, sep);
  return (
    <div className="ed-phone-menu" ref={ref}>
      <button className={`ed-phone-menu-btn ${open ? 'open' : ''}`} onClick={() => setOpenMenu(open ? null : PHONE_MENU)} title="Menu">
        <span className="ed-phone-menu-icon">☰{ed.dirty && <i />}</span>
        <small>{screen}</small>
      </button>
      {open && (
        <div className="ed-phone-sheet">
          <div className="ed-phone-caption">{caption}</div>
          <div className="ed-phone-tabs">
            {tab('compose', screen === 'compose', () => ed.setScreen('compose'))}
            {tab('design', screen === 'design', () => ed.setScreen('design'))}
            {tab('timing', screen === 'timing', () => ed.setScreen('timing'))}
            {tab('song setup', screen === 'setup', () => ed.openDialog('setup'))}
          </div>
          <MenuList items={items} onDone={done} />
        </div>
      )}
    </div>
  );
}

function useMenus(): { menus: [string, Item[]][]; caption: string } {
  const ed = useEditor();
  useCloud();
  const bm = ed.bm;
  const p = ed.prefs;
  const hasSel = ed.selection.size > 0;
  const key = (id: string) => shortcutOf(id, p.keybinds);
  const mode = bm.general.mode;
  const setId = bm.metadata.beatmapSetId;

  const exportPackage = async () => downloadBlob(await exportOsz(ed.project!), oszFilename(ed.project!));

  const file: Item[] = [
    { label: 'Clear All Notes', shortcut: key('clearAll'), action: () => void ed.clearAllNotes() },
    {
      label: 'Open Difficulty...',
      submenu: [
        {
          label: 'For Editing',
          submenu: ed.project!.difficulties.map((d, i) => ({
            label: `${d.beatmap.metadata.version || '(unnamed)'}${['', ' (osu!taiko)', ' (osu!catch)', ' (osu!mania)'][d.beatmap.general.mode]}`,
            checked: i === ed.diffIndex,
            action: () => void ed.requestSwitchDifficulty(d.id),
          })),
        },
        {
          // Stable only has this for osu!mania; here it's drawn on the osu! playfield. Never saved into the map.
          label: 'For Reference',
          disabled: mode !== 0,
          submenu: [
            { label: 'None', checked: !ed.reference, action: () => { ed.referenceId = null; ed.emit(); } },
            ...ed.project!.difficulties.flatMap((d, i) =>
              i === ed.diffIndex ? [] : [{
                label: d.beatmap.metadata.version || '(unnamed)',
                checked: ed.referenceId === d.id,
                disabled: d.beatmap.general.mode !== mode,
                action: () => { ed.referenceId = d.id; ed.emit(); },
              }],
            ),
          ],
        },
      ],
    },
    { label: 'Save', shortcut: key('save'), action: () => void ed.save() },
    { label: 'Create a new Difficulty...', action: () => void ed.beginNewDifficulty() },
    sep,
    { label: 'Revert to Saved', shortcut: key('revert'), action: () => ed.revertToSaved() },
    { label: 'Revert to Saved (Full)', shortcut: key('revertFull'), action: () => void ed.revertToSavedFull() },
    sep,
    { label: 'Test Beatmap', shortcut: key('test'), action: () => { music.pause(); ed.openDialog('test'); } },
    { label: 'Open AiMod', shortcut: key('aimod'), action: () => ed.openDialog('aimod') },
    sep,
    { label: 'Export Package', action: () => void exportPackage() },
    { label: 'Export Difficulty (.osu)...', action: () => downloadText(serializeBeatmap(bm), osuFilename(bm)) },
    sep,
    { label: 'Open Song Folder', action: () => ed.openDialog('export') },
    { label: 'Open .osu in Notepad', action: () => ed.openDialog('osuText') },
    { label: 'Open .osb in Notepad', action: () => ed.openDialog('osbText') },
    sep,
    { label: 'Exit...', shortcut: 'Esc', action: () => void ed.exitEditor() },
  ];

  const edit: Item[] = [
    { label: 'Undo', shortcut: key('undo'), action: () => ed.undo(), disabled: !ed.canUndo },
    { label: 'Redo', shortcut: key('redo'), action: () => ed.redo(), disabled: !ed.canRedo },
    sep,
    { label: 'Cut', shortcut: key('cut'), action: () => ed.copy(true), disabled: !hasSel },
    { label: 'Copy', shortcut: key('copy'), action: () => ed.copy(), disabled: !hasSel },
    { label: 'Paste', shortcut: key('paste'), action: () => ed.paste() },
    { label: 'Delete', shortcut: key('delete'), action: () => ed.deleteSelection(), disabled: !hasSel },
    sep,
    { label: 'Select All', shortcut: key('selectAll'), action: () => ed.selectAll() },
    { label: 'Clone', shortcut: key('clone'), action: () => ed.cloneSelection(), disabled: !hasSel },
    sep,
    { label: 'Reverse Selection', shortcut: key('reverse'), action: () => ed.reverseSelection(), disabled: !hasSel },
    { label: 'Flip Horizontally', shortcut: key('flipH'), action: () => ed.flip(true), disabled: !hasSel },
    { label: 'Flip Vertically', shortcut: key('flipV'), action: () => ed.flip(false), disabled: !hasSel },
    { label: 'Rotate 90° Clockwise', shortcut: key('rotateCw'), action: () => ed.rotate(90, 'playfield'), disabled: !hasSel },
    { label: 'Rotate 90° Anticlockwise', shortcut: key('rotateCcw'), action: () => ed.rotate(-90, 'playfield'), disabled: !hasSel },
    { label: 'Rotate by...', shortcut: key('rotateBy'), action: () => ed.openDialog('rotate'), disabled: !hasSel },
    { label: 'Scale by...', shortcut: key('scaleBy'), action: () => ed.openDialog('scale'), disabled: !hasSel },
    sep,
    { label: "Reset selected objects' samples", action: () => ed.resetSamples(false), disabled: !hasSel },
    { label: 'Reset all samples', action: async () => (await confirmBox('osu!', 'Reset the hitsounds and sample sets of every object?')) && ed.resetSamples(true) },
    { label: 'Reset combo colours', action: () => ed.resetComboColours() },
    { label: 'Reset breaks', action: () => ed.resetBreaks(autoBreaks(bm)) },
    { label: 'Sample volume and colour skip...', action: () => ed.openDialog('objectSettings'), disabled: !hasSel },
    sep,
    { label: 'Nudge Backward', shortcut: key('nudgeBack'), action: () => ed.nudgeTime(-1), disabled: !hasSel },
    { label: 'Nudge Forward', shortcut: key('nudgeForward'), action: () => ed.nudgeTime(1), disabled: !hasSel },
  ];

  const dims = [0, 0.3, 0.5, 0.7, 0.8, 1];
  const view: Item[] = [
    { label: 'Compose', shortcut: key('compose'), action: () => ed.setScreen('compose'), checked: ed.screen === 'compose' },
    { label: 'Design', shortcut: key('design'), action: () => ed.setScreen('design'), checked: ed.screen === 'design' },
    { label: 'Timing', shortcut: key('timing'), action: () => ed.setScreen('timing'), checked: ed.screen === 'timing' },
    { label: 'Song Setup...', shortcut: key('setup'), action: () => ed.openDialog('setup') },
    { label: 'Timing Setup...', shortcut: key('timingSetup'), action: () => ed.openDialog('timingPoints') },
    sep,
    { label: 'Volume...', action: () => options.show('audio') },
    {
      label: 'Grid Level',
      shortcut: key('gridCycle'),
      disabled: mode !== 0,
      submenu: GRID_SIZES.map((g, i) => ({ label: ['Tiny', 'Small', 'Medium', 'Large'][i], shortcut: key(`grid${i + 1}`), checked: ed.gridSize === g, action: () => ed.setGridSize(g) })),
    },
    { label: 'Show Grid', checked: p.showGrid, disabled: mode !== 0, action: () => ed.setPrefs({ showGrid: !p.showGrid }) },
    { label: 'Show Video/Storyboard', checked: p.showStoryboard && p.showVideo, action: () => { const on = !(p.showStoryboard && p.showVideo); ed.setPrefs({ showStoryboard: on, showVideo: on }); } },
    { label: 'Dim Background', submenu: dims.map((d) => ({ label: pct(d), checked: Math.abs(p.backgroundDim - d) < 0.01, action: () => ed.setPrefs({ backgroundDim: d }) })) },
    sep,
    { label: 'Snaking sliders', checked: p.snakingSliders, action: () => ed.setPrefs({ snakingSliders: !p.snakingSliders }) },
    { label: 'Hit animations', checked: p.showHitAnimations, action: () => ed.setPrefs({ showHitAnimations: !p.showHitAnimations }) },
    { label: 'Follow points', checked: p.showFollowPoints, action: () => ed.setPrefs({ showFollowPoints: !p.showFollowPoints }) },
    { label: 'Stacking', checked: p.stacking, disabled: mode !== 0, action: () => ed.setPrefs({ stacking: !p.stacking }) },
    { label: 'Timeline waveform', checked: p.showWaveform, action: () => ed.setPrefs({ showWaveform: !p.showWaveform }) },
    sep,
    { label: 'Options...', action: () => options.show('editor') },
  ];

  const compose: Item[] = [
    { label: 'Snap Divisor', submenu: DIVISORS.map((d) => ({ label: `1/${d}`, checked: ed.beatDivisor === d, action: () => ed.setBeatDivisor(d) })) },
    { label: 'Audio Rate', submenu: [0.25, 0.5, 0.75, 1, 1.5].map((r) => ({ label: pct(r), checked: Math.abs(music.rate - r) < 0.001, action: () => ed.setPlaybackRate(r) })) },
    { label: 'Grid Snapping', shortcut: key('gridSnap'), checked: ed.prefs.gridSnap, disabled: mode !== 0, action: () => { ed.setPrefs({ gridSnap: !ed.prefs.gridSnap }); } },
    { label: 'Advance after placing', checked: ed.prefs.autoAdvance, action: () => ed.setPrefs({ autoAdvance: !ed.prefs.autoAdvance }) },
    sep,
    { label: 'Create Polygon Circles...', shortcut: key('polygon'), action: () => ed.openDialog('polygon'), disabled: mode !== 0 },
    { label: 'Convert slider to stream...', shortcut: key('stream'), action: () => ed.openDialog('stream'), disabled: !ed.selectedObjects.some((o) => o.kind === 'slider') },
    { label: 'Enable live mapping mode', shortcut: key('liveMapping'), checked: ed.liveMapping, disabled: mode !== 0, action: () => { ed.liveMapping = !ed.liveMapping; ed.emit(); } },
  ];

  const designMenu: Item[] = [
    {
      label: 'Move all elements in time...',
      action: async () => {
        const v = await inputBox('Move all elements in time', 'Move every storyboard command by this many milliseconds:', '0');
        const ms = Math.round(Number(v?.replace(',', '.')));
        if (v !== null && Number.isFinite(ms) && ms) design.shiftAllInTime(ms);
      },
    },
  ];

  const red = bm.timingPoints.some((t) => t.uninherited);
  const timing: Item[] = [
    { label: 'Time Signature', disabled: !red, submenu: [4, 3].map((m) => ({ label: `${m}/4`, checked: currentMeter() === m, action: () => ed.setTimeSignature(m) })) },
    { label: 'Metronome Clicks', checked: ed.metronome, action: () => { ed.metronome = !ed.metronome; ed.emit(); } },
    sep,
    { label: 'Add Timing Section', shortcut: key('addTiming'), action: () => ed.addTimingSection(true) },
    { label: 'Add Inheriting Section', shortcut: key('addInherited'), action: () => ed.addTimingSection(false) },
    { label: 'Delete Timing Section', shortcut: key('deleteTiming'), action: () => ed.deleteTimingSection() },
    { label: 'Resnap Current Section', action: () => ed.resnapCurrentSection() },
    sep,
    { label: 'Timing Setup...', shortcut: key('timingSetup'), action: () => ed.openDialog('timingPoints') },
    sep,
    { label: 'Resnap All Notes', action: () => ed.resnapObjects(true) },
    {
      label: 'Move all notes in time...',
      action: async () => {
        const v = await inputBox('Move all notes in time', 'Move every hit object by this many milliseconds:', '0');
        const ms = Math.round(Number(v?.replace(',', '.')));
        if (v !== null && Number.isFinite(ms)) ed.moveAllNotes(ms);
      },
    },
    { label: 'Recalculate Slider Lengths', action: () => ed.recalculateSliderLengths() },
    { label: 'Delete All Timing Sections', action: async () => (await confirmBox('osu!', 'Delete every timing section (red and green lines)?')) && ed.commit((b) => (b.timingPoints = [])) },
    sep,
    { label: 'Set Current Position as Preview Point', action: () => ed.commit((b) => (b.general.previewTime = Math.round(music.time))) },
    sep,
    { label: 'Add Bookmark', shortcut: key('addBookmark'), action: () => ed.addBookmark() },
    { label: 'Remove Bookmark', shortcut: key('removeBookmark'), action: () => ed.removeBookmark() },
  ];

  // Not in stable: tools mappers otherwise run from Mapping Tools, which can't reach maps in a browser.
  const sel = ed.selectedObjects;
  const tools: Item[] = [
    { label: 'Slider Completionator...', action: () => ed.openDialog('completionator'), disabled: !sel.some((o) => o.kind === 'slider') },
    { label: 'Slider Merger...', action: () => ed.openDialog('merger'), disabled: sel.filter((o) => o.kind === 'slider' || o.kind === 'circle').length < 2 },
  ];

  const open = (url: string) => window.open(url, '_blank', 'noopener');
  const web: Item[] = [
    { label: "This Beatmap's Information Page", disabled: setId <= 0, action: () => open(`https://osu.ppy.sh/beatmapsets/${setId}`) },
    { label: "This Beatmap's Thread", disabled: setId <= 0, action: () => open(`https://osu.ppy.sh/beatmapsets/${setId}/discussion`) },
    sep,
    ...(cloud.offline
      ? [{ label: cloud.driveConnected ? "Offline: saves sync to Google Drive once you're back online" : 'Offline: maps are saved in this browser', disabled: true }]
      : cloud.available
      ? [
          ...(cloud.driveConfigured
            ? cloud.syncing
              ? [
                  { label: 'Save and sync to Google Drive', shortcut: key('save'), action: () => void ed.save() },
                  { label: 'Stop syncing with Google Drive', action: () => void cloud.disconnectDrive() },
                ]
              : [{ label: 'Sync my maps with Google Drive...', action: async () => { if (await ed.resolveUnsaved()) cloud.connectDrive(); } }]
            : []),
          ...(cloud.user
            ? [
                { label: `Logged in to osu! as ${cloud.user.username}`, disabled: true },
                { label: 'Log out of osu!', action: () => void cloud.logout() },
              ]
            : cloud.oauthConfigured
              ? [{ label: 'Log in with osu!...', action: async () => { if (await ed.resolveUnsaved()) cloud.login(); } }]
              : []),
        ]
      : [{ label: 'Offline: maps are saved in this browser', disabled: true }]),
  ];

  const help: Item[] = [
    { label: 'Show in-game help', action: () => ed.openDialog('shortcuts') },
    { label: 'View FAQ...', action: () => open('https://osu.ppy.sh/wiki/Client/Beatmap_editor') },
  ];

  return {
    menus: [
      ['File', file],
      ['Edit', edit],
      ['View', view],
      ['Compose', compose],
      ['Design', designMenu],
      ['Timing', timing],
      ['Tools', tools],
      ['Web', web],
      ['Help', help],
    ],
    caption: `${bm.metadata.artist} - ${bm.metadata.title} (${bm.metadata.creator}) [${bm.metadata.version}]${ed.dirty ? ' *' : ''}`,
  };
}

function currentMeter(): number {
  const bm = editor.bm;
  let meter = 4;
  for (const tp of bm.timingPoints) {
    if (tp.time > music.time + 0.5) break;
    if (tp.uninherited) meter = tp.meter;
  }
  return meter;
}
