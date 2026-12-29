// Generates the local extension icons (no remote assets). Deterministic, dependency-free PNG writer.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'src', 'assets', 'icons');
fs.mkdirSync(outDir, { recursive: true });

function crc32(buf) {
  let c;
  const table = [];
  for (let n = 0; n < 256; n++) {
    c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  let crc = 0xffffffff;
  for (const b of buf) crc = table[(crc ^ b) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

function png(size) {
  const rows = [];
  const s = size / 128;
  for (let y = 0; y < size; y++) {
    const row = Buffer.alloc(1 + size * 4);
    row[0] = 0;
    for (let x = 0; x < size; x++) {
      const px = (x + 0.5) / s;
      const py = (y + 0.5) / s;
      let r = 11, g = 18, b = 32, a = 0;
      // rounded rectangle background (radius 26)
      const cx = Math.min(Math.max(px, 26), 102);
      const cy = Math.min(Math.max(py, 26), 102);
      const dCorner = Math.hypot(px - cx, py - cy);
      if (dCorner <= 26) {
        a = 255;
        const t = Math.min(1, (px + py) / 256);
        r = Math.round(11 + 16 * t);
        g = Math.round(18 + 10 * t);
        b = Math.round(32 + 54 * t);
      }
      // Q ring
      const dx = px - 60, dy = py - 56;
      const dist = Math.hypot(dx, dy);
      const ring = dist <= 32 && dist >= 21;
      // tail from (79,76) to (98,97)
      const ax = 79, ay = 77, bx = 99, by = 97;
      const vx = bx - ax, vy = by - ay;
      const t = Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / (vx * vx + vy * vy)));
      const tailDist = Math.hypot(px - (ax + t * vx), py - (ay + t * vy));
      const tail = tailDist <= 6.5;
      if (ring || tail) {
        if (a > 0) {
          r = 124 + Math.round(20 * (1 - t));
          g = 92 + Math.round(22 * (1 - t));
          b = 255;
        } else {
          a = 255; r = 124; g = 92; b = 255;
        }
      }
      const o = 1 + x * 4;
      row[o] = r; row[o + 1] = g; row[o + 2] = b; row[o + 3] = a;
    }
    rows.push(row);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(Buffer.concat(rows), { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

for (const size of [16, 32, 48, 128]) {
  const file = path.join(outDir, `icon-${size}.png`);
  fs.writeFileSync(file, png(size));
  console.log('wrote', path.relative(root, file));
}
