import type { ExportFileWriteResult } from '../../shared/export-bridge.js';

async function layout(xml: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const worker = new Worker(new URL('./score.worker.ts', import.meta.url), {
    type: 'module',
  });
  const listeners = new AbortController();
  try {
    return await new Promise<Blob[]>((resolve, reject) => {
      const fail = () => {
        reject(new Error('Failed to lay out the score.'));
      };
      worker.onerror = fail;
      worker.onmessageerror = fail;
      worker.onmessage = ({ data }: MessageEvent<Blob[] | null>) => {
        if (data?.length) resolve(data);
        else fail();
      };
      signal?.addEventListener('abort', fail, {
        once: true,
        signal: listeners.signal,
      });
      worker.postMessage(xml);
    });
  } finally {
    listeners.abort();
    worker.terminate();
  }
}

export async function printScore(
  xml: string,
  print: () => Promise<ExportFileWriteResult>,
  signal?: AbortSignal,
): Promise<ExportFileWriteResult> {
  const sheet = document.createElement('div');
  sheet.className = 'score-print';
  const urls: string[] = [];
  try {
    const pages = await layout(xml, signal);
    const title =
      new DOMParser()
        .parseFromString(xml, 'application/xml')
        .querySelector('work-title')?.textContent ?? 'Untitled';
    const ready = pages.map((page, index) => {
      const section = document.createElement('section');
      const heading = document.createElement('h1');
      heading.textContent = title;
      const footer = document.createElement('footer');
      footer.textContent = `${String(index + 1)} / ${String(pages.length)}`;
      // Load the engraving as an image, never as active SVG markup in the application.
      const img = new Image();
      const url = URL.createObjectURL(page);
      urls.push(url);
      img.src = url;
      section.append(heading, img, footer);
      sheet.append(section);
      return img.decode();
    });
    await Promise.all(ready);
    signal?.throwIfAborted();
    document.body.append(sheet);
    return await print();
  } finally {
    sheet.remove();
    for (const url of urls) URL.revokeObjectURL(url);
  }
}
