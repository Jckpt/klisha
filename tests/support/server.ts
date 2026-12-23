import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";

const TYPES: Record<string, string> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".m3u8": "application/vnd.apple.mpegurl",
  ".mov": "video/quicktime",
  ".mp4": "video/mp4",
  ".ts": "video/mp2t",
  ".webm": "video/webm",
};

/** Serves a folder on a free port, with byte ranges, which players need for jumping in a film. */
export async function serve(folder: string) {
  const server = http.createServer((request, response) => {
    const { pathname } = new URL(request.url!, "http://localhost");
    const file = path.join(folder, path.normalize(decodeURIComponent(pathname)));
    const stat = file.startsWith(folder) && fs.statSync(file, { throwIfNoEntry: false });
    if (!stat || stat.isDirectory()) return response.writeHead(404).end();

    const range = /bytes=(\d+)-(\d*)/.exec(request.headers.range ?? "");
    const start = range ? Number(range[1]) : 0;
    const end = range?.[2] ? Math.min(Number(range[2]), stat.size - 1) : stat.size - 1;
    response.writeHead(range ? 206 : 200, {
      "Accept-Ranges": "bytes",
      "Content-Length": end - start + 1,
      "Content-Type": TYPES[path.extname(file)] ?? "application/octet-stream",
      ...(range && { "Content-Range": `bytes ${start}-${end}/${stat.size}` }),
    });
    // LAG is how many milliseconds away the server is, as one on the internet would be.
    setTimeout(() => fs.createReadStream(file, { start, end }).pipe(response), Number(process.env.LAG ?? 0));
  });
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  return { port: (server.address() as AddressInfo).port, close: () => server.close() };
}
