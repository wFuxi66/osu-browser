import { describe, expect, it, vi } from 'vitest';
import { parseStoryboardLines, type SbCommand, type SbSprite } from '../../osu/storyboard';

vi.mock('../../audio/music', () => ({ music: { time: 0 } }));
vi.mock('../store', () => ({ editor: {} }));
vi.mock('./runtime', () => ({ storyboard: {} }));

const { LANE_TYPES, moveKeyframe, setPositionAt } = await import('./design');

const sprite = (...cmds: string[]) => parseStoryboardLines(['Sprite,Pass,Centre,"a.png",320,240', ...cmds.map((c) => ' ' + c)]).elements[0] as SbSprite;
const times = (el: SbSprite) => el.commands.map((c) => [c.start, (c as SbCommand).end]);

describe('design keyframes', () => {
  it('drags a keyframe shared by two commands, clamped between their other ends', () => {
    const el = sprite('F,0,1000,2000,0,1', 'F,0,2000,3000,1,0', 'S,0,2000,2500,1,2');
    expect(moveKeyframe(el, LANE_TYPES.fade, 2000, 2400)).toBe(2400);
    expect(times(el)).toEqual([[1000, 2400], [2400, 3000], [2000, 2500]]);
    expect(moveKeyframe(el, LANE_TYPES.fade, 2400, 5000)).toBe(3000);
  });

  it('moves a zero-length command whole', () => {
    const el = sprite('P,0,1000,,A');
    moveKeyframe(el, LANE_TYPES.param, 1000, 500);
    expect(times(el)).toEqual([[500, 500]]);
  });

  it('keyframes MX/MY per axis instead of adding a fighting M', () => {
    const el = sprite('MX,0,0,1000,0,100');
    setPositionAt(el, 500, 70, 300, { x: 50, y: 240 });
    expect(el.commands.map((c) => c.type)).toEqual(['MX', 'MX']);
    expect(el.commands[0]).toMatchObject({ start: 0, end: 500, to: [70] });
    // Y has no commands: its base value moves.
    expect(el.y).toBe(300);
  });
});
