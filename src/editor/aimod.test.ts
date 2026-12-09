import { describe, expect, it, vi } from 'vitest';
import { parseOsu } from '../osu/parser';
import type { Beatmap } from '../osu/types';

vi.mock('./store', () => ({ formatTimestamp: (t: number) => String(Math.round(t)), maniaColumn: () => 0 }));
const { runAiMod } = await import('./aimod');

function compose(cs: number, objects: string[]): string[] {
  const bm = parseOsu(`osu file format v14

[Difficulty]
CircleSize:${cs}
SliderMultiplier:1.4

[TimingPoints]
-630,342.857142857143,4,2,0,60,1,0

[HitObjects]
${objects.join('\n')}
`);
  return runAiMod({ files: new Map(), difficulties: [{ beatmap: bm }] } as never, bm)
    .filter((i) => i.category === 'Compose' && !i.message.startsWith('No hitsounds'))
    .map((i) => i.message);
}

/** A map at 120 BPM (500ms beats) with the given extra lines per section, and its folder's files. */
function map(s: { general?: string; difficulty?: string; events?: string; timing?: string; objects?: string[] } = {}): Beatmap {
  return parseOsu(`osu file format v14

[General]
AudioFilename: audio.mp3
PreviewTime: 1000
${s.general ?? ''}

[Metadata]
Title:Song
Artist:Artist
Creator:Mapper
Version:Normal

[Difficulty]
CircleSize:4
OverallDifficulty:5
SliderMultiplier:1.4
${s.difficulty ?? ''}

[Events]
0,0,"bg.jpg",0,0
${s.events ?? ''}

[TimingPoints]
0,500,4,2,0,60,1,0
${s.timing ?? ''}

[HitObjects]
${(s.objects ?? ['256,192,0,1,2', '256,192,60000,1,0']).join('\n')}
`);
}

function check(bm: Beatmap, opts: { files?: string[]; others?: Beatmap[]; distanceSnap?: boolean } = {}) {
  const files = new Map((opts.files ?? ['audio.mp3', 'bg.jpg']).map((f) => [f, new Blob()]));
  const difficulties = [bm, ...(opts.others ?? [])].map((beatmap) => ({ beatmap }));
  return runAiMod({ files, difficulties } as never, bm, opts.distanceSnap).map((i) => `${i.severity} ${i.category}: ${i.message}`);
}

describe('runAiMod compose checks', () => {
  it('accepts times stable stores for a tick (cast to int) and within 2ms of it', () => {
    // Beat 115 is at 38798.57: stable saves 38797-38799 for it in old maps; 38800 is 1.43ms off.
    expect(compose(4, ['256,192,38797,1,0', '256,192,39141,1,0', '256,192,39484,1,0'])).toEqual([]);
  });

  it('flags a 3ms unsnap', () => {
    expect(compose(4, ['256,192,38802,1,0'])[0]).toMatch(/^Object is not snapped/);
  });

  it('allows objects on the playfield edge at any circle size', () => {
    expect(compose(2, ['0,0,38797,1,0', '512,0,39141,1,0', '256,0,39484,2,0,L|256:120,1,120', '256,380,40170,1,0'])).toEqual([]);
  });

  it('flags objects and slider bodies past what a 4:3 screen shows', () => {
    expect(compose(4, ['256,410,38797,1,0'])).toEqual(['Object is partially off-screen.']);
    expect(compose(4, ['200,20,38797,2,0,P|100:-60|0:20,1,250'])).toEqual(['Slider body goes off-screen.']);
  });
});

describe('runAiMod', () => {
  it('finds nothing wrong with a clean map', () => {
    expect(check(map())).toEqual([]);
  });

  it('flags objects less than 10ms apart', () => {
    expect(check(map({ objects: ['256,192,0,1,2', '100,192,8,1,0', '256,192,60000,1,0'] }))).toContain('error Compose: Objects are less than 10ms apart.');
  });

  it('wants a new combo on spinners', () => {
    expect(check(map({ objects: ['256,192,0,1,2', '256,192,1000,8,0,3000', '256,192,60000,1,0'] }))).toContain('warning Compose: Spinner has no new combo.');
    expect(check(map({ objects: ['256,192,0,1,2', '256,192,1000,12,0,3000', '256,192,60000,1,0'] }))).toEqual([]);
  });

  it('flags a map without hitsounds, unless custom samples or storyboard samples do them', () => {
    const plain = map({ objects: ['256,192,0,1,0', '256,192,60000,1,0'] });
    expect(check(plain)).toContain('error Compose: No hitsounds are used on any object.');
    expect(check(plain, { files: ['audio.mp3', 'bg.jpg', 'soft-hitnormal2.wav'] })).toEqual([]);
    expect(check(map({ events: 'Sample,0,0,"kick.wav",100', objects: ['256,192,0,1,0', '256,192,60000,1,0'] }), { files: ['audio.mp3', 'bg.jpg', 'kick.wav'] })).toEqual([]);
  });

  it('flags spacing against distance snap only when asked, and not across combos', () => {
    // 1.4x SV at 1x spacing: 140px a beat, so 70px for half a beat.
    const ds = (x: number, nc = false) => map({ objects: ['100,192,0,1,2', `${100 + x},192,250,${nc ? 5 : 1},0`, '256,192,60000,5,0'] });
    expect(check(ds(70), { distanceSnap: true })).toEqual([]);
    expect(check(ds(30), { distanceSnap: true })).toContain('warning Compose: Object is too close to the previous object.');
    expect(check(ds(120), { distanceSnap: true })).toContain('warning Compose: Object is too far from the previous object.');
    expect(check(ds(120))).toEqual([]);
    expect(check(ds(120, true), { distanceSnap: true })).toEqual([]);
  });

  it('checks mania hold length and chords', () => {
    const chord = Array.from({ length: 7 }, (_, k) => `${36 + k * 73},192,1000,1,2`);
    const out = check(map({ general: 'Mode: 3', objects: ['36,192,0,128,2,5:0:0:0:0:', ...chord, '36,192,60000,1,0'] }));
    expect(out).toContain('error Compose: Hold note is shorter than 10ms.');
    expect(out).toContain("error Compose: 7 notes at the same time (more than 6 can't be pressed on many keyboards).");
  });

  it('reports low volume like stable: an error when every section is quiet', () => {
    expect(check(map({ timing: '1000,-100,4,2,0,3,0,0' }))).toContain('warning Timing: 1 out of 2 timing sections have a volume below 5%.');
    const silent = map();
    silent.timingPoints[0].volume = 0;
    expect(check(silent)).toContain('error Timing: All timing sections have a volume below 5%.');
  });

  it('checks kiai toggles', () => {
    expect(check(map({ timing: '1000,-100,4,2,0,60,0,1\n1250,-100,4,2,0,60,0,0' }))).toContain('warning Timing: Kiai is toggled very frequently (kiai flash).');
    expect(check(map({ timing: '1003,-100,4,2,0,60,0,1\n10000,-100,4,2,0,60,0,0' }))).toContain('warning Timing: Kiai start is not snapped.');
    expect(check(map({ timing: '50000,-100,4,2,0,60,0,1' }))).toContain('warning Timing: Kiai has no end point.');
    expect(check(map({ timing: '1000,-100,4,2,0,60,0,1\n40000,-100,4,2,0,60,0,0' }))).toContain('warning Timing: More than a third of the map is kiai time.');
    // A red and a green line at one time: the green one's kiai is what plays.
    expect(check(map({ timing: '1000,500,4,2,0,60,1,1\n1000,-100,4,2,0,60,0,0' }))).toEqual([]);
  });

  it('flags files the map uses that are missing from the folder', () => {
    const bm = map({ events: 'Video,0,"clip.mp4"\nSprite,Background,Centre,"sb/a.png",320,240\nAnimation,Foreground,Centre,"sb/b.png",320,240,2,100', objects: ['256,192,0,1,0,0:0:0:0:hit.wav', '256,192,60000,1,2'] });
    expect(check(bm).filter((i) => i.includes('File missing'))).toEqual(['error Design: File missing: clip.mp4', 'error Design: File missing: hit.wav', 'error Design: File missing: sb/a.png', 'error Design: File missing: sb/b0.png']);
    expect(check(bm, { files: ['audio.mp3', 'bg.jpg', 'clip.mp4', 'SB/A.png', 'sb/b0.png', 'hit.wav'] })).toEqual([]);
  });

  it('checks drain time, stack leniency and per-mode settings', () => {
    expect(check(map({ objects: ['256,192,0,1,2', '256,192,20000,1,0'] }))).toContain('error Meta: Drain time is under 30 seconds.');
    expect(check(map({ general: 'StackLeniency: 0.2' }))).toContain('warning Meta: Stack leniency should be between 3 and 9.');
    expect(check(map({ general: 'Mode: 1', difficulty: 'SliderMultiplier:1.8' }))).toContain('info Meta: Slider velocity should be 1.40 or 1.60.');
    expect(check(map({ general: 'Mode: 1', difficulty: 'SliderMultiplier:1.6' }))).toEqual([]);
    const mania = check(map({ general: 'Mode: 3\nCountdown: 1\nLetterboxInBreaks: 1', difficulty: 'OverallDifficulty:4', events: '2,10000,12000' }));
    expect(mania).toEqual(expect.arrayContaining([
      'info Meta: Overall difficulty should be at least 5.',
      'warning Meta: Countdown is not allowed in mania.',
      'warning Meta: Letterboxing is not allowed in mania.',
      'warning Timing: Break time is not suggested for mania maps.',
    ]));
  });

  it('flags unicode in romanised fields as a warning', () => {
    const bm = map();
    bm.metadata.title = 'Sóng';
    expect(check(bm)).toContain('warning Meta: Romanised artist or title contains unicode characters.');
  });

  it('lists what differs from the other difficulties', () => {
    const other = map();
    other.metadata.version = 'Hard';
    other.metadata.tags = 'x';
    other.general.previewTime = 2000;
    other.timingPoints[0].time = 5;
    expect(check(map(), { others: [other] })).toContain('warning Mapset: Differs from difficulty "Hard": tags, preview time, timing.');
    const mania = map({ general: 'Mode: 3\nCountdown: 0' });
    mania.metadata.version = 'Hard';
    expect(check(map({ general: 'Countdown: 1' }), { others: [mania] }).filter((i) => i.includes('Mapset'))).toEqual([]);
  });
});
