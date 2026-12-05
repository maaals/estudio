// Servidor de desarrollo sin dependencias: estaticos de la app + API falsa que imita la parte
// de la API de contenidos de GitHub que usa js/github.js.
//
//   node tools/servidor.mjs        →  http://127.0.0.1:5173/   (puerto: variable PORT)
//
// Solo escucha en 127.0.0.1. La API falsa vive en /fake-api y guarda los archivos en
// local/datos-prueba/ (todos los repos «dueno/nombre» comparten esa carpeta).
// Tokens de prueba: vale cualquiera, salvo los que empiezan por «invalido» (→ 401) y los que
// empiezan por «solo-lectura» (pueden leer pero no escribir → 403).

import http from 'node:http';
import crypto from 'node:crypto';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { calcularVersion } from './version-sw.mjs';

const ANFITRION = '127.0.0.1';
const PUERTO_POR_DEFECTO = 5173;
const PREFIJO_API = 'fake-api';
const CUERPO_MAXIMO = 8 * 1024 * 1024;
const DESCARTE_MAXIMO = 32 * CUERPO_MAXIMO; // a partir de aqui ya no se espera al final del cuerpo
const REGISTRO_MAXIMO = 500;
const MARCA_TEMPORAL = '.tmp-';

const MIME = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
});

// Carpetas de la raiz que nunca se sirven como estaticos (ademas de todo lo que empieza por punto).
const CARPETAS_VETADAS = new Set(['local', 'node_modules']);

export function tipoMime(ruta) {
  return MIME[path.extname(ruta).toLowerCase()] ?? 'application/octet-stream';
}

// Mismo sha que calcula git para un archivo (blob).
export function shaBlob(contenido) {
  const datos = Buffer.isBuffer(contenido) ? contenido : Buffer.from(String(contenido), 'utf8');
  return crypto.createHash('sha1').update(`blob ${datos.length}\0`).update(datos).digest('hex');
}

// ---------- rutas seguras ----------

// Un segmento de ruta ya decodificado que no puede salirse de su carpeta ni en Windows ni en POSIX.
function segmentoSeguro(s) {
  if (typeof s !== 'string' || s === '' || s === '.' || s === '..') return false;
  if (/[\\/:*?"<>|\u0000-\u001f\u007f]/.test(s)) return false;
  return !/[. ]$/.test(s); // Windows ignora puntos y espacios finales
}

// Parte la ruta cruda de la peticion en segmentos decodificados, o null si no es de fiar.
function segmentosDe(rutaCruda) {
  if (typeof rutaCruda !== 'string' || !rutaCruda.startsWith('/')) return null;
  const trozos = rutaCruda.split('/').slice(1);
  const salida = [];
  for (let i = 0; i < trozos.length; i += 1) {
    if (trozos[i] === '') {
      if (i === trozos.length - 1) break; // barra final
      return null;
    }
    let s;
    try {
      s = decodeURIComponent(trozos[i]);
    } catch {
      return null;
    }
    if (!segmentoSeguro(s)) return null;
    salida.push(s);
  }
  return salida;
}

function contiene(base, ruta) {
  const rel = path.relative(base, ruta);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

// Ruta real (sin enlaces simbolicos ni alias) del antepasado mas profundo que existe.
async function realExistente(ruta) {
  let actual = ruta;
  for (;;) {
    try {
      return await fs.realpath(actual);
    } catch (error) {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
      const padre = path.dirname(actual);
      if (padre === actual) return null;
      actual = padre;
    }
  }
}

async function infoDe(ruta) {
  try {
    return await fs.stat(ruta);
  } catch {
    return null;
  }
}

// GitHub (la API y Pages) distingue mayusculas de minusculas en las rutas; el disco, en Windows y
// macOS, no. Compara cada segmento con el nombre real dentro de su carpeta:
//   'exacta'   existe con esa misma grafia
//   'ausente'  no existe
//   'distinta' el disco la encuentra, pero guardada con otra grafia (en GitHub seria otra ruta)
async function grafiaDe(base, segmentos) {
  let carpeta = base;
  for (const segmento of segmentos) {
    let nombres;
    try {
      nombres = await fs.readdir(carpeta);
    } catch {
      return 'ausente';
    }
    if (!nombres.includes(segmento)) {
      return (await infoDe(path.join(carpeta, segmento))) === null ? 'ausente' : 'distinta';
    }
    carpeta = path.join(carpeta, segmento);
  }
  return 'exacta';
}

function anfitrionValido(cabecera) {
  if (typeof cabecera !== 'string') return false;
  const nombre = cabecera.replace(/:\d+$/, '').toLowerCase();
  return nombre === '127.0.0.1' || nombre === 'localhost' || nombre === '[::1]';
}

function esperar(ms) {
  return new Promise((resolver) => setTimeout(resolver, ms));
}

// ---------- servidor ----------

/**
 * Crea el servidor (sin arrancarlo). `servidor.listen(puerto)` escucha siempre en 127.0.0.1.
 *  - raiz:  carpeta de la que se sirven los estaticos.
 *  - datos: carpeta que respalda la API falsa.
 *  - tokens: lista de tokens aceptados (null = cualquiera).
 *  - repos:  lista de 'dueno/nombre' que existen (null = cualquiera).
 *  - limiteInline: a partir de ese tamano el contenido no viaja en base64 (como GitHub con > 1 MB).
 * `servidor.falsa` permite a los tests simular situaciones: { limite, retrasoMs, antes, registro }.
 */
export function crearServidor({ raiz, datos, tokens = null, repos = null, limiteInline = 1024 * 1024 } = {}) {
  if (typeof raiz !== 'string' || raiz === '' || typeof datos !== 'string' || datos === '') {
    throw new TypeError('crearServidor necesita { raiz, datos } (dos rutas de carpeta).');
  }
  const raizAbs = path.resolve(raiz);
  const datosAbs = path.resolve(datos);
  const falsa = {
    limite: false, // true o 403/429: todas las respuestas de la API son «limite de peticiones»
    retrasoMs: 0, // latencia artificial de la API
    antes: null, // async ({ metodo, ruta }) => {} antes de atender cada peticion a la API
    registro: [], // [{ metodo, ruta, estado }] de la API
  };

  // Lecturas y escrituras de la API en serie: la comprobacion de sha y la escritura son atomicas.
  let cerrojo = Promise.resolve();
  const enSerie = (tarea) => {
    const resultado = cerrojo.then(tarea);
    cerrojo = resultado.catch(() => {});
    return resultado;
  };

  function cabecerasComunes(extra) {
    return { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra };
  }

  function enviar(req, res, estado, cabeceras, cuerpo) {
    const datosCuerpo = Buffer.isBuffer(cuerpo) ? cuerpo : Buffer.from(cuerpo ?? '', 'utf8');
    if (!req.complete) req.resume(); // descarta el cuerpo no leido para no romper la conexion
    res.writeHead(estado, cabecerasComunes({ ...cabeceras, 'Content-Length': datosCuerpo.length }));
    res.end(req.method === 'HEAD' ? undefined : datosCuerpo);
  }

  function enviarTexto(req, res, estado, texto, extra = {}) {
    enviar(req, res, estado, { 'Content-Type': 'text/plain; charset=utf-8', ...extra }, `${texto}\n`);
  }

  // ----- estaticos -----

  function swAlDia(contenido) {
    try {
      const version = calcularVersion(raizAbs);
      return Buffer.from(contenido.toString('utf8').replace(/^const VERSION = '[0-9a-f]*';$/m, `const VERSION = '${version}';`), 'utf8');
    } catch {
      return contenido; // sin armazon completo (p. ej. una carpeta de pruebas): tal cual
    }
  }

  async function archivoEstatico(segmentos, conBarraFinal) {
    if (segmentos.some((s) => s.startsWith('.') || s.includes('~'))) return null;
    if (segmentos.length > 0 && CARPETAS_VETADAS.has(segmentos[0].toLowerCase())) return null;
    let candidata = path.join(raizAbs, ...segmentos);
    if (!contiene(raizAbs, candidata)) return null;
    try {
      let pedidos = segmentos;
      let info = await fs.stat(candidata);
      if (info.isDirectory()) {
        if (!conBarraFinal) return null;
        candidata = path.join(candidata, 'index.html');
        pedidos = [...segmentos, 'index.html'];
        info = await fs.stat(candidata);
      }
      if (!info.isFile()) return null;
      // Como en GitHub Pages: «JS/App.js» no es «js/app.js» aunque este disco no los distinga.
      if ((await grafiaDe(raizAbs, pedidos)) !== 'exacta') return null;
      // Segunda comprobacion sobre la ruta real: enlaces simbolicos, mayusculas y nombres cortos.
      const [raizReal, real] = await Promise.all([fs.realpath(raizAbs), fs.realpath(candidata)]);
      if (!contiene(raizReal, real)) return null;
      const reales = path.relative(raizReal, real).split(path.sep);
      if (reales.some((s) => s.startsWith('.')) || CARPETAS_VETADAS.has(reales[0].toLowerCase())) return null;
      return real;
    } catch {
      return null;
    }
  }

  async function atenderEstatico(req, res, segmentos, conBarraFinal) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      enviarTexto(req, res, 405, 'Método no permitido', { Allow: 'GET, HEAD' });
      return;
    }
    const archivo = await archivoEstatico(segmentos, conBarraFinal);
    if (archivo === null) {
      enviarTexto(req, res, 404, 'No encontrado');
      return;
    }
    let contenido = await fs.readFile(archivo);
    // En desarrollo sw.js sale con la VERSION de los archivos tal como estan ahora: asi cada cambio
    // llega al navegador como una version nueva (en GitHub Pages la escribe tools/version-sw.mjs).
    if (segmentos.length === 1 && segmentos[0] === 'sw.js') contenido = swAlDia(contenido);
    // no-cache (y no no-store): con no-store el service worker no llega a instalarse en desarrollo.
    enviar(req, res, 200, { 'Content-Type': tipoMime(archivo), 'Cache-Control': 'no-cache' }, contenido);
  }

  // ----- API falsa -----

  function enviarJson(req, res, estado, objeto, extra = {}) {
    const cabeceras = {
      'Content-Type': 'application/json; charset=utf-8',
      'X-RateLimit-Limit': '5000',
      'X-RateLimit-Remaining': '4999',
      ...extra,
    };
    enviar(req, res, estado, cabeceras, JSON.stringify(objeto));
  }

  function errorApi(req, res, estado, mensaje, extra) {
    enviarJson(req, res, estado, { message: mensaje, documentation_url: 'https://docs.github.com/rest', status: String(estado) }, extra);
  }

  function tokenDe(req) {
    const m = /^(?:Bearer|token)\s+(\S+)\s*$/i.exec(req.headers.authorization ?? '');
    return m ? m[1] : null;
  }

  // Devuelve el cuerpo, o null si supera el maximo. En ese caso se sigue leyendo (sin guardarlo)
  // hasta el final: dejar la lectura a medias cierra la conexion y el cliente veria un corte de
  // red en vez del 413.
  async function leerCuerpo(req) {
    let trozos = [];
    let total = 0;
    for await (const trozo of req) {
      total += trozo.length;
      if (total > DESCARTE_MAXIMO) return null;
      if (total > CUERPO_MAXIMO) trozos = [];
      else trozos.push(trozo);
    }
    return total > CUERPO_MAXIMO ? null : Buffer.concat(trozos);
  }

  // Ruta en disco de un archivo del repo falso, o null si se saldria de la carpeta de datos.
  async function rutaDeDatos(segmentos) {
    if (segmentos.some((s) => s.toLowerCase() === '.git')) return null;
    const destino = path.join(datosAbs, ...segmentos);
    if (!contiene(datosAbs, destino)) return null;
    const [baseReal, destinoReal] = await Promise.all([realExistente(datosAbs), realExistente(destino)]);
    if (baseReal === null || destinoReal === null || !contiene(baseReal, destinoReal)) return null;
    return destino;
  }

  function enBase64Partido(contenido) {
    const b64 = contenido.toString('base64');
    return b64 === '' ? '' : `${b64.match(/.{1,60}/g).join('\n')}\n`;
  }

  async function listarCarpeta(carpeta, rutaRepo) {
    const nombres = (await fs.readdir(carpeta)).filter((n) => !n.includes(MARCA_TEMPORAL) && n.toLowerCase() !== '.git');
    nombres.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const entradas = [];
    for (const nombre of nombres) {
      const completa = path.join(carpeta, nombre);
      const info = await infoDe(completa);
      if (info === null) continue;
      const rutaEntrada = rutaRepo === '' ? nombre : `${rutaRepo}/${nombre}`;
      if (info.isFile()) {
        const contenido = await fs.readFile(completa);
        entradas.push({ type: 'file', size: contenido.length, name: nombre, path: rutaEntrada, sha: shaBlob(contenido) });
      } else if (info.isDirectory()) {
        const sha = crypto.createHash('sha1').update(`tree ${rutaEntrada}`).digest('hex');
        entradas.push({ type: 'dir', size: 0, name: nombre, path: rutaEntrada, sha });
      }
    }
    return entradas;
  }

  async function leerContenido(req, res, segmentos) {
    const rutaRepo = segmentos.join('/');
    const destino = await rutaDeDatos(segmentos);
    // Con otra grafia, para GitHub es una ruta distinta que no existe.
    const info = destino === null || (await grafiaDe(datosAbs, segmentos)) !== 'exacta' ? null : await infoDe(destino);
    if (info === null) {
      errorApi(req, res, 404, 'Not Found');
      return;
    }
    if (info.isDirectory()) {
      const entradas = await listarCarpeta(destino, rutaRepo);
      // Git no guarda carpetas vacias: un repo o una carpeta sin archivos no existe.
      if (entradas.length === 0) errorApi(req, res, 404, rutaRepo === '' ? 'This repository is empty.' : 'Not Found');
      else enviarJson(req, res, 200, entradas);
      return;
    }
    if (!info.isFile()) {
      errorApi(req, res, 404, 'Not Found');
      return;
    }
    const contenido = await fs.readFile(destino);
    if (/application\/vnd\.github(\.[a-z0-9-]+)?\.raw/i.test(req.headers.accept ?? '')) {
      enviar(req, res, 200, { 'Content-Type': 'application/vnd.github.raw+json; charset=utf-8' }, contenido);
      return;
    }
    const grande = contenido.length > limiteInline;
    enviarJson(req, res, 200, {
      type: 'file',
      encoding: grande ? 'none' : 'base64',
      size: contenido.length,
      name: segmentos[segmentos.length - 1],
      path: rutaRepo,
      content: grande ? '' : enBase64Partido(contenido),
      sha: shaBlob(contenido),
    });
  }

  async function escribirContenido(req, res, segmentos, token, cuerpo) {
    const rutaRepo = segmentos.join('/');
    if (cuerpo === null) {
      errorApi(req, res, 413, 'Payload Too Large', { Connection: 'close' });
      return;
    }
    if (token.toLowerCase().startsWith('solo-lectura')) {
      errorApi(req, res, 403, 'Resource not accessible by personal access token');
      return;
    }
    let peticion;
    try {
      peticion = JSON.parse(cuerpo.toString('utf8'));
    } catch {
      errorApi(req, res, 400, 'Problems parsing JSON');
      return;
    }
    const esObjeto = peticion !== null && typeof peticion === 'object' && !Array.isArray(peticion);
    const b64 = esObjeto && typeof peticion.content === 'string' ? peticion.content.replace(/\s+/g, '') : null;
    const b64Valido = b64 !== null && b64.length % 4 === 0 && /^[A-Za-z0-9+/]*={0,2}$/.test(b64);
    const shaValido = esObjeto && (peticion.sha === undefined || typeof peticion.sha === 'string');
    if (!esObjeto || typeof peticion.message !== 'string' || peticion.message === '' || !b64Valido || !shaValido) {
      errorApi(req, res, 422, 'Invalid request.\n\n"message" and "content" (base64) are required.');
      return;
    }
    if (segmentos.length === 0) {
      errorApi(req, res, 422, 'Invalid request.\n\npath cannot be empty.');
      return;
    }
    const destino = await rutaDeDatos(segmentos);
    if (destino === null) {
      errorApi(req, res, 422, 'path contains a malformed path component');
      return;
    }
    if ((await grafiaDe(datosAbs, segmentos)) === 'distinta') {
      // GitHub crearia un archivo nuevo junto al otro; este disco no puede guardar los dos. Mejor
      // un error claro que escribir sobre el archivo de la otra grafia.
      errorApi(req, res, 501, `La API falsa no puede guardar «${rutaRepo}»: ya existe esa ruta con otras mayúsculas o minúsculas y este sistema de archivos no las distingue (GitHub sí: allí serían dos archivos).`);
      return;
    }
    const nuevo = Buffer.from(b64, 'base64');
    const info = await infoDe(destino);
    if (info !== null && !info.isFile()) {
      errorApi(req, res, 422, 'Invalid request.\n\npath is a directory.');
      return;
    }
    const shaActual = info === null ? null : shaBlob(await fs.readFile(destino));
    if (shaActual !== null && peticion.sha === undefined) {
      errorApi(req, res, 422, 'Invalid request.\n\n"sha" wasn\'t supplied.');
      return;
    }
    if (peticion.sha !== undefined && peticion.sha !== shaActual) {
      errorApi(req, res, 409, `${rutaRepo} does not match ${peticion.sha}`);
      return;
    }
    const temporal = `${destino}${MARCA_TEMPORAL}${crypto.randomBytes(6).toString('hex')}`;
    try {
      await fs.mkdir(path.dirname(destino), { recursive: true });
      await fs.writeFile(temporal, nuevo);
      await fs.rename(temporal, destino);
    } catch {
      await fs.rm(temporal, { force: true }).catch(() => {});
      errorApi(req, res, 422, 'Invalid request.\n\nThe path could not be written.');
      return;
    }
    enviarJson(req, res, shaActual === null ? 201 : 200, {
      content: { type: 'file', name: segmentos[segmentos.length - 1], path: rutaRepo, sha: shaBlob(nuevo), size: nuevo.length },
      commit: { sha: crypto.randomBytes(20).toString('hex'), message: peticion.message },
    });
  }

  async function atenderApi(req, res, segmentos) {
    const entrada = { metodo: req.method, ruta: `/${segmentos.join('/')}`, estado: 0 };
    falsa.registro.push(entrada);
    if (falsa.registro.length > REGISTRO_MAXIMO) falsa.registro.shift();
    res.on('finish', () => {
      entrada.estado = res.statusCode;
    });

    if (falsa.retrasoMs > 0) await esperar(falsa.retrasoMs);
    if (typeof falsa.antes === 'function') await falsa.antes({ metodo: entrada.metodo, ruta: entrada.ruta });

    const token = tokenDe(req);
    if (token === null) {
      errorApi(req, res, 401, 'Requires authentication');
      return;
    }
    const rechazado = Array.isArray(tokens) ? !tokens.includes(token) : token.toLowerCase().startsWith('invalido');
    if (rechazado) {
      errorApi(req, res, 401, 'Bad credentials');
      return;
    }
    if (falsa.limite) {
      const estado = falsa.limite === 429 ? 429 : 403;
      errorApi(req, res, estado, 'API rate limit exceeded for user ID 1.', {
        'X-RateLimit-Remaining': '0',
        'X-RateLimit-Reset': String(Math.floor(Date.now() / 1000) + 60),
      });
      return;
    }

    const [recurso, dueno, repo, seccion, ...resto] = segmentos;
    const nombreValido = (s) => typeof s === 'string' && /^[A-Za-z0-9._-]+$/.test(s);
    const existe = recurso === 'repos' && nombreValido(dueno) && nombreValido(repo) &&
      (!Array.isArray(repos) || repos.includes(`${dueno}/${repo}`));
    if (!existe) {
      errorApi(req, res, 404, 'Not Found');
      return;
    }
    if (seccion === undefined) {
      if (req.method !== 'GET') {
        errorApi(req, res, 404, 'Not Found');
        return;
      }
      const soloLectura = token.toLowerCase().startsWith('solo-lectura');
      enviarJson(req, res, 200, {
        name: repo,
        full_name: `${dueno}/${repo}`,
        private: true,
        default_branch: 'main',
        permissions: { admin: !soloLectura, push: !soloLectura, pull: true },
      });
      return;
    }
    if (seccion !== 'contents') {
      errorApi(req, res, 404, 'Not Found');
      return;
    }
    if (req.method === 'GET') await enSerie(() => leerContenido(req, res, resto));
    else if (req.method === 'PUT') {
      const cuerpo = await leerCuerpo(req); // fuera del cerrojo: una subida lenta no bloquea al resto
      await enSerie(() => escribirContenido(req, res, resto, token, cuerpo));
    }
    else errorApi(req, res, 404, 'Not Found');
  }

  // ----- reparto -----

  async function atender(req, res) {
    if (!anfitrionValido(req.headers.host)) {
      enviarTexto(req, res, 403, 'Este servidor solo atiende a 127.0.0.1 y localhost');
      return;
    }
    const rutaCruda = (req.url ?? '').split(/[?#]/)[0];
    const segmentos = segmentosDe(rutaCruda);
    if (segmentos === null) {
      // Ruta rara o intento de salirse de la carpeta: ni se mira el disco.
      const esApi = rutaCruda.startsWith(`/${PREFIJO_API}/`);
      if (esApi) enviar(req, res, 404, { 'Content-Type': 'application/json; charset=utf-8' }, JSON.stringify({ message: 'Not Found' }));
      else enviarTexto(req, res, 404, 'No encontrado');
      return;
    }
    if (segmentos[0] === PREFIJO_API) {
      await atenderApi(req, res, segmentos.slice(1));
      return;
    }
    await atenderEstatico(req, res, segmentos, rutaCruda.endsWith('/'));
  }

  const servidor = http.createServer((req, res) => {
    atender(req, res).catch(() => {
      if (res.headersSent) res.destroy();
      else enviarTexto(req, res, 500, 'Error interno del servidor de desarrollo');
    });
  });

  // Pase lo que pase, solo se escucha en la interfaz local.
  const escuchar = servidor.listen.bind(servidor);
  servidor.listen = (puerto, ...resto) => {
    const numero = puerto !== null && typeof puerto === 'object' ? puerto.port : puerto;
    const alEscuchar = [puerto, ...resto].find((x) => typeof x === 'function');
    return escuchar(Number(numero) || 0, ANFITRION, alEscuchar);
  };
  servidor.falsa = falsa;
  return servidor;
}

/**
 * Crea y arranca el servidor. Devuelve { servidor, puerto, url, apiBase, cerrar }.
 * Con puerto 0 el sistema elige uno libre (para tests).
 */
export async function arrancar({ puerto = 0, ...opciones } = {}) {
  const servidor = crearServidor(opciones);
  await new Promise((resolver, rechazar) => {
    servidor.once('error', rechazar);
    servidor.listen(puerto, () => {
      servidor.off('error', rechazar);
      resolver();
    });
  });
  const real = servidor.address().port;
  const url = `http://${ANFITRION}:${real}`;
  const cerrar = () => new Promise((resolver) => {
    servidor.close(() => resolver());
    servidor.closeAllConnections?.();
  });
  return { servidor, puerto: real, url, apiBase: `${url}/${PREFIJO_API}`, cerrar };
}

// ---------- linea de comandos ----------

function esProgramaPrincipal() {
  if (!process.argv[1]) return false;
  const igualar = (r) => (process.platform === 'win32' ? path.resolve(r).toLowerCase() : path.resolve(r));
  return igualar(process.argv[1]) === igualar(fileURLToPath(import.meta.url));
}

if (esProgramaPrincipal()) {
  const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const datos = path.join(raiz, 'local', 'datos-prueba');
  const pedido = Number.parseInt(process.env.PORT ?? '', 10);
  const puerto = Number.isInteger(pedido) && pedido > 0 && pedido < 65536 ? pedido : PUERTO_POR_DEFECTO;
  try {
    const { url, apiBase } = await arrancar({ raiz, datos, puerto });
    console.log(`Plan de estudio (desarrollo): ${url}/`);
    console.log(`API falsa: ${apiBase}  (archivos en local/datos-prueba/)`);
    console.log('Vale cualquier token de prueba. Ctrl+C para parar.');
  } catch (error) {
    const motivo = error.code === 'EADDRINUSE'
      ? `el puerto ${puerto} ya está en uso (prueba con otro: PORT=5174)`
      : error.message;
    console.error(`No se ha podido arrancar el servidor: ${motivo}.`);
    process.exitCode = 1;
  }
}
