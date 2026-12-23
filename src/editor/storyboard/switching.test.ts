import { beforeEach, expect, it, vi } from 'vitest';
import { createEmptyBeatmap } from '../../osu/types';

const { editor } = vi.hoisted(() => ({
  editor: { project: null as unknown, diffIndex: 0, contentRev: 0, emit: () => undefined, undo: vi.fn(), prefs: {}, setFile(name: string, b: Blob) { (this.project as { files: Map<string, Blob> }).files.set(name, b); }, get bm() { return (this.project as { difficulties: { beatmap: unknown }[] }).difficulties[this.diffIndex].beatmap; } },
}));
vi.mock('../store', () => ({ editor }));
vi.mock('../../audio/music', () => ({ music: { time: 0 } }));

const { storyboard } = await import('./runtime');
const { design } = await import('./design');

const osb = (file: string) => new Blob([`[Events]\nSprite,Pass,Centre,"${file}",320,240\n`]);
const map = (files: [string, Blob][]) => ({ files: new Map(files), difficulties: [{ id: 'd', beatmap: createEmptyBeatmap() }] });
const open = async (p: unknown) => {
  editor.project = p;
  storyboard.sync();
  await new Promise((r) => setTimeout(r, 5));
  storyboard.sync();
};

beforeEach(() => open(map([['a.osb', osb('a.png')]])));

it('undo in Design never reaches the map opened before', async () => {
  design.edit('osb', () => void storyboard.osb.elements.pop());
  expect(design.canUndo).toBe(true);
  await open(map([['b.osb', osb('b.png')]]));
  expect(design.canUndo).toBe(false);
  design.undo();
  expect(storyboard.osb.elements).toMatchObject([{ file: 'b.png' }]);
});

it('a map without a storyboard starts empty after one that has it', async () => {
  expect(storyboard.osb.elements).toHaveLength(1);
  await open(map([]));
  expect(storyboard.osb.elements).toHaveLength(0);
});
