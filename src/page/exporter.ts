// Gets the clip out of the page's player, or from where that has it, and has the engine export it.
import type { Way } from "../engine/messages.ts";
import type { Event, State } from "../logic/panel.ts";
import { type Codec, type Ready, type Source, linesOf } from "../logic/plan.ts";
import { type Connection, connect } from "./engine.ts";
import { askPage, loadedFrom, playlists, record, rest, youTube } from "./film.ts";

/** The panel as the exporter sees it. */
export interface Host {
  readonly film: HTMLVideoElement;
  readonly state: State;
  readonly alive: boolean;
  send(e: Event): void;
}
/** What has been read of the clip: all of it, or only the beginning. */
interface Seen { start: number; end: number; source: Source }

const debug = (what: string, e: unknown) => console.debug(`Clip Trimmer: ${what}:`, e);
const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));
const KINDS: Partial<Record<Codec, RegExp>> = { avc: /avc1/, hevc: /hvc1|hev1/, vp9: /vp0?9/, av1: /av01/ };

/** Whether a film turned out to be another than what was known of it. */
function differs(a: Source, b: Source) {
  const far = (["width", "height", "fps", "kbps", "ownKbps", "audioKbps"] as const).some((k) => Math.abs(a[k] - b[k]) > b[k] * 0.02);
  return far || a.audio !== b.audio || a.codec !== b.codec || JSON.stringify(a.ready) !== JSON.stringify(b.ready);
}

export class Exporter {
  /** The codecs this browser can encode with. */
  codecs: Codec[] = ["avc"];
  private engine: Promise<Connection> | null = null;
  private learning: Promise<void> | null = null;
  /** Ends the running export's work. Whoever finds its signal aborted has been cancelled. */
  private job = new AbortController();
  private saving: Promise<void> | null = null;
  /** The clip that the engine has open, and what is known of it. */
  private opened = "";
  private seen: Seen | null = null;
  // Finding out the size. Only the newest question counts, and an export goes first.
  private question = 0;
  private measuring = false;
  private soon: ReturnType<typeof setTimeout> | undefined;
  private asked = -Infinity;
  /** The player on its way back to its own version, and the page where it would not change it. */
  private back: Promise<unknown> | null = null;
  private refused = "";

  constructor(private readonly panel: Host) {}

  // ---- what the panel wants done ----

  /** At once, unless one asks after another, as when typing. */
  measure() {
    const now = performance.now();
    clearTimeout(this.soon);
    this.soon = setTimeout(() => void this.measureSize(), now - this.asked > 400 ? 0 : 200);
    this.asked = now;
  }
  async take() {
    await this.quiet();
    this.report(this.taken());
  }
  record() {
    this.report(this.recorded());
  }
  encode() {
    this.report((async () => {
      const { plan, start, end, source } = this.panel.state, { ask } = await this.start();
      return { kind: "encoded", bytes: (await ask("encode", { plan: plan!, start, end, fps: source.fps })).size } as const;
    })());
  }
  async save(name: string, askWhere: boolean) {
    const { ask } = await this.start();
    this.saving = ask("save", { name, ask: askWhere });
    try { await this.saving; } finally { this.saving = null; }
  }
  cancel() {
    this.job.abort();
    this.job = new AbortController();
    void this.stop();
  }
  /** Starts the engine and asks what it can encode while the clip is still being chosen. */
  async warm() {
    await this.learn();
    const { film, state } = this.panel;
    if (!/^blob:/.test(film.currentSrc) || playlists().length) return;
    const caught = await this.caught();
    if (caught && this.panel.alive) await (await this.start()).ask("scan", { caught, start: state.start, end: state.end, seconds: film.duration });
  }
  /** Another film has come. */
  reset() {
    this.learning = null;
  }
  /** A file being saved comes from the engine's page, so that one goes last. */
  async close() {
    this.job.abort();
    clearTimeout(this.soon);
    const engine = await this.engine?.catch(() => null);
    await this.saving?.catch(() => {});
    await engine?.close();
  }

  // ---- the engine ----

  // Measuring and exporting may both ask for it while it starts, and must get the same one.
  private start(): Promise<Connection> {
    const { panel } = this;
    this.engine ??= connect((at) => { if (panel.state.stage === "encode") panel.send({ kind: "progress", at }); });
    this.engine.catch(() => { this.engine = null; });
    return this.engine;
  }
  private async learn() {
    const { film } = this.panel, { ask } = await this.start();
    await (this.learning ??= ask("codecs", { width: film.videoWidth, height: film.videoHeight }).then((codecs) => { this.codecs = codecs; }));
  }
  private async stop() {
    const engine = await this.engine;
    if (engine && (await engine.ask("cancel", {})).fresh) this.opened = "";
  }
  /** Ends the measuring. */
  private async quiet() {
    clearTimeout(this.soon);
    this.question++;
    if (!this.measuring) return;
    this.measuring = false;
    await this.stop();
  }
  private async open(way: Way, end = this.panel.state.end) {
    const { state, film } = this.panel, { ask } = await this.start();
    return ask("open", { way, start: state.start, end, seconds: film.duration });
  }
  /** Opens what is there as a whole, or gives null when it cannot be read. */
  private async openWhole(way: Way): Promise<Source | null> {
    try {
      const got = await this.open(way);
      return "source" in got ? got.source : null;
    } catch (e) {
      if (messageOf(e) === "stopped") throw e;
      debug(Object.keys(way)[0]!, e);
      return null;
    }
  }
  private readonly clip = () => `${this.panel.film.currentSrc} ${this.panel.state.start} ${this.panel.state.end}`;
  private async caught() {
    const caught = await askPage("give", { src: this.panel.film.currentSrc });
    return caught?.length ? caught : null;
  }
  /** Sends what the work ends with, unless it was cancelled meanwhile. */
  private report(work: Promise<Event>) {
    const { signal } = this.job;
    const send = (e: Event) => { if (!signal.aborted && this.panel.alive) this.panel.send(e); };
    work.then(send, (e: unknown) => { debug("export", e); send({ kind: "failed", error: messageOf(e) }); });
  }

  // ---- the size before the export ----

  private async measureSize(): Promise<void> {
    await this.quiet();
    const { panel, question } = this;
    const stale = () => question !== this.question || !panel.alive || !panel.state.exporting || !!panel.state.stage;
    let pace = 0;
    try {
      await this.learn();
      if (stale()) return;
      panel.send({ kind: "refresh" }); // the codecs are known now
      this.measuring = true;
      if (this.opened !== this.clip()) {
        this.opened = "";
        const seen = await this.look(stale);
        this.seen = seen && { ...seen, source: await this.withVersions(seen.source) };
        if (stale()) return;
        if (seen) this.opened = this.clip();
      }
      if (this.seen) {
        const { source, start, end } = this.seen;
        // The film itself may be bigger than what the player shows, and its bit rate is only known now.
        if (differs(source, panel.state.source)) {
          const before = panel.state.asked;
          this.measuring = false;
          this.asked = -Infinity;
          panel.send({ kind: "source", source });
          // Another plan has come of it, which is being measured already.
          if (stale() || panel.state.asked !== before) return;
          this.measuring = true;
        }
        const plan = panel.state.asked!;
        // What a site says of its versions is near enough, and costs nothing.
        if (plan.ready !== null) pace = (plan.videoKbps + plan.audioKbps) * 125;
        else pace = (await (await this.start()).ask("measure", { plan, start, end, fps: panel.state.source.fps })).pace;
      }
    } catch (e) {
      if (messageOf(e) === "stopped" && !stale()) {
        this.opened = "";
        this.measuring = false;
        return this.measureSize();
      }
      debug("size", e);
    }
    if (stale()) return;
    this.measuring = false;
    panel.send({ kind: "measured", pace });
  }

  /** Opens what can be read of the clip without moving the player. */
  private async look(stale: () => boolean): Promise<Seen | null> {
    await this.back;
    const { film, state } = this.panel, { start, end } = state, src = film.currentSrc, lists = playlists();
    if (stale() || film.mediaKeys) return null;
    const source = /^https?:/.test(src) ? await this.openWhole({ url: src }) : lists.length ? await this.openWhole({ lists }) : null;
    if (source) return { start, end, source };
    const caught = /^https?:/.test(src) ? null : await this.caught();
    if (!caught || stale()) return null;
    let got = await this.open({ caught });
    if ("source" in got) return { start, end, ...got };
    // A few loaded seconds from the clip's start are enough to go by.
    const edge = got.missing - 0.1;
    if (edge - start < 2 || stale()) return null;
    got = await this.open({ caught }, edge);
    return "source" in got ? { start, end: edge, ...got } : null;
  }

  // ---- getting the clip ----

  private async taken(): Promise<Event> {
    const { panel } = this, { film, state } = panel, { signal } = this.job;
    if (film.mediaKeys) throw new Error("This video is protected (DRM) and cannot be saved");
    const version = state.plan?.ready == null ? null : state.source.ready[state.plan.ready];
    await this.back;
    if (version?.quality) {
      try {
        await this.takeVersion(version, version.quality, signal);
        return { kind: "taken" };
      } catch (e) {
        signal.throwIfAborted();
        debug("version", e);
        this.refused = location.href;
      }
      await this.back;
    }
    // Measuring has read all of the clip already.
    if (this.opened === this.clip() && this.seen?.end === state.end) return { kind: "taken", source: this.seen.source };
    this.opened = "";
    const src = film.currentSrc, lists = playlists();
    if (/^https?:/.test(src)) {
      const got = await this.open({ url: src }).catch((e: unknown) => { throw new Error(`The video file could not be read: ${messageOf(e)}`); });
      if ("source" in got) return { kind: "taken", source: got.source };
    }
    // A player with an HLS playlist: its pieces come straight from the server.
    let source = lists.length ? await this.openWhole({ lists }) : null;
    if (!source && /^blob:/.test(src)) {
      const blob = await fetch(src).then((r) => r.blob()).catch(() => null);
      source = blob && (await this.openWhole({ blob }));
    }
    if (source) return { kind: "taken", source };
    try { return { kind: "taken", source: await this.withVersions(await this.gather(signal)) }; } finally { if (!signal.aborted && panel.alive) film.currentTime = state.start; }
  }

  /**
   * Opens the pieces the page has given its player. Those of the clip that are not there yet come when the player is
   * moved to them, without playing.
   */
  private async gather(signal: AbortSignal, patience = 200): Promise<Source> {
    for (let before = -1; ; ) {
      const caught = await this.caught();
      signal.throwIfAborted();
      if (!caught) throw new Error("Reload the page and try again. The video was already loading when the extension started");
      const got = await this.open({ caught }).catch((e: unknown) => { throw new Error(`The video's data could not be read: ${messageOf(e)}`); });
      if ("source" in got) return got.source;
      if (got.missing <= before + 0.05) throw new Error("Part of the clip is missing. Reload the page and try again");
      before = got.missing;
      await this.load(got.missing, signal, patience);
    }
  }

  /** Moves the paused player along until it has loaded everything from `t` to the clip's end. */
  private async load(t: number, signal: AbortSignal, patience: number) {
    const { film, state, send } = this.panel, { start } = state, end = Math.min(state.end, film.duration - 0.1);
    film.pause();
    // Some way before the edge of what is there: on the edge itself players wait for seconds before they go on.
    const move = (t: number) => { film.currentTime = Math.max(Math.min(start, t), t - 3); };
    move(t);
    for (let best = t, quiet = 0; best < end - 0.05; ) {
      await rest(100);
      signal.throwIfAborted();
      const now = loadedFrom(film, t);
      quiet = now > best + 0.01 ? 0 : quiet + 1;
      best = Math.max(best, now);
      send({ kind: "progress", at: (best - start) / (state.end - start) });
      // The player has loaded as far ahead as it wants to, so it moves on.
      if (quiet > 8 && best > t + 0.5) { t = best - 0.05; move(t); quiet = 0; }
      if (quiet > patience) throw new Error("The page stopped loading the video");
    }
  }

  private async recorded(): Promise<Event> {
    const { film, state, send } = this.panel;
    if (film.mediaKeys) throw new Error("This video is protected (DRM) and cannot be saved");
    this.opened = "";
    const { signal } = this.job, { fps } = state.source;
    const way = await record(film, state.start, state.end, signal, (at) => send({ kind: "progress", at }));
    signal.throwIfAborted();
    const got = await this.open(way);
    if (!("source" in got)) throw new Error("The recording is empty");
    return { kind: "taken", source: { ...got.source, fps, kbps: 0, ownKbps: 0, audioKbps: 0 } };
  }

  // ---- YouTube's other sizes ----

  /** Adds the sizes YouTube has of this film, in the codec its player has chosen. */
  private async withVersions(source: Source): Promise<Source> {
    const { codec } = source, kind = codec && KINDS[codec];
    if (!kind || this.refused === location.href || !youTube(this.panel.film)) return source;
    const all = (await askPage("versions", {})) ?? [];
    return { ...source, ready: all.filter((v) => kind.test(v.type) && linesOf(v) < linesOf(source)).map(({ type: _, ...v }) => ({ ...v, codec })) };
  }

  /** Whether the player has come to show the film with so many lines. */
  private async shows(lines: number, tries: number) {
    const { film } = this.panel;
    for (let i = 0; Math.min(film.videoWidth, film.videoHeight) !== lines || film.readyState < 2 || film.seeking; i++) {
      if (i > tries || !this.panel.alive) return false;
      await rest(50);
    }
    return true;
  }

  /**
   * Has the player load another size for the clip, and takes that. The player answers with a new source that starts at 0
   * and goes back to its place by itself. Moved before that, it stops for good.
   */
  private async takeVersion(version: Ready, quality: string, signal: AbortSignal) {
    const { panel } = this, { film } = panel, own = Math.min(film.videoWidth, film.videoHeight), lines = linesOf(version);
    film.pause();
    const was = await askPage("version", { quality });
    if (!was) throw new Error("the player has no choice of size");
    try {
      if (!(await this.shows(lines, 60))) throw new Error("the player did not change the size");
      signal.throwIfAborted();
      this.opened = "";
      const got = await this.gather(signal, 40);
      if (linesOf(got) !== lines || got.codec !== version.codec) throw new Error("the player loaded something else");
    } finally {
      // What was loaded is in the engine by now, so the player goes back while the file is written. The next
      // look at the film waits for it: "Original" must not find the small version.
      this.back = (async () => {
        await askPage("version", { quality: was.now });
        await this.shows(own, 100);
        if (was.wanted !== was.now) await askPage("version", { quality: was.wanted });
        if (panel.alive) film.currentTime = panel.state.start;
      })().catch(() => {});
    }
  }
}
