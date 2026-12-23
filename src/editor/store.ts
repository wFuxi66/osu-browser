import { useSyncExternalStore } from 'react';
import { hitsounds } from '../audio/hitsounds';
import { GLIDE_MS, glideLeft, music, reducedMotion } from '../audio/music';
import { clipVertices, getSliderPath } from '../osu/curves';
import { timeOffset } from '../osu/difficulty/objects';
import { processBeatmap, type ProcessedBeatmap } from '../osu/processing';
import { objectEndTime, redLineAt, snapTime, sortTimingPoints, stepTick, controlPointAt, beatLengthAt, svAt } from '../osu/timing';
import {
  newObjectId,
  type Beatmap,
  type HitObject,
  type SampleSet,
  type Slider,
  type TimingPoint,
  type Vec2,
} from '../osu/types';
import { cloneBeatmap, findFile, uid, uniqueVersionName, type Project } from '../project/project';
import { loadPrefs, loadProjectLocal, saveProjectLocal, savePrefs, type Prefs } from '../project/storage';
import { cloud } from '../project/cloud';
import { skins } from '../skin/skin';
import { ask } from '../ui/prompt';
import { touchedRecently } from '../ui/touch';
import { breakAt, fitBreaks } from './breaks';
import { nextPlacementTime, snapSliderLength, ticksThatFit } from './placement';
import { retimeMarkers, retimeObjects, retimer } from './retime';

export type Screen = 'compose' | 'design' | 'timing';
export type Tool = 'select' | 'circle' | 'slider' | 'spinner';
export type DialogName =
  | null
  | 'setup'
  | 'timingPoints'
  | 'rotate'
  | 'scale'
  | 'polygon'
  | 'stream'
  | 'completionator'
  | 'merger'
  | 'aimod'
  | 'difficulties'
  | 'shortcuts'
  | 'export'
  | 'test'
  | 'osuText'
  | 'osbText'
  | 'objectSettings';

export interface Toast {
  id: number;
  text: string;
  kind: 'info' | 'error';
  /** A button on the toast. */
  action?: { label: string; run: () => void };
  /** Fading out, about to be removed. */
  leaving?: boolean;
}

/** How long a toast takes to fade out (the .toast.leaving animation). */
const TOAST_OUT_MS = 180;

const MAX_UNDO = 200;
/** Set once the first-save Drive prompt has been shown in this browser. */
const NUDGED_KEY = 'osu-web-editor:drive-nudged';
/** Where each difficulty was left in the editor (difficulty id → ms), so reopening it picks up there, like stable. */
const TIMES_KEY = 'osu-web-editor:editor-times';
const MAX_TIMES = 300;

function editorTimes(): Record<string, number> {
  try {
    return JSON.parse(localStorage.getItem(TIMES_KEY) ?? '{}') as Record<string, number>;
  } catch {
    return {};
  }
}

function rememberEditorTime(diffId: string, ms: number) {
  try {
    const times = editorTimes();
    delete times[diffId];
    times[diffId] = Math.round(ms);
    // Insertion order is recency: forget the oldest.
    const ids = Object.keys(times);
    for (const id of ids.slice(0, Math.max(0, ids.length - MAX_TIMES))) delete times[id];
    localStorage.setItem(TIMES_KEY, JSON.stringify(times));
  } catch {
    /* storage unavailable */
  }
}
export const PLAYFIELD_W = 512;
export const PLAYFIELD_H = 384;
export const GRID_SIZES = [4, 8, 16, 32];

/** Stands in for the last processed map to give every object a stack height of 0 (View → Stacking off). */
const UNSTACKED: Pick<ProcessedBeatmap, 'info'> = { info: new Map() };

class Editor {
  project: Project | null = null;
  diffIndex = 0;
  screen: Screen = 'compose';
  tool: Tool = 'select';
  selection = new Set<number>();
  /** A single selected slider edge (0 = head, slides = tail) for per-edge hitsounding. */
  selectedEdge: { id: number; edge: number } | null = null;
  placement = { newCombo: false, whistle: false, finish: false, clap: false, normalSet: 0 as SampleSet, additionSet: 0 as SampleSet };
  locked = false;
  dialog: DialogName = null;
  dirty = false;
  prefs: Prefs = loadPrefs();
  toasts: Toast[] = [];
  /** Object currently being placed (slider in progress, or a spinner waiting for its end) – drawn by the playfield. */
  placing:
    | { kind: 'slider'; vertices: Vec2[]; time: number; slides: number }
    | { kind: 'spinner'; time: number; /** Where a desktop drag would end it (null until dragged). */ end: number | null }
    | null = null;
  metronome = false;
  /** Compose → Enable live mapping mode: while the song plays, the gameplay hit keys place circles. */
  liveMapping = false;
  /** File → Open Difficulty → For Reference: the difficulty drawn faintly behind this one. Never saved into the map. */
  referenceId: string | null = null;
  private referenceCache: { bm: Beatmap; stacking: boolean; processed: ProcessedBeatmap } | null = null;
  /** Timing tab: "Move already placed notes when changing the offset/BPM". */
  moveNotesWithTiming = true;

  rev = 0;
  contentRev = 0;
  private listeners = new Set<() => void>();
  private undoStack: Beatmap[] = [];
  private redoStack: Beatmap[] = [];
  private savedSnapshot: Beatmap | null = null;
  private processedCache: { rev: number; stacking: boolean; value: ProcessedBeatmap } | null = null;
  /** How `processed` keeps up while a continuous change is open (see beginChange). */
  private changeMode: 'cheap' | 'freeze' = 'cheap';
  private clipboard: HitObject[] = [];
  private changeOpen = false;
  private revBeforeChange = 0;
  private dirtyBeforeChange = false;
  /** The map last open in the editor, so song select can return to it. */
  lastOpened: { projectId: string; diffId: string } | null = null;
  /** Whether the open project is being edited or played (song select's Play loads it without the editor). */
  session: 'edit' | 'play' = 'edit';
  /** Set when leaving a map, so song select carries that song on from where it was instead of the preview point. */
  returnedFrom: string | null = null;

  get bm(): Beatmap {
    return this.project!.difficulties[this.diffIndex].beatmap;
  }

  get hasProject(): boolean {
    return this.project !== null;
  }

  /**
   * Derived per-object data, cached until the content changes. While a drag is running it is refreshed cheaply: a
   * position-only drag keeps the snapshot it started with (stack heights and slider tails stay at their pre-drag
   * positions for the length of the drag, which is invisible while dragging), and a drag that moves objects in time
   * reprocesses combo numbers and end positions while carrying the stack heights, which skips the stacking pass.
   * Ending the change recomputes everything once.
   */
  get processed(): ProcessedBeatmap {
    const { stacking } = this.prefs;
    const cache = this.processedCache?.stacking === stacking ? this.processedCache : null;
    if (cache?.rev === this.contentRev) return cache.value;
    const prev = cache?.value;
    const carry = !stacking ? UNSTACKED : this.changeOpen ? prev : undefined;
    const value = this.changeOpen && this.changeMode === 'freeze' && prev ? prev : processBeatmap(this.bm, carry);
    this.processedCache = { rev: this.contentRev, stacking, value };
    return value;
  }

  /** The reference difficulty and its derived data, processed once (it isn't edited while it's a reference). */
  get reference(): { bm: Beatmap; processed: ProcessedBeatmap } | null {
    const d = this.referenceId ? this.project?.difficulties.find((x) => x.id === this.referenceId) : undefined;
    if (!d || d === this.project!.difficulties[this.diffIndex]) return null;
    const { stacking } = this.prefs;
    if (this.referenceCache?.bm !== d.beatmap || this.referenceCache.stacking !== stacking) {
      this.referenceCache = { bm: d.beatmap, stacking, processed: processBeatmap(d.beatmap, stacking ? undefined : UNSTACKED) };
    }
    return this.referenceCache;
  }

  /** True while a drag (or another continuous change) is open. */
  get changing(): boolean {
    return this.changeOpen;
  }

  subscribe = (l: () => void) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };

  emit() {
    this.rev++;
    for (const l of this.listeners) l();
  }

  toast(text: string, kind: 'info' | 'error' = 'info') {
    const t = { id: Date.now() + Math.random(), text, kind };
    this.toasts = [...this.toasts, t];
    this.emit();
    setTimeout(() => this.dismissToast(t.id), kind === 'error' ? 6000 : 2500);
  }

  private dismissToast(id: number) {
    this.toasts = this.toasts.map((x) => (x.id === id ? { ...x, leaving: true } : x));
    this.emit();
    setTimeout(() => {
      this.toasts = this.toasts.filter((x) => x.id !== id);
      this.emit();
    }, reducedMotion() ? 0 : TOAST_OUT_MS);
  }

  /**
   * A toast with text that can change, until it's closed. Progress toasts hide themselves after a few seconds so a long
   * conversion or download doesn't sit in the corner; ones with a button stay until closed.
   */
  stickyToast(text: string, action?: Toast['action']) {
    const id = Date.now() + Math.random();
    this.toasts = [...this.toasts, { id, text, kind: 'info' as const, action }];
    this.emit();
    if (!action) setTimeout(() => this.dismissToast(id), 4000);
    return {
      update: (next: string) => {
        this.toasts = this.toasts.map((x) => (x.id === id ? { ...x, text: next } : x));
        this.emit();
      },
      close: () => this.dismissToast(id),
    };
  }

  /** Changes settings. Changes the user makes are stamped and synced through Google Drive a few seconds later. */
  setPrefs(p: Partial<Prefs>, fromSync = false) {
    const changed = !fromSync && Object.keys(p).length > 0;
    this.prefs = { ...this.prefs, ...p, ...(changed ? { updatedAt: Date.now() } : {}) };
    savePrefs(this.prefs);
    this.applyAudioPrefs();
    void skins.use(this.prefs.skin);
    void skins.setBeatmap(this.project && this.prefs.beatmapSkins ? this.project.files : null);
    this.emit();
    if (changed && cloud.syncing && this.prefs.syncSettings) {
      window.clearTimeout(this.settingsTimer);
      this.settingsTimer = window.setTimeout(() => void this.syncSettings(), 4000);
    }
  }

  private settingsTimer = 0;

  /** Pulls newer settings from Google Drive, or pushes ours. */
  async syncSettings() {
    try {
      const remote = await cloud.syncSettings(this.prefs);
      if (remote) this.setPrefs(remote, true);
    } catch (e) {
      console.warn('Settings sync failed', e);
    }
  }

  /** Volumes (master × music/effect) and offset, plus what the open map's file format adds; song select's preview uses them too. */
  applyAudioPrefs() {
    music.volume = this.prefs.masterVolume * this.prefs.musicVolume;
    music.offset = this.prefs.audioOffset + (this.project ? timeOffset(this.bm) : 0);
    hitsounds.setVolume(this.prefs.masterVolume * this.prefs.hitsoundVolume);
  }

  // ---------------------------------------------------------------- project lifecycle

  /** Opens a project in the editor, or (`play`) loads it to be played from song select. */
  async openProject(p: Project, diffIndex = 0, session: 'edit' | 'play' = 'edit') {
    this.session = session;
    this.project = p;
    this.diffIndex = Math.min(diffIndex, p.difficulties.length - 1);
    this.selection.clear();
    this.selectedEdge = null;
    this.undoStack = [];
    this.redoStack = [];
    this.dirty = false;
    this.placing = null;
    this.referenceId = null;
    this.savedSnapshot = cloneBeatmap(this.bm);
    this.screen = 'compose';
    this.tool = 'select';
    this.contentRev++;
    this.setPrefs({});
    void skins.setBeatmap(this.prefs.beatmapSkins ? p.files : null);
    const audio = findFile(p, this.bm.general.audioFilename);
    await music.load(audio ?? null, true);
    const left = session === 'edit' ? editorTimes()[p.difficulties[this.diffIndex].id] : 0;
    if (left > 0 && (!music.duration || left < music.duration)) music.seek(left);
    void hitsounds.setCustomSamples(p.files, this.bm.general.audioFilename);
    this.emit();
    if (!audio) this.toast(`Audio file "${this.bm.general.audioFilename}" is missing from this beatmap.`, 'error');
  }

  /** Leave the editor without saving (unsaved changes only live in memory, so they are dropped). The song plays on. */
  closeProject() {
    const time = music.time;
    if (this.project) {
      const diffId = this.project.difficulties[this.diffIndex].id;
      this.lastOpened = { projectId: this.project.id, diffId };
      this.returnedFrom = this.project.id;
      if (this.session === 'edit') rememberEditorTime(diffId, time);
    }
    this.project = null;
    this.dialog = null;
    this.placing = null;
    this.dirty = false;
    this.applyAudioPrefs();
    void skins.setBeatmap(null);
    this.emit();
  }

  /**
   * If there are unsaved changes, ask whether to save them first (stable's message box). Resolves false when the
   * user cancels. "No" reloads the last saved version, so the changes are really discarded.
   */
  async resolveUnsaved(): Promise<boolean> {
    if (!this.project || !this.dirty) return true;
    music.pause();
    const r = await ask({
      look: 'win',
      title: 'osu!',
      icon: 'warning',
      message: 'Do you really wish to save changes to this beatmap?',
      buttons: [
        { label: 'Yes', value: 'yes' },
        { label: 'No', value: 'no' },
        { label: 'Cancel', value: 'cancel' },
      ],
      cancelValue: 'cancel',
    });
    if (r === 'cancel') return false;
    // A save that failed stays here: leaving would drop the changes the user just asked to keep.
    if (r === 'yes') return this.save();
    await this.discardChanges();
    return true;
  }

  /** Esc / File → Exit: back to song select, asking to save first if there are unsaved changes. */
  async exitEditor() {
    // A drag still held counts as an edit to ask about, if it changed anything.
    if (this.contentRev !== this.revBeforeChange) this.endChange();
    else this.cancelChange();
    if (await this.resolveUnsaved()) this.closeProject();
  }

  /** Throw away unsaved edits by reloading the project as it was last saved. */
  async discardChanges() {
    if (!this.project) return;
    const diffId = this.project.difficulties[this.diffIndex].id;
    const fresh = await loadProjectLocal(this.project.id);
    this.dirty = false;
    if (!fresh) return;
    this.project = fresh;
    this.diffIndex = Math.max(0, fresh.difficulties.findIndex((d) => d.id === diffId));
    this.selection.clear();
    this.selectedEdge = null;
    this.undoStack = [];
    this.redoStack = [];
    this.placing = null;
    this.savedSnapshot = cloneBeatmap(this.bm);
    this.contentRev++;
    void hitsounds.setCustomSamples(fresh.files, this.bm.general.audioFilename);
    this.emit();
  }

  /** Open another difficulty of this set, asking to save the current one first, like stable. */
  async requestSwitchDifficulty(id: string) {
    if (!this.project || this.project.difficulties[this.diffIndex].id === id) return;
    if (!(await this.resolveUnsaved())) return;
    const i = this.project.difficulties.findIndex((d) => d.id === id);
    if (i >= 0) await this.switchDifficulty(i);
  }

  async switchDifficulty(i: number) {
    if (!this.project || i === this.diffIndex) return;
    const t = music.time;
    const prevAudio = this.bm.general.audioFilename;
    rememberEditorTime(this.project.difficulties[this.diffIndex].id, t);
    this.diffIndex = i;
    if (this.referenceId === this.project.difficulties[i].id) this.referenceId = null;
    this.applyAudioPrefs();
    this.selection.clear();
    this.selectedEdge = null;
    this.undoStack = [];
    this.redoStack = [];
    this.placing = null;
    this.savedSnapshot = cloneBeatmap(this.bm);
    this.contentRev++;
    if (this.bm.general.audioFilename !== prevAudio) await music.load(findFile(this.project, this.bm.general.audioFilename) ?? null, true);
    music.seek(t);
    this.emit();
  }

  /** Draft for File → Create a new Difficulty, edited by Song Setup until OK. */
  pendingNewDifficulty: Beatmap | null = null;

  /** Stable's flow: Song Setup for the new difficulty first; after OK, commitNewDifficulty asks about the objects. */
  beginNewDifficulty() {
    if (!this.project) return;
    const bm = cloneBeatmap(this.bm);
    bm.metadata.version = '';
    bm.metadata.beatmapId = 0;
    bm.hitObjects.forEach((o) => (o.id = newObjectId()));
    this.pendingNewDifficulty = bm;
    this.openDialog('setup');
  }

  /**
   * Song Setup OK for a new difficulty: stable then asks whether to start without the objects. The current
   * difficulty keeps its last saved state, and the new one is saved straight away (stable writes it on OK too).
   */
  async commitNewDifficulty() {
    const bm = this.pendingNewDifficulty;
    if (!this.project || !bm) return;
    this.pendingNewDifficulty = null;
    const fresh = await ask({
      look: 'win',
      title: 'osu!',
      icon: 'warning',
      message: 'Would you like to clear all objects and start fresh?',
      buttons: [{ label: 'Yes', value: 'yes' }, { label: 'No', value: 'no' }],
      cancelValue: 'no',
      closable: false,
    });
    if (fresh === 'yes') {
      bm.hitObjects = [];
      bm.events.breaks = [];
      bm.editor.bookmarks = [];
      bm.timingPoints = bm.timingPoints.filter((t) => t.uninherited);
    }
    bm.metadata.version = uniqueVersionName(this.project, bm.metadata.version.trim() || 'New Difficulty');
    if (this.savedSnapshot) this.project.difficulties[this.diffIndex].beatmap = cloneBeatmap(this.savedSnapshot);
    this.project.difficulties.push({ id: uid(), beatmap: bm });
    await this.switchDifficulty(this.project.difficulties.length - 1);
    await this.save();
  }

  // ---------------------------------------------------------------- stable menu actions

  /** Edit → Reset selected objects' samples / Reset all samples: back to no additions and auto sample sets. */
  resetSamples(all: boolean) {
    const objs = all ? this.bm.hitObjects : this.selectedObjects;
    if (!objs.length) return;
    this.commit(() =>
      objs.forEach((o) => {
        o.hitSound = 0;
        o.sample = { normalSet: 0, additionSet: 0, index: 0, volume: 0, filename: '' };
        if (o.kind === 'slider') {
          o.edgeSounds = o.edgeSounds.map(() => 0);
          o.edgeSets = o.edgeSets.map(() => ({ normal: 0, addition: 0 }));
        }
      }),
    );
  }

  /** Edit → Reset combo colours: drop every colour skip. */
  resetComboColours() {
    this.commit((b) => b.hitObjects.forEach((o) => (o.comboSkip = 0)));
  }

  /** Edit → Reset breaks: recalculate break periods to sit next to the surrounding objects. */
  resetBreaks(breaks: Beatmap['events']['breaks']) {
    this.commit((b) => (b.events.breaks = breaks));
  }

  /** Timing → Resnap Current Section: resnap the objects under the red line in effect now. */
  resnapCurrentSection() {
    const bm = this.bm;
    const red = redLineAt(bm, music.time);
    const reds = bm.timingPoints.filter((t) => t.uninherited);
    const next = reds.find((t) => t.time > red.time);
    const first = red === reds[0];
    const objs = bm.hitObjects.filter((o) => (first || o.time >= red.time - 0.5) && (!next || o.time < next.time - 0.5));
    this.resnapList(objs);
  }

  /** Timing → Move all notes in time. */
  moveAllNotes(ms: number) {
    if (!ms) return;
    this.commit((b) => b.hitObjects.forEach((o) => shiftObjectTime(o, Math.round(ms))));
  }

  /** Timing → Recalculate Slider Lengths: snap every slider end to the nearest tick it can reach. */
  recalculateSliderLengths() {
    const bm = this.bm;
    this.commit(() => bm.hitObjects.forEach((o) => o.kind === 'slider' && snapSliderLength(bm, o, this.beatDivisor)));
  }

  /** Timing → Time Signature: meter of the current red line. */
  setTimeSignature(meter: number) {
    const red = redLineAt(this.bm, music.time);
    const i = this.bm.timingPoints.indexOf(red);
    if (i >= 0) this.updateTimingPoint(i, { meter });
  }

  deleteDifficulty(i: number) {
    if (!this.project || this.project.difficulties.length <= 1) return;
    this.project.difficulties.splice(i, 1);
    this.diffIndex = Math.min(this.diffIndex, this.project.difficulties.length - 1);
    this.selection.clear();
    this.undoStack = [];
    this.redoStack = [];
    this.savedSnapshot = cloneBeatmap(this.bm);
    this.contentRev++;
    this.markDirty();
  }

  setFile(name: string, blob: Blob | null) {
    this.setFiles([[name, blob]]);
  }

  /** Many files at once, so a dropped storyboard folder rebuilds the beatmap skin once, not per file. */
  setFiles(changes: [string, Blob | null][]) {
    if (!this.project) return;
    for (const [name, blob] of changes) {
      if (blob) this.project.files.set(name, blob);
      else this.project.files.delete(name);
    }
    // Skin images added to the folder show up right away; the files map is the same object, so rebuild by hand.
    if (this.prefs.beatmapSkins) void skins.setBeatmap(null).then(() => this.project && skins.setBeatmap(this.project.files));
    this.markDirty();
  }

  async replaceAudio(file: File) {
    if (!this.project) return;
    const ext = (/\.[a-z0-9]+$/i.exec(file.name)?.[0] ?? '.mp3').toLowerCase();
    const name = `audio${ext}`;
    const old = this.bm.general.audioFilename;
    if (old !== name && !this.project.difficulties.some((d, i) => i !== this.diffIndex && d.beatmap.general.audioFilename === old)) {
      this.project.files.delete(old);
    }
    this.project.files.set(name, file);
    for (const d of this.project.difficulties) d.beatmap.general.audioFilename = name;
    await music.load(file, true);
    this.markDirty();
  }

  markDirty() {
    if (!this.project) return;
    this.dirty = true;
    this.project.updatedAt = Date.now();
    this.contentRev++;
    this.emit();
  }

  /** Ctrl+S: write the whole set to browser storage, then sync it to the account if logged in. Returns whether it saved. */
  async save(): Promise<boolean> {
    if (!this.project) return false;
    this.project.updatedAt = Date.now();
    try {
      await saveProjectLocal(this.project);
    } catch (e) {
      console.error(e);
      this.toast('Saving failed: browser storage is unavailable or full.', 'error');
      return false;
    }
    this.dirty = false;
    this.savedSnapshot = cloneBeatmap(this.bm);
    this.emit();
    if (cloud.syncing) {
      // Saved is saved: the upload carries on in the background (saves made meanwhile are sent once it's done).
      this.toast('Saved. Syncing to Google Drive…');
      cloud.upload(this.project.id).catch((e) => this.toast(`Saved locally. Cloud sync failed: ${(e as Error).message}`, 'error'));
    } else {
      this.toast('Saved.');
      void this.firstSaveNudge();
    }
    return true;
  }

  /**
   * After the first save in a browser that doesn't sync: ask the browser not to evict our storage, and offer Google
   * Drive sync once, since maps saved only here are lost if the site's data is cleared. Never asked again.
   */
  private async firstSaveNudge() {
    try {
      if (localStorage.getItem(NUDGED_KEY)) return;
      localStorage.setItem(NUDGED_KEY, '1');
    } catch {
      return;
    }
    void navigator.storage?.persist?.().catch(() => false);
    if (!cloud.available || !cloud.driveConfigured) return;
    const r = await ask({
      look: 'game',
      title: 'Saved in this browser only',
      message:
        'Your maps are kept in this browser, so clearing its site data deletes them. Sync them with your Google Drive to keep them safe and open them on any computer (the editor can only see the files it creates there). You can also turn this on later in Options.',
      buttons: [
        { label: 'Sync with Google Drive', value: 'drive', tone: 'blue' },
        { label: 'Not now', value: 'no', tone: 'grey' },
      ],
      cancelValue: 'no',
    });
    if (r === 'drive') cloud.connectDrive();
  }

  /** Ctrl+Shift+L: reload the whole set (all difficulties, storyboard and files) from the last save. */
  async revertToSavedFull() {
    if (!this.project) return;
    const t = music.time;
    await this.discardChanges();
    if (this.project) await music.load(findFile(this.project, this.bm.general.audioFilename) ?? null, true);
    music.seek(t);
    this.toast('Reverted to the last save.');
  }

  /** Ctrl+N: remove every hit object, after asking. */
  async clearAllNotes() {
    if (!this.project) return;
    const ok = await ask({
      look: 'win',
      title: 'osu!',
      message: 'Are you sure you want to clear all notes?',
      buttons: [{ label: 'Yes', value: 'yes' }, { label: 'No', value: 'no' }],
      cancelValue: 'no',
    });
    if (ok === 'yes') this.removeAllObjects();
  }

  /** Ctrl+P / Ctrl+Shift+P: add a timing section; outside the Timing tab this also opens Timing Setup, like stable. */
  addTimingSection(uninherited: boolean) {
    this.addTimingPoint(uninherited);
    if (this.screen !== 'timing') this.openDialog('timingPoints');
  }

  /** Ctrl+I: delete the current timing section, except the first red line. */
  deleteTimingSection() {
    const bm = this.bm;
    const cur = controlPointAt(bm, music.time);
    const firstRed = bm.timingPoints.find((t) => t.uninherited);
    if (cur === firstRed) {
      this.toast("The first timing point can't be deleted.", 'error');
      return;
    }
    this.removeTimingPointAt(music.time);
  }

  revertToSaved() {
    if (!this.savedSnapshot || !this.project) return;
    this.pushUndo();
    this.project.difficulties[this.diffIndex].beatmap = cloneBeatmap(this.savedSnapshot);
    this.selection.clear();
    this.markDirty();
    this.dirty = false;
    this.emit();
  }

  // ---------------------------------------------------------------- undo / redo

  private pushUndo() {
    this.undoStack.push(cloneBeatmap(this.bm));
    if (this.undoStack.length > MAX_UNDO) this.undoStack.shift();
    this.redoStack = [];
  }

  /** Run a mutation as one undoable step. */
  commit(fn: (bm: Beatmap) => void) {
    if (!this.project) return;
    if (!this.changeOpen) this.pushUndo();
    fn(this.bm);
    this.normalize();
    this.markDirty();
  }

  /**
   * Start a continuous change (e.g. a drag). Call `touch()` while it runs and `endChange()` at the end.
   *
   * `mode` says how the per-object data keeps up meanwhile (see `processed`): 'freeze' for a drag that only moves
   * objects around, 'cheap' for one that changes their times, their length or their shape.
   */
  beginChange(mode: 'cheap' | 'freeze' = 'cheap') {
    if (!this.project || this.changeOpen) return;
    this.pushUndo();
    this.changeOpen = true;
    this.changeMode = mode;
    this.dirtyBeforeChange = this.dirty;
    this.revBeforeChange = this.contentRev;
    // Take the snapshot now, so the first frame of the drag has one to freeze.
    void this.processed;
  }

  touch() {
    this.contentRev++;
    this.emit();
  }

  endChange() {
    if (!this.changeOpen) return;
    this.changeOpen = false;
    this.normalize();
    this.markDirty();
  }

  cancelChange() {
    if (!this.changeOpen) return;
    this.changeOpen = false;
    const prev = this.undoStack.pop();
    if (prev && this.project) this.project.difficulties[this.diffIndex].beatmap = prev;
    this.dirty = this.dirtyBeforeChange;
    this.contentRev++;
    this.emit();
  }

  undo() {
    // Half-way through placing, it takes back the last point, not something placed before.
    if (this.placing) {
      if (this.placing.kind === 'slider' && this.placing.vertices.length > 1) this.placing.vertices.pop();
      else this.placing = null;
      return this.emit();
    }
    const prev = this.undoStack.pop();
    if (!prev || !this.project) return;
    this.redoStack.push(cloneBeatmap(this.bm));
    this.project.difficulties[this.diffIndex].beatmap = prev;
    this.pruneSelection();
    this.markDirty();
  }

  redo() {
    const next = this.redoStack.pop();
    if (!next || !this.project) return;
    this.undoStack.push(cloneBeatmap(this.bm));
    this.project.difficulties[this.diffIndex].beatmap = next;
    this.pruneSelection();
    this.markDirty();
  }

  get canUndo() {
    return !!this.placing || this.undoStack.length > 0;
  }
  get canRedo() {
    return this.redoStack.length > 0;
  }
  get canPaste() {
    return this.clipboard.length > 0;
  }

  private pruneSelection() {
    const ids = new Set(this.bm.hitObjects.map((o) => o.id));
    for (const id of this.selection) if (!ids.has(id)) this.selection.delete(id);
  }

  private normalize() {
    const bm = this.bm;
    bm.hitObjects.sort((a, b) => a.time - b.time);
    sortTimingPoints(bm.timingPoints);
    bm.editor.bookmarks.sort((a, b) => a - b);
    // Like stable, an object placed or moved into a break cuts it down (or removes it).
    bm.events.breaks = fitBreaks(bm);
  }

  // ---------------------------------------------------------------- editor settings

  setTool(t: Tool) {
    this.tool = t;
    this.placing = null;
    if (t !== 'select') {
      this.selection.clear();
      this.selectedEdge = null;
    }
    this.emit();
  }

  /**
   * A click or tap outside the playfield (`outside`) or on the timeline with the circle, slider or spinner tool, and
   * nothing half-placed, goes back to the select tool. Returns whether it did.
   */
  leavePlacement(outside: boolean): boolean {
    if (!outside || this.tool === 'select' || this.placing) return false;
    this.setTool('select');
    return true;
  }

  setScreen(s: Screen) {
    this.screen = s;
    this.placing = null;
    this.emit();
  }

  openDialog(d: DialogName) {
    this.dialog = d;
    this.emit();
  }

  get beatDivisor() {
    return this.project ? this.bm.editor.beatDivisor : 4;
  }
  setBeatDivisor(d: number) {
    this.bm.editor.beatDivisor = Math.max(1, Math.min(16, d));
    this.emit();
  }

  get gridSize() {
    return this.project ? this.bm.editor.gridSize : 32;
  }
  setGridSize(g: number) {
    this.bm.editor.gridSize = g;
    this.emit();
  }
  cycleGridSize() {
    const i = GRID_SIZES.indexOf(this.gridSize);
    this.setGridSize(GRID_SIZES[(i + 1) % GRID_SIZES.length]);
  }

  /** With `smooth` (wheel and buttons, not a pinch), the drawn zoom eases there (see shownZoom). */
  setTimelineZoom(z: number, smooth = false) {
    const from = this.shownZoom;
    this.bm.editor.timelineZoom = Math.round(Math.max(0.1, Math.min(8, z)) * 100) / 100;
    this.zoomGlide = smooth && !reducedMotion() ? { from, start: performance.now() } : null;
    this.emit();
  }

  private zoomGlide: { from: number; start: number } | null = null;

  /** Timeline zoom to draw: `timelineZoom`, except that it eases there after a smooth change. */
  get shownZoom(): number {
    const z = this.project ? this.bm.editor.timelineZoom : 1;
    if (!this.zoomGlide) return z;
    const k = (performance.now() - this.zoomGlide.start) / GLIDE_MS;
    if (k >= 1) {
      this.zoomGlide = null;
      return z;
    }
    // Eased in ratio rather than difference, so zooming in and out feel the same.
    return z * (this.zoomGlide.from / z) ** glideLeft(k);
  }

  setDistanceSpacing(v: number) {
    this.bm.editor.distanceSpacing = Math.round(Math.max(0.1, Math.min(6, v)) * 100) / 100;
    this.emit();
  }

  setPlaybackRate(r: number) {
    music.rate = Math.max(0.25, Math.min(1.5, Math.round(r * 100) / 100));
    this.emit();
  }

  // ---------------------------------------------------------------- navigation

  snap(time: number) {
    return snapTime(this.bm, time, this.beatDivisor);
  }

  seek(time: number) {
    music.seek(time);
  }

  seekTick(direction: 1 | -1, multiplier = 1) {
    let t = music.time;
    if (music.playing) {
      t += direction * beatLengthAt(this.bm, t) * multiplier;
      music.seek(t);
      return;
    }
    for (let i = 0; i < multiplier; i++) t = stepTick(this.bm, t, this.beatDivisor, direction);
    music.seek(t, true);
  }

  seekTimingPoint(direction: 1 | -1) {
    const t = music.time;
    const tps = this.bm.timingPoints;
    const target = direction > 0 ? tps.find((tp) => tp.time > t + 1) : [...tps].reverse().find((tp) => tp.time < t - 1);
    if (target) music.seek(target.time, true);
  }

  seekBookmark(direction: 1 | -1) {
    const t = music.time;
    const b = this.bm.editor.bookmarks;
    const target = direction > 0 ? b.find((x) => x > t + 1) : [...b].reverse().find((x) => x < t - 1);
    if (target !== undefined) music.seek(target, true);
  }

  seekFirstObject() {
    const first = this.bm.hitObjects[0];
    music.seek(first && music.time > first.time + 1 ? first.time : 0, true);
  }

  seekLastObject() {
    const last = this.bm.hitObjects[this.bm.hitObjects.length - 1];
    const end = last ? objectEndTime(this.bm, last) : music.duration;
    music.seek(last && music.time < end - 1 ? end : music.duration, true);
  }

  // ---------------------------------------------------------------- selection

  get selectedObjects(): HitObject[] {
    // Called on every frame by the UI; with nothing selected (playback, a fresh map) it must not walk the map.
    if (this.selection.size === 0) return [];
    return this.bm.hitObjects.filter((o) => this.selection.has(o.id));
  }

  select(ids: Iterable<number>, additive = false) {
    if (!additive) this.selection.clear();
    for (const id of ids) this.selection.add(id);
    this.selectedEdge = null;
    this.emit();
  }

  toggleSelect(id: number) {
    if (this.selection.has(id)) this.selection.delete(id);
    else this.selection.add(id);
    this.selectedEdge = null;
    this.emit();
  }

  clearSelection() {
    if (this.selection.size === 0 && !this.selectedEdge) return;
    this.selection.clear();
    this.selectedEdge = null;
    this.emit();
  }

  selectAll() {
    this.setTool('select');
    this.select(this.bm.hitObjects.map((o) => o.id));
  }

  // ---------------------------------------------------------------- object editing

  addObject(o: HitObject) {
    this.commit((bm) => {
      // Placing on top of an existing object at the same time replaces it, like stable.
      bm.hitObjects = bm.hitObjects.filter((x) => Math.abs(x.time - o.time) >= 1 || x.kind === 'spinner' !== (o.kind === 'spinner') || bm.general.mode === 3);
      bm.hitObjects.push(o);
    });
    if (this.placement.newCombo) {
      this.placement.newCombo = false;
      this.emit();
    }
  }

  /** Hitsound bits and sample for a new object, from the placement panel. */
  placementSound(): { hitSound: number; sample: HitObject['sample'] } {
    const pl = this.placement;
    return {
      hitSound: (pl.whistle ? 2 : 0) | (pl.finish ? 4 : 0) | (pl.clap ? 8 : 0),
      sample: { normalSet: pl.normalSet, additionSet: pl.additionSet, index: 0, volume: 0, filename: '' },
    };
  }

  /**
   * Stable-style spinner placement: the first click starts a spinner at the current time, a second click
   * after seeking forward ends it there (touch, and taiko).
   */
  spinnerClick(x = 256, y = 192) {
    if (this.placing?.kind !== 'spinner') {
      this.placing = { kind: 'spinner', time: Math.round(this.snap(music.time)), end: null };
      this.emit();
      return;
    }
    if (!this.endSpinner(music.time, x, y)) this.toast('Seek forward to where the spinner should end, then click again.');
  }

  /** Ends a half-placed spinner at `time` (rounded); false when that isn't after its start. */
  endSpinner(time: number, x = 256, y = 192): boolean {
    const p = this.placing;
    if (p?.kind !== 'spinner') return false;
    const end = Math.round(time);
    if (!(end > p.time)) return false;
    this.placing = null;
    // stable always flags spinners as new combo
    const o: HitObject = { id: newObjectId(), kind: 'spinner', x, y, time: p.time, endTime: end, newCombo: true, comboSkip: 0, ...this.placementSound() };
    this.addObject(o);
    this.advanceAfterPlace(o);
    return true;
  }

  /**
   * Moves the playhead on after placing an object, like stable, so the next one doesn't land on the same tick: a
   * circle goes to the next beat-divisor tick, a slider or spinner to its end. Only while the song is paused.
   *
   * On touch the toolbar's own tick count decides how many ticks a circle moves (0 keeps the playhead put), which is
   * how a phone mapper overrides `autoAdvance`; `touchedRecently()` says whether a finger or a mouse placed it.
   */
  advanceAfterPlace(o: HitObject) {
    if (music.playing || !this.prefs.autoAdvance) return;
    const ticks = touchedRecently() ? this.prefs.touchAutoAdvance : 1;
    if (ticks <= 0) return;
    const t = nextPlacementTime(this.bm, o, this.beatDivisor, ticks);
    if (t !== null) music.seek(t, true);
  }

  deleteSelection() {
    if (this.selection.size === 0) return;
    this.commit((bm) => {
      bm.hitObjects = bm.hitObjects.filter((o) => !this.selection.has(o.id));
    });
    this.selection.clear();
    this.selectedEdge = null;
    this.emit();
  }

  deleteObject(id: number) {
    this.commit((bm) => {
      bm.hitObjects = bm.hitObjects.filter((o) => o.id !== id);
    });
    this.selection.delete(id);
    this.emit();
  }

  removeAllObjects() {
    this.commit((bm) => {
      bm.hitObjects = [];
    });
    this.selection.clear();
  }

  toggleNewCombo() {
    const sel = this.selectedObjects;
    if (sel.length === 0) {
      this.placement.newCombo = !this.placement.newCombo;
      this.emit();
      return;
    }
    const value = !sel.every((o) => o.newCombo);
    this.commit(() => sel.forEach((o) => (o.newCombo = value)));
  }

  setComboSkip(n: number) {
    const sel = this.selectedObjects;
    if (!sel.length) return;
    this.commit(() => sel.forEach((o) => (o.comboSkip = Math.max(0, Math.min(7, n)))));
  }

  /** Toggle whistle/finish/clap (bit 2/4/8) on the selection, or the selected slider edge, or placement. */
  toggleAddition(bit: number) {
    const sel = this.selectedObjects;
    const key = bit === 2 ? 'whistle' : bit === 4 ? 'finish' : 'clap';
    if (sel.length === 0) {
      this.placement[key] = !this.placement[key];
      this.emit();
      return;
    }
    const edge = this.selectedEdge;
    if (edge && sel.length === 1 && sel[0].id === edge.id && sel[0].kind === 'slider') {
      const s = sel[0];
      this.commit(() => {
        s.edgeSounds[edge.edge] = (s.edgeSounds[edge.edge] ?? 0) ^ bit;
      });
      return;
    }
    const has = (o: HitObject) => (o.kind === 'slider' ? o.edgeSounds.every((e) => e & bit) : (o.hitSound & bit) !== 0);
    const value = !sel.every(has);
    this.commit(() => {
      for (const o of sel) {
        o.hitSound = value ? o.hitSound | bit : o.hitSound & ~bit;
        if (o.kind === 'slider') o.edgeSounds = o.edgeSounds.map((e) => (value ? e | bit : e & ~bit));
      }
    });
  }

  setSampleSet(which: 'normal' | 'addition', set: SampleSet) {
    const sel = this.selectedObjects;
    if (sel.length === 0) {
      if (which === 'normal') this.placement.normalSet = set;
      else this.placement.additionSet = set;
      this.emit();
      return;
    }
    const edge = this.selectedEdge;
    this.commit(() => {
      for (const o of sel) {
        if (edge && o.kind === 'slider' && o.id === edge.id) {
          const e = o.edgeSets[edge.edge];
          if (e) e[which] = set;
          continue;
        }
        if (which === 'normal') o.sample.normalSet = set;
        else o.sample.additionSet = set;
        if (o.kind === 'slider') o.edgeSets.forEach((e) => (e[which] = set));
      }
    });
  }

  /** Sample settings (bits + sets) of the selection for UI display. */
  selectionHitsoundState() {
    const sel = this.selectedObjects;
    if (sel.length === 0) {
      const p = this.placement;
      return { whistle: p.whistle, finish: p.finish, clap: p.clap, newCombo: p.newCombo, normalSet: p.normalSet, additionSet: p.additionSet };
    }
    const edge = this.selectedEdge;
    if (edge && sel.length === 1 && sel[0].kind === 'slider') {
      const s = sel[0];
      const bits = s.edgeSounds[edge.edge] ?? 0;
      const sets = s.edgeSets[edge.edge] ?? { normal: 0, addition: 0 };
      return { whistle: !!(bits & 2), finish: !!(bits & 4), clap: !!(bits & 8), newCombo: s.newCombo, normalSet: sets.normal, additionSet: sets.addition };
    }
    const all = (f: (o: HitObject) => boolean) => sel.every(f);
    const bit = (b: number) => (o: HitObject) => (o.kind === 'slider' ? o.edgeSounds.every((e) => e & b) : (o.hitSound & b) !== 0);
    // A slider's edges count too; an edge set of 0 plays the slider's own set (see objectSoundEvents).
    const common = (which: 'normal' | 'addition') => {
      const sets = sel.flatMap((o) => {
        const own = which === 'normal' ? o.sample.normalSet : o.sample.additionSet;
        return o.kind === 'slider' ? [own, ...o.edgeSets.map((e) => e[which] || own)] : [own];
      });
      return sets.every((s) => s === sets[0]) ? sets[0] : (-1 as unknown as SampleSet);
    };
    return {
      whistle: all(bit(2)),
      finish: all(bit(4)),
      clap: all(bit(8)),
      newCombo: all((o) => o.newCombo),
      normalSet: common('normal'),
      additionSet: common('addition'),
    };
  }

  /** Move selected objects in time by a number of divisor ticks. */
  nudgeTime(ticks: number) {
    const sel = this.selectedObjects;
    if (!sel.length) return;
    const first = sel[0];
    let target = first.time;
    for (let i = 0; i < Math.abs(ticks); i++) target = stepTick(this.bm, target, this.beatDivisor, ticks > 0 ? 1 : -1);
    const delta = Math.round(target) - first.time;
    this.commit(() => sel.forEach((o) => shiftObjectTime(o, delta)));
  }

  nudgePosition(dx: number, dy: number) {
    const sel = this.selectedObjects;
    if (!sel.length) return;
    const d = clampMoveToPlayfield(sel, dx, dy);
    if (!d.x && !d.y) return;
    this.commit(() => sel.forEach((o) => translateObject(o, d.x, d.y)));
  }

  transformSelection(fn: (p: Vec2) => Vec2) {
    const sel = this.selectedObjects;
    if (!sel.length) return;
    this.commit(() => transformObjects(sel, fn));
  }

  selectionCentre(): Vec2 {
    const sel = this.selectedObjects.filter((o) => o.kind !== 'spinner');
    if (!sel.length) return { x: PLAYFIELD_W / 2, y: PLAYFIELD_H / 2 };
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const o of sel) {
      const pts = o.kind === 'slider' ? getSliderPath(o).points : [{ x: o.x, y: o.y }];
      for (const p of pts) {
        minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
        minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
      }
    }
    return { x: (minX + maxX) / 2, y: (minY + maxY) / 2 };
  }

  /**
   * The pivot for rotating around the selection: the average of its object positions (slider heads and tails). Unlike
   * the bounding box centre, that is a regular polygon's true centre, so a triangle turned 60° lands as a perfect star.
   */
  rotationCentre(): Vec2 {
    const pts = this.selectedObjects.filter((o) => o.kind !== 'spinner').flatMap((o) => (o.kind === 'slider' ? [{ x: o.x, y: o.y }, getSliderPath(o).positionAt(1)] : [{ x: o.x, y: o.y }]));
    if (!pts.length) return { x: PLAYFIELD_W / 2, y: PLAYFIELD_H / 2 };
    return { x: pts.reduce((a, p) => a + p.x, 0) / pts.length, y: pts.reduce((a, p) => a + p.y, 0) / pts.length };
  }

  flip(horizontal: boolean, aroundSelection = false) {
    const c = aroundSelection ? this.selectionCentre() : { x: PLAYFIELD_W / 2, y: PLAYFIELD_H / 2 };
    this.transformSelection((p) => (horizontal ? { x: 2 * c.x - p.x, y: p.y } : { x: p.x, y: 2 * c.y - p.y }));
  }

  rotate(degrees: number, pivot: 'playfield' | 'selection') {
    const c = pivot === 'selection' ? this.rotationCentre() : { x: PLAYFIELD_W / 2, y: PLAYFIELD_H / 2 };
    this.transformSelection(rotateAbout(c, (degrees * Math.PI) / 180));
  }

  scale(factor: number, pivot: 'playfield' | 'selection', axes: { x: boolean; y: boolean }) {
    const c = pivot === 'selection' ? this.selectionCentre() : { x: PLAYFIELD_W / 2, y: PLAYFIELD_H / 2 };
    // Scaling up stops where the selection would no longer fit in the playfield.
    if (factor > 1) {
      const b = playfieldBounds(this.selectedObjects);
      const w = b.maxX - b.minX, h = b.maxY - b.minY;
      const cap = Math.min(axes.x && w > 0 ? PLAYFIELD_W / w : Infinity, axes.y && h > 0 ? PLAYFIELD_H / h : Infinity);
      factor = Math.min(factor, Math.max(1, cap));
    }
    // Slider lengths are kept so rhythm doesn't change; the path is clipped/extended to fit.
    this.transformSelection((p) => ({
      x: axes.x ? Math.round(c.x + (p.x - c.x) * factor) : p.x,
      y: axes.y ? Math.round(c.y + (p.y - c.y) * factor) : p.y,
    }));
  }

  /** Reverse the time order of the selection (Ctrl+G). */
  reverseSelection() {
    const sel = this.selectedObjects;
    if (!sel.length) return;
    const bm = this.bm;
    const start = Math.min(...sel.map((o) => o.time));
    const end = Math.max(...sel.map((o) => objectEndTime(bm, o)));
    this.commit(() => {
      for (const o of sel) {
        const oe = objectEndTime(bm, o);
        const newStart = Math.round(start + end - oe);
        if (o.kind === 'slider') reverseSliderPath(o);
        if (o.kind === 'spinner' || o.kind === 'hold') o.endTime = newStart + (o.endTime - o.time);
        o.time = newStart;
      }
    });
  }

  /** Touch: lengthen or shorten the one selected slider by a beat-snap tick, within its path. */
  nudgeSliderLength(dir: 1 | -1) {
    const s = this.selectedObjects;
    if (s.length !== 1 || s[0].kind !== 'slider') return;
    const sl = s[0];
    const tick = (this.bm.difficulty.sliderMultiplier * 100 * svAt(this.bm, sl.time)) / this.beatDivisor;
    if (tick <= 0) return;
    const max = ticksThatFit(getSliderPath({ ...sl, length: 0 }).rawLength, tick);
    const ticks = Math.min(max, Math.max(1, Math.round(sl.length / tick) + dir));
    const length = Number((ticks * tick).toFixed(6));
    if (length === sl.length) return;
    this.commit(() => (sl.length = length));
  }

  copy(cut = false) {
    const sel = this.selectedObjects;
    if (!sel.length) return;
    this.clipboard = structuredClone(sel);
    const text = `${formatTimestamp(sel[0].time)} (${sel.map((o) => this.objectLabel(o)).join(',')}) - `;
    navigator.clipboard?.writeText(text).catch(() => undefined);
    if (cut) this.deleteSelection();
  }

  paste() {
    if (!this.clipboard.length) return;
    const t = Math.round(this.snap(music.time));
    const base = this.clipboard[0].time;
    const pasted = structuredClone(this.clipboard).map((o) => {
      o.id = newObjectId();
      shiftObjectTime(o, t - base);
      return o;
    });
    this.commit((bm) => bm.hitObjects.push(...pasted));
    this.setTool('select');
    this.select(pasted.map((o) => o.id));
  }

  /** Ctrl+D: duplicate the selection one measure later, or as many as it takes to clear its own end. */
  cloneSelection() {
    const sel = this.selectedObjects;
    if (!sel.length) return;
    const red = redLineAt(this.bm, sel[0].time);
    const measure = red.beatLength * red.meter;
    if (!(measure > 0 && Number.isFinite(measure))) return this.toast('The red line here has no usable BPM to clone by.', 'error');
    const length = Math.max(...sel.map((o) => objectEndTime(this.bm, o))) - sel[0].time;
    const delta = Math.round(measure * (Math.floor((length + 1) / measure) + 1));
    const copies = structuredClone(sel).map((o) => {
      o.id = newObjectId();
      shiftObjectTime(o, delta);
      return o;
    });
    this.commit((bm) => bm.hitObjects.push(...copies));
    this.select(copies.map((o) => o.id));
  }

  /** "1,2,3" style combo labels used in timestamps. */
  objectLabel(o: HitObject): string {
    if (this.bm.general.mode === 3) return `${Math.round(o.time)}|${maniaColumn(o.x, this.bm.difficulty.circleSize)}`;
    return String(this.processed.info.get(o.id)?.comboNumber ?? '?');
  }

  resnapObjects(all: boolean) {
    this.resnapList(all || this.selection.size === 0 ? this.bm.hitObjects : this.selectedObjects);
  }

  private resnapList(objs: HitObject[]) {
    const bm = this.bm;
    this.commit(() => {
      for (const o of objs) {
        const snapped = Math.round(this.snap(o.time));
        const delta = snapped - o.time;
        shiftObjectTime(o, delta);
        if (o.kind === 'spinner' || o.kind === 'hold') o.endTime = Math.round(this.snap(o.endTime));
        if (o.kind === 'slider') snapSliderLength(bm, o, this.beatDivisor);
      }
    });
  }

  // ---------------------------------------------------------------- timing / bookmarks

  addTimingPoint(uninherited: boolean, time = Math.round(music.time)) {
    const bm = this.bm;
    const cur = controlPointAt(bm, time);
    const red = redLineAt(bm, time);
    const tp: TimingPoint = {
      time,
      beatLength: uninherited ? (bm.timingPoints.some((t) => t.uninherited) ? red.beatLength : 500) : cur.uninherited ? -100 : cur.beatLength,
      meter: red.meter,
      sampleSet: cur.sampleSet,
      sampleIndex: cur.sampleIndex,
      volume: cur.volume,
      uninherited,
      kiai: cur.kiai,
      omitFirstBarLine: false,
    };
    this.commit((b) => {
      // Rounded: a point from a file can sit at a fraction of a millisecond, and `time` never does.
      b.timingPoints = b.timingPoints.filter((t) => !(Math.round(t.time) === time && t.uninherited === uninherited));
      b.timingPoints.push(tp);
    });
    return tp;
  }

  /**
   * Timing tab BPM/offset changes to the red line in effect now. With "Move already placed notes" on, the
   * objects, green lines, breaks, bookmarks and preview point of that section follow, so they stay on the same ticks.
   */
  adjustCurrentRedLine(patch: { time?: number; beatLength?: number }) {
    const bm = this.bm;
    const reds = bm.timingPoints.filter((t) => t.uninherited);
    if (!reds.length) return;
    const red = redLineAt(bm, music.time);
    const i = bm.timingPoints.indexOf(red);
    const newTime = patch.time === undefined ? red.time : Math.round(patch.time);
    const newBL = patch.beatLength ?? red.beatLength;
    if (!(newBL > 0)) return;
    const map = retimer(reds.map((r) => ({ from: r, to: r === red ? { time: newTime, beatLength: newBL } : r })));
    this.commit((b) => {
      if (this.moveNotesWithTiming) {
        retimeObjects(b, map, b.timingPoints.filter((tp) => !tp.uninherited));
        retimeMarkers(b, map);
      }
      b.timingPoints[i].time = newTime;
      b.timingPoints[i].beatLength = newBL;
    });
  }

  removeTimingPointAt(time: number) {
    const bm = this.bm;
    const cur = controlPointAt(bm, time);
    if (!bm.timingPoints.includes(cur)) return;
    this.commit((b) => {
      b.timingPoints = b.timingPoints.filter((t) => t !== cur);
    });
  }

  updateTimingPoint(index: number, patch: Partial<TimingPoint>) {
    this.commit((bm) => Object.assign(bm.timingPoints[index], patch));
  }

  addBookmark(time = Math.round(music.time)) {
    this.commit((bm) => {
      if (!bm.editor.bookmarks.some((b) => Math.abs(b - time) < 1)) bm.editor.bookmarks.push(time);
    });
  }

  /** Removes the nearest bookmark, if it's less than 2 seconds away, like stable. */
  removeBookmark(time = Math.round(music.time)) {
    const away = (b: number) => Math.abs(b - time);
    const near = this.bm.editor.bookmarks.reduce((a, b) => (away(b) < away(a) ? b : a), Infinity);
    if (away(near) >= 2000) return;
    this.commit((bm) => {
      bm.editor.bookmarks = bm.editor.bookmarks.filter((b) => b !== near);
    });
  }

  /** Puts a break around the current time, taking the place of any it overlaps. */
  insertBreak() {
    const br = breakAt(this.bm, music.time);
    if (!br) return this.toast('There is no room for a break here.', 'error');
    this.commit((b) => {
      b.events.breaks = [...b.events.breaks.filter((x) => x.end < br.start || x.start > br.end), br].sort((x, y) => x.start - y.start);
    });
  }
}

// ------------------------------------------------------------------ object helpers

export function shiftObjectTime(o: HitObject, delta: number) {
  o.time += delta;
  if (o.kind === 'spinner' || o.kind === 'hold') o.endTime += delta;
}

export function translateObject(o: HitObject, dx: number, dy: number) {
  if (o.kind === 'spinner') return;
  o.x += dx;
  o.y += dy;
  if (o.kind === 'slider') o.points = o.points.map((p) => ({ x: p.x + dx, y: p.y + dy }));
}

/** A rotation by `radians` around `c`, rounded to whole osu!px, for transformObjects. */
export function rotateAbout(c: Vec2, radians: number): (p: Vec2) => Vec2 {
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  return (p) => ({
    x: Math.round(c.x + (p.x - c.x) * cos - (p.y - c.y) * sin),
    y: Math.round(c.y + (p.x - c.x) * sin + (p.y - c.y) * cos),
  });
}

/** Moves every head and slider control point of `objs` through `fn` (slider lengths are kept), then back into the playfield. */
export function transformObjects(objs: HitObject[], fn: (p: Vec2) => Vec2) {
  for (const o of objs) {
    if (o.kind === 'spinner') continue;
    const h = fn({ x: o.x, y: o.y });
    if (o.kind === 'slider') o.points = o.points.map(fn);
    o.x = h.x;
    o.y = h.y;
  }
  fitInPlayfield(objs);
}

/** Box around what has to stay in the playfield: every head, plus slider tails (osu!lazer's selection bounds). */
export function playfieldBounds(objs: Iterable<HitObject>) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const o of objs) {
    if (o.kind === 'spinner') continue;
    const pts = o.kind === 'slider' ? [{ x: o.x, y: o.y }, getSliderPath(o).positionAt(1)] : [{ x: o.x, y: o.y }];
    for (const p of pts) {
      minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
      minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
    }
  }
  return { minX, minY, maxX, maxY };
}

/** Limit a move so it can't push any of `objs` out of the playfield. Objects already outside may still move back in. */
export function clampMoveToPlayfield(objs: Iterable<HitObject>, dx: number, dy: number): Vec2 {
  const b = playfieldBounds(objs);
  if (b.minX > b.maxX) return { x: dx, y: dy };
  const lim = (d: number, lo: number, hi: number) => Math.trunc(Math.max(Math.min(lo, 0), Math.min(Math.max(hi, 0), d)));
  return { x: lim(dx, -b.minX, PLAYFIELD_W - b.maxX), y: lim(dy, -b.minY, PLAYFIELD_H - b.maxY) };
}

/** Push `objs` back inside the playfield after a flip/rotate/scale; if the group is too big to fit, each object goes in on its own. */
function fitInPlayfield(objs: HitObject[]) {
  const shiftIn = (group: HitObject[]) => {
    const b = playfieldBounds(group);
    const dx = b.minX < 0 ? Math.ceil(-b.minX) : b.maxX > PLAYFIELD_W ? Math.floor(PLAYFIELD_W - b.maxX) : 0;
    const dy = b.minY < 0 ? Math.ceil(-b.minY) : b.maxY > PLAYFIELD_H ? Math.floor(PLAYFIELD_H - b.maxY) : 0;
    if (dx || dy) group.forEach((o) => translateObject(o, dx, dy));
  };
  shiftIn(objs);
  for (const o of objs) shiftIn([o]);
}

export function reverseSliderPath(s: Slider) {
  const path = getSliderPath(s);
  const verts = clipVertices(s);
  // Pin the last control point to the actual (clipped) end so the reversed slider starts where this one ended.
  const end = path.positionAt(1);
  verts[verts.length - 1] = { x: Math.round(end.x), y: Math.round(end.y) };
  verts.reverse();
  s.x = verts[0].x;
  s.y = verts[0].y;
  s.points = verts.slice(1);
  s.edgeSounds.reverse();
  s.edgeSets.reverse();
}

/** Slider length clamping lives with the other pure placement helpers; re-exported so callers keep one import. */
export { snapSliderLength } from './placement';

/** osu!mania key count from the circle size: 1K to 10K, or two stages up to 18K (9K co-op), like stable. */
export function maniaKeys(cs: number): number {
  return Math.max(1, Math.min(18, Math.round(cs)));
}

export function maniaColumn(x: number, keys: number): number {
  const k = maniaKeys(keys);
  return Math.min(k - 1, Math.max(0, Math.floor((x * k) / 512)));
}

export function maniaX(column: number, keys: number): number {
  const k = maniaKeys(keys);
  return Math.floor(((column + 0.5) * 512) / k);
}

export function formatTimestamp(ms: number): string {
  const neg = ms < 0;
  ms = Math.abs(Math.round(ms));
  const m = Math.floor(ms / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  const r = ms % 1000;
  return `${neg ? '-' : ''}${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}:${String(r).padStart(3, '0')}`;
}

export const editor = new Editor();

// Closing or reloading the tab mid-edit also remembers where the map was left.
window.addEventListener('pagehide', () => {
  if (editor.project) rememberEditorTime(editor.project.difficulties[editor.diffIndex].id, music.time);
});
editor.applyAudioPrefs();
cloud.isOpen = (id) => editor.project?.id === id;
cloud.onConflict = (title) =>
  editor.toast(`"${title}" was changed on another device too, so both versions are kept: the other one is now a second copy in the song list.`);

export function useEditor(): Editor {
  useSyncExternalStore(editor.subscribe, () => editor.rev);
  return editor;
}
