// The film's picture on a canvas, which both of the panel's screens share.
import { el } from "./dom.ts";

/** `seeking` tells whether the film is still on its way to where it should be. */
export function makeScreen(seeking: () => boolean) {
  const canvas = el("canvas", { className: "picture", width: 16, height: 9 }), paint = canvas.getContext("2d")!;
  let drawn = -1; // the time of the picture on the canvas
  // The export screen moves the film to the clip's start. On the way back the picture left behind stays until the
  // film shows its own again.
  let left: HTMLCanvasElement | null = null, held = false, asked = false, late = 0;

  function holding(film: HTMLVideoElement) {
    if (!held) return false;
    // Asked only once the last seek has begun, so that it is that one's picture.
    if (seeking() && film.seeking && !asked) {
      asked = true;
      film.requestVideoFrameCallback(() => { if (seeking()) asked = false; else held = false; });
    }
    if (!film.paused || performance.now() > late || (!asked && !seeking())) held = false;
    if (!held) left = null;
    return held;
  }

  return {
    canvas,
    /** Remembers the picture for the way back. */
    keep() {
      left = el("canvas", { width: canvas.width, height: canvas.height });
      left.getContext("2d")!.drawImage(canvas, 0, 0);
      held = false;
    },
    giveBack() {
      held = left !== null;
      asked = false;
      late = performance.now() + 1500;
    },
    /** There may be a new picture for the same time. */
    renew() { drawn = -1; },
    draw(film: HTMLVideoElement) {
      if (!film.videoWidth) return;
      const w = Math.min(film.videoWidth, 1280), h = Math.round((w * film.videoHeight) / film.videoWidth);
      if (canvas.width !== w || canvas.height !== h) { Object.assign(canvas, { width: w, height: h }); drawn = -1; }
      // Only what is new: a film has fewer pictures than the screen shows.
      const old = holding(film) ? left : null;
      if (!old && drawn === film.currentTime) return;
      drawn = old ? -1 : film.currentTime;
      try { paint.drawImage(old ?? film, 0, 0, w, h); } catch {}
    },
  };
}
