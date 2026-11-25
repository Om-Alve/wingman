import { readFileSync } from "node:fs";
import { inflateSync } from "node:zlib";
import type { QrImage } from "./scan";

const SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const BYTES_PER_PIXEL = 4;

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

// Reads the 8-bit, non-interlaced RGBA PNGs under fixtures/. Adapted from scripts/sim.mjs.
export function readRgbaPng(file: URL): QrImage {
  const png = readFileSync(file);
  if (!png.subarray(0, 8).equals(SIGNATURE)) throw new Error(`${file.pathname} is not a PNG`);
  let width = 0;
  let height = 0;
  const idat: Buffer[] = [];
  for (let offset = 8; offset < png.length; ) {
    const length = png.readUInt32BE(offset);
    const type = png.toString("ascii", offset + 4, offset + 8);
    const data = png.subarray(offset + 8, offset + 8 + length);
    offset += 12 + length;
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      const [bitDepth, colorType, , , interlace] = data.subarray(8, 13);
      if (bitDepth !== 8 || colorType !== 6 || interlace !== 0) {
        throw new Error(`unsupported PNG: depth ${bitDepth}, color ${colorType}`);
      }
    } else if (type === "IDAT") {
      idat.push(data);
    }
  }

  const stride = width * BYTES_PER_PIXEL;
  const raw = inflateSync(Buffer.concat(idat));
  const rgba = new Uint8ClampedArray(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const out = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= BYTES_PER_PIXEL ? (rgba[out + x - BYTES_PER_PIXEL] ?? 0) : 0;
      const b = y > 0 ? (rgba[out + x - stride] ?? 0) : 0;
      const c = x >= BYTES_PER_PIXEL && y > 0 ? (rgba[out + x - stride - BYTES_PER_PIXEL] ?? 0) : 0;
      const predicted = [0, a, b, (a + b) >> 1, paeth(a, b, c)][filter ?? 0];
      if (predicted === undefined) throw new Error(`bad PNG filter ${filter} on row ${y}`);
      rgba[out + x] = ((raw[y * (stride + 1) + 1 + x] ?? 0) + predicted) & 0xff;
    }
  }
  return { data: rgba, width, height };
}
