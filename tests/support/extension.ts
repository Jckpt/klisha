import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import puppeteer, { type Page, type WaitForOptions } from "puppeteer-core";
import { expect, test as base } from "vite-plus/test";
import { SAMPLES } from "./media.ts";
import { Panel } from "./panel.ts";
import { serve } from "./server.ts";

const HOME = path.resolve(import.meta.dirname, "../..");
const CHROME =
  process.env.CHROME ??
  path.join(HOME, ".tools/chrome/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing");

/** A copy of the extension whose shadow root is open, so that tests can look inside. */
function openCopy(folder: string) {
  fs.cpSync(process.env.EXTENSION ?? path.join(HOME, "build"), folder, { recursive: true });
  const page = path.join(folder, "page.js");
  const source = fs.readFileSync(page, "utf8");
  const closed = /attachShadow\(\{\s*mode:\s*[`"]closed[`"]\s*\}\)/;
  if (!closed.test(source)) throw new Error("page.js no longer makes a closed shadow root");
  // The extension's listeners outside the root must still be told as little as by the real, closed one.
  const hideInside = () => {
    const real = Event.prototype.composedPath;
    Event.prototype.composedPath = function () {
      const all = real.call(this);
      const layer = all.findIndex((n) => (n as Element).localName === "clip-trimmer-layer");
      return layer > 0 && !all.slice(0, layer).includes(this.currentTarget!) ? all.slice(layer) : all;
    };
  };
  fs.writeFileSync(page, `(${hideInside})();${source.replace(closed, "attachShadow({mode:`open`})")}`);
}

/** A browser of its own with the extension in it. */
async function launch() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "clip-trimmer-"));
  const [copy, profile, folder] = ["extension", "profile", "downloads"].map((name) => path.join(home, name)) as [string, string, string];
  openCopy(copy);
  fs.mkdirSync(folder);
  // Chrome's own setting: the test protocol's would rename the files.
  fs.mkdirSync(path.join(profile, "Default"), { recursive: true });
  const preferences = { download: { default_directory: folder, prompt_for_download: false } };
  fs.writeFileSync(path.join(profile, "Default/Preferences"), JSON.stringify(preferences));

  const browser = await puppeteer.launch({
    executablePath: CHROME,
    userDataDir: profile,
    headless: true,
    pipe: true,
    enableExtensions: [copy],
    args: [
      "--host-resolver-rules=MAP film.test 127.0.0.1",
      "--autoplay-policy=no-user-gesture-required",
      "--window-size=1200,900",
      // Such as --disable-accelerated-video-encode, for a computer without an encoder chip.
      ...(process.env.CHROME_ARGS?.split(" ") ?? []),
    ],
    defaultViewport: { width: 1200, height: 860 },
  });
  const target = await browser.waitForTarget((t) => t.type() === "service_worker");
  const background = (await target.worker())!;
  return {
    browser,
    folder,
    background,
    downloads: () => fs.readdirSync(folder).filter((name) => name.endsWith(".mp4")),
    /** Presses the extension's icon while `page` is the open tab. */
    pressIcon: (page: Page) =>
      background.evaluate(async (url) => {
        const tab = (await chrome.tabs.query({})).find((t) => t.url === url);
        (chrome.action.onClicked as unknown as { dispatch(tab?: chrome.tabs.Tab): void }).dispatch(tab);
      }, page.url()),
    async close() {
      await browser.close();
      fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    },
  };
}

export type Extension = Awaited<ReturnType<typeof launch>>;
export interface Visit {
  /** Runs in the page before its own scripts. */
  before?: () => void;
  waitUntil?: WaitForOptions["waitUntil"];
}

export const test = base
  .extend("extension", { scope: "file" }, async ({}, { onCleanup }) => {
    const extension = await launch();
    onCleanup(() => extension.close());
    return extension;
  })
  .extend("server", { scope: "file" }, async ({}, { onCleanup }) => {
    const server = await serve(SAMPLES);
    onCleanup(() => void server.close());
    return server;
  })
  /** Opens a sample page or an address in a new tab. Errors thrown in it fail the test. */
  .extend("visit", async ({ extension, server, task }, { onCleanup }) => {
    const pages: Page[] = [];
    const errors: string[] = [];
    onCleanup(async () => {
      if (task.result?.state === "fail")
        for (const page of pages)
          if (!page.isClosed()) await new Panel({ page, extension }).screenshot(task.name).catch(() => {});
      await Promise.all(pages.map((page) => page.isClosed() || page.close()));
      expect(errors, "errors in the page").toEqual([]);
    });
    return async (address: string, { before, waitUntil = "load" }: Visit = {}) => {
      const page = await extension.browser.newPage();
      pages.push(page);
      if (!/youtube/.test(address)) page.on("pageerror", (error) => errors.push(String(error)));
      if (before) await page.evaluateOnNewDocument(before);
      await page.goto(/^https?:/.test(address) ? address : `http://127.0.0.1:${server.port}/pages/${address}`, {
        waitUntil,
      });
      await page.bringToFront();
      return page;
    };
  })
  /** Starts picking on a page, as the icon does. */
  .extend("pick", async ({ extension, visit }) => async (address: string, options?: Visit) => {
    const page = await visit(address, options);
    const panel = new Panel({ page, extension });
    await extension.pressIcon(page);
    await expect.poll(panel.exists, { message: "picking has started" }).toBe(true);
    return panel;
  })
  /** Opens the panel on the film at `at`. */
  .extend("open", async ({ pick }) => async (address: string, { at = [300, 200], ...options }: Visit & { at?: Point } = {}) => {
    const panel = await pick(address, options);
    await pickAt(panel, at);
    return panel;
  });

type Point = [number, number];
/** Points at the film, which the tag has to confirm, and clicks. */
export async function pickAt(panel: Panel, [x, y]: Point) {
  await expect
    .poll(
      async () => {
        await panel.page.mouse.move(x + 1, y);
        await panel.page.mouse.move(x, y);
        return panel.tag();
      },
      { message: "a film under the pointer" },
    )
    .toMatch(/\d video/);
  await panel.page.mouse.click(x, y);
  await expect
    .poll(async () => (await panel.has("dialog")) && (await panel.clock()).total, {
      message: "the panel with the film",
    })
    .toBeGreaterThan(0);
}
