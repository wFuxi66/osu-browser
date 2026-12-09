// AiMod: automated beatmap checks, modelled on stable's verifier (its tabs, messages and severities).
import { getSliderPath } from '../osu/curves';
import { circleRadius } from '../osu/processing';
import { beatLengthAt, objectEndTime, pixelsPerBeat, redLineAt, snapDivisorOf } from '../osu/timing';
import type { Beatmap, HitObject } from '../osu/types';
import { findFile, type Project } from '../project/project';
import { formatTimestamp, maniaColumn } from './store';

export interface AiModIssue {
  severity: 'error' | 'warning' | 'info';
  category: 'Compose' | 'Design' | 'Timing' | 'Meta' | 'Mapset';
  message: string;
  time?: number;
  objectIds?: number[];
}

/** `distanceSnap`: stable's "Check distance snap" box, which adds the spacing checks. */
export function runAiMod(project: Project, bm: Beatmap, distanceSnap = false): AiModIssue[] {
  const issues: AiModIssue[] = [];
  const add = (i: AiModIssue) => issues.push(i);
  const objs = bm.hitObjects;
  const reds = bm.timingPoints.filter((t) => t.uninherited);
  const mode = bm.general.mode;
  const first = objs.length ? objs[0].time : 0;
  const last = objs.reduce((t, o) => Math.max(t, objectEndTime(bm, o)), first);
  const breakTime = bm.events.breaks.reduce((t, b) => t + b.end - b.start, 0);

  // Timing
  if (reds.length === 0) add({ severity: 'error', category: 'Timing', message: 'There are no uninherited (red) timing points.' });
  if (reds.length && objs.length && objs[0].time < reds[0].time - 1) {
    add({ severity: 'error', category: 'Timing', message: 'Objects are placed before the first timing point.', time: objs[0].time, objectIds: [objs[0].id] });
  }
  for (let i = 1; i < bm.timingPoints.length; i++) {
    const a = bm.timingPoints[i - 1];
    const b = bm.timingPoints[i];
    if (a.time === b.time && a.uninherited === b.uninherited) add({ severity: 'warning', category: 'Timing', message: 'Duplicate timing points at the same time.', time: b.time });
  }
  for (const tp of bm.timingPoints) {
    if (tp.uninherited && !(tp.beatLength > 0)) add({ severity: 'error', category: 'Timing', message: 'Timing point has an invalid BPM.', time: tp.time });
  }
  const quiet = bm.timingPoints.filter((tp) => tp.volume < 5);
  if (quiet.length && quiet.length === bm.timingPoints.length) add({ severity: 'error', category: 'Timing', message: 'All timing sections have a volume below 5%.' });
  else if (quiet.length) add({ severity: 'warning', category: 'Timing', message: `${quiet.length} out of ${bm.timingPoints.length} timing sections have a volume below 5%.`, time: quiet[0].time });
  if (bm.general.previewTime < 0) add({ severity: 'warning', category: 'Timing', message: 'No preview point is set.' });
  if (objs.length && last - first > 6 * 60000) add({ severity: 'warning', category: 'Timing', message: 'Map is over 6 minutes long.' });
  else if (objs.length && last - first < 45000) add({ severity: 'warning', category: 'Timing', message: 'Map is shorter than 45 seconds.' });
  if (mode === 3 && bm.events.breaks.length) add({ severity: 'warning', category: 'Timing', message: 'Break time is not suggested for mania maps.', time: bm.events.breaks[0].start });

  // Kiai: what the last timing point at each time says.
  const kiai: { start: number; end: number }[] = [];
  let kiaiFrom: number | null = null;
  for (let i = 0; i < bm.timingPoints.length; i++) {
    const tp = bm.timingPoints[i];
    if (bm.timingPoints[i + 1]?.time === tp.time || tp.kiai === (kiaiFrom !== null)) continue;
    if (reds.length && snapDivisorOf(bm, tp.time) === 0) add({ severity: 'warning', category: 'Timing', message: `Kiai ${tp.kiai ? 'start' : 'end'} is not snapped.`, time: tp.time });
    if (tp.kiai) kiaiFrom = tp.time;
    else {
      if (tp.time - kiaiFrom! < beatLengthAt(bm, kiaiFrom!)) add({ severity: 'warning', category: 'Timing', message: 'Kiai is toggled very frequently (kiai flash).', time: kiaiFrom! });
      kiai.push({ start: kiaiFrom!, end: tp.time });
      kiaiFrom = null;
    }
  }
  if (kiaiFrom !== null) {
    add({ severity: 'warning', category: 'Timing', message: 'Kiai has no end point.', time: kiaiFrom });
    kiai.push({ start: kiaiFrom, end: Math.max(kiaiFrom, last) });
  }
  const kiaiTime = kiai.reduce((t, k) => t + Math.max(0, Math.min(k.end, last) - Math.max(k.start, first)), 0);
  const tvSize = /tv\s*(size|ver)/i.test(`${bm.metadata.title} ${bm.metadata.version}`);
  if (objs.length && kiaiTime > (last - first) / (tvSize ? 2 : 3)) {
    add({ severity: 'warning', category: 'Timing', message: `More than ${tvSize ? 'half' : 'a third'} of the map is kiai time.`, time: kiai[0].start });
  }

  // Compose
  if (objs.length === 0) add({ severity: 'error', category: 'Compose', message: 'This difficulty has no hit objects.' });
  const r = circleRadius(bm.difficulty.circleSize);
  // What a 4:3 screen shows of a circle in stable (playfield sits 8px low), as measured by Mapset Verifier.
  const offscreen = (p: { x: number; y: number }) => p.x - r < -67 || p.x + r > 579 || p.y - r < -60 || p.y + r > 428;
  for (let i = 0; i < objs.length; i++) {
    const o = objs[i];
    if (reds.length) {
      if (snapDivisorOf(bm, o.time) === 0) add({ severity: 'warning', category: 'Compose', message: `Object is not snapped (${offSnap(bm, o.time)}).`, time: o.time, objectIds: [o.id] });
      const end = objectEndTime(bm, o);
      if (o.kind !== 'circle' && snapDivisorOf(bm, end) === 0) {
        add({ severity: 'warning', category: 'Compose', message: `${o.kind === 'slider' ? 'Slider end' : o.kind === 'spinner' ? 'Spinner end' : 'Hold end'} is not snapped (${offSnap(bm, end)}).`, time: end, objectIds: [o.id] });
      }
    }
    const next = objs[i + 1];
    if (next && mode !== 3) {
      if (Math.abs(next.time - o.time) < 1) add({ severity: 'error', category: 'Compose', message: 'Two objects are placed at the same time.', time: o.time, objectIds: [o.id, next.id] });
      else if (next.time < objectEndTime(bm, o) - 1) add({ severity: 'error', category: 'Compose', message: 'Object starts before the previous one ends.', time: next.time, objectIds: [o.id, next.id] });
      else if (next.time - o.time < 10) add({ severity: 'error', category: 'Compose', message: 'Objects are less than 10ms apart.', time: o.time, objectIds: [o.id, next.id] });
    }
    if (mode === 0 && o.kind !== 'spinner') {
      const ends = o.kind === 'slider' ? [{ x: o.x, y: o.y }, getSliderPath(o).positionAt(1)] : [{ x: o.x, y: o.y }];
      if (ends.some(offscreen)) add({ severity: 'warning', category: 'Compose', message: 'Object is partially off-screen.', time: o.time, objectIds: [o.id] });
      else if (o.kind === 'slider' && getSliderPath(o).points.some(offscreen)) add({ severity: 'warning', category: 'Compose', message: 'Slider body goes off-screen.', time: o.time, objectIds: [o.id] });
    }
    if (o.kind === 'slider') {
      const path = getSliderPath(o);
      if (o.length <= 0 || path.length <= 0) add({ severity: 'error', category: 'Compose', message: 'Slider has zero length.', time: o.time, objectIds: [o.id] });
    }
    if (o.kind === 'spinner') {
      const beat = redLineAt(bm, o.time).beatLength;
      if (o.endTime - o.time < Math.min(beat, 500)) add({ severity: 'warning', category: 'Compose', message: 'Spinner is very short.', time: o.time, objectIds: [o.id] });
      if (mode === 0 && !o.newCombo) add({ severity: 'warning', category: 'Compose', message: 'Spinner has no new combo.', time: o.time, objectIds: [o.id] });
    }
  }

  // Additions, custom samples or storyboarded keysounds all count as hitsounding.
  const hitsounded = (o: HitObject) => (o.hitSound & 14) !== 0 || o.sample.filename !== '' || (o.kind === 'slider' && o.edgeSounds.some((s) => (s & 14) !== 0));
  const sampleFiles = [...project.files.keys()].some((f) => /\.osb$|^(normal|soft|drum)-(hit|slider)\w*\.(wav|ogg|mp3)$/i.test(f));
  if (objs.length && !objs.some(hitsounded) && !sampleFiles && !bm.events.storyboardLines.some((l) => l.startsWith('Sample,'))) {
    add({ severity: 'error', category: 'Compose', message: 'No hitsounds are used on any object.' });
  }

  if (mode === 0 || mode === 2) {
    let combo = 0;
    for (const o of objs) {
      combo = o.newCombo || o.kind === 'spinner' ? 1 : combo + 1;
      if (combo === 25) add({ severity: 'warning', category: 'Compose', message: 'Combo is longer than 24 objects.', time: o.time, objectIds: [o.id] });
    }
  }

  // Spacing against the map's distance snap, within a combo, as stable's "Check distance snap" does.
  if (distanceSnap && mode === 0) {
    for (let i = 1; i < objs.length; i++) {
      const prev = objs[i - 1];
      const o = objs[i];
      if (o.newCombo || o.kind === 'spinner' || prev.kind === 'spinner') continue;
      const from = objectEndTime(bm, prev);
      const at = prev.kind === 'slider' && prev.slides % 2 === 1 ? getSliderPath(prev).positionAt(1) : prev;
      const d = Math.hypot(o.x - at.x, o.y - at.y);
      const want = ((o.time - from) / beatLengthAt(bm, o.time)) * pixelsPerBeat(bm, o.time) * bm.editor.distanceSpacing;
      // shortcut: 20% (and 2px of rounding) is our guess at "abnormal"; stable's own tolerance isn't documented.
      if (d < want * 0.8 - 2) add({ severity: 'warning', category: 'Compose', message: 'Object is too close to the previous object.', time: o.time, objectIds: [prev.id, o.id] });
      else if (d > want * 1.2 + 2) add({ severity: 'warning', category: 'Compose', message: 'Object is too far from the previous object.', time: o.time, objectIds: [prev.id, o.id] });
    }
  }

  if (mode === 3) {
    const keys = Math.round(bm.difficulty.circleSize);
    const busy = new Map<number, HitObject>();
    for (let i = 0; i < objs.length; i++) {
      const o = objs[i];
      const c = maniaColumn(o.x, keys);
      const prev = busy.get(c);
      if (prev && objectEndTime(bm, prev) + 1 > o.time) add({ severity: 'error', category: 'Compose', message: `Overlapping notes in column ${c + 1}.`, time: o.time, objectIds: [prev.id, o.id] });
      busy.set(c, o);
      if (o.kind === 'hold' && o.endTime - o.time < 10) add({ severity: 'error', category: 'Compose', message: 'Hold note is shorter than 10ms.', time: o.time, objectIds: [o.id] });
      // A chord is reported once, at its first note.
      if (i > 0 && Math.abs(objs[i - 1].time - o.time) < 1) continue;
      const chord = objs.slice(i).filter((n) => Math.abs(n.time - o.time) < 1);
      if (chord.length > 6) add({ severity: 'error', category: 'Compose', message: `${chord.length} notes at the same time (more than 6 can't be pressed on many keyboards).`, time: o.time, objectIds: chord.map((n) => n.id) });
    }
  }

  // Design
  for (const br of bm.events.breaks) {
    if (br.end - br.start < 650) add({ severity: 'warning', category: 'Design', message: 'Break is shorter than 650ms.', time: br.start });
    if (objs.some((o) => o.time > br.start && o.time < br.end)) add({ severity: 'error', category: 'Design', message: 'Objects are placed inside a break.', time: br.start });
  }
  if (!bm.events.background) add({ severity: 'error', category: 'Design', message: 'No background image is set.' });
  else if (!findFile(project, bm.events.background.filename)) add({ severity: 'error', category: 'Design', message: `Background "${bm.events.background.filename}" is missing from the folder.` });
  if (!findFile(project, bm.general.audioFilename)) add({ severity: 'error', category: 'Design', message: `Audio file "${bm.general.audioFilename}" is missing.` });
  const used = new Set<string>();
  if (bm.events.video) used.add(bm.events.video.filename);
  for (const o of objs) if (o.sample.filename) used.add(o.sample.filename);
  for (const line of bm.events.storyboardLines) {
    // Sprite,layer,origin,"file",...  Animation,layer,origin,"file",x,y,frames,...  Sample,time,layer,"file",...
    const f = line.split(',');
    const file = f[3]?.replace(/"/g, '').trim();
    if (!/^(Sprite|Animation|Sample)$/.test(f[0]) || !file || file.includes('$')) continue;
    used.add(f[0] === 'Animation' ? file.replace(/(\.\w+)?$/, '0$1') : file);
  }
  for (const file of used) if (!findFile(project, file)) add({ severity: 'error', category: 'Design', message: `File missing: ${file}` });
  if (bm.colours.combo.length === 1) add({ severity: 'warning', category: 'Design', message: 'Only one combo colour is defined.' });

  // Meta
  const m = bm.metadata;
  if (!m.title) add({ severity: 'error', category: 'Meta', message: 'Romanised title is empty.' });
  if (!m.artist) add({ severity: 'error', category: 'Meta', message: 'Romanised artist is empty.' });
  if (!m.creator) add({ severity: 'error', category: 'Meta', message: 'Creator is empty.' });
  if (!m.version) add({ severity: 'error', category: 'Meta', message: 'Difficulty name is empty.' });
  if (/[^\x20-\x7e]/.test(m.title + m.artist)) add({ severity: 'warning', category: 'Meta', message: 'Romanised artist or title contains unicode characters.' });
  if (objs.length && last - first - breakTime < 30000) add({ severity: 'error', category: 'Meta', message: 'Drain time is under 30 seconds.' });
  const leniency = Math.round(bm.general.stackLeniency * 10);
  if (mode === 0 && (leniency < 3 || leniency > 9)) add({ severity: 'warning', category: 'Meta', message: 'Stack leniency should be between 3 and 9.' });
  if (mode === 1 && ![1.4, 1.6].some((sv) => Math.abs(bm.difficulty.sliderMultiplier - sv) < 0.005)) add({ severity: 'info', category: 'Meta', message: 'Slider velocity should be 1.40 or 1.60.' });
  if (mode === 3 && bm.difficulty.overallDifficulty < 5) add({ severity: 'info', category: 'Meta', message: 'Overall difficulty should be at least 5.' });
  if (mode === 3 && bm.general.countdown) add({ severity: 'warning', category: 'Meta', message: 'Countdown is not allowed in mania.' });
  if ((mode === 1 || mode === 3) && bm.general.letterboxInBreaks) add({ severity: 'warning', category: 'Meta', message: `Letterboxing is not allowed in ${mode === 1 ? 'taiko' : 'mania'}.` });

  // Mapset: what every difficulty must agree on (timing to the ms). Countdown and letterbox only within one mode.
  const redsOf = (b: Beatmap) => b.timingPoints.filter((t) => t.uninherited).map((t) => `${Math.round(t.time)}:${t.beatLength.toFixed(3)}:${t.meter}`).join();
  const shared: [string, (b: Beatmap) => unknown, boolean?][] = [
    ['artist', (b) => b.metadata.artist], ['title', (b) => b.metadata.title],
    ['unicode artist', (b) => b.metadata.artistUnicode], ['unicode title', (b) => b.metadata.titleUnicode],
    ['source', (b) => b.metadata.source], ['tags', (b) => b.metadata.tags],
    ['audio file', (b) => b.general.audioFilename], ['preview time', (b) => b.general.previewTime],
    ['countdown', (b) => b.general.countdown, true], ['letterbox in breaks', (b) => b.general.letterboxInBreaks, true],
    ['timing', redsOf],
  ];
  for (const d of project.difficulties) {
    const other = d.beatmap;
    if (other === bm) continue;
    const differ = shared.filter(([, get, sameMode]) => (!sameMode || other.general.mode === mode) && get(other) !== get(bm)).map(([name]) => name);
    if (differ.length) add({ severity: 'warning', category: 'Mapset', message: `Differs from difficulty "${other.metadata.version}": ${differ.join(', ')}.` });
  }

  return issues.sort((a, b) => (a.time ?? -1) - (b.time ?? -1));
}

function offSnap(bm: Beatmap, time: number): string {
  const red = redLineAt(bm, time);
  const step = red.beatLength / 16;
  const nearest = red.time + Math.round((time - red.time) / step) * step;
  const diff = Math.round(time - nearest);
  return `${diff > 0 ? '+' : ''}${diff}ms from 1/16 at ${formatTimestamp(nearest)}`;
}
