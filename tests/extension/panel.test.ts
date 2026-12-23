import { describe, expect } from "vite-plus/test";
import { test } from "../support/extension.ts";
import { settle } from "../support/panel.ts";

// What the timeline and the plans do is tested with the logic. These are about the page around it.
const OUTSIDE = [20, 800] as const;

describe("the timeline", () => {
  test("Space plays, also when the focused button has just been switched off", async ({ open }) => {
    const panel = await open("long.html");
    // Until all of the film shows, which switches the button off.
    for (let i = 0; i < 6 && !(await panel.has(".overview.whole")); i++) await panel.press("Zoom out");
    await panel.key("Space");
    await expect.poll(panel.paused).toBe(false);
    await panel.key("Space");
    await expect.poll(panel.paused).toBe(true);
  });

  test("a handle held against the edge pulls the timeline along", async ({ open }) => {
    const panel = await open("long.html");
    await panel.trim(100, 130);
    const { mouse } = panel.page;
    const [line, handle] = [await panel.box(".timeline"), await panel.box(".handle.a")];
    const y = handle.y + 20;
    await mouse.move(handle.middle.x, y);
    await mouse.down();
    await mouse.move(line.x - 20, y, { steps: 5 });
    const { start } = await panel.cut();
    await expect.poll(async () => (await panel.cut()).start).toBeLessThan(start - 1);
    await mouse.up();
  });
});

test("starts anew when the player goes on to another film, as after an advert", async ({ open }) => {
  const panel = await open("copy.html?f=t-1080.mp4");
  expect((await panel.clock()).total).toBeCloseTo(3, 0);
  await panel.openExport();
  await panel.page.evaluate(() => (document.querySelector("video")!.src = "/w-long.mp4"));
  await expect
    .poll(async () => (await panel.has(".screen:not([hidden]) .clock")) && (await panel.clock()).total)
    .toBeCloseTo(400, 0);
  expect((await panel.cut()).end).toBeCloseTo(30, 0);
});

describe("the export screen", () => {
  test("keeps its size in every mode", async ({ open }) => {
    const panel = await open("long.html");
    await panel.openExport("Original");
    const size = await panel.box("dialog");
    for (const mode of ["File size", "Custom"]) {
      await panel.press(mode);
      expect(await panel.box("dialog"), mode).toEqual(size);
    }
  });

  test("its lists offer what the film allows and work with mouse and keyboard", async ({ open }) => {
    const panel = await open("file.html", { at: [300, 300] });
    await panel.openExport("Custom");
    await panel.estimate();
    await panel.openList("Resolution");
    expect(await panel.options()).toEqual(["540p", "480p", "360p", "240p"]);
    await panel.key("Escape");
    await expect.poll(panel.options).toBe(null);

    await panel.choose("Resolution", "360p");
    await panel.openList("Frame rate");
    await panel.key("End");
    await panel.key("Enter");
    await expect.poll(panel.facts).toMatch(/640×360 · 15 fps/);
  });

  test("the size can be dragged and typed", async ({ open }) => {
    const panel = await open("long.html");
    await panel.openExport("File size");
    await panel.estimate();
    const { mouse } = panel.page;
    const [thumb, slider] = [await panel.box("[data-slot=slider-thumb]"), await panel.box(".slider")];
    await mouse.move(thumb.middle.x, thumb.middle.y);
    await mouse.down();
    await mouse.move(slider.x, slider.middle.y, { steps: 8 });
    await mouse.up();
    expect(Number(await panel.sizeField())).toBe((await panel.sizeMarks())[0]);
    await panel.typeSize("2,5");
    expect(await panel.sizeField()).toBe("2,5");
    await expect.poll(panel.facts).toMatch(/kbps|Mbps/);
  });

  test.for(["long.html", "4k.html"])(
    "going back does not flash the clip's first picture: %s",
    async (film, { open }) => {
      const panel = await open(film);
      await panel.trim(1, 4);
      await panel.seek(7);
      const seen = await panel.frame.evaluate(async () => {
        const root = document.querySelector("clip-trimmer-layer")!.shadowRoot!;
        const small = new OffscreenCanvas(32, 18).getContext("2d", { willReadFrequently: true })!;
        const look = () => {
          small.drawImage(root.querySelector<HTMLCanvasElement>(".picture")!, 0, 0, 32, 18);
          return [...small.getImageData(0, 0, 32, 18).data];
        };
        const difference = (a: number[], b: number[]) => a.reduce((sum, v, i) => sum + Math.abs(v - b[i]!), 0) / a.length;
        const frames = async (ms: number, each: () => void) => {
          const start = performance.now();
          for (; performance.now() - start < ms; each()) await new Promise(requestAnimationFrame);
        };

        const before = look();
        root.querySelector<HTMLElement>(".primary")!.click();
        await frames(1200, () => {});
        const clipStart = difference(look(), before);
        root.querySelector<HTMLElement>("[aria-label^='Back (']")!.click();
        let worst = 0;
        await frames(900, () => (worst = Math.max(worst, difference(look(), before))));
        return { clipStart, worst };
      });
      expect(seen.clipStart).toBeGreaterThan(0.2);
      expect(seen.worst).toBeLessThan(seen.clipStart / 4);
    },
  );
});

describe("leaving", () => {
  test("Esc goes back from the export, then closes", async ({ open }) => {
    const panel = await open("long.html");
    await panel.openExport();
    await panel.key("Escape");
    await expect.poll(async () => (await panel.box(".timeline")).width).toBeGreaterThan(0);
    await panel.key("Escape");
    await expect.poll(panel.exists).toBe(false);
  });

  test("a click outside closes an open list first, then the panel, and the page notices nothing", async ({ open }) => {
    const panel = await open("long.html");
    const { page } = panel;
    await page.evaluate(() => {
      document.body.style.height = "5000px";
      window.heard = [];
      for (const kind of ["click", "pointerdown", "keydown"])
        document.addEventListener(kind, () => window.heard.push(kind));
    });
    await page.mouse.move(...OUTSIDE);
    await page.mouse.wheel({ deltaY: 600 });
    await panel.key("End");
    await panel.openExport("Custom");
    await panel.openList("Resolution");
    await page.mouse.click(...OUTSIDE);
    await expect.poll(panel.options).toBe(null);
    await panel.nextFrame();
    expect(await panel.exists()).toBe(true);
    await page.mouse.click(...OUTSIDE);
    await expect.poll(panel.exists).toBe(false);
    expect(await page.evaluate(() => ({ scrollY, heard: window.heard }))).toEqual({ scrollY: 0, heard: [] });
  });

  test("closing during an export saves nothing", async ({ open, extension }) => {
    const panel = await open("4k.html");
    await panel.startEncoding();
    await panel.press("Close");
    await expect.poll(panel.exists).toBe(false);
    await settle(1500);
    expect(extension.downloads()).toEqual([]);
  });

  test("after a cancelled export the next one works", async ({ open }) => {
    const panel = await open("4k.html");
    await panel.startEncoding();
    await panel.press("Cancel");
    await expect.poll(panel.status).toBe("");
    await panel.export();
  });
});
