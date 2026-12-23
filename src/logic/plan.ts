// How to hit a file size or a quality with a hardware encoder.

/** The first four can be chosen to encode with. */
export const CODECS = ["avc", "hevc", "vp9", "av1", "vp8"] as const;
export type Codec = (typeof CODECS)[number];

export interface Plan {
  width: number;
  height: number;
  fps: number;
  videoKbps: number;
  audioKbps: number;
  seconds: number;
  /** The most bytes the file may have, or 0. */
  limit: number;
  /** Takes the film's own data instead of encoding. The rest is for when that cannot be done. */
  copy: boolean;
  codec: Codec;
  /** Which of the source's ready versions to copy, or null for the film itself. */
  ready: number | null;
}

/** A version of the film that can be taken as it is. `fps` is 0 when it is not said, which means the film's own. */
export interface Ready {
  width: number;
  height: number;
  fps: number;
  kbps: number;
  codec: Codec | null;
  /** What its player calls it, when that has to be told which one to load. */
  quality?: string;
}

/** The film as the page plays it. `fps` is 0 until the page has measured it. */
export interface Source {
  width: number;
  height: number;
  fps: number;
  audio: boolean;
  /** What the film itself takes in the clip, as H.264 would need it. 0 until the film has been read. */
  kbps: number;
  audioKbps: number;
  /** What the picture really takes, in the film's own codec. */
  ownKbps: number;
  codec: Codec | null;
  /** The same film as its site keeps it in smaller sizes. */
  ready: Ready[];
}
export const NO_SOURCE: Source = { width: 0, height: 0, fps: 0, audio: true, kbps: 0, audioKbps: 0, ownKbps: 0, codec: null, ready: [] };

/** Lines of the picture, also of one that stands upright. */
export const linesOf = (r: { width: number; height: number }) => Math.min(r.width, r.height);
const ownFps = (src: Source) => Math.min(src.fps, 60);
const moves = (src: Source, r: Ready, fps: number) => Math.abs((r.fps || ownFps(src)) - (fps || ownFps(src))) < 1;

/** The place of the version with so many lines and pictures a second. Any codec will do when none is given. */
export function findReady(src: Source, lines: number, fps: number, codec?: Codec): number | null {
  const i = src.ready.findIndex((r) => linesOf(r) === lines && moves(src, r, fps) && (!codec || r.codec === codec));
  return i < 0 ? null : i;
}

/**
 * The best version that fits into `mb`, H.264 before the others, as every device plays it. Null when it would leave
 * most of that unused: encoding does better then.
 */
export function readyWithin(src: Source, mb: number, seconds: number): number | null {
  const size = (r: Ready) => ((r.kbps + src.audioKbps) * seconds) / 8000;
  const fits = src.ready.filter(
    (r) =>
      moves(src, r, 0) &&
      size(r) <= mb * 0.95 &&
      size(r) >= mb * 0.4 &&
      // One that the player has to load first takes about as long as encoding, which gives a bigger picture.
      (r.codec === "avc" || !r.quality),
  );
  const [best] = fits.sort((a, b) => Number(b.codec === "avc") - Number(a.codec === "avc") || size(b) - size(a));
  return best ? src.ready.indexOf(best) : null;
}

/** The plan that takes a ready version. */
export function takeReady(src: Source, i: number, seconds: number): Plan {
  const { width, height, fps, kbps, codec } = src.ready[i]!;
  return { width, height, fps: fps || ownFps(src), videoKbps: kbps, audioKbps: bestAudio(src), seconds, limit: 0, copy: true, codec: codec ?? "avc", ready: i };
}

const even = (x: number) => Math.max(Math.round(x / 2) * 2, 2);

/** Sound never gets much more than the film's own has. */
function bestAudio(src: Source): number {
  if (!src.audio) return 0;
  return (src.audioKbps > 0 && [48, 64, 96, 128].find((s) => src.audioKbps <= s * 1.05)) || 160;
}

/** The least bit rate for the picture. The Mac's encoder stops at about 60 to 75, whatever it is asked for. */
const LEAST_VIDEO = 100;
/** The file's index takes about 14 bytes for every picture and piece of sound. */
const indexKbps = (fps: number) => (fps + 47) * 0.11;
const usualFps = (src: Source) => ownFps(src) || 30;

/** The smallest file `makePlan` has a plan for, in MB. */
export const least = (src: Source, seconds: number) =>
  ((LEAST_VIDEO + 0.5 + (src.audio ? 32 : 0) + indexKbps(usualFps(src))) * seconds) / (8000 * 0.97) + 0.004;

/** Megabytes are a million bytes. Null when even the smallest picture will not fit. */
export function makePlan(src: Source, mb: number, seconds: number): Plan | null {
  if (!(mb > 0 && seconds > 0 && src.width > 0 && src.height > 0)) return null;
  // With room for all of the film there is nothing to gain from a bigger file, nor from encoding it anew.
  // Other codecs than H.264 are encoded still: a file made to fit is one to send, and must play anywhere.
  const whole = src.kbps > 0 ? qualityPlan(src, 0, 0, 1, seconds) : null;
  if (whole && mb >= megabytes(whole)) return { ...whole, limit: mb * 1e6, copy: src.codec === "avc" };

  let fps = usualFps(src);
  const total = (mb * 8000 * 0.97) / seconds - indexKbps(fps);
  const audioKbps = src.audio ? ([160, 128, 96, 64, 48].find((s) => s <= total * 0.1 && s <= bestAudio(src)) ?? 32) : 0;
  const video = total - audioKbps;
  if (video < LEAST_VIDEO) return null;

  // More than this no longer shows, it only takes longer.
  const short = linesOf(src);
  const enough = (n: number) => {
    const own = (n / short) ** 2 * src.kbps * 0.6;
    const need = 3500 * (n / 1080) ** 2 * (0.5 + fps / 60);
    return video >= (own > 0 ? Math.min(own, need) : need);
  };
  const lines = [short, 1080, 720, 480, 360, 300].find((n) => n <= short && n <= 1080 && enough(n)) ?? Math.min(short, 240);
  if (lines <= 480 && fps > 31) fps = 30;
  const k = lines / short;
  return { width: even(src.width * k), height: even(src.height * k), fps, videoKbps: Math.min(video, 40_000), audioKbps, seconds, limit: mb * 1e6, copy: false, codec: "avc", ready: null };
}

/**
 * A plan by bit rate instead of size. `lines` and `fps` of 0 keep the film's own, and `share` is the part of its bit
 * rate to use. A smaller picture needs more bits for each of its points, and fewer pictures more bits for each of them:
 * the rate goes with the area to the power of 0.75 and with about the root of the frame rate.
 */
export function qualityPlan(src: Source, lines: number, fps: number, share: number, seconds: number): Plan | null {
  if (!(seconds > 0 && src.width > 0 && src.height > 0)) return null;
  const own = ownFps(src) || 60;
  const rate = fps > 0 ? Math.min(fps, own) : own;
  const short = linesOf(src);
  const k = Math.min(lines || short, short, 2160) / short;
  const area = (src.width * k * src.height * k) / 2_073_600;
  const kbps = src.kbps > 0 ? src.kbps * k ** 1.5 * Math.sqrt(rate / own) : 500 + 9500 * area * (0.5 + rate / 60);
  const videoKbps = Math.min(Math.max(kbps * share, 100), 100_000);
  return { width: even(src.width * k), height: even(src.height * k), fps: rate, videoKbps, audioKbps: bestAudio(src), seconds, limit: 0, copy: false, codec: "avc", ready: null };
}

/** How much less the newer codecs need for the same picture. */
export const THRIFT: Record<Codec, number> = { avc: 1, vp8: 1, hevc: 1.3, vp9: 1.3, av1: 1.6 };

/** The same picture in another codec. */
export const encodedAs = (p: Plan, codec: Codec): Plan => ({ ...p, codec, videoKbps: Math.max(p.videoKbps / THRIFT[codec], Math.min(p.videoKbps, 100)) });

export const nearLines = (a: number, b: number) => a > b * 0.88 && a < b * 1.05;

/** The picture heights to choose from. The film's own is the last. */
export function lineChoices(src: Source): number[] {
  const short = Math.min(linesOf(src), 2160);
  // "720p" of a wide film may be 690 lines. A version that is there goes before the round number.
  const at = (n: number) => src.ready.map(linesOf).findLast((own) => nearLines(own, n)) ?? n;
  return [...[240, 360, 480, 720, 1080, 1440].map(at).filter((n) => n < short), short];
}

/** About how big the file will be. */
export const megabytes = (p: Plan) => ((p.videoKbps + p.audioKbps) * p.seconds) / 8000;

/** The bit rate for another try after `got` bytes missed the limit, or null when `got` is good. */
export function retry(p: Plan, got: number, tries: number): number | null {
  if (got <= 0 || tries >= 4 || p.limit <= 0 || got <= p.limit) return null;
  // Only the picture can change, so it takes the whole difference.
  return Math.max(p.videoKbps + ((p.limit * 0.975 - got) * 8) / 1000 / p.seconds, 20);
}
