import fs from "node:fs";
import { defineConfig } from "vite-plus";

// The panel lives in a shadow root and puts its stylesheet there itself, so it needs it as text.
// Under a name of its own, so that the bundler's handling of stylesheets leaves it alone.
interface Resolver {
  resolve(id: string, importer: string | undefined, options: { skipSelf: boolean }): Promise<{ id: string } | null>;
}
const TEXT = "\0text:";
const cssAsText = {
  name: "css-as-text",
  resolveId: {
    order: "pre" as const,
    filter: { id: /\.css$/ },
    async handler(this: Resolver, id: string, importer: string | undefined) {
      const found = await this.resolve(id, importer, { skipSelf: true });
      return found && TEXT + found.id.replace(/\.css$/, "");
    },
  },
  load(this: { addWatchFile(file: string): void }, id: string) {
    if (!id.startsWith(TEXT)) return null;
    const file = id.slice(TEXT.length) + ".css", css = fs.readFileSync(file, "utf8");
    this.addWatchFile(file);
    return { code: `export default ${JSON.stringify(css)}`, moduleType: "js" as const };
  },
};

// The extension loads each of these as a plain script, so nothing is left in it to import.
const script = (name: string, source: string) => ({
  entry: { [name]: `src/${source}.ts` },
  outDir: "build",
  clean: false, // all the scripts and what is in public/ go to the same folder
  format: "iife" as const,
  platform: "browser" as const,
  target: "chrome121",
  minify: !process.env.DEV,
  env: { DEV: Boolean(process.env.DEV) },
  dts: false,
  plugins: [cssAsText],
  deps: { alwaysBundle: [/./], onlyBundle: false as const },
  inputOptions: { resolve: { conditionNames: ["production", "browser", "import", "default"] } },
  outputOptions: { entryFileNames: "[name].js" },
});

// Every file has a browser of its own. More than three at a time get in each other's way at the video encoder.
const browserTests = (name: string) => ({
  test: {
    name,
    include: [`tests/${name}/**/*.test.ts`],
    testTimeout: 90_000,
    hookTimeout: 60_000,
    maxWorkers: 3,
    sequence: { groupOrder: 1 }, // after the unit tests
    expect: { poll: { timeout: 10_000, interval: 50 } },
  },
});

export default defineConfig({
  pack: [
    script("page", "page/main"),
    script("engine", "engine/page"),
    script("worker", "engine/worker"),
    script("capture", "capture"),
    { ...script("background", "background"), copy: { from: "public/**/*", to: "build", flatten: false } },
  ],
  fmt: { printWidth: 120 },
  test: {
    projects: [
      { test: { name: "unit", include: ["tests/unit/**/*.test.ts"] } },
      browserTests("extension"),
      // These need the internet and depend on somebody else's site: `vp run test:online`.
      ...(process.env.ONLINE ? [browserTests("online")] : []),
    ],
  },
});
