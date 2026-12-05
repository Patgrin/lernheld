// Erzeugt die App-Icons (PNG) ohne externe Abhängigkeiten: Farbverlauf + Stern + Buch.
import { deflateSync } from 'node:zlib';
import { writeFileSync } from 'node:fs';

function crc32(buf) {
  let c, crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(w, h, rgba) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) { raw[y * (w * 4 + 1)] = 0; rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4); }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
function inPoly(x, y, pts) {
  let c = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i], [xj, yj] = pts[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}
const star = [];
for (let i = 0; i < 10; i++) {
  const r = i % 2 ? 0.17 : 0.36, a = -Math.PI / 2 + (i * Math.PI) / 5;
  star.push([0.5 + r * Math.cos(a), 0.44 + r * Math.sin(a)]);
}
// aufgeschlagenes Buch unter dem Stern
const bookL = [[0.2, 0.74], [0.5, 0.8], [0.5, 0.9], [0.2, 0.84]];
const bookR = [[0.8, 0.74], [0.5, 0.8], [0.5, 0.9], [0.8, 0.84]];

function draw(size, { rounded = true } = {}) {
  const buf = Buffer.alloc(size * size * 4);
  const ss = 4;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    let r = 0, g = 0, b = 0, a = 0;
    for (let sy = 0; sy < ss; sy++) for (let sx = 0; sx < ss; sx++) {
      const u = (x + (sx + 0.5) / ss) / size, v = (y + (sy + 0.5) / ss) / size;
      // abgerundetes Quadrat
      const rad = 0.22, cx = Math.min(Math.max(u, rad), 1 - rad), cy = Math.min(Math.max(v, rad), 1 - rad);
      const inside = !rounded || Math.hypot(u - cx, v - cy) <= rad;
      if (!inside) continue;
      let cr = 79 + (139 - 79) * v, cg = 70 + (92 - 70) * v, cb = 229 + (246 - 229) * u; // Indigo -> Violett
      if (inPoly(u, v, star)) { cr = 255; cg = 205; cb = 60; }
      else if (inPoly(u, v, bookL) || inPoly(u, v, bookR)) { cr = 255; cg = 255; cb = 255; }
      r += cr; g += cg; b += cb; a += 255;
    }
    const n = ss * ss, i = (y * size + x) * 4;
    const cov = a / 255;
    buf[i] = cov ? r / cov : 0; buf[i + 1] = cov ? g / cov : 0; buf[i + 2] = cov ? b / cov : 0; buf[i + 3] = a / n;
  }
  return png(size, size, buf);
}
const out = process.argv[2] ?? 'app/icons';
writeFileSync(`${out}/icon-192.png`, draw(192));
writeFileSync(`${out}/icon-512.png`, draw(512));
writeFileSync(`${out}/icon-maskable-512.png`, draw(512, { rounded: false }));
writeFileSync(`${out}/apple-touch-icon.png`, draw(180, { rounded: false }));
console.log('Icons erzeugt in', out);
