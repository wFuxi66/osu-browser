import { afterEach, beforeEach, expect, it, vi } from 'vitest';

class FakeAudio {
  currentTime = 0;
  duration = 100;
  playbackRate = 1;
  paused = true;
  ended = false;
  seeking = false;
  addEventListener() {}
  pause() { this.paused = true; }
  async play() { this.paused = false; }
}
vi.stubGlobal('Audio', FakeAudio);
vi.mock('./songData', () => ({ exactSong: () => null }));
const { music } = await import('./music');

let now = 0;
beforeEach(() => void vi.spyOn(performance, 'now').mockImplementation(() => now));
afterEach(() => void vi.restoreAllMocks());

it('stands still after a seek until the audio moves, then never steps back', async () => {
  const el = music.el as unknown as FakeAudio;
  Object.assign(music, { url: 'blob:x', duration: 100_000 });
  await music.play();
  now = 1000;
  el.currentTime = 1;
  expect(music.time).toBe(1000);

  music.seek(500);
  el.seeking = true;
  now += 30;
  expect(music.time).toBe(500);
  el.seeking = false;
  now += 30;
  expect(music.waiting).toBe(true);
  expect(music.time).toBe(500);

  let last = 500;
  // The first reports run ahead and stall, as Chrome's do.
  for (const ms of [6, 12, 20, 20, 20, 20, 20, 30, 40, 50, 60, 70, 80, 90]) {
    now += 10;
    el.currentTime = (500 + ms) / 1000;
    expect(music.time).toBeGreaterThanOrEqual(last);
    last = music.time;
  }
  expect(last).toBeCloseTo(590);
  music.pause();
});
