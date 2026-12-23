import { beforeEach, describe, expect, it, vi } from 'vitest';
import { snapTime, objectEndTime } from '../../osu/timing';
import { createEmptyBeatmap, type Slider } from '../../osu/types';
import type { Project } from '../../project/project';

const { music } = vi.hoisted(() => ({
  music: { offset: 0, volume: 1, time: 1000, duration: 60000, playing: false, pause: () => undefined, seek: (t: number) => void (music.time = t), load: async () => undefined },
}));

vi.stubGlobal('window', { addEventListener: () => undefined });
vi.mock('../../audio/music', () => ({ music, GLIDE_MS: 200, glideLeft: () => 0, reducedMotion: () => true }));
vi.mock('../../audio/hitsounds', () => ({ hitsounds: { setVolume: () => undefined, setCustomSamples: async () => undefined } }));
vi.mock('../../skin/skin', () => ({ skins: { use: async () => undefined, setBeatmap: async () => undefined } }));
vi.mock('../../ui/prompt', () => ({ ask: async () => 'yes' }));
vi.mock('../../ui/touch', () => ({ touchedRecently: () => false }));
vi.mock('../../project/cloud', () => ({ cloud: { syncing: false, available: false, driveConfigured: false } }));
vi.mock('../../project/storage', () => ({
  loadPrefs: () => ({ autoAdvance: true, gridSnap: false, distanceSnap: false, beatmapSkins: false, skin: 'default', syncSettings: false }),
  savePrefs: () => undefined,
  loadProjectLocal: async () => null,
  saveProjectLocal: async () => undefined,
}));

const { editor } = await import('../store');
const { StdPlayfield } = await import('./stdPlayfield');

const view = { scale: 1, ox: 0, oy: 0 };
let pf: InstanceType<typeof StdPlayfield>;
const press = (x: number, y: number, button = 0) => (pf.pointerMove({ x, y }), pf.pointerDown({ x, y }, button, view));
const click = (x: number, y: number) => (press(x, y), pf.pointerUp());
const sliders = () => editor.bm.hitObjects as Slider[];
const onTick = (s: Slider) => {
  const end = objectEndTime(editor.bm, s);
  expect(end).toBeCloseTo(snapTime(editor.bm, end, 4), 3);
};

beforeEach(() => {
  const beatmap = createEmptyBeatmap();
  beatmap.timingPoints = [{ time: 1000, beatLength: 500, meter: 4, sampleSet: 0, sampleIndex: 0, volume: 60, uninherited: true, kiai: false, omitFirstBarLine: false }];
  beatmap.editor.beatDivisor = 4;
  editor.project = { id: 'p', files: new Map(), difficulties: [{ id: 'd', beatmap }] } as unknown as Project;
  editor.diffIndex = 0;
  music.time = 1000;
  editor.setTool('slider');
  pf = new StdPlayfield();
});

describe('placing sliders with the mouse', () => {
  it('drags one out, ending on a tick', () => {
    press(100, 100);
    pf.pointerMove({ x: 217, y: 131 });
    pf.pointerUp();
    expect(sliders()).toHaveLength(1);
    onTick(sliders()[0]);
  });

  it('adds a repeat on right-click while dragging', () => {
    press(100, 100);
    pf.pointerMove({ x: 217, y: 131 });
    press(217, 131, 2);
    pf.pointerUp();
    expect(sliders()[0].slides).toBe(2);
    onTick(sliders()[0]);
  });

  it('places point by point and finishes on right-click', () => {
    click(100, 100);
    click(180, 100);
    click(180, 100);
    expect(sliders()).toHaveLength(0);
    press(200, 173, 2);
    expect(sliders()).toHaveLength(1);
    const s = sliders()[0];
    expect(s.points).toEqual([{ x: 180, y: 100 }, { x: 180, y: 100 }, { x: 200, y: 173 }]);
    expect(s.slides).toBe(1);
    onTick(s);
    expect(editor.tool).toBe('slider');
  });

  it('a right-click on just the head cancels', () => {
    click(100, 100);
    press(100, 100, 2);
    expect(sliders()).toHaveLength(0);
    expect(editor.placing).toBeNull();
  });
});

it('dragging a control point keeps the end on a tick', () => {
  press(100, 100);
  pf.pointerMove({ x: 240, y: 100 });
  pf.pointerUp();
  const s = sliders()[0];
  editor.setTool('select');
  editor.select([s.id]);
  music.time = 1000;
  press(240, 100);
  pf.pointerMove({ x: 283, y: 117 });
  pf.pointerUp();
  expect(sliders()[0].points[0]).toEqual({ x: 283, y: 117 });
  expect(sliders()[0].length).toBeCloseTo(175, 6);
  onTick(sliders()[0]);
});
