"use client";

import { readJpegInfo, swapsAxes } from "../jpeg";

function canvas(w: number, h: number) {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d");
  if (!ctx) throw new Error("Your browser couldn't process the image.");
  return { c, ctx };
}

async function decode(file: Blob): Promise<{ src: CanvasImageSource; w: number; h: number; close: () => void }> {
  try {
    const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
    return { src: bmp, w: bmp.width, h: bmp.height, close: () => bmp.close() };
  } catch {
    const url = URL.createObjectURL(file);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      return { src: img, w: img.naturalWidth, h: img.naturalHeight, close: () => {} };
    } finally {
      URL.revokeObjectURL(url);
    }
  }
}

// Standard EXIF orientation transforms (w/h = drawn source size).
function applyOrientation(ctx: CanvasRenderingContext2D, o: number, w: number, h: number) {
  const t: Record<number, [number, number, number, number, number, number]> = {
    2: [-1, 0, 0, 1, w, 0],
    3: [-1, 0, 0, -1, w, h],
    4: [1, 0, 0, -1, 0, h],
    5: [0, 1, 1, 0, 0, 0],
    6: [0, 1, -1, 0, h, 0],
    7: [0, -1, -1, 0, h, w],
    8: [0, -1, 1, 0, 0, w],
  };
  if (t[o]) ctx.transform(...t[o]);
}

/**
 * Decodes the photo upright. Modern browsers apply EXIF rotation themselves;
 * if one didn't (decoded size still equals the stored, unrotated size of a
 * sideways photo) we rotate manually. Drawn straight at `maxSide`, so a phone
 * never handles a bigger canvas than it needs.
 */
async function loadUpright(file: Blob, maxSide: number): Promise<HTMLCanvasElement> {
  let decoded;
  try {
    decoded = await decode(file);
  } catch {
    throw new Error("Couldn't read this image. Try a JPEG or PNG, or take a new photo.");
  }
  let orientation = 1;
  if (file.type === "image/jpeg" || file.type === "") {
    const info = readJpegInfo(await file.slice(0, 256 * 1024).arrayBuffer());
    if (info && swapsAxes(info.orientation) && info.width !== info.height &&
        decoded.w === info.width && decoded.h === info.height) {
      orientation = info.orientation;
    }
  }
  const scale = Math.min(1, maxSide / Math.max(decoded.w, decoded.h));
  const dw = Math.max(1, Math.round(decoded.w * scale));
  const dh = Math.max(1, Math.round(decoded.h * scale));
  const swap = swapsAxes(orientation);
  const { c, ctx } = canvas(swap ? dh : dw, swap ? dw : dh);
  ctx.imageSmoothingQuality = "high";
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, c.width, c.height);
  applyOrientation(ctx, orientation, dw, dh);
  ctx.drawImage(decoded.src, 0, 0, dw, dh);
  decoded.close();
  return c;
}

/** Upright JPEG, `maxSide` px at most on its long side. */
export async function compressImage(file: Blob, maxSide = 1024, quality = 0.9): Promise<Blob> {
  const c = await loadUpright(file, maxSide);
  const blob = await new Promise<Blob | null>((resolve) => c.toBlob(resolve, "image/jpeg", quality));
  c.width = c.height = 0; // free its memory now
  if (!blob) throw new Error("Couldn't compress the image.");
  return blob;
}
