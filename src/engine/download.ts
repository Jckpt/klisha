export interface Download { file: Blob; name: string; ask: boolean }

/** Saves a file. Done only when the file is, for a place is chosen later and the address has to last until then. */
export async function download({ file, name, ask }: Download) {
  const url = URL.createObjectURL(file);
  try {
    const id = await chrome.downloads.download({ url, filename: name, saveAs: ask });
    for (;;) {
      const [d] = await chrome.downloads.search({ id });
      if (!d || d.state === "complete") return;
      if (d.state === "interrupted") throw new Error(d.error || "interrupted");
      await new Promise((r) => setTimeout(r, 200));
    }
  } finally { URL.revokeObjectURL(url); }
}
