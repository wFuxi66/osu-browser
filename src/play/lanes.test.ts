import { describe, expect, it } from 'vitest';
import { parseOsu } from '../osu/parser';
import { maniaHpMultiplier, maniaResult, maniaScoreMultiplier, maniaScoreStep, maniaWindows, ManiaGame } from './maniaGame';
import { accuracyOf, gradeOf } from './scores';
import { rollTickDelay, swellRequired, taikoHitScore, taikoWindows, TaikoGame } from './taikoGame';

const map = (mode: number, diff: string, objects: string) => `osu file format v14

[General]
AudioFilename: audio.mp3
Mode: ${mode}

[Metadata]
Title:T
Artist:A
Creator:C
Version:V

[Difficulty]
${diff}
ApproachRate:5
SliderMultiplier:1.4
SliderTickRate:1

[TimingPoints]
0,500,4,2,0,60,1,0

[HitObjects]
${objects}
`;

// A don, a kat, a big don, a drumroll (2500–3000) and a denden (4000–5000).
const TAIKO = map(1, 'HPDrainRate:5\nCircleSize:2\nOverallDifficulty:5', [
  '256,192,1000,1,0,0:0:0:0:',
  '256,192,1500,1,8,0:0:0:0:',
  '256,192,2000,1,4,0:0:0:0:',
  '256,192,2500,2,0,L|356:192,1,140',
  '256,192,4000,12,0,5000,0:0:0:0:',
].join('\n'));

// 4K: two notes at 1000, a hold in column 3 (1500–2000), a note at 2500.
const MANIA = map(3, 'HPDrainRate:8\nCircleSize:4\nOverallDifficulty:8', [
  '64,192,1000,1,0,0:0:0:0:',
  '192,192,1000,1,0,0:0:0:0:',
  '320,192,1500,128,0,2000:0:0:0:0:',
  '448,192,2500,1,0,0:0:0:0:',
].join('\n'));

function run(game: { update(t: number): void }, from = 0, until = 6000) {
  for (let t = from; t <= until; t += 8) game.update(t);
}

/** A canvas context that accepts any drawing, to check the drawing code runs. */
const fakeCtx = new Proxy({} as Record<string, unknown>, {
  get: (_, k) => (k === 'measureText' ? () => ({ width: 10 }) : String(k).startsWith('create') ? () => ({ addColorStop() {} }) : () => {}),
  set: () => true,
}) as unknown as CanvasRenderingContext2D;

describe('drawing', () => {
  it('draws both modes through a play, with Hidden and Flashlight', () => {
    for (const game of [new TaikoGame(parseOsu(TAIKO), ['AU', 'HD', 'FL'], { startTime: 0, test: false }), new ManiaGame(parseOsu(MANIA), ['AU', 'HD', 'FL'], { startTime: 0, test: false })]) {
      if (game instanceof TaikoGame) game.touchUi = true;
      for (let t = 0; t <= 6000; t += 50) {
        game.update(t);
        game.draw(fakeCtx, 1280, 720, t);
      }
      expect(game.laneAt(10, 700, 1280, 720)).toBeGreaterThanOrEqual(0);
    }
  });
});

describe('osu!taiko', () => {
  it("uses stable's windows and score maths", () => {
    expect(taikoWindows(5)).toEqual({ great: 34.5, ok: 79.5, miss: 94.5 });
    expect(taikoWindows(10).great).toBe(19.5);
    expect(taikoHitScore(300, 0, 1, 1, false)).toBe(300);
    // The combo bonus steps every 10 combo, up to 100.
    expect(taikoHitScore(300, 19, 1, 1, false)).toBe(332);
    expect(taikoHitScore(300, 250, 1, 1, false)).toBe(620);
    expect(taikoHitScore(300, 250, 1, 1, true)).toBe(744);
    expect(taikoHitScore(150, 10, 1, 1, false)).toBe(166);
    expect(swellRequired(1000, 5)).toBe(8);
    expect(rollTickDelay(500, 1, 14)).toBe(62.5);
    expect(rollTickDelay(300, 3, 14)).toBe(100);
  });

  it('autoplay hits everything, big notes with both keys', () => {
    const game = new TaikoGame(parseOsu(TAIKO), ['AU'], { startTime: 0, test: false });
    run(game);
    expect(game.finished).toBe(true);
    expect(game.counts).toMatchObject({ n300: 3, n100: 0, nMiss: 0, nGeki: 1 });
    expect(game.maxCombo).toBe(3);
    expect(game.mapMaxCombo).toBe(3);
    expect(game.accuracy).toBe(1);
    expect(game.health).toBe(1);
    // Three hits (the big one twice), nine drumroll ticks and the denden's eight hits and finish.
    expect(game.score).toBe(300 + 300 + 600 + 9 * 300 + 8 * 300 + 600);
  });

  it('judges colour and timing, and the second key of a big note', () => {
    const game = new TaikoGame(parseOsu(TAIKO), ['NF'], { startTime: 0, test: false });
    game.update(990);
    game.press(1, 1050); // a don 50 ms late: GOOD
    game.release(1);
    game.press(1, 1500); // a don on a kat: MISS
    game.release(1);
    game.press(2, 2000);
    game.press(1, 2010); // both dons on the big note
    expect(game.counts).toMatchObject({ n300: 1, n100: 1, nMiss: 1, nGeki: 1 });
    expect(game.combo).toBe(1);
    expect(accuracyOf(game.counts, 1)).toBeCloseTo(0.5);
  });

  it('fails at the end below half health, but never in test mode', () => {
    const play = new TaikoGame(parseOsu(TAIKO), [], { startTime: 0, test: false });
    run(play);
    expect(play.counts.nMiss).toBe(3);
    expect(play.failed).toBe(true);
    const test = new TaikoGame(parseOsu(TAIKO), [], { startTime: 1800, test: true });
    run(test);
    expect(test.failed).toBe(false);
    expect(test.counts.nMiss).toBe(1);
  });
});

describe('osu!mania', () => {
  it("uses stable's windows and ScoreV1", () => {
    const w = maniaWindows(8);
    expect(w).toEqual({ perfect: 16.5, great: 40.5, good: 73.5, ok: 103.5, meh: 127.5, miss: 164.5 });
    expect(maniaWindows(8, 1 / 1.4).great).toBe(28.5);
    expect(maniaResult(-16, w)).toBe(320);
    expect(maniaResult(70, w)).toBe(200);
    expect(maniaResult(140, w)).toBe(0);
    expect(maniaScoreStep(100, 320, 10).gain).toBeCloseTo(20);
    const s = maniaScoreStep(100, 200, 10);
    expect(s.bonus).toBe(92);
    expect(s.gain).toBeCloseTo(10 * (200 / 320) + (10 * 16 * Math.sqrt(92)) / 320);
    expect(maniaScoreStep(50, 0, 10)).toEqual({ bonus: 0, gain: 0 });
    expect(maniaScoreMultiplier(['EZ', 'HD'])).toBe(0.5);
    expect(maniaHpMultiplier([{ start: 0, end: 0, hold: false }, { start: 500, end: 900, hold: true }], [], 8)).toBeGreaterThanOrEqual(1);
  });

  it('autoplay gets a million', () => {
    const game = new ManiaGame(parseOsu(MANIA), ['AU'], { startTime: 0, test: false });
    expect(game.columns).toBe(4);
    run(game, 0, 3000);
    expect(game.finished).toBe(true);
    expect(game.counts).toMatchObject({ nGeki: 5, nMiss: 0 });
    expect(game.score).toBe(1000000);
    expect(game.maxCombo).toBe(5);
    expect(gradeOf(game.counts, [], 3)).toBe('X');
  });

  it('judges holds at the head and the release, capped after letting go early', () => {
    const game = new ManiaGame(parseOsu(MANIA), ['NF'], { startTime: 0, test: false });
    game.update(990);
    game.press(0, 1000);
    game.release(0, 1030);
    game.press(1, 1050); // 50 ms late: a 200
    game.release(1, 1080);
    game.update(1400);
    game.press(2, 1500);
    game.update(1550);
    game.release(2, 1600); // far too early: a combo break
    expect(game.combo).toBe(0);
    game.press(2, 1700); // grabbed again
    game.update(1900);
    game.release(2, 2000); // on time, but only a 50 now
    expect(game.counts).toMatchObject({ nGeki: 2, nKatu: 1, n50: 1, nMiss: 0 });
    run(game, 2000, 3000);
    expect(game.counts.nMiss).toBe(1);
    expect(game.finished).toBe(true);
  });

  it('grades by accuracy', () => {
    const c = (nGeki: number, n300: number, nKatu: number, nMiss: number) => ({ nGeki, n300, nKatu, n100: 0, n50: 0, nMiss });
    expect(accuracyOf(c(1, 1, 0, 0), 3)).toBe(1);
    expect(gradeOf(c(10, 10, 0, 0), ['HD'], 3)).toBe('XH');
    expect(gradeOf(c(18, 1, 1, 0), [], 3)).toBe('S');
    expect(gradeOf(c(8, 0, 0, 2), [], 3)).toBe('C');
  });
});
