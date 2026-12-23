import { describe, expect, test } from "vite-plus/test";
import { type Act, type Event, byPicture, exportView, newState, planned, sizeStops, step, view } from "../../src/logic/panel.ts";
import { order, selector } from "../../src/logic/pick.ts";
import { type Ready, type Source, NO_SOURCE, makePlan, qualityPlan } from "../../src/logic/plan.ts";
import { clock, fileName, number } from "../../src/logic/text.ts";

const source = (s: Partial<Source>): Source => ({ ...NO_SOURCE, ...s });
const HD = source({ width: 1920, height: 1080, fps: 30 });
const version = (r: Partial<Ready>): Ready => ({ width: 0, height: 0, fps: 0, kbps: 0, codec: "avc", ...r });

function opened(seconds: number, head: number) {
  const s = newState();
  step(s, { kind: "open", seconds, head, playing: false, title: "A/B: test?", source: HD });
  /** Does it and returns what the page is asked to do. */
  const did = (e: Event): Act["kind"][] => step(s, e).map((a) => a.kind);
  const at = (t: number) => (t - s.from) / (s.to - s.from);
  return { s, did, at };
}

test("names an element and orders the films inside it", () => {
  expect(selector("div", "movie_player", ["a"])).toBe("div#movie_player");
  expect(selector("div", "1x", ["w-1/2", "player", "big", "third"])).toBe("div.player.big");
  expect(order([{ w: 1, h: 1 }, { w: 300, h: 200 }, { w: 900, h: 500 }, { w: 100, h: 100, hit: true }])).toEqual([3, 2, 1]);
});

test("writes and reads numbers", () => {
  expect([clock(65.327, 2), clock(3599.999, 2), clock(0.04, 2), clock(3723, 0)]).toEqual(["1:05.33", "1:00:00.00", "0:00.04", "1:02:03"]);
  expect([number(" 2,5"), number("7."), number("x"), number(""), number(".")]).toEqual([2.5, 7, null, null, null]);
  expect(fileName("A/B: test?", 0, 20)).toBe("A B test (0.00.0-0.20.0).mp4");
});

describe("the timeline", () => {
  test("a long film opens on the half minute being watched", () => {
    const { s, did } = opened(600, 100);
    expect(s).toMatchObject({ start: 100, end: 130, from: 0, to: 240 });
    s.head = 200;
    expect(did({ kind: "replay" })).toEqual(["seek", "play"]);
    expect(s).toMatchObject({ start: 100, end: 130, head: 100, playing: true });
    expect(did({ kind: "replay" })).toEqual(["seek"]);
    expect(opened(600, 595).s).toMatchObject({ start: 570, end: 600 });
    expect(opened(20, 5).s).toMatchObject({ start: 0, end: 20, from: 0, to: 20 });
  });

  test("dragging keeps the handles in order", () => {
    const { s, did } = opened(20, 5);
    expect(did({ kind: "grab", at: 0.01, near: 0.02 })).toEqual([]);
    expect(s.grip).toBe("start");
    expect(did({ kind: "pull", at: 0.5, near: 0 })).toEqual(["seek"]);
    expect(s.start).toBe(10);
    did({ kind: "drop" });
    did({ kind: "grab", at: 1, near: 0.02 });
    did({ kind: "pull", at: 0, near: 0 });
    expect(s.end).toBeCloseTo(10.1);
  });

  test("dragging snaps to what is near", () => {
    const { s, did, at } = opened(600, 100);
    s.head = 200;
    did({ kind: "grab", at: at(s.end), near: 0.01 });
    expect(s.grip).toBe("end");
    did({ kind: "pull", at: at(201), near: 0.01 });
    expect(s).toMatchObject({ end: 200, snapped: true });
    did({ kind: "pull", at: at(214), near: 0.01 });
    expect(s.end).toBeCloseTo(214);
    did({ kind: "drop" });
    did({ kind: "grab", at: at(101), near: 0.01, marks: true });
    expect(s).toMatchObject({ head: 100, snapped: true });
    did({ kind: "drop" });
    // One second across: every place is a picture of the 30 in it.
    did({ kind: "zoom", at: 0.001 });
    did({ kind: "grab", at: 0.52, near: 0.01, marks: true });
    expect(s.head * 30).toBeCloseTo(Math.round(s.head * 30), 3);
    expect(s.snapped).toBe(false);
  });

  test("a drag lands on the marks that are drawn", () => {
    const { s, did } = opened(600, 100);
    for (let i = 0; i < 9; i++) {
      for (const { x } of view(s).ticks.filter((t) => t.x > 0.02 && t.x < 0.98)) {
        // Off by three pixels of 800, as a hand would be.
        did({ kind: "grab", at: x + 0.003, near: 0.01, marks: true });
        const places = [s.from + x * (s.to - s.from), s.start, s.end];
        expect(Math.min(...places.map((p) => Math.abs(p - s.head)))).toBeLessThan(0.0001);
        did({ kind: "drop" });
      }
      did({ kind: "zoom", at: 0.5, near: 0.4 });
    }
    expect(byPicture(s)).toBe(true);
  });

  test("marks are never crowded", () => {
    for (const seconds of [2, 20, 90, 600, 5000, 20000]) {
      const { s, did } = opened(seconds, 0);
      for (let i = 0; i < 18; i++) {
        const big = view(s).ticks.filter((t) => t.label).length;
        expect(big).toBeGreaterThanOrEqual(1);
        expect(big).toBeLessThanOrEqual(10);
        did({ kind: "zoom", at: i < 9 ? 2 : 0.5 });
      }
    }
  });

  test("zooming keeps the place under the pointer and stays in the film", () => {
    const { s, did } = opened(600, 100);
    const place = () => s.from + 0.25 * (s.to - s.from), before = place();
    did({ kind: "zoom", at: 0.5, near: 0.25 });
    expect(place()).toBeCloseTo(before);
    for (let i = 0; i < 20; i++) did({ kind: "zoom", at: 0.5 });
    expect(s.to - s.from).toBeCloseTo(1);
    expect(view(s).canZoomIn).toBe(false);
    for (let i = 0; i < 20; i++) did({ kind: "zoom", at: 2 });
    expect(s).toMatchObject({ from: 0, to: 600 });
    expect(view(s).canZoomOut).toBe(false);
  });

  test("setting the start past the end moves the cut", () => {
    const { s, did } = opened(600, 100);
    s.head = 200;
    did({ kind: "startHere" });
    expect(s).toMatchObject({ start: 200, end: 230 });
    s.head = 50;
    did({ kind: "endHere" });
    expect(s).toMatchObject({ start: 20, end: 50 });
  });

  test("playing starts where the playhead stands and stops at the cut's end", () => {
    const { s, did } = opened(100, 5);
    Object.assign(s, { start: 20, end: 30 });
    for (const head of [5, 25, 30, 60]) {
      Object.assign(s, { head, playing: false });
      expect(did({ kind: "toggle" })).toEqual(["play"]);
      expect(s.head).toBe(head);
    }
    did({ kind: "tick", at: 29.9, playing: true });
    expect(did({ kind: "tick", at: 29.98, playing: true })).toEqual(["pause", "seek"]);
    expect(s.head).toBe(30);
    did({ kind: "toggle" });
    expect(did({ kind: "tick", at: 30.05, playing: true })).toEqual([]);
  });

  test("jumping along the timeline keeps the film playing", () => {
    const { s, did } = opened(600, 100);
    did({ kind: "toggle" });
    expect(did({ kind: "grab", at: 0.9, near: 0.01 })).toEqual(["pause", "seek"]);
    did({ kind: "tick", at: s.head, playing: false });
    expect(did({ kind: "drop" })).toEqual(["play"]);
    expect(did({ kind: "nudge", at: 10 })).toEqual(["seek"]);
    expect(s.playing).toBe(true);
    did({ kind: "toggle" });
    did({ kind: "grab", at: 0.5, near: 0.01 });
    expect(did({ kind: "drop" })).toEqual([]);
  });
});

describe("plans", () => {
  test("fit the limit and shrink the picture when they must", () => {
    expect(makePlan(HD, 50, 10)).toMatchObject({ width: 1920, height: 1080 });
    const small = makePlan(HD, 8, 60)!;
    expect(small.height).toBeLessThan(1080);
    expect(small.width % 2).toBe(0);
    expect(((small.videoKbps + small.audioKbps) * 60) / 8).toBeLessThan(8000);
    const tall = makePlan(source({ width: 1080, height: 1920 }), 8, 60)!;
    expect(tall.height).toBeGreaterThan(tall.width);
    expect(makePlan(source({ width: 3840, height: 2160, fps: 60 }), 100, 10)!.height).toBe(1080);
    expect(makePlan(HD, 0.1, 100)).toBe(null);
  });

  test("nothing comes out bigger than the film itself", () => {
    const own = { ...HD, kbps: 2000, audioKbps: 96, ownKbps: 1500 }, h264 = { ...own, codec: "avc" as const };
    expect(qualityPlan(own, 0, 0, 1, 40)).toMatchObject({ videoKbps: 2000, audioKbps: 96 });
    expect(makePlan(own, 500, 40)).toMatchObject({ videoKbps: 2000, height: 1080, copy: false });
    expect(makePlan(own, 5, 40)!.videoKbps).toBeLessThan(1000);
    expect(makePlan(h264, 500, 40)!.copy).toBe(true);
    expect(qualityPlan(own, 270, 0, 1, 40)!.videoKbps).toBeCloseTo(250);

    const { s, did } = opened(40, 0);
    did({ kind: "prepare" });
    expect(sizeStops(s)).toHaveLength(8);
    did({ kind: "source", source: h264 });
    expect(sizeStops(s).at(-1)).toBe(10.5);
    did({ kind: "slide", at: 1 });
    expect(s.size).toBe("10.5");
    expect(exportView(s).sizePlace).toBe(1);
    did({ kind: "mode", mode: "custom" });
    expect(exportView(s).own).toEqual({ lines: "1080p", fps: "30 fps", kbps: "1.5 Mbps" });
    expect(exportView(s).shares.map((c) => c.label)).toMatchObject(["2 Mbps", "High · 1.5 Mbps", "Medium · 1 Mbps", "Low · 600 kbps"]);
    did({ kind: "share", at: 0.5 });
    expect(planned(s)!.videoKbps).toBe(1000);
  });

  test("a copy that came out over the limit is encoded after all", () => {
    const { s, did } = opened(40, 0), own = { ...HD, kbps: 2000, audioKbps: 96, codec: "avc" as const };
    Object.assign(s, { source: own, mode: "size", size: "12" });
    did({ kind: "export", ask: false });
    did({ kind: "taken", source: own });
    expect(s.plan!.copy).toBe(true);
    expect(did({ kind: "encoded", bytes: 12.5e6 })).toEqual(["encode"]);
    expect(s.plan!.copy).toBe(false);
  });

  test("every size on the slider can be made, and the field shows the one that is used", () => {
    const { s, did } = opened(31.9, 0);
    s.mode = "size";
    did({ kind: "prepare" });
    did({ kind: "source", source: source({ width: 606, height: 848, fps: 30, kbps: 260, audioKbps: 64 }) });
    const top = sizeStops(s).at(-1)!;
    expect(s.size).toBe("10");
    expect(exportView(s)).toMatchObject({ size: exportView(s).sizeStops.at(-1), sizePlace: 1 });
    for (let i = 0; i <= 20; i++) {
      did({ kind: "slide", at: i / 20 });
      expect(view(s)).toMatchObject({ canExport: true, problem: "" });
      expect(number(s.size)).toBeLessThanOrEqual(top);
    }
    did({ kind: "size", text: "0.01" });
    expect(view(s).canExport).toBe(true);
    expect(exportView(s).size).toBe(exportView(s).sizeStops[0]);
    did({ kind: "size", text: "" });
    expect(view(s).canExport).toBe(false);
  });

  test("a version the site has ready is taken instead of encoding one", () => {
    const { s, did } = opened(600, 100);
    did({ kind: "prepare" });
    const ready = [version({ width: 1280, height: 690, kbps: 2000 }), version({ width: 640, height: 344, fps: 30, kbps: 500 })];
    s.source = source({ width: 1920, height: 1036, fps: 60, kbps: 6000, audioKbps: 96, ownKbps: 6000, codec: "avc", ready });
    s.mode = "custom";
    did({ kind: "lines", at: 3 });
    expect(planned(s)).toMatchObject({ copy: true, ready: 0, height: 690 });
    // The small one has half the pictures, so it is taken only when that is what was asked for.
    did({ kind: "lines", at: 1 });
    expect(planned(s)!.copy).toBe(false);
    did({ kind: "fps", at: 30 });
    expect(planned(s)!.ready).toBe(1);
    did({ kind: "codec", codec: "av1" });
    expect(planned(s)!.copy).toBe(false);
    // 30 seconds of the first take 7.9 MB.
    s.mode = "size";
    expect(planned(s)).toMatchObject({ copy: true, ready: 0, limit: 10e6 });
    s.size = "7";
    expect(planned(s)!.copy).toBe(false);
    // Another codec does when there is no H.264, and only then.
    ready.push(version({ width: 854, height: 460, kbps: 1500, codec: "av1" }));
    expect(planned(s)!.ready).toBe(2);
    s.size = "10";
    expect(planned(s)!.ready).toBe(0);
  });

  test("custom encodes only what differs from the film, in the codec chosen", () => {
    const film = { ...HD, kbps: 3200, audioKbps: 96, ownKbps: 2000, codec: "av1" as const };
    const custom = (...events: Event[]) => {
      const { s, did } = opened(20, 0);
      did({ kind: "prepare" });
      Object.assign(s, { source: film, mode: "custom" });
      events.forEach(did);
      return s;
    };
    const same = custom({ kind: "codec", codec: "av1" });
    expect(planned(same)).toMatchObject({ codec: "av1", videoKbps: 2000, copy: true });
    expect(exportView(same).shares[0]!.label).toBe("2 Mbps");
    for (const e of [{ kind: "lines", at: 0 }, { kind: "fps", at: 24 }, { kind: "share", at: 0.5 }, { kind: "codec", codec: "avc" }] satisfies Event[])
      expect(planned(custom(e))!.copy, e.kind).toBe(false);
    same.mode = "size";
    same.size = "5";
    expect(planned(same)!.codec).toBe("avc");
    same.mode = "original";
    expect(planned(same)!.copy).toBe(true);
  });
});

describe("an export", () => {
  test("plans for the film it got, retries when too big, then saves", () => {
    const { s, did } = opened(20, 5);
    expect(s.mode).toBe("original");
    s.mode = "size";
    expect(did({ kind: "export", ask: false })).toEqual(["take"]);
    expect(did({ kind: "taken", source: source({ width: 2560, height: 1440, fps: 24, audio: false }) })).toEqual(["encode"]);
    expect(s.plan).toMatchObject({ fps: 24, audioKbps: 0 });
    const first = s.plan!.videoKbps;
    expect(did({ kind: "encoded", bytes: 10.5e6 })).toEqual(["encode"]);
    expect(s.plan!.videoKbps).toBeLessThan(first);
    expect(step(s, { kind: "encoded", bytes: 9.8e6 })).toEqual([{ kind: "save", name: "A B test (0.00.0-0.20.0).mp4", ask: false }]);
    expect(s.stage).toBe("");
  });

  test("records only when asked to", () => {
    const { s, did } = opened(20, 5);
    did({ kind: "export", ask: false });
    expect(did({ kind: "failed", error: "x" })).toEqual([]);
    expect(s).toMatchObject({ error: "x", offer: true, stage: "" });
    expect(did({ kind: "record" })).toEqual(["record"]);
    expect(did({ kind: "taken", source: HD })).toEqual(["encode"]);
    expect(did({ kind: "failed", error: "y" })).toEqual([]);
    expect(s).toMatchObject({ error: "y", offer: false });
  });

  test("keeps the cut as it is, and its result on screen until the cut changes", () => {
    const { s, did } = opened(20, 5);
    did({ kind: "export", ask: false });
    did({ kind: "startHere" });
    expect(s.start).toBe(0);
    expect(did({ kind: "cancel" })).toEqual(["cancel"]);
    s.note = "Done";
    did({ kind: "refresh" });
    did({ kind: "tick", at: 5, playing: false });
    expect(s.note).toBe("Done");
    did({ kind: "startHere" });
    expect(s).toMatchObject({ start: 5, note: "" });
  });
});

describe("the export screen", () => {
  test("offers what the film has", () => {
    const { s, did } = opened(600, 100);
    did({ kind: "prepare" });
    expect(s).toMatchObject({ head: 100, exporting: true });
    expect(view(s).canExport).toBe(true);
    expect(exportView(s)).toMatchObject({ picture: "1920×1080", line: 4, lines: ["240p", "360p", "480p", "720p", "1080p"] });
    did({ kind: "mode", mode: "custom" });
    did({ kind: "lines", at: 3 });
    did({ kind: "fps", at: 24 });
    expect(exportView(s)).toMatchObject({ picture: "1280×720", rate: "24 fps" });
    did({ kind: "mode", mode: "size" });
    did({ kind: "slide", at: 3 / 7 });
    expect(s.size).toBe("25");
    expect(exportView(s).sizePlace).toBeCloseTo(3 / 7);
  });

  test("shows the measured size, never over the limit", () => {
    const { s, did } = opened(600, 100);
    expect(did({ kind: "prepare" })).toContain("measure");
    expect(exportView(s).bytes).toBe("");
    // 30 seconds at 10.16 Mbps would be 38.1 MB, but this picture takes two thirds of it.
    expect(did({ kind: "measured", pace: 833_333 })).toEqual([]);
    expect(exportView(s)).toMatchObject({ bytes: "~25 MB", bitrate: "6.7 Mbps" });
    // Another choice asks again, and until then nothing false is shown.
    expect(did({ kind: "mode", mode: "size" })).toEqual(["measure"]);
    expect(exportView(s).bytes).toBe("");
    did({ kind: "measured", pace: 5e6 });
    expect(exportView(s).bytes).toBe("~10 MB");
    did({ kind: "mode", mode: "original" });
    did({ kind: "measured", pace: 0 });
    expect(exportView(s).bytes).toBe("up to 38.1 MB");
  });
});
