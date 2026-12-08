import { describe, expect, it, vi } from 'vitest';

// The store sets up audio and page listeners when it loads; these tests only need its maths.
vi.mock('../../audio/music', () => ({ music: {} }));
vi.stubGlobal('window', { addEventListener() {} });

const { boxHandles, rotateTransform, scaleTransform } = await import('./transformHandles');

const box = { minX: 100, minY: 100, maxX: 200, maxY: 150 };
const handles = boxHandles(box, { scale: 1, ox: 0, oy: 0 }, 0, 24);
const right = handles[4];
const bottomRight = handles[7];

describe('selection box handles', () => {
  it('lays out eight scale handles and a rotate handle above the box', () => {
    expect(handles).toHaveLength(9);
    expect(right).toMatchObject({ x: 200, y: 125, sx: 1, sy: 0 });
    expect(handles[8]).toMatchObject({ x: 150, y: 76, rotate: true });
  });

  it('scales one axis from the opposite side with a side handle', () => {
    const fn = scaleTransform(box, right, { x: 100, y: 40 });
    expect(fn({ x: 200, y: 150 })).toEqual({ x: 300, y: 150 });
    expect(fn({ x: 100, y: 100 })).toEqual({ x: 100, y: 100 });
  });

  it('scales both axes by one factor with a corner, stopping at the playfield edge', () => {
    expect(scaleTransform(box, bottomRight, { x: 100, y: 50 })({ x: 200, y: 150 })).toEqual({ x: 300, y: 200 });
    // x could reach 512 (×4.12) but y only 384 (×5.68): the corner stops at the right edge.
    const far = scaleTransform(box, bottomRight, { x: 2000, y: 2000 })({ x: 200, y: 150 });
    expect(far.x).toBe(512);
    expect(far.y).toBeLessThanOrEqual(384);
  });

  it('rotates around the pivot, snapping to 15° steps', () => {
    const c = { x: 0, y: 0 };
    expect(rotateTransform(c, { x: 10, y: 0 }, { x: 0, y: 10 }, false)({ x: 100, y: 0 })).toEqual({ x: 0, y: 100 });
    // 50° snaps to 45°.
    const a = (50 * Math.PI) / 180;
    expect(rotateTransform(c, { x: 10, y: 0 }, { x: Math.cos(a), y: Math.sin(a) }, true)({ x: 100, y: 0 })).toEqual({ x: 71, y: 71 });
  });
});
