import { createHash } from "node:crypto";
import { z } from "zod";

export function thumbnailObjectKey(prefix: string, itemID: string, objectKey: string): string {
  const digest = createHash("sha256").update(JSON.stringify([itemID, objectKey])).digest("hex");
  return `${prefix.replace(/\/$/, "")}/thumbnails/${digest}.jpg`;
}

export const thumbnailJPEGSchema = z.string().min(4).max(180_000).regex(/^[A-Za-z0-9+/]+={0,2}$/)
  .refine((jpeg) => validThumbnail(Buffer.from(jpeg, "base64")), "invalid thumbnail");

export const thumbnailQuerySchema = z.object({
  path: z.string().min(1).max(4096),
});

export const publishThumbnailSchema = z.object({
  objectKey: z.string().min(1).max(2048),
  jpeg: z.string().min(4).max(180_000).regex(/^[A-Za-z0-9+/]+={0,2}$/),
});

export function validThumbnail(data: Buffer): boolean {
  if (data.length > 128 * 1024 || data.length < 4 || data.readUInt16BE(0) !== 0xffd8 || data.readUInt16BE(data.length - 2) !== 0xffd9) return false;
  for (let offset = 2; offset + 4 < data.length;) {
    if (data[offset] !== 0xff) return false;
    const marker = data[offset + 1]!;
    if (marker === 0xff) { offset++; continue; }
    const length = data.readUInt16BE(offset + 2);
    if (length < 2 || offset + 2 + length > data.length) return false;
    if ([0xc0, 0xc1, 0xc2].includes(marker)) {
      if (length < 8) return false;
      const height = data.readUInt16BE(offset + 5);
      const width = data.readUInt16BE(offset + 7);
      return width > 0 && height > 0 && width <= 640 && height <= 640;
    }
    offset += length + 2;
  }
  return false;
}
