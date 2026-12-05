// Cliente minimo de la API de contenidos de GitHub. Isomorfo (navegador y Node), sin estado
// persistente. El token solo viaja en la cabecera Authorization: nunca en URLs, mensajes ni errores.

const API_PUBLICA = 'https://api.github.com';
const VERSION_API = '2022-11-28';
const PLAZO_MS = 20000;
const ANFITRIONES_LOCALES = new Set(['localhost', '127.0.0.1', '[::1]']);

const MENSAJES = Object.freeze({
  auth: 'GitHub ha rechazado el token: no es válido o ha caducado.',
  permiso: 'El token no tiene permiso para hacer esto en el repositorio.',
  'no-encontrado': 'No se encuentra el repositorio o el archivo (o el token no tiene acceso a él).',
  conflicto: 'El archivo ha cambiado en GitHub desde la última lectura.',
  red: 'No se ha podido conectar con GitHub. Comprueba la conexión a internet.',
  limite: 'GitHub ha limitado las peticiones por ahora. Vuelve a intentarlo dentro de unos minutos.',
});

export class ErrorGitHub extends Error {
  // tipo: 'auth' | 'no-encontrado' | 'conflicto' | 'red' | 'limite' | 'otro'
  // status: codigo HTTP (0 si no hubo respuesta). reintentarEn: milisegundos de epoca o null.
  constructor(mensaje, { status = 0, tipo = 'otro', reintentarEn = null } = {}) {
    super(mensaje);
    this.name = 'ErrorGitHub';
    this.status = status;
    this.tipo = tipo;
    this.reintentarEn = reintentarEn;
  }
}

// ---------- base64 ↔ UTF-8 ----------

export function aBase64(texto) {
  const bytes = new TextEncoder().encode(String(texto));
  let binario = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binario += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(binario);
}

// Acepta el base64 partido en lineas que devuelve GitHub.
export function deBase64(base64) {
  const binario = atob(String(base64).replace(/\s+/g, ''));
  const bytes = new Uint8Array(binario.length);
  for (let i = 0; i < binario.length; i += 1) bytes[i] = binario.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

// ---------- repo y rutas ----------

// 'dueno/nombre' a partir de lo que escriba el usuario (tambien una URL de GitHub), o null.
export function normalizarRepo(texto) {
  if (typeof texto !== 'string') return null;
  const limpio = texto.trim()
    .replace(/^(?:https?:\/\/)?(?:www\.)?github\.com\//i, '')
    .replace(/^git@github\.com:/i, '')
    .replace(/\/+$/, '')
    .replace(/\.git$/i, '');
  const m = /^([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9._-]{1,100})$/.exec(limpio);
  if (!m || m[2] === '.' || m[2] === '..') return null;
  return `${m[1]}/${m[2]}`;
}

// Codifica cada segmento por separado: las barras separan carpetas y no se codifican.
function codificarRuta(ruta) {
  if (typeof ruta !== 'string') throw new ErrorGitHub('La ruta del archivo debe ser un texto.');
  const segmentos = ruta.split('/').filter((s) => s !== '');
  if (segmentos.some((s) => s === '.' || s === '..')) {
    throw new ErrorGitHub('La ruta del archivo no puede contener «.» ni «..».');
  }
  try {
    return segmentos.map(encodeURIComponent).join('/');
  } catch {
    // encodeURIComponent lanza URIError con texto mal formado (un sustituto UTF-16 suelto).
    throw new ErrorGitHub('La ruta del archivo contiene caracteres no válidos.');
  }
}

function normalizarApiBase(apiBase) {
  let url;
  try {
    url = new URL(String(apiBase));
  } catch {
    throw new ErrorGitHub('La dirección de la API no es una URL válida.');
  }
  const local = ANFITRIONES_LOCALES.has(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) {
    throw new ErrorGitHub('La dirección de la API debe usar https (solo se admite http en localhost).');
  }
  if (url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '') {
    throw new ErrorGitHub('La dirección de la API no puede llevar usuario, parámetros ni fragmento.');
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}

// ---------- cliente ----------

export function crearCliente({
  token,
  repo,
  apiBase = API_PUBLICA,
  fetch: fetchInyectado = globalThis.fetch,
  plazoMs = PLAZO_MS,
} = {}) {
  const credencial = typeof token === 'string' ? token.trim() : '';
  if (credencial === '') throw new ErrorGitHub('Falta el token de acceso.', { tipo: 'auth' });
  // Solo ASCII imprimible: asi nunca puede romper (ni colarse en) una cabecera.
  if (!/^[\x21-\x7e]{1,500}$/.test(credencial)) {
    throw new ErrorGitHub('El token contiene espacios o caracteres no válidos. Cópialo de nuevo.', { tipo: 'auth' });
  }
  const repoNormal = normalizarRepo(repo);
  if (repoNormal === null) {
    throw new ErrorGitHub('El repositorio debe tener la forma «usuario/nombre».');
  }
  if (typeof fetchInyectado !== 'function') throw new ErrorGitHub('Este entorno no tiene fetch.');
  const base = normalizarApiBase(apiBase);
  const [dueno, nombre] = repoNormal.split('/');
  const urlRepo = `${base}/repos/${encodeURIComponent(dueno)}/${encodeURIComponent(nombre)}`;
  // Llamada «suelta»: en el navegador fetch falla si se invoca como metodo de otro objeto.
  const pedirRed = (url, opciones) => fetchInyectado(url, opciones);

  const sinToken = (texto) => String(texto).split(credencial).join('***');

  function urlContenido(ruta) {
    const codificada = codificarRuta(ruta);
    return codificada === '' ? `${urlRepo}/contents` : `${urlRepo}/contents/${codificada}`;
  }

  function cabecera(respuesta, nombreCabecera) {
    try {
      return respuesta.headers.get(nombreCabecera);
    } catch {
      return null;
    }
  }

  function comoJson(texto) {
    try {
      return JSON.parse(texto);
    } catch {
      return undefined;
    }
  }

  function errorDeRespuesta(respuesta, texto, alEscribir) {
    const status = respuesta.status;
    const cuerpo = comoJson(texto);
    const detalle = cuerpo !== null && typeof cuerpo === 'object' && typeof cuerpo.message === 'string' ? cuerpo.message : '';
    if (status === 401) return new ErrorGitHub(MENSAJES.auth, { status, tipo: 'auth' });
    if (status === 403 || status === 429) {
      const espera = Number(cabecera(respuesta, 'retry-after'));
      const reinicio = Number(cabecera(respuesta, 'x-ratelimit-reset'));
      const agotado = cabecera(respuesta, 'x-ratelimit-remaining') === '0';
      if (status === 429 || agotado || espera > 0 || /rate limit/i.test(detalle)) {
        let reintentarEn = null;
        if (espera > 0) reintentarEn = Date.now() + espera * 1000;
        else if (reinicio > 0) reintentarEn = reinicio * 1000;
        return new ErrorGitHub(MENSAJES.limite, { status, tipo: 'limite', reintentarEn });
      }
      return new ErrorGitHub(MENSAJES.permiso, { status, tipo: 'auth' });
    }
    if (status === 404) return new ErrorGitHub(MENSAJES['no-encontrado'], { status, tipo: 'no-encontrado' });
    if (status === 409 || (status === 422 && alEscribir)) {
      return new ErrorGitHub(MENSAJES.conflicto, { status, tipo: 'conflicto' });
    }
    const resumen = detalle === '' ? '' : `: ${sinToken(detalle).replace(/\s+/g, ' ').slice(0, 200)}`;
    return new ErrorGitHub(`GitHub ha respondido con un error (${status})${resumen}`, { status, tipo: 'otro' });
  }

  // Devuelve { respuesta, texto } si la respuesta es 2xx (o 404 con `admite404`); si no, lanza ErrorGitHub.
  async function pedir(metodo, url, { cuerpo, crudo = false, admite404 = false } = {}) {
    const cabeceras = {
      Accept: crudo ? 'application/vnd.github.raw+json' : 'application/vnd.github+json',
      Authorization: `Bearer ${credencial}`,
      'X-GitHub-Api-Version': VERSION_API,
    };
    const opciones = { method: metodo, headers: cabeceras, cache: 'no-store' };
    if (cuerpo !== undefined) {
      cabeceras['Content-Type'] = 'application/json';
      opciones.body = JSON.stringify(cuerpo);
    }
    const control = typeof AbortController === 'function' ? new AbortController() : null;
    if (control) opciones.signal = control.signal;
    const reloj = control && plazoMs > 0 ? setTimeout(() => control.abort(), plazoMs) : null;
    let respuesta;
    let texto;
    try {
      respuesta = await pedirRed(url, opciones);
      texto = await respuesta.text();
    } catch {
      // Sin detalles del error original: no interesa arriesgarse a arrastrar cabeceras.
      throw new ErrorGitHub(MENSAJES.red, { status: 0, tipo: 'red' });
    } finally {
      if (reloj !== null) clearTimeout(reloj);
    }
    if (respuesta.status === 404 && admite404) return null;
    if (respuesta.status < 200 || respuesta.status >= 300) {
      throw errorDeRespuesta(respuesta, texto, metodo === 'PUT');
    }
    return { respuesta, texto };
  }

  async function pedirJson(metodo, url, opciones) {
    const resultado = await pedir(metodo, url, opciones);
    if (resultado === null) return null;
    const datos = comoJson(resultado.texto);
    if (datos === undefined || datos === null || typeof datos !== 'object') {
      throw new ErrorGitHub('GitHub ha devuelto una respuesta que no se entiende.', { status: resultado.respuesta.status });
    }
    return datos;
  }

  async function comprobar() {
    const datos = await pedirJson('GET', urlRepo);
    const permisos = datos.permissions !== null && typeof datos.permissions === 'object' ? datos.permissions : {};
    return { ok: true, puedeEscribir: permisos.push === true, privado: datos.private === true };
  }

  async function leer(ruta) {
    const url = urlContenido(ruta);
    const datos = await pedirJson('GET', url, { admite404: true });
    if (datos === null) return null;
    if (Array.isArray(datos) || datos.type !== 'file' || typeof datos.sha !== 'string') {
      throw new ErrorGitHub(`«${ruta}» no es un archivo en el repositorio.`, { status: 200 });
    }
    const vacio = datos.size === 0;
    if (datos.encoding === 'base64' && typeof datos.content === 'string' && (datos.content !== '' || vacio)) {
      try {
        return { contenido: deBase64(datos.content), sha: datos.sha };
      } catch {
        throw new ErrorGitHub(`El contenido de «${ruta}» ha llegado dañado.`, { status: 200 });
      }
    }
    // Archivos de mas de 1 MB: GitHub no manda el contenido en el JSON; se pide en crudo.
    const crudo = await pedir('GET', url, { crudo: true, admite404: true });
    if (crudo === null) return null;
    return { contenido: crudo.texto.replace(/^﻿/, ''), sha: datos.sha };
  }

  async function listar(dir) {
    const datos = await pedirJson('GET', urlContenido(dir), { admite404: true });
    if (!Array.isArray(datos)) return [];
    return datos
      .filter((e) => e !== null && typeof e === 'object' && typeof e.name === 'string' && typeof e.path === 'string')
      .map((e) => ({ nombre: e.name, ruta: e.path, sha: typeof e.sha === 'string' ? e.sha : null, tipo: e.type === 'dir' ? 'dir' : 'file' }));
  }

  async function escribir(ruta, contenido, { sha, mensaje } = {}) {
    if (typeof contenido !== 'string') throw new ErrorGitHub('El contenido que se va a guardar debe ser un texto.');
    const codificada = codificarRuta(ruta);
    if (codificada === '') throw new ErrorGitHub('Falta la ruta del archivo que se va a guardar.');
    const cuerpo = {
      message: typeof mensaje === 'string' && mensaje.trim() !== '' ? mensaje : `Actualizar ${ruta}`,
      content: aBase64(contenido),
    };
    if (typeof sha === 'string' && sha !== '') cuerpo.sha = sha;
    const datos = await pedirJson('PUT', `${urlRepo}/contents/${codificada}`, { cuerpo });
    const nuevo = datos.content !== null && typeof datos.content === 'object' ? datos.content.sha : undefined;
    if (typeof nuevo !== 'string') {
      throw new ErrorGitHub('GitHub ha guardado el archivo pero su respuesta no se entiende.', { status: 200 });
    }
    return { sha: nuevo };
  }

  return Object.freeze({ repo: repoNormal, apiBase: base, comprobar, leer, listar, escribir });
}
