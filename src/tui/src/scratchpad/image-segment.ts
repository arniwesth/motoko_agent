import { probeImageBytes } from "../ui/blobs.js";
import { renderImageAsAnsi } from "./ascii-image.js";

/**
 * Max terminal rows a scratchpad image may occupy. Height is capped by clamping
 * the effective width — see {@link effectiveImageWidthCells}.
 */
export const SCRATCHPAD_IMAGE_MAX_ROWS = 48;

export interface ImageDimensions {
  widthPx: number;
  heightPx: number;
}

export interface CellDimensions {
  widthPx: number;
  heightPx: number;
}

export interface TerminalCapabilities {
  images: "kitty" | "iterm2" | null;
  trueColor: boolean;
  hyperlinks: boolean;
}

export interface ImageTheme {
  fallbackColor: (s: string) => string;
}

const DEFAULT_CELL_DIMENSIONS: CellDimensions = { widthPx: 9, heightPx: 18 };
const KITTY_CHUNK_SIZE = 4096;

let nextAllocatedImageId = 1;
let cachedCapabilities: TerminalCapabilities | null = null;
// Test seam: lets unit tests exercise both the image and fallback branches
// without a real image-capable terminal. `undefined` means "use the real
// detected capabilities".
let capabilitiesOverride: TerminalCapabilities | undefined;

export function __setCapabilitiesForTest(caps: TerminalCapabilities | undefined): void {
  capabilitiesOverride = caps;
}

export function resetCapabilitiesCache(): void {
  cachedCapabilities = null;
}

function detectCapabilities(): TerminalCapabilities {
  if (cachedCapabilities) return cachedCapabilities;
  const env = process.env;
  const term = (env.TERM ?? "").toLowerCase();
  const termProgram = (env.TERM_PROGRAM ?? "").toLowerCase();
  const colorterm = (env.COLORTERM ?? "").toLowerCase();

  let images: "kitty" | "iterm2" | null = null;
  if (
    env.KITTY_WINDOW_ID ||
    env.GHOSTTY_RESOURCES_DIR ||
    term.includes("kitty") ||
    termProgram === "ghostty" ||
    termProgram === "wezterm" ||
    env.WEZTERM_PANE
  ) {
    images = "kitty";
  } else if (termProgram === "iterm.app" || env.ITERM_SESSION_ID || termProgram === "mintty") {
    images = "iterm2";
  }

  const trueColor =
    colorterm === "truecolor" ||
    colorterm === "24bit" ||
    images !== null ||
    term.includes("256color") ||
    termProgram === "vscode";

  const hyperlinks = Boolean(env.WT_SESSION || images !== null || termProgram === "vscode");

  cachedCapabilities = { images, trueColor, hyperlinks };
  return cachedCapabilities;
}

function effectiveCapabilities(): TerminalCapabilities {
  return capabilitiesOverride ?? detectCapabilities();
}

export function getCellDimensions(): CellDimensions {
  return DEFAULT_CELL_DIMENSIONS;
}

function getImageDimensions(base64: string, mime: string): ImageDimensions | null {
  if (!base64) return null;
  try {
    const bytes = new Uint8Array(Buffer.from(base64, "base64"));
    const dims = probeImageBytes(bytes, mime);
    if (!dims || dims.width <= 0 || dims.height <= 0) return null;
    return { widthPx: dims.width, heightPx: dims.height };
  } catch {
    return null;
  }
}

function calculateImageRows(
  dims: ImageDimensions,
  widthCells: number,
  cellDims: CellDimensions = DEFAULT_CELL_DIMENSIONS,
): number {
  const cols = Math.max(1, Math.floor(widthCells));
  const cellW = cellDims.widthPx > 0 ? cellDims.widthPx : 9;
  const cellH = cellDims.heightPx > 0 ? cellDims.heightPx : 18;
  return Math.max(1, Math.ceil((cols * cellW * dims.heightPx) / (dims.widthPx * cellH)));
}

function allocateImageId(): number {
  const id = nextAllocatedImageId;
  nextAllocatedImageId = nextAllocatedImageId >= 0x7fffffff ? 1 : nextAllocatedImageId + 1;
  return id;
}

function imageFallback(mime: string, dims?: ImageDimensions, filename?: string): string {
  const name = filename ? ` ${filename}` : "";
  const size = dims ? `, ${dims.widthPx}x${dims.heightPx}` : "";
  return `[image${name} (${mime}${size})]`;
}

function encodeKittyImage(base64: string, cols: number, rows: number, imageId: number): string {
  const chunks: string[] = [];
  for (let i = 0; i < base64.length; i += KITTY_CHUNK_SIZE) {
    chunks.push(base64.slice(i, i + KITTY_CHUNK_SIZE));
  }
  if (chunks.length === 0) return "";
  if (chunks.length === 1) {
    return `\x1b_Ga=T,f=100,i=${imageId},c=${cols},r=${rows},q=2;${chunks[0]}\x1b\\`;
  }
  return chunks
    .map((chunk, idx) => {
      const more = idx < chunks.length - 1 ? 1 : 0;
      if (idx === 0) return `\x1b_Ga=T,f=100,i=${imageId},c=${cols},r=${rows},q=2,m=${more};${chunk}\x1b\\`;
      return `\x1b_Gm=${more};${chunk}\x1b\\`;
    })
    .join("");
}

function encodeIterm2Image(base64: string, cols: number, rows: number, filename?: string): string {
  const namePart = filename ? `;name=${Buffer.from(filename).toString("base64")}` : "";
  return `\x1b]1337;File=inline=1${namePart};width=${cols};height=${rows};preserveAspectRatio=1:${base64}\x07`;
}

/** True when a rendered line carries a Kitty APC or iTerm2 OSC 1337 graphics sequence. */
export function isImageLine(line: string): boolean {
  return line.includes("\x1b_G") || line.includes("\x1b]1337;File=");
}

/** Lightweight terminal-image holder for legacy/text-segment scratchpad rendering. */
export class TerminalImage {
  private readonly base64: string;
  private readonly mime: string;
  private readonly theme: ImageTheme;
  private readonly maxWidthCells: number;
  private readonly imageId: number;
  private readonly filename?: string;
  private readonly dims: ImageDimensions;

  constructor(
    base64: string,
    mime: string,
    theme: ImageTheme,
    options: { maxWidthCells: number; imageId: number; filename?: string },
    dims: ImageDimensions,
  ) {
    this.base64 = base64;
    this.mime = mime;
    this.theme = theme;
    this.maxWidthCells = Math.max(1, Math.floor(options.maxWidthCells));
    this.imageId = options.imageId;
    this.filename = options.filename;
    this.dims = dims;
  }

  getImageId(): number {
    return this.imageId;
  }

  render(width: number): string[] {
    const caps = effectiveCapabilities();
    const cols = Math.max(1, Math.min(Math.floor(width), this.maxWidthCells));
    const rows = calculateImageRows(this.dims, cols, getCellDimensions());

    if (caps.images === "kitty") {
      const seq = encodeKittyImage(this.base64, cols, rows, this.imageId);
      const lines = Array.from({ length: Math.max(0, rows - 1) }, () => "");
      lines.push(seq);
      return lines;
    }

    if (caps.images === "iterm2") {
      const seq = encodeIterm2Image(this.base64, cols, rows, this.filename);
      const lines = Array.from({ length: Math.max(0, rows - 1) }, () => "");
      lines.push(seq);
      return lines;
    }

    return [this.theme.fallbackColor(imageFallback(this.mime, this.dims, this.filename))];
  }
}

/**
 * Ordered piece of a scratchpad card body. Text segments carry already-rendered
 * (highlighted/dim) lines; image segments carry a `TerminalImage`
 * (rendered as real pixels by Kitty/iTerm2) or a text `fallback` when the
 * terminal can't draw images.
 */
export type ScratchpadSegment =
  | { kind: "text"; lines: string[] }
  | { kind: "image"; image: TerminalImage | null; fallback: string[] };

const DEFAULT_IMAGE_THEME: ImageTheme = { fallbackColor: (s) => s };

export interface MakeImageSegmentOptions {
  /** Cell width budget for the image (typically the card content width). */
  cardWidth: number;
  /** Max rows the image may occupy; defaults to {@link SCRATCHPAD_IMAGE_MAX_ROWS}. */
  maxRows?: number;
  /**
   * Stable Kitty image id. Pass the previous id when the underlying data
   * changed so Kitty *replaces* (not stacks). Omitted → a fresh id is allocated.
   */
  imageId?: number;
  /** Filename shown in the text fallback. */
  filename?: string;
  /**
   * Reuse an existing `TerminalImage` instance (same data) across re-renders so the
   * same Kitty id is redrawn in place rather than stacking a new image.
   */
  reuse?: TerminalImage | null;
  theme?: ImageTheme;
}

function fallbackLines(mime: string, dims: ImageDimensions | null, filename?: string): string[] {
  return [imageFallback(mime, dims ?? undefined, filename)];
}

/**
 * Clamp the effective `maxWidthCells` so the rendered image never exceeds
 * `maxRows`. Shrinking width preserves aspect ratio automatically because rows
 * track width.
 */
export function effectiveImageWidthCells(
  dims: ImageDimensions | null,
  cardWidth: number,
  maxRows: number,
): number {
  const width = Math.max(1, Math.floor(cardWidth));
  if (!dims || dims.widthPx <= 0 || dims.heightPx <= 0) return width;
  const rows = calculateImageRows(dims, width, getCellDimensions());
  if (rows <= maxRows) return width;
  return Math.max(1, Math.floor((width * maxRows) / rows));
}

/**
 * Build a {@link ScratchpadSegment} for an image bundle. Never throws: SVG, missing
 * data, undecodable data, and non-image-capable terminals all yield a text
 * `fallback` segment.
 */
export function makeImageSegment(
  base64: string,
  mime: string,
  opts: MakeImageSegmentOptions,
): ScratchpadSegment {
  const theme = opts.theme ?? DEFAULT_IMAGE_THEME;
  const maxRows = opts.maxRows ?? SCRATCHPAD_IMAGE_MAX_ROWS;

  // Reuse path: hand back the TerminalImage we already built for this data so the
  // same Kitty id is redrawn in place (no stacking).
  if (opts.reuse) {
    return { kind: "image", image: opts.reuse, fallback: [] };
  }

  const dims = base64 ? getImageDimensions(base64, mime) : null;

  // SVG is vector (Kitty/iTerm2 want raster); missing/empty data has nothing to
  // draw. Both keep the text fallback.
  if (!base64 || mime === "image/svg+xml") {
    return { kind: "image", image: null, fallback: fallbackLines(mime, dims, opts.filename) };
  }

  const caps = effectiveCapabilities();
  if (!caps.images) {
    // No graphics protocol, but a true-colour terminal (VS Code, xterm-256color)
    // can still show colour half-block art instead of a bare text placeholder.
    if (caps.trueColor) {
      const art = renderImageAsAnsi(base64, mime, opts.cardWidth, maxRows, getCellDimensions());
      if (art && art.length > 0) {
        return { kind: "image", image: null, fallback: art };
      }
    }
    return { kind: "image", image: null, fallback: fallbackLines(mime, dims, opts.filename) };
  }

  // Undecodable / unprobeable data → fallback rather than risk emitting a broken
  // graphics sequence. Valid PNG/JPEG/GIF/WebP (what matplotlib/PIL emit) probe
  // cleanly here.
  if (!dims) {
    return { kind: "image", image: null, fallback: fallbackLines(mime, null, opts.filename) };
  }

  try {
    const maxWidthCells = effectiveImageWidthCells(dims, opts.cardWidth, maxRows);
    const imageId = opts.imageId ?? allocateImageId();
    const image = new TerminalImage(
      base64,
      mime,
      theme,
      { maxWidthCells, imageId, filename: opts.filename },
      dims,
    );
    return { kind: "image", image, fallback: fallbackLines(mime, dims, opts.filename) };
  } catch {
    return { kind: "image", image: null, fallback: fallbackLines(mime, dims, opts.filename) };
  }
}

/**
 * Human-readable label of the detected inline-image protocol, for a one-line
 * startup log (e.g. `kitty`, `iterm2`, or `none (text fallback)`).
 */
export function scratchpadImageCapabilityLabel(
  caps: TerminalCapabilities = effectiveCapabilities(),
): string {
  switch (caps.images) {
    case "kitty":
      return "kitty";
    case "iterm2":
      return "iterm2";
    default:
      return caps.trueColor ? "ANSI half-block art" : "none (text fallback)";
  }
}

/**
 * Escape sequence that purges all Kitty graphics images, or `null` when the
 * terminal isn't Kitty (iTerm2 repaints inline and needs no purge; non-capable
 * terminals never drew anything). Emit once on process exit so scratchpad plots don't
 * linger in the user's terminal.
 */
export function scratchpadImageExitSequence(
  caps: TerminalCapabilities = effectiveCapabilities(),
): string | null {
  return caps.images === "kitty" ? "\x1b_Ga=d,d=A,q=2\x1b\\" : null;
}
