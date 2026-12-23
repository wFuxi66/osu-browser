// Which finger aims and which ones tap, in osu!standard: a port of lazer's OsuTouchInputMapper. One finger can
// play alone (tap the circles, hold the sliders), or aim while others tap anywhere. As in osu!droid, a tap beside the
// playfield never takes the cursor from a finger that is aiming (lazer lets it until that finger has moved a bit).

/** How far a finger must travel (px on a 768 px high screen) before it keeps aiming and new ones only tap. */
const AIM_LOCK_DISTANCE = 100;

interface Touch {
  /** The key it holds: 0 or 1, or null when both were taken or it only aims. */
  key: number | null;
  /** It landed on a circle. */
  direct: boolean;
  travelled: number;
  x: number;
  y: number;
}

export class TouchInput {
  private touches = new Map<number, Touch>();
  private aim: Touch | null = null;

  constructor(private readonly on: { move(x: number, y: number): void; press(key: number): void; release(key: number): void }) {}

  /** `direct`: on a circle that can be hit. `beside`: left or right of the playfield. */
  down(id: number, x: number, y: number, direct: boolean, beside: boolean) {
    const held = [...this.touches.values()].map((t) => t.key);
    const key = !held.includes(0) ? 0 : !held.includes(1) ? 1 : null;
    const touch: Touch = { key, direct, travelled: 0, x, y };
    const aim = this.aim;
    if (direct || !aim || (!beside && !aim.direct && aim.travelled < AIM_LOCK_DISTANCE)) this.aim = touch;
    else if (aim.key !== null) {
      // The aiming finger lets go of its key, so two others can alternate.
      this.on.release(aim.key);
      aim.key = null;
    }
    this.touches.set(id, touch);
    // Aim before the press is judged.
    if (this.aim === touch) this.on.move(x, y);
    if (key !== null) this.on.press(key);
  }

  /** `scale`: the screen's height over 768. */
  move(id: number, x: number, y: number, scale: number) {
    const touch = this.touches.get(id);
    if (!touch) return;
    touch.travelled += Math.hypot(x - touch.x, y - touch.y) / scale;
    touch.x = x;
    touch.y = y;
    if (this.aim === touch) this.on.move(x, y);
  }

  up(id: number) {
    const touch = this.touches.get(id);
    if (!touch) return;
    this.touches.delete(id);
    if (this.aim === touch) this.aim = null;
    if (touch.key !== null) this.on.release(touch.key);
  }
}
