import { describe, expect, it } from 'vitest';
import { TouchInput } from './touchInput';

function setup() {
  const log: string[] = [];
  const input = new TouchInput({
    move: (x, y) => log.push(`move ${x},${y}`),
    press: (k) => log.push(`press ${k}`),
    release: (k) => log.push(`release ${k}`),
  });
  /** What happened since the last call. */
  return { input, did: () => log.splice(0) };
}

describe('touch input', () => {
  it('plays with one finger: aims, then presses, and holds through a slider', () => {
    const { input, did } = setup();
    input.down(1, 100, 100, true, false);
    input.move(1, 150, 100, 1);
    input.up(1);
    expect(did()).toEqual(['move 100,100', 'press 0', 'move 150,100', 'release 0']);
  });

  it('keeps the aim on a finger that dragged, and leaves both keys to the others', () => {
    const { input, did } = setup();
    input.down(1, 100, 100, false, false);
    input.move(1, 250, 100, 1);
    did();
    input.down(2, 600, 300, false, false);
    input.down(3, 700, 300, false, false);
    expect(did()).toEqual(['release 0', 'press 1', 'press 0']);
    input.move(2, 610, 300, 1);
    input.move(1, 260, 100, 1);
    expect(did()).toEqual(['move 260,100']);
  });

  it('follows a new finger that lands on a circle', () => {
    const { input, did } = setup();
    input.down(1, 100, 100, true, false);
    did();
    input.down(2, 300, 300, true, false);
    input.move(1, 110, 100, 1);
    expect(did()).toEqual(['move 300,300', 'press 1']);
  });

  it('keeps the aim when another finger taps beside the playfield, even before the first one moved', () => {
    const { input, did } = setup();
    input.down(1, 200, 200, false, false);
    input.down(2, 10, 300, false, true);
    input.move(1, 210, 200, 1);
    expect(did()).toEqual(['move 200,200', 'press 0', 'release 0', 'press 1', 'move 210,200']);
  });

  it('follows a lone finger that lands beside the playfield, and one on a circle there', () => {
    const { input, did } = setup();
    input.down(1, 10, 300, false, true);
    input.move(1, 100, 300, 1);
    expect(did()).toEqual(['move 10,300', 'press 0', 'move 100,300']);
    input.down(2, 20, 200, true, true);
    expect(did()).toEqual(['move 20,200', 'press 1']);
  });

  it('frees the aiming key for a third finger, and ignores unknown ones', () => {
    const { input, did } = setup();
    for (const id of [1, 2, 3]) input.down(id, 10, 300, false, true);
    input.up(3);
    input.up(9);
    expect(did()).toEqual(['move 10,300', 'press 0', 'release 0', 'press 1', 'press 0', 'release 0']);
  });
});
