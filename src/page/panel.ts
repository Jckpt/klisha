// The trimming panel. What an event means is decided in `logic/panel.ts`; here it is shown and carried out.
import { type Act, type Event, type State, type View, exportView, newState, step, view } from "../logic/panel.ts";
import { CODECS, type Codec, NO_SOURCE } from "../logic/plan.ts";
import { type Icon, el, icon, setIcon, slot } from "./dom.ts";
import { Exporter } from "./exporter.ts";
import { isLive, watchRate } from "./film.ts";
import { PRESS, hide, host, root, show } from "./layer.ts";
import { makeScreen } from "./screen.ts";
import * as ui from "./ui.ts";

const NAMES: Record<Codec, string> = { avc: "H.264", hevc: "HEVC", vp9: "VP9", av1: "AV1", vp8: "VP8" };
const KEYS = ["keydown", "keyup", "keypress"] as const;

let close: (() => void) | null = null, look: (() => Left) | null = null;
/** Closes the panel. Returns whether there was one. */
export function closePanel(): boolean {
  const open = close !== null;
  close?.();
  return open;
}

/** What a panel was doing, for the one that replaces it. */
export interface Left { films: HTMLVideoElement[]; state: Partial<State> }
export function leavePanel(): Left | null {
  const left = look?.() ?? null;
  closePanel();
  return left;
}

const pc = (n: number) => `${n * 100}%`;
const place = (n: HTMLElement, x: number) => { n.style.left = pc(x); };
const between = (n: HTMLElement, a: number, b: number) => { place(n, a); n.style.width = pc(Math.max(0, b - a)); };
const say = (n: HTMLElement, text: string) => { if (n.textContent !== text) n.textContent = text; };
function off(n: HTMLButtonElement | HTMLInputElement, no: boolean) {
  n.disabled = no;
  n.toggleAttribute("data-disabled", no);
}
const div = (className: string, ...kids: (Node | string)[]) => el("div", { className }, ...kids);

/** Shows the panel for the first of the films, as it `was` if it has been open before. */
export function openPanel(films: HTMLVideoElement[], was?: Partial<State>) {
  closePanel();
  let film = films[0]!, state = newState(), alive = true;
  let queued: number | null = null; // where the film has to go after the seek that is on
  const controls: ui.Control[] = [];
  const add = <T extends ui.Control>(c: T): T => { controls.push(c); return c; };

  const exporter = new Exporter({ get film() { return film; }, get state() { return state; }, get alive() { return alive; }, send });

  // ---- the parts ----

  const button = (text: string, props: Partial<HTMLButtonElement>, variant?: string) => slot("button", el("button", { type: "button", ...props }, text), variant);
  /** An icon button. Its name can be changed. */
  function iconic(name: Icon, title: string, onclick: () => void, className = "") {
    const n = el("button", { type: "button", className, ariaLabel: title, onclick }), tip = add(ui.tip(n, title));
    setIcon(n, name);
    return Object.assign(n, { rename(t: string) { n.ariaLabel = t; tip.say(t); }, tip: tip.el });
  }
  const tool = (name: Icon, title: string, event: Event, className?: string) => iconic(name, title, () => send(event), className);

  const seeking = () => film.seeking || queued !== null;
  const screen = makeScreen(seeking);
  screen.canvas.onclick = () => { if (!state.exporting) send({ kind: "toggle" }); };
  const loading = div("loading", icon("loading")), message = div("message");
  const stage = div("stage", screen.canvas, loading, message), thumbnail = div("thumbnail");
  function tell(text: string, sign?: Icon) {
    message.replaceChildren(...(sign ? [icon(sign)] : []), text);
    message.hidden = !text;
  }

  // The timeline.
  const clip = div("clip"), marks = div("ticks"), handleA = div("handle a"), handleB = div("handle b"), playhead = div("playhead");
  const line = div("timeline", div("lane", div("band"), clip), marks, handleA, handleB, playhead);
  const mapView = div("view"), mapClip = div("overviewClip"), mapHead = div("overviewHead"), map = div("overview", mapView, mapClip, mapHead);
  const where = (n: HTMLElement, e: MouseEvent) => { const r = n.getBoundingClientRect(); return Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)); };
  let edge: ReturnType<typeof setInterval> | undefined, last = 0;
  const pull = () => { if (state.grip) send({ kind: "pull", at: last, near: 8 / line.clientWidth }); };
  const drop = () => { clearInterval(edge); send({ kind: "drop" }); };
  line.onpointerdown = (e) => {
    if (e.button) return;
    line.setPointerCapture(e.pointerId);
    const r = line.getBoundingClientRect();
    last = where(line, e);
    send({ kind: "grab", at: last, near: 12 / r.width, marks: e.clientY - r.top > 46 });
    // Held against an edge, the timeline keeps moving under a pointer that does not.
    clearInterval(edge);
    edge = setInterval(() => { if (last <= 0 || last >= 1) pull(); }, 50);
  };
  line.onpointermove = (e) => { last = where(line, e); if (last > 0 && last < 1) pull(); };
  line.onpointerup = line.onpointercancel = drop;
  const jump = (e: PointerEvent) => { if (map.hasPointerCapture(e.pointerId)) send({ kind: "look", at: where(map, e) }); };
  map.onpointerdown = (e) => { if (!e.button && !map.classList.contains("whole")) { map.setPointerCapture(e.pointerId); jump(e); } };
  map.onpointermove = jump;
  for (const n of [line, map])
    n.addEventListener("wheel", (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) send({ kind: "pan", at: e.deltaX / line.clientWidth });
      else send({ kind: "zoom", at: Math.min(2, Math.max(0.5, Math.exp(e.deltaY * (e.ctrlKey ? 0.012 : 0.003)))), near: n === line ? where(line, e) : undefined });
    }, { passive: false });

  // The screen for trimming.
  const next = button("", { className: "next", onclick: () => { films.push(films.shift()!); film = films[0]!; void begin(); } });
  const closing = iconic("x", "Close", () => shut(), "close");
  const sound = iconic("sound", "Sound", () => { film.muted = !film.muted; });
  const playing = tool("play", "Play (Space)", { kind: "toggle" }, "play");
  const zoomOut = tool("zoom-out", "Zoom out ( - )", { kind: "zoom", at: 2 }), zoomIn = tool("zoom-in", "Zoom in ( + )", { kind: "zoom", at: 0.5 });
  const moving = [
    tool("chevron-left", "Previous frame ( , )", { kind: "frame", at: -1 }), tool("back10", "Back 10 seconds", { kind: "nudge", at: -10 }), playing,
    tool("on10", "Forward 10 seconds", { kind: "nudge", at: 10 }), tool("chevron-right", "Next frame ( . )", { kind: "frame", at: 1 }),
  ];
  const cutting = [tool("cut-replay", "Play clip from its start", { kind: "replay" }), tool("cut-start", "Start clip here ( I )", { kind: "startHere" }), tool("cut-end", "End clip here ( O )", { kind: "endHere" }), zoomOut, zoomIn];
  const clock = div("clock"), toExport = button("Export", { className: "primary", onclick: () => send({ kind: "prepare" }) }, "solid");
  const trimming = div("screen", stage, line, map,
    div("controls", div("group", sound), div("group", ...moving), div("group right", ...cutting)),
    div("controls", el("i"), clock, toExport));

  // The screen for exporting.
  const modes = add(ui.segmented("Export mode", { original: "Original", size: "File size", custom: "Custom" }, (mode) => send({ kind: "mode", mode })));
  const select = (label: string, event: (value: string) => Event) => add(ui.select(label, (v) => send(event(v))));
  const lists = {
    lines: select("Resolution", (v) => ({ kind: "lines", at: Number(v) })),
    fps: select("Frame rate", (v) => ({ kind: "fps", at: Number(v) })),
    codec: select("Codec", (v) => ({ kind: "codec", codec: v as Codec })),
    share: select("Bitrate", (v) => ({ kind: "share", at: Number(v) })),
  };
  const back = iconic("chevron-left", "Back (Esc)", () => leave());
  const own = { lines: el("b"), fps: el("b"), codec: el("b"), kbps: el("b") };
  const row = (label: string, value: HTMLElement) => div("row", el("span", { textContent: label }), value);
  const size: HTMLInputElement = slot("input", el("input", {
    type: "text", inputMode: "decimal", ariaLabel: "Size in MB",
    oninput: () => send({ kind: "size", text: size.value }),
    onkeydown: (e) => { if (e.key === "Enter") size.blur(); },
    // Then the field may show the size that is used.
    onblur: () => setTimeout(() => send({ kind: "refresh" })),
  }));
  const sizeBar = add(ui.slider("File size", 1000, (v) => send({ kind: "slide", at: v / 1000 }))), sizeMarks = div("scale");
  // The modes lie on top of each other, so the panel is as tall in every one. Original has the rows of Custom, with the
  // film's own values where that has lists.
  const boxes = {
    original: div("options rows", row("Resolution", own.lines), row("Frame rate", own.fps), row("Codec", own.codec), row("Bitrate", own.kbps)),
    size: div("options sizes",
      el("label", { className: "field" }, slot("field-label", el("span", { textContent: "Maximum size" })), slot("input-group", el("span", {}, size, "MB"))),
      el("div", {}, sizeBar.el, sizeMarks)),
    custom: div("options rows", lists.lines.el, lists.fps.el, lists.codec.el, lists.share.el),
  };
  const save = button("Export", { className: "save", onclick: () => send({ kind: "export", ask: false }) }, "solid");
  const more = slot("button", el("button", { type: "button", ariaLabel: "More ways to export" }, icon("chevron-down")), "solid");
  const ways = add(ui.menu(more, { ask: "Save as…" }, () => send({ kind: "export", ask: true })));
  const split = div("split", save, more, ways.el), cancel = button("Cancel", { onclick: () => send({ kind: "cancel" }) });
  const recordInstead = button("Record instead", { title: "Plays the clip and records it, which takes as long as the clip", onclick: () => send({ kind: "record" }) });
  const bytes = el("b", { className: "size" }), note = el("span"), facts = el("span", { className: "facts" });
  const bar = slot("progress-indicator", el("div")), track = slot("progress-track", el("div", {}, bar));
  const exporting = div("screen", div("header", back, modes.el),
    div("pair", thumbnail, div("modes", ...Object.values(boxes))),
    div("footer", div("status", bytes, note, facts, track), recordInstead, cancel, split));

  const tips = [closing, sound, ...moving, ...cutting, back].map((b) => b.tip);
  const card = slot("dialog-content", el("dialog", { tabIndex: -1, ariaLabel: "Klisha" }, trimming, exporting, next, closing, ...tips));

  // ---- keeping the page out of it ----

  // As a modal dialog the panel keeps clicks and focus off the page. The wheel still gets through.
  card.oncancel = (e) => e.preventDefault();
  for (const k of ["wheel", "touchmove"]) card.addEventListener(k, (e) => { if (card.scrollHeight <= card.clientHeight || e.composedPath()[0] === card) e.preventDefault(); }, { passive: false });
  for (const k of PRESS) card.addEventListener(k, (e) => e.stopPropagation());
  const page = document.documentElement.style, scroll = [page.getPropertyValue("overflow"), page.getPropertyPriority("overflow")] as const;

  // A click beside the panel closes it, but not one that only closes an open list, nor the end of a drag.
  const opening = [...Object.values(lists), ways];
  let popup = false, beside = false;
  const outside = (e: MouseEvent) => { const b = card.getBoundingClientRect(); return e.target === card && (e.clientX < b.left || e.clientX > b.right || e.clientY < b.top || e.clientY > b.bottom); };
  card.addEventListener("pointerdown", (e) => { beside = !e.button && !popup && outside(e); });
  card.addEventListener("click", (e) => { if (beside && outside(e)) shut(); });
  function leave() {
    if (state.stage) return;
    if (!state.exporting) return shut();
    send({ kind: "back" });
    card.focus();
  }

  const arrow = (e: KeyboardEvent, way: number): Event => ({ kind: e.shiftKey ? "frame" : "nudge", at: way });
  const shortcuts: Record<string, (e: KeyboardEvent) => Event> = {
    " ": () => ({ kind: "toggle" }), arrowleft: (e) => arrow(e, -1), arrowright: (e) => arrow(e, 1), ",": () => ({ kind: "frame", at: -1 }), ".": () => ({ kind: "frame", at: 1 }),
    i: () => ({ kind: "startHere" }), o: () => ({ kind: "endHere" }), "+": () => ({ kind: "zoom", at: 0.5 }), "=": () => ({ kind: "zoom", at: 0.5 }), "-": () => ({ kind: "zoom", at: 2 }),
  };
  function onKey(e: KeyboardEvent) {
    // While the panel is open every key is its own, also when a switched off button has lost the focus.
    if (!e.composedPath().includes(host) && !e.metaKey && !e.ctrlKey) e.preventDefault();
    e.stopImmediatePropagation();
    // The page must not see the key, but the panel's own controls have to: they get a copy that cannot leave the panel.
    const focused = root.activeElement;
    if (focused && focused !== card && state.exporting && e.key !== "Escape") {
      const { key, code, location, repeat, isComposing, ctrlKey, shiftKey, altKey, metaKey } = e;
      const copy = new KeyboardEvent(e.type, { key, code, location, repeat, isComposing, ctrlKey, shiftKey, altKey, metaKey, bubbles: true, cancelable: true });
      if (!focused.dispatchEvent(copy)) e.preventDefault();
    }
    if (e.type !== "keydown") return;
    if (e.key === "Escape") {
      e.preventDefault();
      if (!opening.some((n) => n.close())) leave();
      return;
    }
    if (state.exporting || !state.duration || e.metaKey || e.ctrlKey || e.altKey) return;
    const event = shortcuts[e.key.toLowerCase()]?.(e);
    if (!event) return;
    e.preventDefault();
    if (event.kind !== "toggle" || !e.repeat) send(event);
  }

  // ---- showing the state ----

  function send(event: Event) {
    if (!alive) return;
    const acts = step(state, event);
    render();
    acts.forEach(perform);
  }

  // Rebuilds a scale only when it has changed.
  const filled = new Map<HTMLElement, string>();
  function fill(n: HTMLElement, items: { x: number; label: string }[]) {
    const key = JSON.stringify(items);
    if (filled.get(n) === key) return;
    filled.set(n, key);
    n.replaceChildren(...items.map(({ x, label }) => { const i = el("i", { className: label ? "big" : "", textContent: label }); place(i, x); return i; }));
  }

  function render() {
    const v = view(state);
    if (trimming.hidden !== state.exporting) {
      trimming.hidden = state.exporting;
      exporting.hidden = !state.exporting;
      (state.exporting ? thumbnail : stage).prepend(screen.canvas);
      if (state.exporting) screen.keep(); else screen.giveBack();
    }
    card.classList.toggle("exporting", state.exporting);
    next.hidden = films.length < 2 || state.exporting;
    say(next, `Next video (${films.length})`);
    if (state.exporting) renderExport(v); else renderTrim(v);
  }

  function renderTrim(v: View) {
    say(clock, `${v.head} / ${v.total}`);
    const plays = state.playing || state.resume;
    setIcon(playing, plays ? "pause" : "play");
    playing.rename(plays ? "Pause (Space)" : "Play (Space)");
    between(clip, v.x.start, v.x.end);
    place(handleA, v.x.start);
    place(handleB, v.x.end);
    place(playhead, v.x.head);
    playhead.classList.toggle("snapped", state.snapped);
    fill(marks, v.ticks);
    between(mapView, v.map.from, v.map.to);
    between(mapClip, v.map.start, v.map.end);
    place(mapHead, v.map.head);
    map.classList.toggle("whole", !v.canZoomOut);
    off(toExport, !state.duration);
    off(zoomOut, !v.canZoomOut);
    off(zoomIn, !v.canZoomIn);
  }

  function renderExport(v: View) {
    const x = exportView(state), busy = state.stage !== "", wrong = state.error || v.problem;
    modes.set({ value: state.mode, disabled: busy });
    for (const [mode, n] of Object.entries(boxes)) n.inert = state.mode !== mode;
    // Original.
    const values = { ...x.own, codec: state.source.codec ? NAMES[state.source.codec] : "" };
    for (const [k, n] of Object.entries(own)) {
      const text = values[k as keyof typeof values] || (state.unknown ? "–" : "");
      say(n, text);
      n.classList.toggle("skeleton", !text);
    }
    // File size. Until the film has been read nobody knows what sizes there are.
    boxes.size.classList.toggle("unknown", !state.source.kbps && !x.bytes && !v.problem);
    if (root.activeElement !== size && size.value !== x.size) size.value = x.size;
    off(size, busy);
    sizeBar.set({ value: Math.round(x.sizePlace * 1000), disabled: busy });
    fill(sizeMarks, x.sizeStops.map((label, i, all) => ({ label, x: all.length > 1 ? i / (all.length - 1) : 1 })));
    // Custom.
    const options = (list: (typeof lists)["fps"], items: ui.Choice[], value: string | number) => { list.fill(items); list.set({ value: String(value), disabled: busy }); };
    options(lists.lines, x.lines.map((label, i) => ({ value: String(i), label })).reverse(), x.line);
    options(lists.fps, [{ value: "0", label: x.ownRate }, ...x.rates.map((f) => ({ value: String(f), label: `${f} fps` }))], state.fps);
    options(lists.codec, CODECS.filter((c) => c === x.codec || exporter.codecs.includes(c)).map((value) => ({ value, label: NAMES[value] })), x.codec);
    options(lists.share, x.shares.map(({ of, label }) => ({ value: String(of), label })), state.share);
    // On the left of the footer: the size and what is in it, or how the export goes.
    say(bytes, x.bytes);
    bytes.hidden = busy || !!wrong;
    bytes.classList.toggle("skeleton", !x.bytes);
    say(note, busy ? `${v.stage}: ${Math.round(v.percent)}%` : wrong || state.note);
    note.title = note.textContent;
    note.hidden = !note.textContent;
    note.className = !busy && wrong ? "error" : "";
    say(facts, [x.length, x.picture, x.rate, state.mode === "size" && x.bitrate].filter(Boolean).join(" · "));
    facts.hidden = !note.hidden;
    track.hidden = cancel.hidden = !busy;
    bar.style.width = `${busy ? v.percent : 0}%`;
    split.hidden = busy;
    recordInstead.hidden = !state.offer || busy;
    off(back, busy);
    off(save, !v.canExport);
    off(more, !v.canExport);
  }

  function perform(act: Act) {
    switch (act.kind) {
      // Dragging asks for more seeks than a film can do, so only the newest one waits its turn.
      case "seek": if (film.seeking) queued = act.at; else film.currentTime = act.at; return;
      case "play": film.play().catch(() => {}); return;
      case "pause": return film.pause();
      case "save":
        exporter.save(act.name, act.ask).catch((e: Error) => Object.assign(state, { note: "", error: e.message })).finally(() => send({ kind: "refresh" }));
        return;
      default: void exporter[act.kind]();
    }
  }

  // ---- following the film ----

  let shown = "";
  function loop() {
    if (!alive) return;
    popup = opening.some((n) => n.isOpen());
    screen.draw(film);
    loading.hidden = !(film.seeking || (!film.paused && film.readyState < 3)) || state.exporting;
    setIcon(sound, film.muted || !film.volume ? "muted" : "sound");
    const now = `${film.currentTime} ${film.paused}`;
    if (now !== shown && !seeking()) {
      shown = now;
      send({ kind: "tick", at: film.currentTime, playing: !film.paused });
    }
    requestAnimationFrame(loop);
  }

  const onSeeked = () => { const t = queued; queued = null; if (t !== null) film.currentTime = t; };
  // A player may go on to another film, as after an advert. Another quality of the same one is no news.
  let current: number | null = null;
  const onLoaded = () => { if (current !== null && !state.stage && !(Math.abs(film.duration - current) <= 1)) void begin(); };
  function unfollow() {
    for (const f of films) {
      f.removeEventListener("seeked", onSeeked);
      f.removeEventListener("loadeddata", onLoaded);
    }
  }

  async function begin() {
    const { mode, size, share, codec } = state, mine = film, wanted = () => alive && film === mine;
    state = newState({ mode, size, share, codec });
    queued = null;
    current = null;
    exporter.reset();
    unfollow();
    film.addEventListener("seeked", onSeeked);
    film.addEventListener("loadeddata", onLoaded);
    if (!film.readyState) {
      tell("Loading video…");
      film.preload = "metadata";
      await new Promise((done) => {
        film.addEventListener("loadedmetadata", done, { once: true });
        setTimeout(done, 8000);
        film.play().then(() => film.pause()).catch(() => {});
      });
      if (!wanted()) return;
    }
    const live = isLive(film), known = film.duration > 0 && !live, { videoWidth: width, videoHeight: height } = film;
    current = film.duration;
    card.classList.toggle("refused", live);
    if (live) tell("Not supported", "ban"); else tell(known ? "" : "The video did not load");
    send({ kind: "open", seconds: known ? film.duration : 0, head: known ? film.currentTime : 0, playing: !film.paused, title: document.title, source: { ...NO_SOURCE, width, height } });
    if (was) {
      Object.assign(state, was);
      was = undefined;
      send({ kind: "refresh" });
    }
    screen.renew();
    film.requestVideoFrameCallback(function next() { if (wanted()) { screen.renew(); mine.requestVideoFrameCallback(next); } });
    watchRate(film, wanted, (fps) => send({ kind: "source", source: { ...state.source, fps } }));
    if (known) exporter.warm().catch(() => {});
  }

  function shut() {
    alive = false;
    close = look = null;
    clearInterval(edge);
    unfollow();
    for (const k of KEYS) removeEventListener(k, onKey, true);
    page.setProperty("overflow", ...scroll);
    for (const c of controls) c.stop();
    card.remove();
    hide();
    void exporter.close().then(hide);
  }

  close = shut;
  look = () => {
    const { start, end, from, to, exporting, kept, mode, codec, size, lines, fps, share } = state;
    return { films: [film, ...films.filter((f) => f !== film)], state: { start, end, from, to, exporting, kept, mode, codec, size, lines, fps, share } };
  };
  show();
  loading.hidden = message.hidden = exporting.hidden = true;
  root.append(card);
  card.showModal();
  for (const c of controls) c.start();
  page.setProperty("overflow", "hidden", "important");
  for (const k of KEYS) addEventListener(k, onKey, true);
  card.focus();
  void begin();
  requestAnimationFrame(loop);
}
