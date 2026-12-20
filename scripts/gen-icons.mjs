// 앱 아이콘 PNG 생성(외부 의존성 없음): 열린 고리 + 초록 점 로고를 직접 래스터화한다.
// 사용: npm run icons
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'public', 'icons');
mkdirSync(out, { recursive: true });

const BG = [0x14, 0x17, 0x1a];
const RING = [0xf6, 0xf5, 0xf1];
const DOT = [0x46, 0xc5, 0x92];

// 로고 기하(32 단위): 중심 (16,16), 반지름 11, 두께 5, 틈 −24.8°~0°, 끝점 (27,16)에 점
const R = 11;
const HW = 2.5;
const GAP_FROM = (-24.8 * Math.PI) / 180;
const START = [16 + R * Math.cos(GAP_FROM), 16 + R * Math.sin(GAP_FROM)];
const END = [27, 16];

function ringDist(x, y) {
  const dx = x - 16;
  const dy = y - 16;
  const a = Math.atan2(dy, dx);
  const inGap = a > GAP_FROM && a < 0;
  if (!inGap) return Math.abs(Math.hypot(dx, dy) - R);
  return Math.min(Math.hypot(x - START[0], y - START[1]), Math.hypot(x - END[0], y - END[1]));
}

function render(size, { scale, rounded }) {
  const px = new Uint8Array(size * size * 4);
  const SS = 4;
  const unit = (size * scale) / 32; // 픽셀 / 로고 단위
  const off = (size - 32 * unit) / 2;
  const rad = rounded ? size * 0.225 : 0;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let bgA = 0;
      let ringA = 0;
      let dotA = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const fx = x + (sx + 0.5) / SS;
          const fy = y + (sy + 0.5) / SS;
          // 둥근 모서리 배경
          let inside = true;
          if (rad) {
            const cx = Math.min(Math.max(fx, rad), size - rad);
            const cy = Math.min(Math.max(fy, rad), size - rad);
            inside = Math.hypot(fx - cx, fy - cy) <= rad;
          }
          if (!inside) continue;
          bgA++;
          const lx = (fx - off) / unit;
          const ly = (fy - off) / unit;
          if (Math.hypot(lx - END[0], ly - END[1]) <= HW) dotA++;
          else if (ringDist(lx, ly) <= HW) ringA++;
        }
      }
      const n = SS * SS;
      const b = bgA / n;
      const r = ringA / n;
      const d = dotA / n;
      const i = (y * size + x) * 4;
      if (b === 0) continue;
      const mix = (c) => Math.round((BG[c] * (b - r - d) + RING[c] * r + DOT[c] * d) / b);
      px[i] = mix(0);
      px[i + 1] = mix(1);
      px[i + 2] = mix(2);
      px[i + 3] = Math.round(b * 255);
    }
  }
  return px;
}

const CRC = new Int32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});
function crc32(buf) {
  let c = -1;
  for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(size, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    Buffer.from(rgba.buffer, y * size * 4, size * 4).copy(raw, y * (size * 4 + 1) + 1);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const jobs = [
  ['icon-192.png', 192, { scale: 0.6, rounded: true }],
  ['icon-512.png', 512, { scale: 0.6, rounded: true }],
  ['icon-maskable-512.png', 512, { scale: 0.48, rounded: false }],
  ['apple-touch-icon.png', 180, { scale: 0.56, rounded: false }],
];
for (const [name, size, opt] of jobs) {
  writeFileSync(join(out, name), png(size, render(size, opt)));
  console.log('wrote', name);
}
