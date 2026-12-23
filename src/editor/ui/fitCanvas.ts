import { canvasDpr } from '../../ui/touch';
import { redrawNext } from '../playback';

/** Keeps a canvas's pixels matching its size on screen, and gives `onSize` that size in CSS px. Disconnect it when done. */
export function fitCanvas(canvas: HTMLCanvasElement, ctx: CanvasRenderingContext2D, onSize: (w: number, h: number) => void): ResizeObserver {
  const ro = new ResizeObserver(() => {
    const dpr = canvasDpr();
    const { clientWidth: w, clientHeight: h } = canvas;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    onSize(w, h);
    redrawNext();
  });
  ro.observe(canvas);
  return ro;
}
