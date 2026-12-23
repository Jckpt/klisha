// Finds the pieces of a clip in the bytes a page gave its player, and joins them into small files.
// `runs` are streams of bytes: fragmented MP4 or WebM, cut anywhere, in the order they arrived.

/** A stream of bytes a player was given. It only grows; `id` tells it from the others. */
export interface Run { id?: number | string; offset: number; type: string; blob: Blob }
export interface Caught { type: string; runs: Run[] }
export interface Span { start: number; end: number }
/** A file that holds a part of the clip. `offset` turns its times into the player's. */
export interface Found { blob: Blob; offset: number; from: number; to: number }

interface Init { blob: Blob; type: string; tracks: Record<number, { scale: number; kind: string; step: number }> }
interface Piece extends Span { init: Init; offset: number; blob: Blob; look?: ((near: Span) => Promise<void>) | null }
interface Known { at: number; state: { init?: Init; scale?: number }; out: Piece[]; last: Piece[]; ftyp?: Blob; ebml?: Blob; info?: Blob; moof?: { whole: Blob; d: DataView } | null }
interface Box { type: string; at: number; end: number }

const view = async (blob: Blob, from: number, to: number) => new DataView(await blob.slice(from, to).arrayBuffer());
// Reads small bits that lie near each other with one trip to the blob, which is what takes the time.
function reader(blob: Blob) {
  // The more parts a blob has the slower it is to cut, so a bigger cut is kept to cut from.
  const BIG = 8e6;
  let d: DataView | null = null, start = 0, big: Blob | null = null, base = 0;
  return async (from: number, to: number) => {
    to = Math.min(to, blob.size);
    if (!d || from < start || to > start + d.byteLength) {
      const end = Math.min(blob.size, Math.max(to, from + 8192));
      if (!big || from < base || end > base + big.size) { big = blob.slice(from, Math.max(end, from + BIG)); base = from; }
      d = await view(big, from - base, end - base);
      start = from;
    }
    return new DataView(d.buffer, from - start, Math.max(0, to - from));
  };
}
const name = (d: DataView, at: number) => String.fromCharCode(d.getUint8(at), d.getUint8(at + 1), d.getUint8(at + 2), d.getUint8(at + 3));

// ---- MP4 ----
function* inside(d: DataView, at: number, end: number): Generator<Box> {
  while (at + 8 <= end) {
    const size = d.getUint32(at);
    if (size < 8 || at + size > end) return;
    yield { type: name(d, at + 4), at: at + 8, end: at + size };
    at += size;
  }
}
function child(d: DataView, box: Pick<Box, "at" | "end">, type: string): Box | undefined {
  for (const b of inside(d, box.at, box.end)) if (b.type === type) return b;
}
function need(d: DataView, box: Box, type: string): Box {
  const found = child(d, box, type);
  if (!found) throw new Error(`a piece without its ${type}`);
  return found;
}

function readMoov(d: DataView) {
  const all = { at: 8, end: d.byteLength }, tracks: Init["tracks"] = {};
  for (const b of inside(d, all.at, all.end)) {
    if (b.type !== "trak") continue;
    const tkhd = need(d, b, "tkhd"), mdia = need(d, b, "mdia"), mdhd = need(d, mdia, "mdhd");
    const id = d.getUint32(tkhd.at + (d.getUint8(tkhd.at) ? 20 : 12));
    tracks[id] = { scale: d.getUint32(mdhd.at + (d.getUint8(mdhd.at) ? 20 : 12)), kind: name(d, need(d, mdia, "hdlr").at + 8), step: 0 };
  }
  const mvex = child(d, all, "mvex");
  if (mvex) for (const b of inside(d, mvex.at, mvex.end)) {
    const track = b.type === "trex" && tracks[d.getUint32(b.at + 4)];
    if (track) track.step = d.getUint32(b.at + 12);
  }
  return tracks;
}

function readMoof(d: DataView, tracks: Init["tracks"]): Span {
  let start = Infinity, end = -Infinity;
  for (const traf of inside(d, 8, d.byteLength)) {
    if (traf.type !== "traf") continue;
    const tfhd = need(d, traf, "tfhd"), tfdt = child(d, traf, "tfdt"), flags = d.getUint32(tfhd.at) & 0xffffff, track = tracks[d.getUint32(tfhd.at + 4)];
    if (!track || !tfdt) continue;
    const step = flags & 8 ? d.getUint32(tfhd.at + 8 + (flags & 1 ? 8 : 0) + (flags & 2 ? 4 : 0)) : track.step;
    const from = d.getUint8(tfdt.at) ? Number(d.getBigUint64(tfdt.at + 4)) : d.getUint32(tfdt.at + 4);
    let long = 0;
    for (const trun of inside(d, traf.at, traf.end)) {
      if (trun.type !== "trun") continue;
      const f = d.getUint32(trun.at) & 0xffffff, n = d.getUint32(trun.at + 4);
      if (!(f & 0x100)) { long += n * step; continue; }
      const each = 4 * [0x100, 0x200, 0x400, 0x800].filter((b) => f & b).length;
      for (let i = 0, at = trun.at + 8 + (f & 1 ? 4 : 0) + (f & 4 ? 4 : 0); i < n; i++, at += each) long += d.getUint32(at);
    }
    // With picture and sound together, the picture sets the times.
    if (Object.keys(tracks).length > 1 && track.kind !== "vide" && start !== Infinity) continue;
    start = from / track.scale;
    end = (from + long) / track.scale;
  }
  return { start, end };
}

// `known` is what has been read of the run: `at` is where to go on, `state` how to read the pieces, `out` the pieces.
async function mp4(run: Run, known: Known) {
  const { state, out } = known, read = reader(run.blob);
  while (known.at + 8 <= run.blob.size) {
    const at = known.at, d = await read(at, at + 16);
    let size = d.getUint32(0);
    const type = name(d, 4);
    if (size === 1 && d.byteLength === 16) size = Number(d.getBigUint64(8));
    if (size < 8 || !/^[a-zA-Z0-9]{4}$/.test(type) || at + size > run.blob.size) return;
    const whole = run.blob.slice(at, at + size);
    if (type === "ftyp") known.ftyp = whole;
    else if (type === "moov") state.init = { blob: new Blob([known.ftyp ?? "", whole]), tracks: readMoov(await view(whole, 0, size)), type: "video/mp4" };
    else if (type === "moof") known.moof = { whole, d: await read(at, at + size) };
    else if (type === "mdat" && known.moof && state.init) {
      const { moof } = known, t = readMoof(moof.d, state.init.tracks);
      if (t.end > t.start) out.push({ init: state.init, start: t.start + run.offset, end: t.end + run.offset, offset: run.offset, blob: new Blob([moof.whole, whole]) });
      known.moof = null;
    }
    known.at += size;
  }
}

// ---- WebM ----
function element(d: DataView, at: number) {
  if (at >= d.byteLength) return null;
  const a = Math.clz32(d.getUint8(at)) - 23;
  if (a > 4 || at + a >= d.byteLength) return null;
  let id = 0;
  for (let i = 0; i < a; i++) id = id * 256 + d.getUint8(at + i);
  const first = d.getUint8(at + a), b = Math.clz32(first) - 23;
  if (b > 8 || at + a + b > d.byteLength) return null;
  let size = first & (0xff >> b), full = size === 0xff >> b;
  for (let i = 1; i < b; i++) { const v = d.getUint8(at + a + i); full &&= v === 0xff; size = size * 256 + v; }
  return { id, at: at + a + b, size: full ? -1 : size, head: a + b };
}
const number = (d: DataView, e: { at: number; size: number }) => { let n = 0; for (let i = 0; i < e.size; i++) n = n * 256 + d.getUint8(e.at + i); return n; };
const EBML = 0x1a45dfa3, SEGMENT = 0x18538067, INFO = 0x1549a966, TRACKS = 0x1654ae6b, CLUSTER = 0x1f43b675, CUES = 0x1c53bb6b;
const TOP = new Set([EBML, SEGMENT, INFO, TRACKS, CLUSTER, CUES, 0x114d9b74, 0x1254c367, 0x1043a770, 0x1941a469]);

async function webm(run: Run, known: Known, near: Span) {
  const { state, out } = known, read = reader(run.blob);
  while (known.at < run.blob.size) {
    const at = known.at, e = element(await read(at, at + 12), 0);
    if (!e) return;
    if (e.id === SEGMENT) { known.at += e.head; continue; }
    if (e.id === CLUSTER) {
      const scale = (state.scale ?? 1e6) / 1e9, c = await cluster(run.blob, read, at, e, scale, run.offset, near);
      if (!c) return;
      // Without the head nothing can be read, but the bytes are passed over all the same.
      const f: Piece = { init: state.init!, start: c.start + run.offset, end: c.end + run.offset, offset: run.offset, blob: run.blob.slice(at, c.to) };
      // Passed over now, but another clip may need it.
      if (c.far) f.look = async (near) => { const c = await cluster(run.blob, read, at, e, scale, run.offset, near); if (c && !c.far) { f.end = c.end + run.offset; f.look = null; } };
      // A cluster that does not say how long it is may still be going on.
      if (e.size < 0 && c.to >= run.blob.size) { known.last = state.init ? [f] : []; return; }
      if (state.init) out.push(f);
      known.at = c.to;
      continue;
    }
    const to = at + e.head + e.size;
    if (e.size < 0 || to > run.blob.size) return;
    const whole = run.blob.slice(at, to);
    if (e.id === EBML) known.ebml = whole;
    else if (e.id === INFO) {
      known.info = whole;
      const d = await view(whole, 0, e.head + e.size);
      state.scale = 1e6;
      for (let p = e.head, k; (k = element(d, p)) && k.size >= 0; p = k.at + k.size) if (k.id === 0x2ad7b1) state.scale = number(d, k);
    } else if (e.id === TRACKS && known.ebml) state.init = { blob: new Blob([known.ebml, new Uint8Array([0x18, 0x53, 0x80, 0x67, 1, 255, 255, 255, 255, 255, 255, 255]), known.info ?? "", whole]), type: "video/webm", tracks: {} };
    known.at = to;
  }
}

async function cluster(blob: Blob, read: ReturnType<typeof reader>, at: number, head: { head: number; size: number }, scale: number, offset: number, near: Span): Promise<(Span & { to: number; far?: boolean }) | null> {
  const from = at + head.head, known = head.size >= 0 ? from + head.size : -1;
  if (known > blob.size) return null;
  if (known >= 0) {
    // A cluster far from the clip is only passed over.
    const d = await read(from, from + 24), t = element(d, 0);
    if (t?.id === 0xe7) { const start = number(d, t) * scale; if (start + offset > near.end + 1 || start + offset < near.start - 40) return { start, end: start, to: known, far: true }; }
  }
  const d = await view(blob, from, known >= 0 ? known : blob.size);
  let base = 0, last = -1, before = -1, p = 0;
  for (let e: ReturnType<typeof element>; (e = element(d, p)); p = e.at + e.size) {
    if (known < 0 && TOP.has(e.id)) break;
    if (e.size < 0 || e.at + e.size > d.byteLength) { if (known < 0) return null; break; }
    let b: typeof e | null = e;
    if (e.id === 0xe7) base = number(d, e);
    if (e.id === 0xa0) b = element(d, e.at);
    if (b && (b.id === 0xa3 || b.id === 0xa1)) { const n = Math.clz32(d.getUint8(b.at)) - 23, t = base + d.getInt16(b.at + n); if (t > last) { before = last; last = t; } }
  }
  if (last < 0) return { start: base * scale, end: base * scale, to: from + p };
  return { start: base * scale, end: (last + (before >= 0 ? last - before : 20)) * scale, to: from + p };
}

// ---- the clip ----
// Runs only grow, and after hours of watching they are long, so each byte is looked at once.
const readBefore = new Map<Run["id"], Known>();

async function fragments(track: Pick<Caught, "runs">, near: Span) {
  const out: Piece[] = [];
  let state: Known["state"] = {};
  for (const run of track.runs) {
    // Bytes that went on after a change of offset still belong to the same stream.
    const known: Known = readBefore.get(run.id) ?? { at: 0, state: { ...state }, out: [], last: [] };
    if (run.id !== undefined) readBefore.set(run.id, known);
    known.last = [];
    for (const f of known.out) await f.look?.(near);
    await (/webm/i.test(run.type) ? webm : mp4)(run, known, near);
    out.push(...known.out, ...known.last);
    state = known.state;
  }
  return out.map((f, order) => ({ ...f, order })).filter((f) => f.end > f.start);
}

/**
 * For each track the files that cover the clip, `[{ blob, offset, from, to }]`, or `{ missing }`: the first
 * time that is not there in some track. Only then does each one that is loaded bring the next one closer.
 */
export function cover(tracks: Pick<Caught, "runs">[], clip: Clip): Promise<Found[][] | { missing: number }> {
  // One at a time: two would both go on from where the last one stopped.
  const found = turn.then(() => coverAll(tracks, clip));
  turn = found.catch(() => {});
  return found;
}
type Clip = Span & { seconds: number };
let turn: Promise<unknown> = Promise.resolve();

async function coverAll(tracks: Pick<Caught, "runs">[], clip: Clip) {
  const all = await Promise.all(tracks.map((t) => coverTrack(t, clip))), gaps = all.filter((c) => typeof c === "number");
  return gaps.length ? { missing: Math.min(...gaps) } : all.filter((c) => typeof c !== "number");
}

/** The files for one track, or the first time that is missing. */
async function coverTrack(track: Pick<Caught, "runs">, clip: Clip): Promise<Found[] | number> {
  type Fragment = Awaited<ReturnType<typeof fragments>>[number];
  const all = await fragments(track, clip), groups: { init: Init; offset: number; list: Fragment[]; from: number; to: number }[] = [];
  let t = clip.start, now: Fragment | null = null;
  while (t < clip.end - 0.02) {
    // A film may start a little late or end a little early.
    const slack = t === clip.start ? 0.3 : 0.12;
    const fits = all.filter((f) => f.start <= t + slack && f.end > t + 0.005);
    if (!fits.length) { if (t > clip.seconds - 1 && t > clip.start) break; return t; }
    const last: Fragment | null = now;
    const next: Fragment = fits.find((f) => last && f.init === last.init && f.offset === last.offset && Math.abs(f.start - last.end) < 0.05) ?? fits.reduce((a, b) => (b.order > a.order ? b : a));
    const same = groups.at(-1);
    if (same && same.init === next.init && same.offset === next.offset && last && next.start >= last.start) { same.list.push(next); same.to = Math.min(next.end, clip.end); }
    else {
      // Decoding starts at a key picture, which may be in an earlier piece.
      const list = [next];
      for (let f: Fragment | undefined = next; f && f.start > t - 10; ) {
        const start: number = f.start;
        f = all.findLast((f) => f.init === next.init && f.offset === next.offset && f.start < start && Math.abs(f.end - start) < 0.05);
        if (f) list.unshift(f);
      }
      groups.push({ init: next.init, offset: next.offset, list, from: t, to: Math.min(next.end, clip.end) });
    }
    now = next;
    t = next.end;
  }
  const end = groups.at(-1);
  if (end) end.to = clip.end;
  return groups.map((g) => ({ blob: new Blob([g.init.blob, ...g.list.map((f) => f.blob)], { type: g.init.type }), offset: g.offset, from: g.from, to: g.to }));
}
