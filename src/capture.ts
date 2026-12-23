// Runs in every page before its own scripts. Players such as YouTube's hand the browser a film in
// pieces; this keeps a copy of each, so a clip can be cut from them without playing the film.
// Nothing is looked at or sent anywhere until the panel in this page asks.
import type { Caught, Run } from "./engine/pieces.ts";

/** A version of a film that YouTube's player can load. */
export interface Version { width: number; height: number; fps: number; kbps: number; type: string; quality: string }
/** What the panel may ask, and what it is told. Null when there is nothing to tell. */
export interface Questions {
  give: { src: string };
  versions: object;
  version: { quality: string };
}
export interface Answers {
  give: Caught[];
  versions: Version[];
  version: { now: string; wanted: string };
}

interface Player extends HTMLElement {
  getAvailableQualityData(): { quality: string; isPlayable: boolean }[];
  getPlayerResponse(): { streamingData: { adaptiveFormats: { width: number; height: number; fps: number; averageBitrate?: number; bitrate: number; mimeType: string; quality: string }[] } };
  getPlaybackQuality(): string;
  getPreferredQuality?(): string;
  setPlaybackQualityRange(from: string, to: string): void;
}

const MOST = 1.5e9; // bytes kept for a page. They are Blobs, which the browser moves to disk.

/** A run is one unbroken stream of bytes: the parser starts anew after abort(). */
interface Kept extends Omit<Run, "blob"> { parts: Blob[]; size: number }
interface Track { type: string; runs: Kept[] }
interface Film { tracks: Track[]; gone: boolean }

const films = new Map<string, Film>();
const buffers = new WeakMap<SourceBuffer, { track: Track; film: Film; type: string; fresh: boolean }>();
const filmsOf = new WeakMap<MediaSource, Film>();
let total = 0, count = 0;

/** Has `work` run in place of a method. It gets the real one as `go`. */
function wrap<T, K extends keyof T>(on: T, name: K, work: (go: () => ReturnType<Method<T[K]>>, self: T, args: Parameters<Method<T[K]>>) => ReturnType<Method<T[K]>>) {
  on[name] = new Proxy(on[name] as Method<T[K]>, { apply: (f, self, args) => work(() => Reflect.apply(f, self, args), self, args as never) }) as T[K];
}
type Method<F> = F extends (...args: never[]) => unknown ? F : never;

function filmOf(ms: MediaSource): Film {
  let f = filmsOf.get(ms);
  if (!f) filmsOf.set(ms, (f = { tracks: [], gone: false }));
  return f;
}
function forget(f: Film) {
  for (const t of f.tracks) for (const r of t.runs) total -= r.size;
  Object.assign(f, { tracks: [], gone: true });
}
// Lets go of the oldest runs, but never of a track's first, which says how to read the others.
function spare() {
  for (const f of films.values()) for (const t of f.tracks) while (total > MOST * 0.8 && t.runs.length > 2) total -= t.runs.splice(1, 1)[0]!.size;
}

function keep(sb: SourceBuffer, offset: number, piece: Blob) {
  const b = buffers.get(sb)!, { runs } = b.track;
  let run = runs.at(-1);
  if (!run || b.fresh || run.offset !== offset) runs.push((run = { id: ++count, offset, type: b.type, parts: [], size: 0 }));
  b.fresh = false;
  run.parts.push(piece);
  run.size += piece.size;
  total += piece.size;
  if (total > MOST) spare();
}

function watch() {
  wrap(URL, "createObjectURL", (go, _, [thing]) => {
    const url = go();
    if (thing instanceof MediaSource) {
      const f = filmOf(thing);
      films.set(url, f);
      thing.addEventListener("sourceclose", () => { forget(f); films.delete(url); });
    }
    return url;
  });
  wrap(MediaSource.prototype, "addSourceBuffer", (go, ms, [type]) => {
    const sb = go(), film = filmOf(ms), track = { type: String(type), runs: [] };
    film.tracks.push(track);
    buffers.set(sb, { track, film, type: track.type, fresh: true });
    return sb;
  });
  wrap(SourceBuffer.prototype, "changeType", (go, sb, [type]) => {
    go();
    const b = buffers.get(sb);
    if (b) Object.assign(b, { type: String(type), fresh: true });
  });
  wrap(SourceBuffer.prototype, "abort", (go, sb) => {
    go();
    const b = buffers.get(sb);
    if (b) b.fresh = true;
  });
  wrap(SourceBuffer.prototype, "appendBuffer", (go, sb, [data]) => {
    const b = buffers.get(sb), offset = sb.timestampOffset;
    let copy: Blob | null = null;
    try { if (b && !b.film.gone) copy = new Blob([data as BlobPart]); } catch {}
    go();
    try { if (copy) keep(sb, offset, copy); } catch {}
  });
}

const answers: { [K in keyof Questions]: (m: Questions[K]) => Answers[K] | null } = {
  give: ({ src }) =>
    films.get(src)?.tracks.map(({ type, runs }) => ({
      type,
      runs: runs.map((r) => { const blob = new Blob(r.parts); r.parts = [blob]; return { id: r.id, offset: r.offset, type: r.type, blob }; }),
    })) ?? null,
  // YouTube keeps each film in many sizes, and its player loads the one it is told to.
  versions() {
    const p = document.querySelector<Player>("#movie_player")!, can = new Set(p.getAvailableQualityData().filter((q) => q.isPlayable).map((q) => q.quality));
    return p.getPlayerResponse().streamingData.adaptiveFormats.filter((f) => f.height && can.has(f.quality)).map((f) => ({ width: f.width, height: f.height, fps: f.fps, kbps: (f.averageBitrate ?? f.bitrate) / 1000, type: f.mimeType, quality: f.quality }));
  },
  version({ quality }) {
    const p = document.querySelector<Player>("#movie_player")!, was = { now: p.getPlaybackQuality(), wanted: p.getPreferredQuality?.() ?? "auto" };
    p.setPlaybackQualityRange(quality, quality);
    return was;
  },
};

if (globalThis.MediaSource && globalThis.SourceBuffer) {
  watch();
  addEventListener("message", (e) => {
    const question = e.data?.clipTrimmer, port = e.ports[0];
    if (e.source !== window || !port || !Object.hasOwn(answers, question)) return;
    e.stopImmediatePropagation();
    let answer = null;
    try { answer = answers[question as keyof Questions](e.data); } catch {}
    port.postMessage(answer);
  });
}
