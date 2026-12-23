import { useEffect, useRef } from 'react';
import { onFrame } from '../playback';
import { fitCanvas } from './fitCanvas';
import { editor } from '../store';
import { drawBackground } from './Playfield';

/** The dimmed beatmap background (with video/storyboard) behind screens that have no playfield. */
export function StageBackground() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current!;
    const ctx = canvas.getContext('2d')!;
    let w = 0;
    let h = 0;
    const ro = fitCanvas(canvas, ctx, (cw, ch) => ([w, h] = [cw, ch]));
    const off = onFrame((t) => {
      if (editor.hasProject && w) drawBackground(ctx, w, h, editor.prefs.backgroundDim, t);
    });
    return () => {
      off();
      ro.disconnect();
    };
  }, []);
  return <canvas ref={ref} className="ed-stage-bg" />;
}
