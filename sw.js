// Service worker de «Plan de estudio».
// Cada version de la app es un todo. Al instalarse, este service worker descarga el armazon entero
// (sin pasar por la cache HTTP) a una cache propia de su VERSION; si falta un archivo, la
// instalacion falla y sigue mandando el service worker anterior con su copia completa. La app se
// sirve siempre de la copia de su version: nunca mezcla archivos de dos versiones, ni con la red a
// trompicones ni sin conexion. Cuando una version nueva toma el control, la app ofrece actualizar.
//
// VERSION resume el contenido del armazon y de este archivo. Tras cambiar cualquiera de ellos:
//   node tools/version-sw.mjs
// (tests/pwa.test.mjs falla si no se ha hecho).

// Armazon de la app que se precachea al instalar. Rutas relativas a este archivo.
// Al anadir archivos nuevos a la app (p. ej. js/vistas/*.js), apuntalos aqui.
const ARMAZON = [
  './',
  './index.html',
  './css/estilos.css',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/apple-touch-icon.png',
  './js/arranque.js',
  './js/app.js',
  './js/fechas.js',
  './js/planificador.js',
  './js/validar.js',
  './js/estado.js',
  './js/github.js',
  './js/datos.js',
  './js/plan-dia.js',
  './js/vistas/acciones.js',
  './js/vistas/ajustes.js',
  './js/vistas/asignaturas.js',
  './js/vistas/dom.js',
  './js/vistas/hoy.js',
  './js/vistas/inicio.js',
  './js/vistas/modelo.js',
  './js/vistas/plan.js',
  './js/vistas/tarea.js',
];

const VERSION = '0051e1be1fbc';

const PREFIJO = 'plan-estudio';
const AL_BUSCAR = { ignoreVary: true };

const absoluta = (ruta) => new URL(ruta, self.location.href).href;
const RAIZ = absoluta('./');
const PAGINA = absoluta('./index.html');
// Una cache por version y por sitio de la app (en un mismo origen puede haber varias copias).
const DE_ESTA_APP = `${PREFIJO}:${RAIZ}:`;
const CACHE = `${DE_ESTA_APP}${VERSION}`;

// './', './index.html' y sus variantes con parametros son la misma pagina: una sola copia.
function clave(url) {
  const sinParametros = url.split(/[?#]/)[0];
  return sinParametros === RAIZ || sinParametros === PAGINA ? PAGINA : url;
}

self.addEventListener('install', (evento) => {
  evento.waitUntil(precachear().then(() => self.skipWaiting()));
});

self.addEventListener('activate', (evento) => {
  evento.waitUntil(limpiarOtrasVersiones().then(() => self.clients.claim()));
});

self.addEventListener('fetch', (evento) => {
  const peticion = evento.request;
  if (peticion.method !== 'GET') return;
  const url = new URL(peticion.url);
  if (url.origin !== self.location.origin) return; // p. ej. la API de GitHub
  if (url.pathname.includes('/fake-api/')) return; // API falsa de desarrollo
  if (!peticion.url.startsWith(self.registration.scope)) return;
  evento.respondWith(responder(peticion));
});

// Todo o nada: primero se descarga el armazon entero y solo despues se guarda. Si algo falla, la
// instalacion falla (el navegador lo reintentara mas adelante) y no queda una copia a medias.
async function precachear() {
  const urls = [...new Set(ARMAZON.map((ruta) => clave(absoluta(ruta))))];
  const descargas = await Promise.all(urls.map(async (url) => {
    const respuesta = await fetch(url, { cache: 'reload' });
    if (!esGuardable(respuesta)) throw new Error(`No se pudo descargar ${url}`);
    return [url, respuesta];
  }));
  const cache = await caches.open(CACHE);
  try {
    await Promise.all(descargas.map(([url, respuesta]) => cache.put(url, respuesta)));
  } catch (error) {
    await caches.delete(CACHE).catch(() => {});
    throw error;
  }
}

// Borra las copias de otras versiones de esta misma app (y la cache unica de versiones antiguas).
async function limpiarOtrasVersiones() {
  const nombres = await caches.keys();
  await Promise.all(nombres
    .filter((nombre) => nombre !== CACHE && (nombre.startsWith(DE_ESTA_APP) || nombre === PREFIJO))
    .map((nombre) => caches.delete(nombre)));
}

function esGuardable(respuesta) {
  return Boolean(respuesta) && respuesta.status === 200 && respuesta.type === 'basic';
}

// El armazon sale siempre de la copia de esta version. Lo demas (o si el navegador hubiera borrado
// la copia) va a la red tal cual.
async function responder(peticion) {
  const cache = await caches.open(CACHE);
  const copia = await buscarCopia(cache, peticion);
  if (copia) return copia;
  try {
    return await fetch(peticion);
  } catch {
    return Response.error();
  }
}

async function buscarCopia(cache, peticion) {
  const copia = await cache.match(clave(peticion.url), AL_BUSCAR);
  if (copia || peticion.mode !== 'navigate') return copia;
  // Cualquier otra navegacion dentro de la app: sirve la pagina de la app.
  return cache.match(PAGINA, AL_BUSCAR);
}
