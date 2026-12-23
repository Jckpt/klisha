import fs from "node:fs";
import path from "node:path";
import type { ElementHandle, Frame, KeyInput, Page } from "puppeteer-core";
import { expect } from "vite-plus/test";
import type { Extension } from "./extension.ts";

const LAYER = "clip-trimmer-layer";
/** For checking that nothing happens, which leaves nothing to wait for. */
export const settle = (ms = 300) => new Promise((done) => setTimeout(done, ms));
export const seconds = (clock: string) => clock.split(":").reduce((sum, part) => sum * 60 + Number(part), 0);

/** The extension's panel in a page, or in a frame of it, used the way a person would. */
export class Panel {
  readonly page: Page;
  readonly frame: Page | Frame;
  readonly extension: Extension;

  constructor({ page, frame = page, extension }: { page: Page; frame?: Page | Frame; extension: Extension }) {
    this.page = page;
    this.frame = frame;
    this.extension = extension;
  }

  // ---- looking ----

  /** The element, or null. The layer hides everything in a shadow root. */
  async find(selector: string): Promise<ElementHandle<HTMLElement> | null> {
    const find = (layer: string, selector: string) =>
      document.querySelector(layer)?.shadowRoot?.querySelector<HTMLElement>(selector) ?? null;
    return (await this.frame.evaluateHandle(find, LAYER, selector)).asElement() as ElementHandle<HTMLElement> | null;
  }

  /** What `look` returns for the element, or null when there is none. */
  async read<T>(selector: string, look: (n: HTMLElement) => T): Promise<T | null> {
    const element = await this.find(selector);
    return element && ((await element.evaluate(look)) as T);
  }

  /** The same for an element that has to be there. */
  async must<T>(selector: string, look: (n: HTMLElement) => T): Promise<T> {
    const found = await this.read(selector, look);
    if (found === null) throw new Error(`There is no ${selector}`);
    return found;
  }

  text = (selector: string) => this.read(selector, (n) => n.textContent);
  has = async (selector: string) => (await this.find(selector)) !== null;
  exists = () => this.frame.evaluate((layer) => document.querySelector(layer) !== null, LAYER);
  tag = () => this.text(".tag");
  size = () => this.text(".size");
  facts = () => this.text(".facts");
  status = () => this.text(".status span");
  sizeField = () => this.read("[aria-label='Size in MB']", (n) => (n as HTMLInputElement).value);
  sizeMarks = () => this.must(".scale", (n) => [...n.children].map((mark) => Number(mark.textContent)));

  box(selector: string) {
    return this.must(selector, (n) => {
      const { x, y, width, height, right, bottom } = n.getBoundingClientRect();
      return { x, y, width, height, right, bottom, middle: { x: x + width / 2, y: y + height / 2 } };
    });
  }

  /** The playhead and the film's length, as the clock under the timeline shows them. */
  async clock() {
    const [head, total] = (await this.must(".clock", (n) => n.textContent)).split(" / ").map(seconds) as [number, number];
    return { head, total };
  }

  /** The clip's start and end in seconds, from the bar that shows the whole film. */
  async cut() {
    const { total } = await this.clock();
    const [left, width] = (await this.must(".overviewClip", (n) => [n.style.left, n.style.width].map(parseFloat))) as [
      number,
      number,
    ];
    return { start: (left / 100) * total, end: ((left + width) / 100) * total };
  }

  // ---- the page's own player ----

  film = <T>(look: (film: HTMLVideoElement) => T) =>
    this.frame.evaluate(`(${look})([...document.querySelectorAll("video")].at(-1))`) as Promise<T>;
  paused = () => this.film((v) => v.paused);

  // ---- doing ----

  /** Clicks the button with this text, or whose label starts with it. */
  async press(name: string) {
    const find = (layer: string, name: string) => {
      const buttons = [...(document.querySelector(layer)?.shadowRoot?.querySelectorAll("button") ?? [])];
      const shown = buttons.filter((b) => b.checkVisibility());
      return shown.find((b) => b.textContent === name) ?? shown.find((b) => b.ariaLabel?.startsWith(name)) ?? null;
    };
    const button = (await this.frame.evaluateHandle(find, LAYER, name)).asElement() as ElementHandle<HTMLButtonElement> | null;
    if (!button) throw new Error(`There is no button "${name}"`);
    await button.click();
  }

  async click(selector: string) {
    const element = await this.find(selector);
    if (!element) throw new Error(`There is no ${selector}`);
    await element.click();
  }

  key = (name: KeyInput) => this.page.keyboard.press(name);

  /** Moves the paused player and waits until the panel has followed. */
  async seek(time: number) {
    const move = (time: number) => {
      for (const video of document.querySelectorAll("video")) {
        video.pause();
        video.currentTime = time;
      }
    };
    await this.frame.evaluate(move, time);
    const place = async () => {
      // YouTube starts a film again that is paused too early.
      if (!(await this.paused())) await this.frame.evaluate(move, time);
      return {
        head: (await this.clock()).head,
        ...(await this.film((v) => ({ seeking: v.seeking, loaded: v.readyState >= 2 }))),
      };
    };
    await expect
      .poll(place, { message: `the playhead at ${time} s` })
      .toEqual({ head: expect.closeTo(time, 1), seeking: false, loaded: true });
  }

  async trim(start: number, end: number) {
    await this.seek(start);
    await this.press("Start clip here");
    await this.seek(end);
    await this.press("End clip here");
    await expect.poll(() => this.cut()).toEqual({ start: expect.closeTo(start, 0), end: expect.closeTo(end, 0) });
  }

  /** Opens the export screen in a mode: "Original", "File size" or "Custom". */
  async openExport(mode?: string) {
    await this.click(".primary");
    if (mode) await this.press(mode);
  }

  async typeSize(megabytes: number | string) {
    await this.must("[aria-label='Size in MB']", (n) => {
      n.focus();
      (n as HTMLInputElement).select();
    });
    await this.page.keyboard.type(String(megabytes));
  }

  /** Waits for the size shown before an export and returns it in MB. */
  async estimate() {
    await expect.poll(() => this.size(), { message: "the estimated size", timeout: 20_000 }).toMatch(/^~[\d.]+ MB$/);
    return parseFloat((await this.size())!.slice(1));
  }

  // ---- lists ----

  chosen = async (label: string) =>
    (await this.row(label)).evaluate((n) => n.querySelector("button")!.textContent.trim());
  async row(label: string) {
    const rows = await this.frame.evaluateHandle((layer) => document.querySelector(layer)!.shadowRoot!, LAYER);
    const row = await rows.evaluateHandle(
      (root, label) =>
        [...root.querySelectorAll(".rows .select")].find((n) => n.firstElementChild?.textContent === label),
      label,
    );
    return row.asElement() as ElementHandle<Element>;
  }
  /** The panel notices that a list has opened or closed with the next picture it draws. */
  nextFrame = () =>
    this.frame.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  openList = async (label: string) => {
    await (await (await this.row(label)).$("button"))!.click();
    await expect.poll(() => this.has("[data-slot=select-content][data-open]")).toBe(true);
    await this.nextFrame();
  };
  options = () =>
    this.read("[data-slot=select-content][data-open]", (n) =>
      [...n.querySelectorAll("[data-slot=select-item]")].map((item) => item.textContent.trim()),
    );
  async choose(label: string, option: string) {
    await this.openList(label);
    const index = (await this.options())!.indexOf(option);
    await this.click(`[data-slot=select-content][data-open] [data-slot=select-item]:nth-child(${index + 1})`);
    await expect.poll(() => this.chosen(label)).toBe(option);
  }

  // ---- exporting ----

  /** Leaves an export running that takes a while. */
  async startEncoding() {
    await this.openExport("Custom");
    await this.estimate(); // the codecs are known by then
    await this.choose("Codec", "HEVC");
    await this.press("Export");
    await expect.poll(this.status).toMatch(/^Encoding: \d+%$/);
  }

  /** Waits for a running export to end and returns what the panel says then. */
  async outcome() {
    await expect.poll(() => this.status(), { message: "the export's end", timeout: 60_000 }).toMatch(/[^%]$/);
    return this.status();
  }

  /** Presses Export and returns the saved `{ file }`. */
  async export() {
    const before = new Set(this.extension.downloads());
    await this.click(".save");
    expect(await this.outcome()).toMatch(/^Done: [\d.]+ MB$/);
    const fresh = () => this.extension.downloads().filter((name) => !before.has(name));
    await expect.poll(fresh, { message: "the saved file" }).toHaveLength(1);
    return { file: path.join(this.extension.folder, fresh()[0]!) };
  }

  screenshot(name: string) {
    const folder = path.resolve(import.meta.dirname, "../../.work/failed");
    fs.mkdirSync(folder, { recursive: true });
    return this.page.screenshot({ path: path.join(folder, `${name.replace(/\W+/g, "-").slice(0, 100)}.png`) });
  }
}
