// The trimming panel: its state, what each event does to it, and what it shows.
import { type Codec, type Plan, type Source, NO_SOURCE, encodedAs, findReady, least, lineChoices, linesOf, makePlan, megabytes, nearLines, qualityPlan, readyWithin, retry, takeReady } from "./plan.ts";
import { clamp, clock, decimal, fileName, number, titleName } from "./text.ts";

/**
 * The bit rates to choose from, as parts of the film's own.
 * On the Mac's encoder they score about VMAF 97, 96, 93 and 86 on ordinary films.
 */
const SHARES = [
  { of: 1, name: "" },
  { of: 0.75, name: "High" },
  { of: 0.5, name: "Medium" },
  { of: 0.3, name: "Low" },
];
/** The shortest cut, in seconds. */
const SHORTEST = 0.1;
/** The least the timeline shows, in seconds: single pictures are then easy to tell apart. */
const CLOSEST = 1;
/** The result is held in memory, so there is a limit to it. */
const MOST_MB = 1000;

export type Mode = "original" | "size" | "custom";

export interface State {
  name: string;
  source: Source;
  duration: number;
  start: number;
  end: number;
  head: number;
  playing: boolean;
  /** The part of the film the timeline shows. */
  from: number;
  to: number;
  /** What the pointer is dragging. */
  grip: "" | "start" | "end" | "head";
  /** Whether the film goes on playing once the playhead is let go. */
  resume: boolean;
  /** Where the playhead was when a handle was grabbed, for the handle to snap to. */
  anchor: number | null;
  /** Whether the drag sits on something it snapped to. */
  snapped: boolean;
  /** Whether the export screen is open, and where the playhead was before it opened. */
  exporting: boolean;
  kept: number;
  mode: Mode;
  /** The codec picked by hand for "custom". */
  codec: Codec | null;
  size: string;
  /** The custom export: picture lines and frame rate (0 is the film's own), and the part of the film's own bit rate. */
  lines: number;
  fps: number;
  share: number;
  /** Whether this export asks where to save. */
  ask: boolean;
  /** What an export is doing, if there is one. */
  stage: "" | "take" | "record" | "encode";
  done: number;
  plan: Plan | null;
  tries: number;
  /** The plan whose size has been asked for, and the bytes a second it takes, or 0 until that is known. */
  asked: Plan | null;
  pace: number;
  /** The size cannot be measured before the export. */
  unknown: boolean;
  recorded: boolean;
  /** Whether to offer recording the player, the slow way that is left when the film cannot be read. */
  offer: boolean;
  error: string;
  note: string;
}

const FRESH: State = {
  name: "", source: NO_SOURCE, duration: 0, start: 0, end: 0, head: 0, playing: false, from: 0, to: 0,
  grip: "", resume: false, anchor: null, snapped: false, exporting: false, kept: 0,
  mode: "original", codec: null, size: "10", lines: 0, fps: 0, share: 1,
  ask: false, stage: "", done: 0, plan: null, tries: 0, asked: null, pace: 0, unknown: false,
  recorded: false, offer: false, error: "", note: "",
};
/** The state for a new film. Choices made for the one before may be kept. */
export const newState = (kept: Partial<State> = {}): State => ({ ...FRESH, ...kept });

/** What happened. Places on the timeline (`at`, `near`) go from 0 to 1. */
export type Event =
  | { kind: "open"; seconds: number; head: number; playing: boolean; title: string; source: Source }
  | { kind: "source"; source: Source }
  | { kind: "tick"; at: number; playing: boolean }
  /** `marks` is a press on the marks below the timeline, which always moves the playhead. */
  | { kind: "grab"; at: number; near: number; marks?: boolean }
  | { kind: "pull"; at: number; near: number }
  /** `at` is how many times more to show, and `near` the pointer, if there is one. */
  | { kind: "zoom"; at: number; near?: number }
  | { kind: "nudge" | "frame" | "pan" | "look" | "slide" | "lines" | "fps" | "share" | "progress"; at: number }
  | { kind: "size"; text: string }
  | { kind: "mode"; mode: Mode }
  | { kind: "codec"; codec: Codec }
  | { kind: "export"; ask: boolean }
  /** The film can be read. It may turn out bigger than what the player shows. */
  | { kind: "taken"; source?: Source }
  /** Bytes a second, or 0 when there was nothing to measure. */
  | { kind: "measured"; pace: number }
  | { kind: "encoded"; bytes: number }
  | { kind: "failed"; error: string }
  /** "refresh" only shows the state again. */
  | { kind: "refresh" | "drop" | "toggle" | "startHere" | "endHere" | "replay" | "prepare" | "back" | "record" | "cancel" };

/** What the page has to do next. */
export type Act =
  | { kind: "seek"; at: number }
  | { kind: "play" | "pause" | "measure" | "take" | "record" | "encode" | "cancel" }
  | { kind: "save"; name: string; ask: boolean };

const secondsOf = (s: State) => s.end - s.start;
/** Above these the lists do not offer the film's own. */
const listed = (src: Source) => linesOf(src) <= 2160 && src.fps <= 61;
const samePlan = (a: Plan | null, b: Plan | null) => JSON.stringify(a) === JSON.stringify(b);

/** The codec "custom" makes: the one picked, or else the one that needs no encoding, or else H.264. */
function usedCodec(s: State): Codec {
  if (s.codec) return s.codec;
  if (s.share === 1 && !s.recorded) {
    if (!s.lines && !s.fps && s.source.codec && listed(s.source)) return s.source.codec;
    const i = findReady(s.source, s.lines, s.fps);
    if (i !== null) return s.source.ready[i]!.codec ?? "avc";
  }
  return "avc";
}

export function planned(s: State): Plan | null {
  const { source, recorded } = s, seconds = secondsOf(s);
  if (s.mode === "original") {
    const p = qualityPlan(source, 0, 0, 1, seconds);
    // A recording is already a copy of the screen, and in a format few programs read.
    return p && { ...p, copy: !recorded };
  }
  if (s.mode === "custom") {
    const p = qualityPlan(source, s.lines, s.fps, s.share, seconds), codec = usedCodec(s);
    if (!p) return null;
    const ready = s.share === 1 && !recorded ? findReady(source, s.lines, s.fps, codec) : null;
    if (ready !== null) return takeReady(source, ready, seconds);
    // With everything as in the film, encoding would only cost quality.
    const untouched = !s.lines && !s.fps && s.share === 1 && codec === source.codec && listed(source);
    return { ...encodedAs(p, codec), copy: untouched && !recorded };
  }
  const mb = wanted(s), p = mb === null ? null : makePlan(source, mb, seconds);
  if (!p || mb === null) return null;
  // `mb` is never above the film's own size, but a copy may be, by what comes before its first key picture.
  if (p.copy) return { ...p, limit: Math.max(number(s.size) ?? mb, mb) * 1e6 };
  const ready = recorded ? null : readyWithin(source, mb, seconds);
  return ready === null ? p : { ...takeReady(source, ready, seconds), limit: p.limit };
}

// ---- the cut and the timeline ----

const setStart = (s: State, t: number) => { s.start = clamp(t, 0, Math.max(s.end - SHORTEST, 0)); };
const setEnd = (s: State, t: number) => { s.end = clamp(t, Math.min(s.start + SHORTEST, s.duration), s.duration); };

/** Shows `span` seconds from `from`, or as near to that as the film allows. */
function look(s: State, from: number, span: number) {
  const wide = clamp(span, Math.min(CLOSEST, s.duration), s.duration);
  s.from = clamp(from, 0, Math.max(s.duration - wide, 0));
  s.to = s.from + wide;
}

/** Turns the page when the playhead has just left the timeline. */
function follow(s: State, before: number) {
  const span = s.to - s.from;
  if (before < s.from || before > s.to || (s.head >= s.from && s.head <= s.to)) return;
  look(s, s.head - span * (s.head > s.to ? 0.1 : 0.9), span);
}

/** Cuts half a minute at `near`, or all of a short film, with plenty of film around it. */
function freshCut(s: State, near: number) {
  s.start = s.duration > 60 ? clamp(near, 0, s.duration - 30) : 0;
  s.end = s.duration > 60 ? s.start + 30 : s.duration;
  const span = secondsOf(s) * 8;
  look(s, (s.start + s.end - span) / 2, span);
}

const fpsOf = (s: State) => s.source.fps || 30;

/** Whether the timeline is close enough for every picture to have its own mark. */
export const byPicture = (s: State) => (s.to - s.from) * fpsOf(s) <= 130;

/** Seconds between two labelled marks, at most nine of which fit. */
const markGap = (span: number) => [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800, 3600].find((gap) => span / gap <= 9) ?? 7200;

/** Seconds between two marks, small ones included. */
const markOf = (s: State) => (byPicture(s) ? 1 / fpsOf(s) : markGap(s.to - s.from) / 5);

/**
 * The place a drag to `t` means: within `near` seconds of the cut's ends, the playhead or the film's ends it is that
 * place, and after those a mark under the timeline. When the marks are single pictures, there is nothing between them
 * to choose.
 */
function snap(s: State, t: number, near: number): number {
  const places = [0, s.duration, ...(s.grip === "head" ? [s.start, s.end] : s.anchor === null ? [] : [s.anchor])];
  const best = places.reduce((a, b) => (Math.abs(b - t) <= Math.abs(a - t) ? b : a));
  s.snapped = Math.abs(best - t) <= near;
  if (s.snapped) return best;
  const mark = markOf(s), there = Math.round(t / mark) * mark;
  if (there > s.duration) return t;
  if (byPicture(s)) return there;
  // Marks are many, so they pull less.
  s.snapped = Math.abs(there - t) <= near * 0.6;
  return s.snapped ? there : t;
}

/** The marks a drag snaps to. Labels stand on every fifth, or on a round part of a second's pictures. */
function ticks(s: State): { x: number; label: string }[] {
  const span = s.to - s.from, mark = markOf(s);
  if (!(span > 0)) return [];
  let every = 5;
  if (byPicture(s)) {
    const rate = Math.round(fpsOf(s));
    every = [1, 2, 3, 5, 6, 10, 12, 15, 20, 30].find((n) => rate % n === 0 && span / (n * mark) <= 9) ?? rate;
  }
  const places = every * mark >= 0.999 ? 0 : byPicture(s) ? 2 : 1, out = [];
  for (let i = Math.floor(s.from / mark + 0.999); i * mark <= s.to && out.length < 400; i++)
    out.push({ x: (i * mark - s.from) / span, label: i % every ? "" : clock(i * mark, places) });
  return out;
}

// ---- events ----

export function step(s: State, e: Event): Act[] {
  const acts: Act[] = [];
  change(s, e, acts);
  // The bit rate is only what the encoder may use, so every new plan is measured on the film.
  if (s.exporting && !s.stage) {
    const p = planned(s);
    if (p && !samePlan(p, s.asked)) {
      Object.assign(s, { asked: p, pace: 0, unknown: false });
      acts.push({ kind: "measure" });
    }
  }
  return acts;
}

function go(s: State, acts: Act[], t: number) {
  s.head = clamp(t, 0, s.duration);
  acts.push({ kind: "seek", at: s.head });
}
function play(s: State, acts: Act[]) {
  if (!s.playing) acts.push({ kind: "play" });
  s.playing = true;
}
function pause(s: State, acts: Act[]) {
  if (s.playing) acts.push({ kind: "pause" });
  s.playing = false;
}
/** Ends an export. */
const stop = (s: State, error = "") => Object.assign(s, { stage: "", done: 0, error });
function encode(s: State, acts: Act[], plan: Plan) {
  Object.assign(s, { stage: "encode", done: 0, plan });
  acts.push({ kind: "encode" });
}

function change(s: State, e: Event, acts: Act[]) {
  switch (e.kind) {
    case "open":
      Object.assign(s, { name: titleName(e.title), source: e.source, duration: e.seconds, head: e.head, playing: e.playing });
      return freshCut(s, e.head);
    case "source":
      s.source = e.source;
      // The list may now name the same choice by its real lines.
      if (s.lines) s.lines = lineChoices(s.source).find((n) => nearLines(n, s.lines) || nearLines(s.lines, n)) ?? s.lines;
      return;
    case "tick": {
      s.playing = e.playing;
      if (s.stage === "record" || s.grip) return;
      const before = s.head;
      s.head = e.at;
      // Playing into the end of the cut stops there. Playing from there goes on.
      if (s.playing && before < s.end - 0.03 && s.head >= s.end - 0.03 && s.head < s.end + 1 && !s.stage) {
        pause(s, acts);
        go(s, acts, s.end);
      }
      return follow(s, before);
    }
    case "progress":
      if (s.stage) s.done = clamp(e.at, s.done, 1);
      return;
    case "cancel":
      if (s.stage) { acts.push({ kind: "cancel" }); stop(s); }
      return;
    case "failed":
      if (s.stage) { s.offer = s.stage === "take"; stop(s, e.error || "The video could not be encoded"); }
      return;
    case "taken": {
      if (s.stage !== "take" && s.stage !== "record") return;
      if (e.source) s.source = e.source;
      const p = planned(s);
      if (p) encode(s, acts, p); else stop(s, problem(s));
      return;
    }
    case "measured":
      s.pace = e.pace;
      s.unknown = !(e.pace > 0);
      return;
    case "encoded":
      if (s.stage === "encode" && s.plan) encoded(s, acts, s.plan, e.bytes);
      return;
    case "refresh":
      return;
    default:
      // The cut and the choices stay put while an export runs.
      if (!s.stage) { s.note = ""; edit(s, e, acts); }
  }
}

function encoded(s: State, acts: Act[], plan: Plan, bytes: number) {
  const over = plan.limit > 0 && bytes > plan.limit;
  // A copy begins at the key picture before the clip, which can be too much.
  if (plan.copy && over) return encode(s, acts, { ...((plan.ready !== null && makePlan(s.source, plan.limit / 1e6, secondsOf(s))) || plan), copy: false });
  const videoKbps = retry(plan, bytes, s.tries);
  if (videoKbps !== null) {
    s.tries++;
    return encode(s, acts, { ...plan, videoKbps });
  }
  if (bytes <= 0) return stop(s, "Encoding produced no file");
  stop(s);
  const size = decimal(bytes / 1e6, 2);
  // The real size is the best guess for the same choice.
  Object.assign(s, { asked: planned(s) ?? s.asked, pace: bytes / plan.seconds, unknown: false });
  s.note = over ? `Could not get smaller than ${size} MB` : `Done: ${size} MB`;
  acts.push({ kind: "save", name: fileName(s.name, s.start, s.end), ask: s.ask });
}

type Edit = Exclude<Event, { kind: "open" | "source" | "tick" | "progress" | "cancel" | "failed" | "taken" | "measured" | "encoded" | "refresh" }>;

function edit(s: State, e: Edit, acts: Act[]) {
  const span = s.to - s.from, before = s.head;
  switch (e.kind) {
    case "toggle":
      if (s.playing) return pause(s, acts);
      // Always from where the playhead stands, inside the cut or not. Only the film's end starts over.
      if (s.head >= s.duration - 0.05) go(s, acts, 0);
      return play(s, acts);
    case "grab": {
      const at = s.from + e.at * span, near = e.near * span;
      const [fromStart, fromEnd] = [Math.abs(at - s.start), Math.abs(at - s.end)];
      s.grip = e.marks ? "head" : fromStart <= near && (fromStart < fromEnd || at < s.start) ? "start" : fromEnd <= near ? "end" : "head";
      // A handle that starts out on the playhead has no use for it.
      s.anchor = s.grip !== "head" && Math.abs(at - s.head) > near ? s.head : null;
      s.resume ||= s.playing && s.grip === "head";
      pause(s, acts);
      if (s.grip === "head") go(s, acts, snap(s, at, near));
      return;
    }
    case "pull": {
      // Held against an edge, the timeline moves along.
      const inside = e.at > 0 && e.at < 1;
      if (!inside) look(s, s.from + span * (e.at >= 1 ? 0.03 : -0.03), span);
      const at = s.from + e.at * span, to = inside ? snap(s, at, e.near * span) : at;
      if (!inside) s.snapped = false;
      if (s.grip === "start") { setStart(s, to); go(s, acts, s.start); }
      else if (s.grip === "end") { setEnd(s, to); go(s, acts, s.end); }
      else if (s.grip === "head") go(s, acts, to);
      return;
    }
    case "drop":
      if (s.resume && s.head < s.duration - 0.05) play(s, acts);
      Object.assign(s, { grip: "", snapped: false, resume: false });
      return;
    // Past the other end, the cut moves there with its length.
    case "startHere": {
      const at = clamp(s.head, 0, Math.max(s.duration - SHORTEST, 0));
      if (at > s.end - SHORTEST) setEnd(s, at + secondsOf(s));
      return setStart(s, at);
    }
    case "endHere": {
      const at = clamp(s.head, Math.min(SHORTEST, s.duration), s.duration);
      if (at < s.start + SHORTEST) setStart(s, at - secondsOf(s));
      return setEnd(s, at);
    }
    case "nudge":
      go(s, acts, s.head + e.at);
      return follow(s, before);
    case "frame":
      pause(s, acts);
      go(s, acts, s.head + e.at / fpsOf(s));
      return follow(s, before);
    case "replay":
      // Plays the cut from its start and leaves it as it is.
      go(s, acts, s.start);
      return play(s, acts);
    case "zoom": {
      // What is under the pointer stays there; the buttons keep the playhead still, or the middle when it is out of sight.
      const here = (s.head - s.from) / span, x = e.near ?? (here >= 0 && here <= 1 ? here : 0.5);
      const wide = clamp(span * e.at, Math.min(CLOSEST, s.duration), s.duration);
      return look(s, s.from + x * (span - wide), wide);
    }
    case "pan":
      return look(s, s.from + e.at * span, span);
    case "look":
      return look(s, e.at * s.duration - span / 2, span);
    case "size":
      s.size = e.text;
      return;
    case "slide":
      s.size = sizeText(sizeAt(sizeStops(s), e.at));
      return;
    case "mode":
      s.mode = e.mode;
      return;
    case "lines": {
      const all = lineChoices(s.source);
      s.lines = e.at >= all.length - 1 ? 0 : all[e.at]!;
      return;
    }
    case "fps":
      s.fps = e.at;
      return;
    case "codec":
      s.codec = e.codec;
      return;
    case "share":
      s.share = e.at;
      return;
    case "prepare":
      pause(s, acts);
      Object.assign(s, { exporting: true, error: "", kept: s.head, asked: null, recorded: false });
      // What is known of the film belongs to the clip that was measured, which may have been another one.
      s.source = { ...s.source, kbps: 0, ownKbps: 0, codec: null, ready: [] };
      return go(s, acts, s.start);
    case "back":
      Object.assign(s, { offer: false, exporting: false, error: "" });
      return go(s, acts, s.kept);
    // Plays the cut and records it. Only when the person asks for it: it takes as long as the cut.
    case "record":
    case "export": {
      const plan = planned(s), record = e.kind === "record", stage = record ? "record" : "take";
      if (!plan || (!record && problem(s))) return;
      pause(s, acts);
      if (e.kind === "export") s.ask = e.ask;
      Object.assign(s, { plan, tries: 1, error: "", offer: false, recorded: record, stage, done: 0 });
      acts.push({ kind: stage });
    }
  }
}

// ---- the file's size ----

/** Rounded up to a number that reads well. */
function roundUp(mb: number): number {
  const unit = mb < 1 ? 100 : 10;
  return Math.max(Math.floor(mb * unit + 0.999) / unit, 0.01);
}

/** The film's own size in the clip, or 0 when it is not known. A bigger file would add nothing. */
function mostSize(s: State): number {
  const whole = s.source.kbps > 0 ? qualityPlan(s.source, 0, 0, 1, secondsOf(s)) : null;
  return whole ? roundUp(megabytes(whole)) : 0;
}
const leastSize = (s: State) => roundUp(least(s.source, secondsOf(s)));

/**
 * The size slider's marks, in MB, evenly spaced, from the smallest file possible to the film's own size.
 * Only one when there is nothing to choose.
 */
export function sizeStops(s: State): number[] {
  const low = leastSize(s), top = mostSize(s);
  // Not read yet, or it never will be.
  if (!top) return low > 1 ? [low, ...[5, 10, 25, 50, 100, 250, 500].filter((n) => n > low * 1.4)] : [1, 5, 10, 25, 50, 100, 250, 500];
  if (low >= top) return [top];
  const between = [0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 25, 50, 100, 250, 500].filter((n) => n >= low * 1.4 && n <= top * 0.8);
  return [low, ...between.slice(-5), top];
}

/** The size asked for, within what is possible. Null when the field holds no number. */
function wanted(s: State): number | null {
  const mb = number(s.size), top = mostSize(s) || Infinity;
  return mb === null ? null : clamp(mb, Math.min(leastSize(s), top), top);
}

/** The slider's size at `x` from 0 to 1, rounded to a number a person would pick. */
function sizeAt(stops: number[], x: number): number {
  const last = stops.length - 1, top = stops[last]!;
  if (!last || x >= 0.9999) return top;
  const place = Math.max(x, 0) * last, n = Math.floor(place), mb = stops[n]! + (place - n) * (stops[n + 1]! - stops[n]!);
  const unit = mb < 1 ? 0.01 : mb < 10 ? 0.5 : mb < 50 ? 1 : mb < 100 ? 5 : 10;
  return Math.min(Math.round(mb / unit) * unit, top);
}
function sizePlace(stops: number[], mb: number): number {
  const last = stops.length - 1, i = stops.findIndex((_, i) => i < last && mb <= stops[i + 1]!);
  return i < 0 ? 1 : Math.max((i + (mb - stops[i]!) / (stops[i + 1]! - stops[i]!)) / last, 0);
}
const sizeText = (mb: number) => decimal(mb, mb < 1 ? 2 : mb < 100 ? 1 : 0);

/** As typed, unless that is out of reach. What was typed is kept, for a longer clip has room for it. */
function shownSize(s: State): string {
  const mb = wanted(s);
  return mb === null || mb === number(s.size) ? s.size : sizeText(mb);
}

/** The size to show: what was measured, never over the limit, which an export keeps to. */
function guess(s: State, p: Plan): string {
  const known = s.pace > 0 && samePlan(p, s.asked);
  if (!known && !s.unknown) return "";
  const mb = Math.min(known ? (s.pace * p.seconds) / 1e6 : megabytes(p), p.limit / 1e6 || Infinity);
  return `${known ? "~" : "up to "}${sizeText(mb)} MB`;
}

// ---- what the panel shows ----

/** Why an export cannot start, or "". */
function problem(s: State): string {
  if (s.mode === "size" && number(s.size) === null) return "Enter a size in MB";
  const p = planned(s);
  if (!p) return "The video has not loaded yet";
  return megabytes(p) > MOST_MB ? "This would be over 1 GB, more than fits in memory. Shorten the clip or lower the bitrate." : "";
}

const speed = (kbps: number) => (kbps >= 1000 ? `${decimal(kbps / 1000, 1)} Mbps` : `${decimal(kbps, 0)} kbps`);

const LABELS = { "": "", take: "Getting the clip", record: "Recording clip, keep this tab open" };

export function view(s: State) {
  const span = Math.max(s.to - s.from, 0.001), film = Math.max(s.duration, 0.001);
  const x = (t: number) => clamp((t - s.from) / span, -1, 2);
  const why = problem(s), first = s.recorded ? 0.7 : 0.3;
  const encoding = s.plan?.copy ? "Exporting" : `Encoding${s.tries > 1 ? " (adjusting size)" : ""}`;
  return {
    head: clock(s.head, 2),
    total: clock(s.duration, 2),
    /** Places on the timeline, from 0 to 1. A place outside it is below 0 or above 1. */
    x: { start: x(s.start), end: x(s.end), head: x(s.head) },
    ticks: ticks(s),
    canZoomIn: s.to - s.from > CLOSEST + 0.001,
    canZoomOut: s.to - s.from < s.duration - 0.001,
    /** Places on the bar of the whole film. */
    map: { from: s.from / film, to: s.to / film, start: s.start / film, end: s.end / film, head: s.head / film },
    problem: why,
    canExport: !why && !s.stage,
    stage: s.stage === "encode" ? encoding : LABELS[s.stage],
    percent: 100 * (s.stage === "encode" ? first + (1 - first) * s.done : s.done * first),
  };
}
export type View = ReturnType<typeof view>;

/** What the export screen shows besides. */
export function exportView(s: State) {
  const { source } = s, stops = sizeStops(s), all = lineChoices(source), plan = planned(s), codec = usedCodec(s);
  const own = { lines: linesOf(source) ? `${Math.round(linesOf(source))}p` : "", fps: source.fps ? `${Math.round(source.fps)} fps` : "", kbps: source.ownKbps ? speed(source.ownKbps) : "" };
  const itself = !!plan?.copy && plan.ready === null, bytes = plan ? guess(s, plan) : "";
  const picture = itself ? source : plan;
  return {
    length: clock(secondsOf(s)),
    picture: picture ? `${Math.round(picture.width)}×${Math.round(picture.height)}` : "",
    rate: itself ? own.fps : plan && (source.fps || (s.mode === "custom" && s.fps)) ? `${Math.round(plan.fps)} fps` : "",
    bytes,
    /** What the picture and sound really take, once it is measured. */
    bitrate: !plan || !bytes ? "" : s.unknown ? `up to ${speed(plan.videoKbps)}` : speed(s.pace * 0.008),
    size: shownSize(s),
    sizePlace: sizePlace(stops, wanted(s) ?? 0),
    sizeStops: stops.map(sizeText),
    lines: all.map((n) => `${Math.round(n)}p`),
    line: s.lines ? Math.max(all.indexOf(s.lines), 0) : all.length - 1,
    codec,
    /** The film's own values, each "" until it is known. */
    own,
    ownRate: source.fps ? `${Math.round(Math.min(source.fps, 60))} fps` : "Same as video",
    rates: [60, 50, 30, 25, 24, 15].filter((f) => !source.fps || f < source.fps),
    shares: SHARES.flatMap(({ of, name }) => {
      const p = qualityPlan(source, s.lines, s.fps, of, secondsOf(s));
      // The rate is known once the film has been read.
      const kbps = p && source.kbps ? speed(encodedAs(p, codec).videoKbps) : "";
      return p ? [{ of, label: [name, kbps].filter(Boolean).join(" · ") || "Same as video" }] : [];
    }),
  };
}
