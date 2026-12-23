// The page's film: asking `capture.ts` about it, and moving its player.
import type { Answers, Questions } from "../capture.ts";

export const rest = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Asks `capture.ts`, which runs among the page's own scripts. Null when it has no answer. */
export function askPage<K extends keyof Questions>(clipTrimmer: K, question: Questions[K]): Promise<Answers[K] | null> {
  return new Promise((done) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = ({ data }) => { done(data); port1.close(); };
    setTimeout(done, 5000, null);
    postMessage({ ...question, clipTrimmer }, "*", [port2]);
  });
}

/** YouTube's player around the film, if that is where it is. */
export const youTube = (film: HTMLVideoElement) => film.closest("#movie_player");

// YouTube gives a stream a length, about an hour more than there is of it.
export const isLive = (film: HTMLVideoElement) => film.duration === Infinity || !!youTube(film)?.querySelector(".ytp-time-display.ytp-live");

/** The HLS playlists the page has loaded. */
export const playlists = () => [...new Set(performance.getEntriesByType("resource").map((e) => e.name).filter((n) => /\.m3u8(\?|#|$)/i.test(n)))].slice(0, 12);

/** How far the film is loaded from `t` on. Films have holes of a few hundredths, which players skip. */
export function loadedFrom(film: HTMLVideoElement, t: number): number {
  const { buffered } = film;
  for (let i = 0; i < buffered.length; i++) if (buffered.start(i) <= t + 0.3 && buffered.end(i) > t) t = buffered.end(i);
  return t;
}

export const FRAME_RATES = [15, 24, 25, 30, 50, 60];
/** Finds the film's frame rate from the times of the frames it shows. */
export function watchRate(film: HTMLVideoElement, wanted: () => boolean, found: (fps: number) => void) {
  let times: number[] = [];
  film.requestVideoFrameCallback(function next(_, { mediaTime }) {
    if (!wanted()) return;
    const last = times.at(-1);
    if (last !== undefined && (mediaTime <= last || mediaTime > last + 0.2)) times = [];
    times.push(mediaTime);
    if (times.length === 24) {
      const gaps = times.slice(1).map((t, i) => t - times[i]!).sort((a, b) => a - b);
      const seen = 9 / gaps.slice(7, 16).reduce((a, b) => a + b);
      const near = FRAME_RATES.find((f) => Math.abs(f - seen) < f * 0.06 && FRAME_RATES.every((g) => Math.abs(f - seen) <= Math.abs(g - seen)));
      if (near) return found(near);
      times = [];
    }
    film.requestVideoFrameCallback(next);
  });
}

/** Plays the clip and records it. Returns the recording and the time in the film at which it begins. */
export async function record(film: HTMLVideoElement, start: number, end: number, signal: AbortSignal, told: (progress: number) => void): Promise<{ blob: Blob; offset: number }> {
  const { playbackRate, loop } = film, over = new AbortController();
  try {
    film.pause();
    Object.assign(film, { loop: false, playbackRate: 1 });
    await new Promise((done) => {
      setTimeout(done, 15000);
      film.addEventListener("seeked", done, { once: true });
      film.currentTime = start;
    });
    let stream: MediaStream;
    try { stream = (film as HTMLVideoElement & { captureStream(): MediaStream }).captureStream(); } catch { throw new Error("The page does not allow reading this video"); }
    const mimeType = ["video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus"].find((t) => MediaRecorder.isTypeSupported(t));
    const pixels = film.videoWidth * film.videoHeight, chunks: Blob[] = [];
    const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: Math.min(40e6, Math.max(4e6, pixels * 8)), audioBitsPerSecond: 192000 });
    recorder.ondataavailable = (e) => chunks.push(e.data);
    // The recording's clock starts with its first frame. If the page shows the first frame late, `lead` is how much
    // stands still at the beginning.
    let lead: number | null = null, began = 0, held = 0, holdAt = 0;
    await new Promise((done, fail) => {
      const options = { signal: over.signal };
      recorder.onstop = done;
      recorder.onerror = () => fail(new Error("The recording failed"));
      const stop = () => { if (recorder.state !== "inactive") recorder.stop(); };
      signal.addEventListener("abort", stop, options);
      film.addEventListener("waiting", () => { if (recorder.state === "recording") { recorder.pause(); holdAt = performance.now(); } }, options);
      film.addEventListener("playing", () => { if (recorder.state === "paused") { recorder.resume(); held += performance.now() - holdAt; } }, options);
      film.requestVideoFrameCallback(function next(now, { mediaTime }) {
        if (mediaTime > start + 0.001) lead ??= Math.max(0, (now - began - held) / 1000 - (mediaTime - start));
        else if (!over.signal.aborted) film.requestVideoFrameCallback(next);
      });
      let last = -1, still = 0;
      const clock = setInterval(() => {
        const t = film.currentTime;
        told((t - start) / (end - start));
        if (t >= end + 0.25 || film.ended) stop();
        still = t === last ? still + 1 : 0;
        last = t;
        if (still > 200) fail(new Error("The video stopped playing"));
      }, 100);
      over.signal.addEventListener("abort", () => clearInterval(clock));
      // It says it has started only once a frame arrives, so the film must not wait for that.
      recorder.start(1000);
      began = performance.now();
      film.play().catch(() => fail(new Error("The page does not allow playing the video")));
    });
    return { blob: new Blob(chunks), offset: start - (lead ?? 0) };
  } finally {
    over.abort();
    film.pause();
    Object.assign(film, { playbackRate, loop });
  }
}
