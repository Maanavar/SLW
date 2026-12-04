import path from 'node:path';
import { Jimp } from 'jimp';
import { createWorker, type Worker } from 'tesseract.js';

// Bundled language data, so the server never downloads it (works offline and in Docker).
const LANG_PATH = path.join(
  path.dirname(require.resolve('@tesseract.js-data/eng/package.json')),
  '4.0.0_best_int'
);

// Photos arrive sideways or upside down; these are the turns tried, most common first.
const ROTATIONS = [0, 270, 180, 90] as const;

// The DC number is printed after the header "Authorized dealer for Mahindra & Mahindra".
// Anchoring on that header keeps the pincode on the address line ("641 652") from matching.
const DC_AFTER_HEADER = /mahindra\s*[&8]?\s*mahindra\W{0,4}(\d{3,5})\b/i;
const DC_ON_DEALER_LINE = /authori[sz]ed\s+dealer[^\n]*?(\d{3,5})\s*$/im;

export function extractDcNumberFromOcrText(text: string): string | null {
  const match = text.match(DC_AFTER_HEADER) ?? text.match(DC_ON_DEALER_LINE);
  return match ? match[1] : null;
}

let workerPromise: Promise<Worker> | null = null;
let queue: Promise<unknown> = Promise.resolve();

function getWorker(): Promise<Worker> {
  if (!workerPromise) {
    workerPromise = createWorker('eng', undefined, {
      langPath: LANG_PATH,
      gzip: true,
      cacheMethod: 'none',
    }).catch((error: unknown) => {
      workerPromise = null;
      throw error;
    });
  }
  return workerPromise;
}

// One worker, one image at a time: concurrent scans wait their turn instead of
// each loading their own copy of the language model.
function runExclusive<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(task, task);
  queue = run.catch(() => undefined);
  return run;
}

export interface OfflineDcRead {
  dcNo: string | null;
  rotation: number | null;
}

export async function readDcNumberOffline(image: Buffer): Promise<OfflineDcRead> {
  return runExclusive(async () => {
    const worker = await getWorker();
    const source = await Jimp.read(image);

    for (const rotation of ROTATIONS) {
      const candidate = source.clone();
      if (rotation) candidate.rotate(rotation);
      candidate.greyscale().contrast(0.3);
      const buffer = await candidate.getBuffer('image/png');
      const { data } = await worker.recognize(buffer);
      const dcNo = extractDcNumberFromOcrText(data.text);
      if (dcNo) return { dcNo, rotation };
    }
    return { dcNo: null, rotation: null };
  });
}

export async function shutdownOfflineOcr(): Promise<void> {
  if (!workerPromise) return;
  const worker = await workerPromise.catch(() => null);
  workerPromise = null;
  await worker?.terminate();
}
