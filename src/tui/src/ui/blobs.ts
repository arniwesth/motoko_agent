// src/tui/src/ui/blobs.ts
//
// Content-addressed image blob registration for @oh-my-pi/pi-tui.
// Both Tern's native TSP renderer (`b` verb) and the ANSI terminal backend
// (Kitty/SIXEL/iTerm2) read registered blobs by SHA-256 id.

import * as fs from "node:fs";
import * as path from "node:path";
import { registerBlob } from "@oh-my-pi/pi-tui/native/blobs";
import {
  MOTOKO_HEADER_PNG_BASE64,
  MOTOKO_HEADER_PNG_HEIGHT,
  MOTOKO_HEADER_PNG_WIDTH,
} from "./assets/motoko-header.js";

export interface RegisteredImageBlob {
  readonly blob: string;
  readonly mime: string;
  readonly width?: number;
  readonly height?: number;
}

/** Probe pixel dimensions from raw PNG, JPEG, GIF, or WebP header bytes. */
export function probeImageBytes(bytes: Uint8Array, mime: string): { width: number; height: number } | null {
  if (bytes.length < 16) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // PNG: 8-byte signature + IHDR chunk (width at offset 16, height at offset 20)
  if (
    mime === "image/png" ||
    (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47)
  ) {
    if (bytes.length >= 24) {
      const width = view.getUint32(16, false);
      const height = view.getUint32(20, false);
      if (width > 0 && height > 0) return { width, height };
    }
    return null;
  }

  // GIF: "GIF87a" or "GIF89a", little-endian width/height at offsets 6 and 8
  if (
    mime === "image/gif" ||
    (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46)
  ) {
    const width = view.getUint16(6, true);
    const height = view.getUint16(8, true);
    if (width > 0 && height > 0) return { width, height };
    return null;
  }

  // JPEG: scan SOF0/SOF2 markers
  if (mime === "image/jpeg" || (bytes[0] === 0xff && bytes[1] === 0xd8)) {
    let i = 2;
    while (i + 9 < bytes.length) {
      if (bytes[i] !== 0xff) break;
      const marker = bytes[i + 1]!;
      if (marker === 0xc0 || marker === 0xc2) {
        const height = view.getUint16(i + 5, false);
        const width = view.getUint16(i + 7, false);
        if (width > 0 && height > 0) return { width, height };
        return null;
      }
      const len = view.getUint16(i + 2, false);
      if (len < 2) break;
      i += 2 + len;
    }
    return null;
  }

  // WebP: "RIFF....WEBP"
  if (
    bytes.length >= 30 &&
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) {
    // VP8X extended header
    if (bytes[12] === 0x56 && bytes[13] === 0x50 && bytes[14] === 0x38 && bytes[15] === 0x58) {
      const width = 1 + (bytes[24]! | (bytes[25]! << 8) | (bytes[26]! << 16));
      const height = 1 + (bytes[27]! | (bytes[28]! << 8) | (bytes[29]! << 16));
      return { width, height };
    }
  }

  return null;
}

/**
 * Register a scratchpad image display bundle (inline base64 or artifact file path)
 * in @oh-my-pi/pi-tui's content-addressed blob store. Returns null if unreadable or SVG.
 */
export function registerScratchpadImage(
  data: unknown,
  mime = "image/png",
  cwd: string = process.cwd(),
): RegisteredImageBlob | null {
  if (mime === "image/svg+xml") return null;

  let bytes: Uint8Array | null = null;
  if (typeof data === "string" && data.trim().length > 0) {
    try {
      bytes = new Uint8Array(Buffer.from(data.trim(), "base64"));
    } catch {
      return null;
    }
  } else if (data && typeof data === "object") {
    const rec = data as Record<string, unknown>;
    if (typeof rec.base64 === "string" && rec.base64.trim().length > 0) {
      try {
        bytes = new Uint8Array(Buffer.from(rec.base64.trim(), "base64"));
      } catch {
        return null;
      }
    } else if (typeof rec.path === "string" && rec.path.trim().length > 0) {
      const candidate = path.isAbsolute(rec.path) ? rec.path : path.resolve(cwd, rec.path);
      try {
        if (fs.existsSync(candidate)) {
          bytes = new Uint8Array(fs.readFileSync(candidate));
        }
      } catch {
        return null;
      }
    }
  }

  if (!bytes || bytes.length === 0) return null;
  const dims = probeImageBytes(bytes, mime);
  const blob = registerBlob(bytes, mime);
  return {
    blob,
    mime,
    width: dims?.width,
    height: dims?.height,
  };
}

let cachedHeaderBlob: RegisteredImageBlob | null | undefined;

/**
 * Register Motoko's bundled header portrait PNG in @oh-my-pi/pi-tui's
 * content-addressed blob store (once per process) for native Tern rendering.
 */
export function getMotokoHeaderBlob(): RegisteredImageBlob | null {
  if (cachedHeaderBlob !== undefined) return cachedHeaderBlob;
  try {
    const bytes = new Uint8Array(Buffer.from(MOTOKO_HEADER_PNG_BASE64, "base64"));
    const blob = registerBlob(bytes, "image/png");
    cachedHeaderBlob = {
      blob,
      mime: "image/png",
      width: MOTOKO_HEADER_PNG_WIDTH,
      height: MOTOKO_HEADER_PNG_HEIGHT,
    };
  } catch {
    cachedHeaderBlob = null;
  }
  return cachedHeaderBlob;
}
