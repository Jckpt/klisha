// The export, in a worker: opens the film with Mediabunny and copies the clip as it is, or encodes it with
// the browser's own (usually hardware) encoder. Times are the player's; `offset` turns a file's times into them.
import {
  ALL_FORMATS, AudioSampleSink, AudioSampleSource, BlobSource, BufferTarget, EncodedAudioPacketSource, type EncodedPacket, EncodedPacketSink, EncodedVideoPacketSource, HLS_FORMATS, Input,
  type InputAudioTrack, type InputVideoTrack, Mp4OutputFormat, Output, Quality, UrlSource, VideoSampleSink, VideoSampleSource, canEncodeAudio, canEncodeVideo, desc,
} from "mediabunny";
import { CODECS, type Codec, type Ready, THRIFT } from "../logic/plan.ts";
import { type Clip, type Export, type Jobs, type Reply, type Way, answer } from "./messages.ts";
import { cover } from "./pieces.ts";

type InputTrack = InputVideoTrack | InputAudioTrack;
/** A stretch of a track that is part of the clip. */
interface Part<T extends InputTrack> { track: T; offset: number; from: number; to: number }
interface Version extends Ready { track: InputVideoTrack }
/** The file or playlist read last, by its address. */
interface Film { key: string; video: InputVideoTrack; audio: InputAudioTrack | null; offset: number; ready: Version[] }
interface Window { from: number; to: number }

let film: Film | null = null;
let video: Part<InputVideoTrack>[] = [], audio: Part<InputAudioTrack>[] = [];
let result: Blob | null = null;
let ready: { key: string; blob: Blob } | null = null; // a clip encoded whole to tell its size, which is the export itself
let near = 0; // the longest clip, in seconds, whose data may be read just to tell its size

// Work is told to stop and ends by itself. After killing a worker that is encoding, the browser
// sometimes never starts the next one.
let round = 0;
const running = new Set<Promise<unknown>>();
/** What a long job calls now and then. */
function stopper() {
  const mine = round;
  return () => { if (mine !== round) throw new Error("stopped"); };
}
/** Waits for all, so that nothing goes on after one of them has failed. The others are told by `failed`. */
async function together(work: ((failed: () => void) => Promise<unknown>)[]) {
  let first: { error: unknown } | null = null;
  const failed = () => { if (first) throw first.error; };
  await Promise.all(work.map((w) => w(failed).catch((error: unknown) => { first ??= { error }; })));
  failed();
}
/** Something to call with every picture, that tells the page only now and then. */
function teller() {
  let last = 0;
  return (progress: number) => {
    if (performance.now() - last < 100) return;
    last = performance.now();
    postMessage({ progress } satisfies Reply);
  };
}

// ---- opening ----

const readable = async <T extends InputTrack>(track: T | null) => (track && (await track.canDecode()) ? track : null);
const web = (url: string) => new UrlSource(url, { requestInit: { credentials: "include" }, parallelism: 4, getRetryDelay: (n) => (n < 3 ? 0.5 * (n + 1) : null) });
async function codecOf(track: InputVideoTrack): Promise<Codec | null> {
  const codec = await track.getCodec();
  return CODECS.find((c) => c === codec) ?? null;
}

async function tracksOf(source: UrlSource | BlobSource) {
  const video = await readable(await new Input({ source, formats: ALL_FORMATS }).getPrimaryVideoTrack());
  if (!video) throw new Error("this browser cannot decode the video");
  return { video, audio: await readable(await video.getPrimaryPairableAudioTrack()) };
}

/** The film in an HLS playlist, if it is as long as the player's. */
async function listed(url: string, key: string, seconds: number): Promise<Film | null> {
  const input = new Input({ source: web(url), formats: HLS_FORMATS });
  const all = await input.getVideoTracks({
    sortBy: async (t) => [desc(await t.getDisplayHeight()), desc(await t.getBitrate())],
    filter: async (t) => !(await t.hasOnlyKeyPackets()) && (await t.canDecode()),
  });
  const [video] = all;
  if (!video || (await video.isLive())) return null;
  const first = await video.getFirstTimestamp();
  if (Math.abs((await video.computeDuration()) - first - seconds) > 1.5) return null;
  return { key, video, audio: await readable(await video.getPrimaryPairableAudioTrack()), offset: -first, ready: await smaller(video, all) };
}

/** The other versions in a playlist, by what it says: none is loaded before it is asked for. */
async function smaller(best: InputVideoTrack, all: InputVideoTrack[]): Promise<Version[]> {
  const high = await best.getDisplayHeight(), list: Version[] = [];
  for (const track of all) {
    const [width, height, mean, most, audio] = await Promise.all([track.getDisplayWidth(), track.getDisplayHeight(), track.getAverageBitrate(), track.getBitrate(), track.getPrimaryPairableAudioTrack()]);
    // The rate said is that of picture and sound, and the highest is about twice the usual.
    const rate = mean ?? (most ?? 0) / 2, sound = (await audio?.getAverageBitrate()) ?? 0;
    if (track === best || height >= high || !rate) continue;
    list.push({ track, width, height, fps: 0, kbps: Math.max(50, rate / 1000 - (sound && sound < rate ? sound / 1000 : 96)), codec: await codecOf(track) });
  }
  return list;
}

/** Finds the clip's tracks. When some of it is not among the caught pieces, gives the first time that is missing. */
async function find(way: Way, clip: Clip): Promise<number | null> {
  if ("caught" in way) {
    film = null;
    video = [];
    audio = [];
    const covered = await cover(way.caught, clip);
    if ("missing" in covered) return covered.missing;
    for (const [i, pieces] of covered.entries()) {
      const sound = /^audio/i.test(way.caught[i]!.type);
      for (const { blob, ...p } of pieces) {
        const input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS });
        const v = sound ? null : await readable(await input.getPrimaryVideoTrack()), a = await readable(await input.getPrimaryAudioTrack());
        if (v) video.push({ ...p, track: v });
        if (a) audio.push({ ...p, track: a });
      }
    }
    if (!video.length) throw new Error("no picture in the page's data");
    return null;
  }
  const key = "url" in way ? way.url : "lists" in way ? [clip.seconds, ...way.lists].join(" ") : "";
  if (!key || film?.key !== key) {
    film = null;
    if ("lists" in way) {
      let trouble: unknown = new Error("no playlist matches the video");
      for (const url of way.lists) if ((film = await listed(url, key, clip.seconds).catch((e: unknown) => { trouble = e; return null; }))) break;
      if (!film) throw trouble;
    } else if ("url" in way) film = { key, ...(await tracksOf(web(way.url))), offset: 0, ready: [] };
    else film = { key, ...(await tracksOf(new BlobSource(way.blob))), offset: way.offset ?? 0, ready: [] };
  }
  use(film, clip);
  return null;
}
function use(film: Pick<Film, "video" | "audio" | "offset">, { start: from, end: to }: { start: number; end: number }) {
  video = [{ track: film.video, offset: film.offset, from, to }];
  audio = film.audio ? [{ track: film.audio, offset: film.offset, from, to }] : [];
}

/** Has a smaller version take the place of the film's own tracks for a while. */
async function withReady<T>(plan: Export["plan"], clip: { start: number; end: number }, work: () => Promise<T>): Promise<T> {
  const track = plan.ready === null ? null : film?.ready[plan.ready]?.track;
  if (!track) return work(); // the page has loaded that version itself
  const own = [video, audio] as const, sound = own[1].length ? await readable(await track.getPrimaryPairableAudioTrack()) : null;
  use({ video: track, audio: sound, offset: -(await track.getFirstTimestamp()) }, clip);
  try { return await work(); } finally { [video, audio] = own; }
}

/** The bit rate of the clip in the film itself, from whole stretches between key frames. Reads sizes only. */
async function rateOf(parts: Part<InputTrack>[], tries: number): Promise<number> {
  let bytes = 0, long = 0;
  const only = { metadataOnly: true }, all = parts.reduce((t, p) => t + p.to - p.from, 0);
  await Promise.all(parts.map(async (p) => {
    const sink = new EncodedPacketSink(p.track), n = Math.max(1, Math.round((tries * (p.to - p.from)) / all));
    const keys = await Promise.all(Array.from({ length: n }, (_, i) => sink.getKeyPacket(p.from - p.offset + ((p.to - p.from) * (i + 0.5)) / n, only)));
    const starts = new Map(keys.flatMap((k) => (k ? [[k.timestamp, k] as const] : [])));
    await Promise.all([...starts.values()].map(async (first) => {
      let q: EncodedPacket | null = first;
      for (let k = 0; q && k < 400 && !(k && q.type === "key" && q.timestamp - first.timestamp > 0.5); k++) {
        bytes += q.byteLength;
        long += q.duration;
        q = await sink.getNextPacket(q, only);
      }
    }));
  }));
  return long > 0 ? (bytes * 8) / 1000 / long : 0;
}

/** What the plans have to know of the film. */
async function facts() {
  // When the player changed the quality in the clip, the best of it counts.
  const sizes = await Promise.all(video.map((p) => p.track.getDisplayHeight())), best = video.filter((_, i) => sizes[i] === Math.max(...sizes));
  const v = best[0]!.track, codec = await codecOf(v);
  const [ownKbps, audioKbps, stats] = await Promise.all([rateOf(best, 8).catch(() => 0), rateOf(audio, 4).catch(() => 0), v.computePacketStats(90).catch(() => null)]);
  const seen = stats?.averagePacketRate || 0, fps = [15, 24, 25, 30, 50, 60].find((f) => Math.abs(f - seen) < f * 0.02) ?? seen;
  return {
    width: await v.getDisplayWidth(), height: await v.getDisplayHeight(), fps, audio: audio.length > 0, audioKbps, ownKbps, codec,
    kbps: ownKbps * (codec ? THRIFT[codec] : 1),
    ready: (film?.ready ?? []).map(({ track: _, ...r }) => r),
  };
}

// ---- encoding ----

const KEYS = 4; // seconds between key frames
const lengthOf = (windows: Window[]) => windows.reduce((t, w) => t + w.to - w.from, 0);

/** The clip's parts in each window, and `move`, which turns their files' times into the result's. */
function* cuts<T extends InputTrack>(parts: Part<T>[], windows: Window[]) {
  let start = 0;
  for (const w of windows) {
    const stop = start + w.to - w.from;
    for (const p of parts) {
      const from = Math.max(p.from, w.from) - p.offset, to = Math.min(p.to, w.to) - p.offset;
      if (to > from) yield { track: p.track, from, to, move: p.offset - w.from + start, start, stop };
    }
    start = stop;
  }
}

/** Encodes the windows of the clip one after another. Returns the file and how the bytes are spent. */
async function write({ plan, fps }: Export, windows: Window[], told?: (progress: number) => void) {
  if (!video.length) throw new Error("the video is not open");
  const stopped = stopper(), total = lengthOf(windows), seen = { keys: [] as number[], rest: [] as number[], sound: 0 };
  const target = new BufferTarget(), out = new Output({ format: new Mp4OutputFormat({ fastStart: "in-memory" }), target });
  const picture = new VideoSampleSource({
    codec: plan.codec,
    quality: new Quality({ bitrate: Math.round(plan.videoKbps * 1000), bitrateMode: "variable" }),
    keyFrameInterval: KEYS,
    sizeChangeBehavior: "fill",
    onEncodedPacket: (p) => (p.type === "key" ? seen.keys : seen.rest).push(p.byteLength),
    transform: { width: plan.width, height: plan.height, fit: "fill", ...(plan.fps < fps - 0.5 && { frameRate: plan.fps }) },
  });
  out.addVideoTrack(picture);
  let sound: AudioSampleSource | null = null;
  if (audio.length && plan.audioKbps > 0) {
    const transform = { numberOfChannels: plan.audioKbps < 64 ? 1 : 2, sampleRate: 48000 }, quality = new Quality({ bitrate: plan.audioKbps * 1000 });
    const codec = (await canEncodeAudio("aac", { ...transform, quality })) ? "aac" : "opus";
    out.addAudioTrack((sound = new AudioSampleSource({ codec, quality, transform, onEncodedPacket: (p) => { seen.sound += p.byteLength; } })));
  }

  const pictures = async (failed: () => void) => {
    let last = -1, window = 0;
    for (const { track, from, to, move, start, stop } of cuts(video, windows))
      for await (const s of new VideoSampleSink(track).samples(from, to)) {
        try {
          stopped();
          failed();
          const at = Math.max(s.timestamp + move, start), until = Math.min(s.timestamp + move + s.duration, stop);
          if (at <= last || until <= at) continue;
          s.setTimestamp(at);
          s.setDuration(until - at);
          await picture.add(s, start > window ? { keyFrame: true } : undefined);
          window = start;
          last = at;
          told?.(at / total);
        } finally { s.close(); }
      }
    picture.close();
  };
  // Cut to the sample.
  const sounds = async (failed: () => void) => {
    let last = 0;
    for (const { track, from, to, move, start, stop } of cuts(audio, windows))
      for await (const s of new AudioSampleSink(track).samples(from, to)) {
        try {
          stopped();
          failed();
          last = Math.max(last, start);
          const at = s.timestamp + move, rate = s.sampleRate;
          const a = Math.max(0, Math.round((last - at) * rate)), b = Math.min(s.numberOfFrames, Math.round((stop - at) * rate));
          if (b <= a) continue;
          const cut = s.trim(a, b);
          cut.setTimestamp(Math.max(at + a / rate, 0));
          await sound!.add(cut);
          cut.close();
          last = at + b / rate;
        } finally { s.close(); }
      }
    sound!.close();
  };
  try {
    await out.start();
    await together(sound ? [pictures, sounds] : [pictures]);
    await out.finalize();
    stopped();
  } catch (e) { await out.cancel().catch(() => {}); throw e; }
  return { ...seen, blob: new Blob([target.buffer!], { type: "video/mp4" }) };
}

// ---- copying ----
// A clip that is copied starts with the key picture before it. The file tells players to begin at the clip's
// own start; the sound goes back as far, so that a player which does not listen is still in step.

/** What a file can say only once about a track. Pieces that differ in it cannot be joined without encoding. */
async function configOf(parts: Part<InputTrack>[]) {
  const configs = await Promise.all(parts.map((p) => p.track.getDecoderConfig()));
  const keys = configs.map((c) => {
    if (!c) throw new Error("the video's format is not known");
    const { description: d, ...rest } = c as VideoDecoderConfig;
    const bytes = !d ? [] : ArrayBuffer.isView(d) ? new Uint8Array(d.buffer, d.byteOffset, d.byteLength) : new Uint8Array(d);
    const { codec, codedWidth, codedHeight, sampleRate, numberOfChannels } = rest as Partial<VideoDecoderConfig & AudioDecoderConfig>;
    return [codec, codedWidth, codedHeight, sampleRate, numberOfChannels, bytes.join()].join("|");
  });
  if (keys.some((k) => k !== keys[0])) throw new Error("the video changes its format in the clip");
  return configs[0]!;
}

/** A track's packets in the order of the file, from the last key picture before `first`, as `[packet, time]`. */
async function* packets(parts: Part<InputTrack>[], first: number, only = {}): AsyncGenerator<[EncodedPacket, number]> {
  let last = -Infinity, shown = -Infinity;
  for (const [i, p] of parts.entries()) {
    const sink = new EncodedPacketSink(p.track), from = (i ? p.from : first) - p.offset, picture = p.track.isVideoTrack();
    let q = (await (picture ? sink.getKeyPacket(from + 0.005, only) : sink.getPacket(from, only))) ?? (await sink.getFirstPacket(only));
    if (!q) throw new Error("part of the clip is empty");
    const start = q.timestamp + p.offset;
    if (picture && (q.type !== "key" || (i && start < p.from - 0.05))) throw new Error("a part does not start with a key picture");
    // Pictures are not stored in the order they are shown: one from after the end may be needed by one before it.
    // Then those between the two come along, or the clip would end with a jump.
    let held: [EncodedPacket, number][] = [];
    for (; q; q = await sink.getNextPacket(q, only)) {
      const t: number = q.timestamp + p.offset;
      if (t > p.to + 1) break;
      if (t < start - 0.0005 || (i && !picture && t < last - 0.005)) continue;
      if (t >= p.to - 0.001 && t > shown) { held.push([q, t]); continue; }
      if (held.length && i < parts.length - 1) throw new Error("the parts overlap");
      for (const h of held) { shown = Math.max(shown, h[1]); yield h; }
      held = [];
      last = Math.max(last, t + q.duration);
      yield [q, t];
    }
  }
}

async function keyBefore(start: number) {
  const { track, offset } = video[0]!, key = await new EncodedPacketSink(track).getKeyPacket(start + 0.005 - offset, { metadataOnly: true });
  return key ? key.timestamp + offset : start;
}

async function copy(start: number, end: number): Promise<Blob> {
  const stopped = stopper(), told = teller(), first = await keyBefore(start);
  const target = new BufferTarget(), out = new Output({ format: new Mp4OutputFormat({ fastStart: "in-memory" }), target });
  const feed = async (parts: Part<InputTrack>[], add: (q: EncodedPacket) => Promise<void>, failed: () => void) => {
    for await (const [q, t] of packets(parts, first)) {
      stopped();
      failed();
      await add(q.clone({ timestamp: t - start }));
      if (parts === video) told(Math.min(1, (t - first) / (end - first)));
    }
  };
  const v = video[0]!.track, videoMeta = { decoderConfig: (await configOf(video)) as VideoDecoderConfig }, pictures = new EncodedVideoPacketSource((await v.getCodec())!);
  out.addVideoTrack(pictures, { rotation: await v.getRotation(), flip: await v.getFlip() });
  const work = [async (failed: () => void) => { await feed(video, (q) => pictures.add(q, videoMeta), failed); pictures.close(); }];
  if (audio.length) {
    const audioMeta = { decoderConfig: (await configOf(audio)) as AudioDecoderConfig }, sounds = new EncodedAudioPacketSource((await audio[0]!.track.getCodec())!);
    out.addAudioTrack(sounds);
    work.push(async (failed) => { await feed(audio, (q) => sounds.add(q, audioMeta), failed); sounds.close(); });
  }
  try {
    await out.start();
    await together(work);
    await out.finalize();
    stopped();
  } catch (e) { await out.cancel().catch(() => {}); throw e; }
  return new Blob([target.buffer!], { type: "video/mp4" });
}

/** How big the copy will be. A long clip on a server is not read whole for that: its bit rate has to do. */
async function weigh(start: number, end: number): Promise<number> {
  const stopped = stopper(), first = await keyBefore(start);
  let size = 1500;
  for (const parts of [video, audio]) {
    if (!parts.length) continue;
    await configOf(parts);
    if (end - first > near) { size += ((await rateOf(parts, 16)) * 125 + 700) * (end - first); continue; }
    for await (const [q] of packets(parts, first, { metadataOnly: true })) { stopped(); size += q.byteLength + 13; }
  }
  return size;
}

/** Not every film can be copied, for one because its player changed the quality in the middle. */
async function orEncode<T>(work: () => Promise<T>, encode: () => Promise<T>): Promise<T> {
  const stopped = stopper();
  try { return await work(); } catch (e) {
    stopped();
    console.debug("Clip Trimmer: encoding, because", e);
    return encode();
  }
}

// ---- jobs ----

const encoded = (m: Export): Export => ({ ...m, plan: { ...m.plan, copy: false } });

const jobs: Jobs = {
  async open({ way, ...clip }) {
    ready = null;
    near = "lists" in way ? 0 : "url" in way ? 60 : Infinity;
    const missing = await find(way, clip);
    return missing === null ? { source: await facts() } : { missing };
  },

  async scan({ caught, ...clip }) { await cover(caught, clip); },

  async encode(m) {
    const { plan, start, end } = m, stopped = stopper(), key = JSON.stringify(m), told = teller();
    result = null;
    if (plan.copy) return orEncode(async () => { result = await withReady(plan, m, () => copy(start, end)); return { size: result.size }; }, () => jobs.encode(encoded(m)));
    if (ready?.key === key) result = ready.blob;
    else {
      const once = () => write(m, [{ from: start, to: end }], told);
      // The hardware encoder is shared with other programs and sometimes gives up when it is busy.
      const made = await once().catch(async (e: Error) => {
        if (!/encod/i.test(`${e.name} ${e.message}`)) throw e;
        await new Promise((r) => setTimeout(r, 700));
        stopped();
        return once();
      });
      result = made.blob;
    }
    return { size: result.size };
  },

  // Encodes a few seconds from all over the clip just as the export would. The encoder spends less than it is
  // allowed on an easy picture, so the bit rate alone does not tell.
  async measure(m) {
    const { plan, start, end } = m, key = JSON.stringify(m), long = end - start;
    if (ready?.key === key) return { pace: ready.blob.size / long };
    ready = null;
    if (plan.copy) return orEncode(async () => ({ pace: (await weigh(start, end)) / long }), () => jobs.measure(encoded(m)));
    // Big pictures take longer, so fewer of them are tried.
    const { track } = video[0]!, size = ((await track.getDisplayWidth()) * (await track.getDisplayHeight())) / 2_073_600;
    const each = 1.5, n = Math.round(Math.min(8, Math.max(4, 8 / size)));
    if (long <= n * each * 1.5) {
      const { blob } = await write(m, [{ from: start, to: end }]);
      ready = { key, blob };
      return { pace: blob.size / long };
    }
    // Placed unevenly, not to fall in step with the film.
    const from = (i: number) => start + ((long - each) * (i + ((i * 0.618 + 0.5) % 1))) / n;
    const { keys, rest, sound } = await write(m, Array.from({ length: n }, (_, i) => ({ from: from(i), to: from(i) + each })));
    const mean = (a: number[]) => a.reduce((x, y) => x + y, 0) / Math.max(a.length, 1);
    const rate = (keys.length + rest.length) / (n * each), pictures = mean(keys) / KEYS + (rate - 1 / KEYS) * mean(rest);
    // Pieces come out about a twentieth smaller than the same seconds of a clip encoded in one go.
    // Besides, the file's index takes 14 bytes for every picture and piece of sound.
    return { pace: Math.min(pictures * 1.05 + sound / (n * each) + (rate + 47) * 14, (plan.videoKbps + plan.audioKbps) * 125) };
  },

  async codecs({ width, height }) {
    const all: Codec[] = ["avc", "hevc", "vp9", "av1"], can = await Promise.all(all.map((c) => canEncodeVideo(c as "avc", { width, height, quality: new Quality({ bitrate: 4e6 }) }).catch(() => false)));
    return all.filter((_, i) => !i || can[i]);
  },

  async result() {
    const file = result;
    result = null;
    return file;
  },

  async cancel() {
    round++;
    await Promise.allSettled([...running]);
    result = null;
  },
};

onmessage = ({ data: { id, kind, ...m } }: MessageEvent<{ id: number; kind: keyof Jobs }>) => {
  const job = (jobs[kind] as (m: object) => Promise<unknown>)(m);
  // Nothing depends on when the pieces have been looked through.
  if (kind !== "cancel" && kind !== "scan") {
    running.add(job);
    void job.catch(() => {}).then(() => running.delete(job));
  }
  void answer(id, job, (r) => postMessage(r));
};
