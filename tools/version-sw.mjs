// Version del service worker: un resumen del contenido de todos los archivos del armazon (ARMAZON
// de sw.js) y del propio sw.js. Cada version de la app guarda su copia completa en una cache con
// ese nombre, asi que hay que recalcularla cada vez que cambia cualquiera de esos archivos:
//
//   node tools/version-sw.mjs              escribe la VERSION correcta en sw.js
//   node tools/version-sw.mjs --comprobar  solo comprueba (sale con 1 si no coincide)
//
// tests/pwa.test.mjs falla si sw.js lleva una VERSION que no es la de los archivos actuales.
// Los finales de linea no cuentan (CRLF y LF dan la misma version).

import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), '..');
const RE_VERSION = /^const VERSION = '([0-9a-f]*)';$/m;
const BINARIOS = /\.(png|ico|jpe?g|webp)$/i;

/** Rutas de ARMAZON tal como estan escritas en sw.js. */
export function rutasArmazon(codigoSw) {
  const bloque = /^const ARMAZON = \[([\s\S]*?)\];/m.exec(codigoSw);
  if (!bloque) throw new Error('sw.js no declara const ARMAZON = [...]');
  return [...bloque[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
}

/** VERSION escrita en sw.js, o null. */
export function versionDeclarada(codigoSw) {
  const m = RE_VERSION.exec(codigoSw);
  return m ? m[1] : null;
}

function normalizar(ruta, datos) {
  return BINARIOS.test(ruta) ? datos : Buffer.from(datos.toString('utf8').replace(/\r\n/g, '\n'), 'utf8');
}

/** Version que corresponde a los archivos de `raiz` (12 cifras hexadecimales). */
export function calcularVersion(raiz = RAIZ) {
  const codigoSw = readFileSync(join(raiz, 'sw.js'), 'utf8');
  const resumen = createHash('sha256');
  // sw.js sin su propia linea de VERSION
  resumen.update(`sw.js\n${codigoSw.replace(/\r\n/g, '\n').replace(RE_VERSION, "const VERSION = '';")}\n`);
  for (const ruta of rutasArmazon(codigoSw)) {
    if (ruta.endsWith('/')) continue; // './' es la misma pagina que './index.html'
    resumen.update(`${ruta}\n`);
    resumen.update(normalizar(ruta, readFileSync(join(raiz, ruta))));
    resumen.update('\n');
  }
  return resumen.digest('hex').slice(0, 12);
}

/** Escribe en sw.js la version correcta. → { antes, ahora } */
export function actualizarVersion(raiz = RAIZ) {
  const archivo = join(raiz, 'sw.js');
  const codigo = readFileSync(archivo, 'utf8');
  const antes = versionDeclarada(codigo);
  if (antes === null) throw new Error("sw.js no tiene la linea const VERSION = '...';");
  const ahora = calcularVersion(raiz);
  if (antes !== ahora) writeFileSync(archivo, codigo.replace(RE_VERSION, `const VERSION = '${ahora}';`));
  return { antes, ahora };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  if (process.argv.includes('--comprobar')) {
    const declarada = versionDeclarada(readFileSync(join(RAIZ, 'sw.js'), 'utf8'));
    const correcta = calcularVersion();
    if (declarada === correcta) {
      console.log(`sw.js: VERSION ${correcta} al dia.`);
    } else {
      console.error(`sw.js: VERSION ${declarada} no corresponde a los archivos (deberia ser ${correcta}). Ejecuta: node tools/version-sw.mjs`);
      process.exitCode = 1;
    }
  } else {
    const { antes, ahora } = actualizarVersion();
    console.log(antes === ahora ? `sw.js: VERSION ${ahora} ya estaba al dia.` : `sw.js: VERSION ${antes} → ${ahora}.`);
  }
}
