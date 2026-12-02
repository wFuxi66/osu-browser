import JSZip from 'jszip';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { md5 } from '../osu/md5';
import { serializeBeatmap } from '../osu/serializer';
import { createEmptyBeatmap } from '../osu/types';
import { imported, type Project } from './project';

const { cloud, online, stored } = vi.hoisted(() => ({
  cloud: { fetchBeatmapset: vi.fn(async (..._: unknown[]) => new ArrayBuffer(0)) },
  online: vi.fn(),
  stored: { p: null as Project | null },
}));

vi.mock('../editor/store', () => ({ editor: { project: null, prefs: { creatorName: '' } } }));
vi.mock('./cloud', () => ({ cloud }));
vi.mock('./online', () => ({ onlineSet: online }));
vi.mock('./storage', () => ({
  loadProjectLocal: async () => stored.p,
  saveProjectLocal: async (p: Project) => void (stored.p = p),
}));

const { updateToLatest } = await import('./open');

function osu(title: string, audio = 'audio.mp3') {
  const bm = createEmptyBeatmap();
  bm.metadata.beatmapId = 1;
  bm.metadata.beatmapSetId = 5;
  bm.metadata.title = title;
  bm.general.audioFilename = audio;
  return new TextEncoder().encode(serializeBeatmap(bm));
}

describe('Update to latest version', () => {
  const audio = new Blob(['mp3']);
  beforeEach(() => {
    cloud.fetchBeatmapset.mockClear();
    const d = imported(osu('old'));
    d.id = 'keep-me';
    stored.p = { id: 'p', createdAt: 0, updatedAt: 0, files: new Map([['audio.mp3', audio]]), difficulties: [d] };
  });

  it('fetches only the changed .osu, keeping the audio and the difficulty id, like stable', async () => {
    const latest = osu('new');
    online.mockResolvedValue({ status: 'pending', beatmaps: [{ id: 1, checksum: md5(latest), status: 'pending', version: '' }] });
    vi.stubGlobal('fetch', vi.fn(async (url: string) => (url === '/api/osu/1' ? new Response(latest) : new Response('', { status: 404 }))));
    const p = await updateToLatest('p', 5);
    expect(cloud.fetchBeatmapset).not.toHaveBeenCalled();
    expect(p.difficulties[0].beatmap.metadata.title).toBe('new');
    expect(p.difficulties[0].id).toBe('keep-me');
    expect(p.files.get('audio.mp3')).toBe(audio);
  });

  it('downloads the whole set when the new version needs a file this copy lacks', async () => {
    const latest = osu('new', 'other.mp3');
    online.mockResolvedValue({ status: 'pending', beatmaps: [{ id: 1, checksum: md5(latest), status: 'pending', version: '' }] });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(latest)));
    await expect(updateToLatest('p', 5)).rejects.toThrow();
    expect(cloud.fetchBeatmapset).toHaveBeenCalled();
  });

  it("takes a stale mirror's audio and swaps in the changed .osu from osu!", async () => {
    const latest = osu('new', 'other.mp3');
    online.mockResolvedValue({ status: 'pending', beatmaps: [{ id: 1, checksum: md5(latest), status: 'pending', version: '' }] });
    vi.stubGlobal('fetch', vi.fn(async (url: string) => (url === '/api/osu/1' ? new Response(latest) : new Response('', { status: 404 }))));
    const zip = new JSZip();
    zip.file('old.osu', osu('old', 'other.mp3'));
    zip.file('other.mp3', 'mp3');
    const osz = await zip.generateAsync({ type: 'arraybuffer' });
    cloud.fetchBeatmapset.mockImplementationOnce(async (...a: unknown[]) => {
      expect(await (a[3] as (d: ArrayBuffer) => Promise<boolean>)(osz)).toBe(true);
      return osz;
    });
    const p = await updateToLatest('p', 5);
    expect(p.difficulties[0].beatmap.metadata.title).toBe('new');
    expect(p.difficulties[0].id).toBe('keep-me');
    expect(p.files.has('other.mp3')).toBe(true);
  });
});
