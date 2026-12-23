import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createEmptyBeatmap, type Slider } from '../osu/types';
import type { Project } from '../project/project';

const { music, saveProjectLocal, prompt } = vi.hoisted(() => ({
  music: { offset: 0, volume: 1, time: 0, duration: 0, playing: false, pause: () => undefined, seek: () => undefined, load: async () => undefined },
  saveProjectLocal: vi.fn(async () => undefined as void),
  prompt: { answer: 'yes' },
}));

vi.stubGlobal('window', { addEventListener: () => undefined });
vi.mock('../audio/music', () => ({ music, GLIDE_MS: 200, glideLeft: () => 0, reducedMotion: () => true }));
vi.mock('../audio/hitsounds', () => ({ hitsounds: { setVolume: () => undefined, setCustomSamples: async () => undefined } }));
vi.mock('../skin/skin', () => ({ skins: { use: async () => undefined, setBeatmap: async () => undefined } }));
vi.mock('../ui/prompt', () => ({ ask: async () => prompt.answer }));
vi.mock('../ui/touch', () => ({ touchedRecently: () => false }));
vi.mock('../project/cloud', () => ({ cloud: { syncing: false, available: false, driveConfigured: false } }));
vi.mock('../project/storage', () => ({
  loadPrefs: () => ({ masterVolume: 1, musicVolume: 1, hitsoundVolume: 1, audioOffset: 10, beatmapSkins: false, skin: 'default', syncSettings: false }),
  savePrefs: () => undefined,
  loadProjectLocal: async () => null,
  saveProjectLocal,
}));

const { editor } = await import('./store');

function project(formatVersions: number[]): Project {
  const difficulties = formatVersions.map((v, i) => {
    const beatmap = createEmptyBeatmap();
    beatmap.formatVersion = v;
    return { id: `d${i}`, beatmap };
  });
  return { id: 'p', createdAt: 1, updatedAt: 1, files: new Map(), difficulties };
}

describe('leaving the editor', () => {
  beforeEach(async () => {
    saveProjectLocal.mockReset();
    prompt.answer = 'yes';
    await editor.openProject(project([14]));
    editor.markDirty();
  });

  it('stays open with the changes when the save it asked for fails', async () => {
    saveProjectLocal.mockRejectedValueOnce(new Error('full'));
    vi.spyOn(console, 'error').mockImplementationOnce(() => undefined);
    await editor.exitEditor();
    expect(editor.project).not.toBeNull();
    expect(editor.dirty).toBe(true);
  });

  it('closes after a save that worked', async () => {
    await editor.exitEditor();
    expect(saveProjectLocal).toHaveBeenCalledOnce();
    expect(editor.project).toBeNull();
  });
});

describe('adding a timing point', () => {
  it('replaces a point of the same type at a fraction of that millisecond', async () => {
    const p = project([14]);
    const line = { time: 1000.4, beatLength: 500, meter: 4, sampleSet: 0 as const, sampleIndex: 0, volume: 100, kiai: false, omitFirstBarLine: false };
    p.difficulties[0].beatmap.timingPoints = [
      { ...line, uninherited: true },
      { ...line, beatLength: -100, uninherited: false },
    ];
    await editor.openProject(p);
    editor.addTimingPoint(true, 1000);
    expect(editor.bm.timingPoints.map((t) => [t.time, t.uninherited])).toEqual([
      [1000, true],
      [1000.4, false],
    ]);
  });
});

describe('the audio offset of a file format', () => {
  it('adds 24 ms below format v5, for the difficulty that is open, until the map closes', async () => {
    await editor.openProject(project([4, 14]));
    expect(music.offset).toBe(34);
    await editor.switchDifficulty(1);
    expect(music.offset).toBe(10);
    await editor.switchDifficulty(0);
    expect(music.offset).toBe(34);
    editor.closeProject();
    expect(music.offset).toBe(10);
  });
});

describe('the selection sample set', () => {
  it('is mixed when a slider edge has its own set, and follows the slider where the edge is auto', async () => {
    await editor.openProject(project([14]));
    const s: Slider = {
      kind: 'slider', id: 1, x: 0, y: 0, time: 0, newCombo: true, comboSkip: 0, hitSound: 0, curveType: 'L', points: [{ x: 100, y: 0 }],
      slides: 1, length: 100, edgeSounds: [0, 0], sample: { normalSet: 2, additionSet: 0, index: 0, volume: 0, filename: '' },
      edgeSets: [{ normal: 0, addition: 0 }, { normal: 2, addition: 0 }],
    };
    editor.bm.hitObjects = [s];
    editor.select([1]);
    expect(editor.selectionHitsoundState().normalSet).toBe(2);
    s.edgeSets[1].normal = 3;
    expect(editor.selectionHitsoundState().normalSet).toBe(-1);
  });
});

describe('the reference difficulty', () => {
  it('is another difficulty, and is dropped when it becomes the one being edited', async () => {
    await editor.openProject(project([14, 14]));
    editor.referenceId = 'd1';
    expect(editor.reference?.bm).toBe(editor.project!.difficulties[1].beatmap);
    // Processed once, not on every frame.
    expect(editor.reference).toBe(editor.reference);
    await editor.switchDifficulty(1);
    expect(editor.referenceId).toBeNull();
    expect(editor.reference).toBeNull();
  });
});

const circle = (id: number, time: number) => ({ kind: 'circle' as const, id, time, x: 100, y: 100, newCombo: false, comboSkip: 0, hitSound: 0, sample: { normalSet: 0, additionSet: 0, index: 0, volume: 0, filename: '' } });

describe('the View and Timing menus', () => {
  beforeEach(async () => {
    await editor.openProject(project([14]));
    editor.commit((b) => void (b.hitObjects = [circle(1, 1000), circle(2, 1100), circle(3, 12000)] as unknown as typeof b.hitObjects));
  });

  it('Stacking off shows every object where it is', () => {
    const height = () => editor.processed.info.get(1)!.stackHeight;
    editor.prefs = { ...editor.prefs, stacking: true };
    expect(height()).toBe(1);
    editor.prefs = { ...editor.prefs, stacking: false };
    expect(height()).toBe(0);
    editor.prefs = { ...editor.prefs, stacking: true };
    expect(height()).toBe(1);
  });

  it('Remove Bookmark takes only the nearest one, within 2 seconds', () => {
    editor.commit((b) => void (b.editor.bookmarks = [1000, 2500, 9000]));
    editor.removeBookmark(2000);
    expect(editor.bm.editor.bookmarks).toEqual([1000, 9000]);
    editor.removeBookmark(5000);
    expect(editor.bm.editor.bookmarks).toEqual([1000, 9000]);
  });

  it('Insert Break replaces the break it overlaps', () => {
    editor.commit((b) => void (b.events.breaks = [{ start: 4000, end: 6000 }]));
    music.time = 5000;
    editor.insertBreak();
    expect(editor.bm.events.breaks).toHaveLength(1);
    expect(editor.bm.events.breaks[0].start).toBe(1300);
    music.time = 0;
  });
});

it('pasting with a placement tool goes back to Select, so right-click acts on what comes next', async () => {
  await editor.openProject(project([14]));
  editor.commit((b) => void (b.hitObjects = [circle(1, 1000)] as unknown as typeof b.hitObjects));
  editor.select([1]);
  editor.copy();
  editor.setTool('circle');
  editor.paste();
  expect(editor.tool).toBe('select');
});

it('leaving in the middle of a drag asks to save it, and the next map can undo', async () => {
  await editor.openProject(project([14]));
  prompt.answer = 'no';
  editor.beginChange();
  await editor.exitEditor();
  expect(editor.changing).toBe(false);
  await editor.openProject(project([14]));
  editor.commit((b) => void (b.metadata.title = 'x'));
  expect(editor.canUndo).toBe(true);
  prompt.answer = 'yes';
});

it('Clone lands after the selection, on the same beat of the measure', async () => {
  await editor.openProject(project([14]));
  editor.commit((b) => {
    b.timingPoints = [{ time: 0, beatLength: 500, meter: 4, sampleSet: 0, sampleIndex: 0, volume: 60, uninherited: true, kiai: false, omitFirstBarLine: false }];
    b.hitObjects = [0, 500, 1000, 1500, 2000, 2500].map((t, i) => circle(9001 + i, t)) as unknown as typeof b.hitObjects;
  });
  editor.select([9001, 9002]);
  editor.cloneSelection();
  expect(editor.selectedObjects.map((o) => o.time)).toEqual([2000, 2500]);
  editor.undo();
  editor.selectAll();
  editor.cloneSelection();
  expect(editor.selectedObjects[0].time).toBe(4000);
});

it('paste and select all drop a half-placed slider instead of hiding it', async () => {
  await editor.openProject(project([14]));
  editor.commit((b) => void (b.hitObjects = [circle(9001, 1000)] as unknown as typeof b.hitObjects));
  editor.select([9001]);
  editor.copy();
  for (const act of [() => editor.paste(), () => editor.selectAll()]) {
    editor.setTool('slider');
    editor.placing = { kind: 'slider', time: 1000, vertices: [{ x: 0, y: 0 }], slides: 1 } as unknown as typeof editor.placing;
    act();
    expect(editor.placing).toBeNull();
    expect(editor.tool).toBe('select');
  }
});

it('Clone does nothing on a red line without a BPM', async () => {
  await editor.openProject(project([14]));
  editor.commit((b) => {
    b.timingPoints = [{ time: 0, beatLength: 0, meter: 4, sampleSet: 0, sampleIndex: 0, volume: 60, uninherited: true, kiai: false, omitFirstBarLine: false }];
    b.hitObjects = [circle(9001, 1000)] as unknown as typeof b.hitObjects;
  });
  editor.select([9001]);
  editor.cloneSelection();
  expect(editor.bm.hitObjects).toHaveLength(1);
});

it('leaving while holding an object that did not move has nothing to save', async () => {
  await editor.openProject(project([14]));
  editor.dirty = false;
  prompt.answer = 'cancel';
  editor.beginChange();
  await editor.exitEditor();
  prompt.answer = 'yes';
  expect(editor.hasProject).toBe(false);
});
