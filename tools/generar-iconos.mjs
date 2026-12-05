// Genera los iconos PNG de la PWA sin dependencias: dibujo por funciones de distancia,
// antialiasing por supermuestreo y codificador PNG propio (node:zlib + CRC32).
// Uso: node tools/generar-iconos.mjs

import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ICONOS = [
  { archivo: 'icon-192.png', tam: 192, escala: 0.62, radio: 0.22, alfa: true },
  { archivo: 'icon-512.png', tam: 512, escala: 0.62, radio: 0.22, alfa: true },
  // Maskable: fondo a sangre y motivo dentro del 60 % central (zona segura).
  { archivo: 'icon-maskable-512.png', tam: 512, escala: 0.58, radio: 0, alfa: false },
  // iOS recorta las esquinas por su cuenta y no admite transparencia.
  { archivo: 'apple-touch-icon.png', tam: 180, escala: 0.64, radio: 0, alfa: false },
];

const COLOR_INICIO = [0x4f, 0x46, 0xe5]; // #4F46E5 (arriba a la izquierda)
const COLOR_FIN = [0x7c, 0x3a, 0xed]; // #7C3AED (abajo a la derecha)
const BLANCO = [255, 255, 255];
const SUPERMUESTREO = 4;

// ---------- Geometria (distancias con signo: negativo = dentro) ----------

function distCaja(x, y, cx, cy, mx, my, r) {
  const dx = Math.abs(x - cx) - (mx - r);
  const dy = Math.abs(y - cy) - (my - r);
  const fuera = Math.hypot(Math.max(dx, 0), Math.max(dy, 0));
  return fuera + Math.min(Math.max(dx, dy), 0) - r;
}

function distSegmento(x, y, ax, ay, bx, by) {
  const vx = bx - ax;
  const vy = by - ay;
  const t = Math.max(0, Math.min(1, ((x - ax) * vx + (y - ay) * vy) / (vx * vx + vy * vy)));
  return Math.hypot(x - ax - vx * t, y - ay - vy * t);
}

// Motivo en coordenadas locales [-1, 1]: hoja de agenda con dos anillas y una marca de verificacion.
const ANILLAS_X = [-0.42, 0.42];
const MARCA = [[-0.44, 0.36], [-0.14, 0.64], [0.44, 0.06]];

function esMotivo(x, y) {
  for (const ax of ANILLAS_X) {
    if (distSegmento(x, y, ax, -0.86, ax, -0.54) < 0.1) return true; // anilla
  }
  if (distCaja(x, y, 0, 0.11, 0.9, 0.81, 0.22) > 0) return false; // fuera de la hoja
  for (const ax of ANILLAS_X) {
    if (distSegmento(x, y, ax, -0.86, ax, -0.54) < 0.19) return false; // hueco de la anilla
  }
  if (y > -0.26 && y < -0.19) return false; // linea de cabecera
  for (let i = 0; i + 1 < MARCA.length; i++) {
    const [ax, ay] = MARCA[i];
    const [bx, by] = MARCA[i + 1];
    if (distSegmento(x, y, ax, ay, bx, by) < 0.11) return false; // marca calada
  }
  return true;
}

// ---------- Dibujo ----------

// Devuelve { ancho, alto, canales, pixeles } con 4 canales (RGBA) si alfa, 3 (RGB) si no.
export function dibujarIcono({ tam, escala, radio = 0, alfa = false }) {
  const canales = alfa ? 4 : 3;
  const pixeles = Buffer.alloc(tam * tam * canales);
  const n = SUPERMUESTREO;
  const muestras = n * n;
  const mitad = escala / 2;

  for (let py = 0; py < tam; py++) {
    for (let px = 0; px < tam; px++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < n; sy++) {
        for (let sx = 0; sx < n; sx++) {
          const u = (px + (sx + 0.5) / n) / tam;
          const v = (py + (sy + 0.5) / n) / tam;
          if (radio > 0 && distCaja(u, v, 0.5, 0.5, 0.5, 0.5, radio) > 0) continue; // esquina transparente
          let color = BLANCO;
          if (!esMotivo((u - 0.5) / mitad, (v - 0.5) / mitad)) {
            const t = (u + v) / 2;
            color = [
              COLOR_INICIO[0] + (COLOR_FIN[0] - COLOR_INICIO[0]) * t,
              COLOR_INICIO[1] + (COLOR_FIN[1] - COLOR_INICIO[1]) * t,
              COLOR_INICIO[2] + (COLOR_FIN[2] - COLOR_INICIO[2]) * t,
            ];
          }
          r += color[0];
          g += color[1];
          b += color[2];
          a += 1;
        }
      }
      const i = (py * tam + px) * canales;
      if (a > 0) {
        pixeles[i] = Math.round(r / a);
        pixeles[i + 1] = Math.round(g / a);
        pixeles[i + 2] = Math.round(b / a);
      }
      if (alfa) pixeles[i + 3] = Math.round((a / muestras) * 255);
    }
  }
  return { ancho: tam, alto: tam, canales, pixeles };
}

// ---------- Codificador PNG ----------

const TABLA_CRC = (() => {
  const tabla = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    tabla[i] = c >>> 0;
  }
  return tabla;
})();

export function crc32(datos) {
  let c = 0xffffffff;
  for (let i = 0; i < datos.length; i++) c = TABLA_CRC[(c ^ datos[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function trozo(tipo, datos) {
  const cabecera = Buffer.alloc(4);
  cabecera.writeUInt32BE(datos.length);
  const cuerpo = Buffer.concat([Buffer.from(tipo, 'latin1'), datos]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(cuerpo));
  return Buffer.concat([cabecera, cuerpo, crc]);
}

// pixeles: bytes RGB (canales = 3) o RGBA (canales = 4), 8 bits por canal, fila a fila.
export function codificarPNG({ ancho, alto, canales, pixeles }) {
  if (canales !== 3 && canales !== 4) throw new Error('canales debe ser 3 o 4');
  if (pixeles.length !== ancho * alto * canales) throw new Error('tamano de pixeles incorrecto');
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(ancho, 0);
  ihdr.writeUInt32BE(alto, 4);
  ihdr[8] = 8; // bits por canal
  ihdr[9] = canales === 4 ? 6 : 2; // tipo de color: RGBA o RGB
  const fila = ancho * canales;
  const crudo = Buffer.alloc((fila + 1) * alto); // cada fila empieza con el byte de filtro 0
  for (let y = 0; y < alto; y++) {
    Buffer.from(pixeles.buffer, pixeles.byteOffset + y * fila, fila).copy(crudo, y * (fila + 1) + 1);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    trozo('IHDR', ihdr),
    trozo('IDAT', deflateSync(crudo, { level: 9 })),
    trozo('IEND', Buffer.alloc(0)),
  ]);
}

// ---------- Ejecucion directa ----------

export function generarIconos(carpeta) {
  mkdirSync(carpeta, { recursive: true });
  return ICONOS.map((icono) => {
    const png = codificarPNG(dibujarIcono(icono));
    writeFileSync(join(carpeta, icono.archivo), png);
    return { archivo: icono.archivo, tam: icono.tam, bytes: png.length };
  });
}

const esteArchivo = fileURLToPath(import.meta.url);
if (process.argv[1] && resolve(process.argv[1]) === esteArchivo) {
  const carpeta = join(dirname(esteArchivo), '..', 'icons');
  for (const { archivo, tam, bytes } of generarIconos(carpeta)) {
    console.log(`icons/${archivo}  ${tam}x${tam}  ${bytes} bytes`);
  }
}
