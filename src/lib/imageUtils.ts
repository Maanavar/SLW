import type { PhotoUpload } from '@/types';

export interface PreparedPhoto extends PhotoUpload {
  previewUrl: string;
}

const MAX_SOURCE_BYTES = 30 * 1024 * 1024;

// 1600px keeps handwriting legible for Claude while staying near 200-400 KB as JPEG,
// well under the API's 2 MB request limit.
export async function preparePhotoForUpload(
  file: File,
  maxEdge = 1600,
  quality = 0.8
): Promise<PreparedPhoto> {
  if (file.size > MAX_SOURCE_BYTES) {
    throw new Error('This photo is larger than 30 MB. Take a normal camera photo instead.');
  }
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    throw new Error('This file could not be opened as a photo. Use a JPG or PNG photo.');
  }
  try {
    const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
    const width = Math.round(bitmap.width * scale);
    const height = Math.round(bitmap.height * scale);

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Could not prepare the photo on this device.');
    context.drawImage(bitmap, 0, 0, width, height);

    const previewUrl = canvas.toDataURL('image/jpeg', quality);
    const dataBase64 = previewUrl.slice(previewUrl.indexOf(',') + 1);
    return { mediaType: 'image/jpeg', dataBase64, previewUrl };
  } finally {
    bitmap.close();
  }
}

export function photoDataUrl(mimeType: string, dataBase64: string): string {
  return `data:${mimeType};base64,${dataBase64}`;
}
