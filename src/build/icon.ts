// Ícone da extensão, gerado no build (sem dependência de canvas): quadrado arredondado azul-tinta com as
// barras de onda do logo, desenhado com supersampling 4x e codificado num PNG mínimo. Só Node.
//
// O de 128 é também o ícone da Chrome Web Store, que pede a arte em 96×96 num quadro de 128×128 com 16 px de
// margem transparente em cada lado (https://developer.chrome.com/docs/webstore/images). Os pequenos (16, 32,
// 48) vão na barra de ferramentas e no chrome://extensions e ocupam o quadro inteiro.
import { crc32, deflateSync } from 'node:zlib';

/** Tamanho do ícone → margem transparente em cada lado, em px. */
export const ICON_SIZES: ReadonlyArray<readonly [size: number, inset: number]> = [
  [16, 0],
  [32, 0],
  [48, 0],
  [128, 16],
];

const BARS: ReadonlyArray<readonly [cx: number, h: number]> = [[0.22, 0.10], [0.36, 0.34], [0.50, 0.58], [0.64, 0.26], [0.78, 0.10]];
const BAR_W = 0.085;
const RADIUS = 0.22;
const BG = [0x2f, 0x4b, 0x7c];
const SS = 4;

/** RGBA (size × size × 4) do ícone, com a arte em (size − 2·inset)² no centro e a margem transparente. */
export function iconPixels(size: number, inset = 0): Buffer {
  const art = size - 2 * inset;
  if (!Number.isInteger(size) || !Number.isInteger(inset) || inset < 0 || art <= 0) {
    throw new RangeError(`ícone ${size} com margem ${inset} não cabe`);
  }
  const n = art * SS;
  const px = Buffer.alloc(size * size * 4);
  for (let y = 0; y < art; y++) {
    for (let x = 0; x < art; x++) {
      let bg = 0, fg = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const u = (x * SS + sx + 0.5) / n, v = (y * SS + sy + 0.5) / n;
          if (!insideRounded(u, v, RADIUS)) continue;
          bg++;
          for (const [cx, h] of BARS) {
            // cápsula vertical: distância até o segmento central menor que meia largura
            const dy = Math.max(0, Math.abs(v - 0.5) - h / 2);
            if (Math.hypot(u - cx, dy) <= BAR_W / 2) { fg++; break; }
          }
        }
      }
      const a = bg / (SS * SS), f = bg ? fg / bg : 0;
      const i = ((y + inset) * size + (x + inset)) * 4;
      px[i] = Math.round(BG[0] + (0xff - BG[0]) * f);
      px[i + 1] = Math.round(BG[1] + (0xff - BG[1]) * f);
      px[i + 2] = Math.round(BG[2] + (0xff - BG[2]) * f);
      px[i + 3] = Math.round(255 * a);
    }
  }
  return px;
}

/** PNG do ícone. */
export function iconPng(size: number, inset = 0): Buffer {
  return png(size, size, iconPixels(size, inset));
}

function insideRounded(u: number, v: number, r: number): boolean {
  const cx = Math.min(Math.max(u, r), 1 - r), cy = Math.min(Math.max(v, r), 1 - r);
  return Math.hypot(u - cx, v - cy) <= r;
}

/** PNG RGBA 8 bits, sem filtro, num IDAT só. */
export function png(w: number, h: number, rgba: Buffer): Buffer {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
  const chunk = (type: string, data: Buffer): Buffer => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bits por canal
  ihdr[9] = 6; // RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0)),
  ]);
}
