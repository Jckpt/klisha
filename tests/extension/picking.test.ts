import { expect } from "vite-plus/test";
import { pickAt, test } from "../support/extension.ts";
import { Panel, settle } from "../support/panel.ts";

test("an element without a video says so and does not open", async ({ pick }) => {
  const panel = await pick("file.html");
  await panel.page.mouse.move(100, 95);
  await expect.poll(panel.tag).toMatch(/no video here/);
  await panel.page.mouse.click(100, 95);
  await settle();
  expect(await panel.has("dialog")).toBe(false);
});

test("finds a video under an overlay and keeps the click from the page", async ({ open }) => {
  const panel = await open("file.html", { at: [300, 700] });
  expect(await panel.page.title()).toBe("File: test/1");
});

test("a spare empty video on top of the playing one is passed over", async ({ pick }) => {
  const panel = await pick("copy.html?f=t-1080.mp4");
  await panel.page.evaluate(() => {
    const film = document.querySelector("video")!;
    const { left, top, width, height } = film.getBoundingClientRect();
    const spare = document.createElement("video");
    spare.style.cssText = `position: absolute; left: ${left}px; top: ${top}px; width: ${width}px; height: ${height}px`;
    const player = document.createElement("div");
    film.replaceWith(player);
    player.append(film, spare);
  });
  await panel.page.mouse.move(300, 200);
  await panel.page.mouse.click(300, 200);
  await expect.poll(panel.exists).toBe(true);
  await expect.poll(async () => (await panel.has("dialog")) && (await panel.clock()).total).toBeCloseTo(3, 0);
});

test("the page does not scroll until Esc ends picking", async ({ pick }) => {
  const { page, exists } = await pick("file.html");
  await page.evaluate(() => (document.body.style.height = "5000px"));
  const scroll = async () => {
    await page.mouse.move(300, 300);
    await page.mouse.wheel({ deltaY: 400 });
    await page.keyboard.press("PageDown");
  };
  await scroll();
  await settle();
  expect(await page.evaluate(() => scrollY)).toBe(0);

  await page.keyboard.press("Escape");
  await expect.poll(exists).toBe(false);
  await scroll();
  await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(0);
});

test("the icon pressed again cancels", async ({ pick, extension }) => {
  const panel = await pick("file.html");
  await extension.pressIcon(panel.page);
  await expect.poll(panel.exists).toBe(false);
});

test("works in a frame from another site, and the main page stops picking", async ({ pick, extension }) => {
  const outer = await pick("frame.html");
  const { page } = outer;
  const frame = page.frames().find((f) => f.url().includes("file.html"))!;
  const inner = new Panel({ page, frame, extension });
  await pickAt(inner, [300, 300]);
  await expect.poll(outer.exists).toBe(false);
  await inner.openExport("Original");
  await inner.export();
});

test("a live stream is refused", async ({ pick }) => {
  const panel = await pick("live.html");
  await panel.page.mouse.move(300, 200);
  await expect.poll(panel.tag).toMatch(/1 video/);
  await panel.page.mouse.click(300, 200);
  await expect.poll(() => panel.text(".message")).toBe("Not supported");
  expect((await panel.box(".primary")).width).toBe(0);
});
