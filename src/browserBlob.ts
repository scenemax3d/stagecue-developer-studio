import { appleMobilePlayback } from "./audioOutput";

export type StoredBlob = Blob | { bytes: ArrayBuffer; type: string };

// WebKit can reject IndexedDB transactions containing file-backed Blobs.
export async function browserBlob(blob: Blob): Promise<StoredBlob> {
  return appleMobilePlayback ? { bytes: await blob.arrayBuffer(), type: blob.type } : blob;
}

export function restoreBlob(stored: StoredBlob): Blob {
  return stored instanceof Blob ? stored : new Blob([stored.bytes], { type: stored.type });
}
