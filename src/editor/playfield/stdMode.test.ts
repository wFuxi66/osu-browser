import { expect, it, vi } from 'vitest';

vi.mock('../store', () => ({ PLAYFIELD_W: 512, PLAYFIELD_H: 384, editor: { bm: { difficulty: { circleSize: 4 } } } }));
vi.mock('./stdPlayfield', () => ({ StdPlayfield: class { draw(_c: unknown, v: unknown) { view = v as typeof view; } } }));
vi.mock('../../ui/touch', () => ({ touchedRecently: () => false }));
let view = { scale: 0, ox: 0, oy: 0 };
const { StdMode } = await import('./stdMode');

it.each([[844, 390], [667, 375], [932, 430]])('phone layout fills the height between the bars, with whole circles between the columns, at %ix%i', (w, h) => {
  const mode = new StdMode();
  mode.layout(w, h, { top: 48, bottom: 34, left: 108, right: 108 });
  mode.draw({} as CanvasRenderingContext2D, 0);
  const r = 36.48 * view.scale;
  expect(view.oy).toBeGreaterThanOrEqual(48);
  expect(view.oy + 384 * view.scale).toBeLessThanOrEqual(h - 34);
  expect(384 * view.scale).toBeGreaterThan((h - 82) * 0.95);
  // Objects on the top and bottom edges run under the bars, but not off the screen.
  expect(view.oy - r).toBeGreaterThanOrEqual(0);
  expect(view.oy + 384 * view.scale + r).toBeLessThanOrEqual(h);
  expect(view.ox - r).toBeGreaterThanOrEqual(108);
  expect(view.ox + 512 * view.scale + r).toBeLessThanOrEqual(w - 108);
});
