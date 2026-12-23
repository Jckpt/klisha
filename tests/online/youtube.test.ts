import { describe, expect } from "vite-plus/test";
import { pickAt, test as base } from "../support/extension.ts";
import { probe } from "../support/media.ts";
import { Panel, settle } from "../support/panel.ts";

/** Opens a YouTube page as somebody who is not signed in. */
const test = base.extend("watch", async ({ visit, extension }) => async (address: string) => {
  const page = await visit(address, { waitUntil: "domcontentloaded" });
  // The question about cookies comes late or not at all.
  for (let i = 0; i < 10; i++) {
    const refused = await page.evaluate(() => {
      const button = [...document.querySelectorAll("button")].find((b) =>
        /^(Reject all|Odrzuć wszystko)$/.test(b.innerText.trim()),
      );
      button?.click();
      return Boolean(button);
    });
    if (refused) break;
    await settle(500);
  }
  const panel = new Panel({ page, extension });
  await expect.poll(() => panel.film((v) => v?.readyState ?? 0), { timeout: 20_000 }).toBeGreaterThan(2);
  await extension.pressIcon(page);
  await expect.poll(panel.exists).toBe(true);
  await pickAt(panel, [400, 300]);
  return panel;
});

describe("YouTube", () => {
  test("a clip past what is loaded, copied and made to fit", async ({ watch }) => {
    const panel = await watch("https://www.youtube.com/watch?v=aqz-KE-bpKQ");
    await panel.trim(8, 50);
    await panel.openExport("Original");
    expect(probe((await panel.export()).file).seconds).toBeCloseTo(42, 0);
    await panel.press("File size");
    await panel.typeSize(8);
    const small = probe((await panel.export()).file);
    expect(small).toMatchObject({ video: "h264" });
    expect(small.bytes).toBeLessThanOrEqual(8e6);
  });

  test("a smaller size is taken from the player, which then goes back", async ({ watch }) => {
    const panel = await watch("https://www.youtube.com/watch?v=aqz-KE-bpKQ");
    const own = await panel.film((v) => v.videoHeight);
    await panel.trim(8, 38);
    await panel.openExport("Custom");
    await panel.estimate();
    const codec = probe((await panel.export()).file).video;
    await panel.choose("Resolution", "240p");
    const small = probe((await panel.export()).file);
    expect(small).toMatchObject({ height: 240, video: codec });
    expect(small.seconds).toBeCloseTo(30, 0);
    await panel.press("Original");
    expect(probe((await panel.export()).file).height).toBe(own);
  });

  // LIVE is the address of a stream that is on right now.
  test.skipIf(!process.env.LIVE)("a live stream is refused", async ({ visit, extension }) => {
    const page = await visit(process.env.LIVE!, { waitUntil: "domcontentloaded" });
    const panel = new Panel({ page, extension });
    await expect.poll(() => panel.film((v) => v?.readyState ?? 0), { timeout: 20_000 }).toBeGreaterThan(2);
    await extension.pressIcon(page);
    await expect.poll(panel.exists).toBe(true);
    await page.mouse.move(400, 300);
    await expect.poll(panel.tag).toMatch(/1 video/);
    await page.mouse.click(400, 300);
    await expect.poll(() => panel.text(".message"), { timeout: 60_000 }).toBe("Not supported");
  });
});
