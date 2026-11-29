// Writes the plugin's Even Hub icon, apps/glasses/icon.png, from the grid below. Even Hub takes a
// 24x24 PNG whose every visible pixel is opaque #F4F4F4 and part of a 2x2 block, so the mark is
// drawn on a 12x12 grid: a wing of three feathers, each a line of text on the lens.
//
//   node scripts/icon.mjs [--preview <file.png>]
//
// --preview also writes the mark large, in the lens's green on the site's ground, to look at.
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

const MARK = [
  "..##########",
  ".###########",
  "############",
  "............",
  "....########",
  "...#########",
  "..##########",
  "............",
  "......######",
  ".....#######",
  "....########",
  "............",
];
const GRID = 12;
const HUB_INK = [0xf4, 0xf4, 0xf4, 0xff];
const LENS_GREEN = [0x46, 0xec, 0x7c, 0xff];
const GROUND = [0x08, 0x0b, 0x09, 0xff];
const CLEAR = [0, 0, 0, 0];

const TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

/** @param {Buffer} bytes */
function crc32(bytes) {
  let c = 0xffffffff;
  for (const byte of bytes) c = /** @type {number} */ (TABLE[(c ^ byte) & 0xff]) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * @param {string} type
 * @param {Buffer} data
 */
function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const head = Buffer.alloc(4);
  head.writeUInt32BE(data.length);
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE(crc32(body));
  return Buffer.concat([head, body, tail]);
}

/**
 * An RGBA PNG of the mark: each grid cell is `cell` pixels square, inside `margin` cells of `off`.
 * @param {{ cell: number; margin: number; on: number[]; off: number[] }} options
 */
function png({ cell, margin, on, off }) {
  const size = (GRID + 2 * margin) * cell;
  const rows = [];
  for (let y = 0; y < size; y++) {
    const row = [0];
    for (let x = 0; x < size; x++) {
      const lit = MARK[Math.floor(y / cell) - margin]?.[Math.floor(x / cell) - margin] === "#";
      row.push(...(lit ? on : off));
    }
    rows.push(Buffer.from(row));
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.concat(rows))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const icon = fileURLToPath(new URL("../icon.png", import.meta.url));
writeFileSync(icon, png({ cell: 2, margin: 0, on: HUB_INK, off: CLEAR }));
console.log(`icon: wrote ${icon}`);
const at = process.argv.indexOf("--preview");
const preview = at > 0 ? process.argv[at + 1] : undefined;
if (preview !== undefined) {
  writeFileSync(preview, png({ cell: 64, margin: 2, on: LENS_GREEN, off: GROUND }));
  console.log(`icon: wrote ${preview}`);
}
