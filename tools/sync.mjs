// Sincronizador del PC del alumno. Une las carpetas de cada asignatura con el repo de datos.
//
//   node tools/sync.mjs [--dry-run] [--verbose] [--config <ruta>] [--gh <ruta de gh.exe>]
//
// En cada ejecucion:
//   1. Revisa <carpeta>/planificacion/plan.json de cada asignatura. Si tiene errores escribe al lado
//      plan.ERROR.txt (para que el profesor lo corrija) y no lo sube. Si es valido pero ha habido que
//      ignorar o ajustar algo, lo cuenta en plan.AVISOS.txt (y lo sube igualmente).
//   2. Comprueba que el repo de datos es privado (si es publico no sube nada, salvo que la
//      configuracion diga "permitirRepoPublico": true), crea app.json si aun no existe (si existe,
//      no lo toca) y sube a planes/<ID>.json los planes validos que hayan cambiado.
//   3. Calcula el plan con todas las asignaturas y deja en cada carpeta planificacion/progreso.json.
//      Sus notas avisan al profesor de lo que hay en plan.ERROR.txt (su plan no ha llegado a la app)
//      y en plan.AVISOS.txt.
//
// Codigos de salida: 0 = bien (o sin conexion: ya se reintentara); 1 = hay que revisar algo
// (configuracion, sesion de GitHub, repositorio, repositorio publico); 2 = no hay token de GitHub.
// El token solo viaja en la cabecera de las peticiones: ni se imprime ni se guarda.

import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import path from 'node:path';
import { promises as fs, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ErrorGitHub, crearCliente, normalizarRepo } from '../js/github.js';
import { actualizarHechas, anotarHechas, esFechaReal, esIdAsignatura, normalizarHechas, validarTextoPlan } from '../js/validar.js';
import { estadoInicial, normalizarEstado } from '../js/estado.js';
import { calcularPlan, progresoParaProfesor } from '../js/plan-dia.js';
import { hoyLocal } from '../js/fechas.js';

const RAIZ_PROYECTO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CONFIG_POR_DEFECTO = path.join(RAIZ_PROYECTO, 'local', 'sync.config.json');
const NOMBRE_REGISTRO = 'sync.log';

const RUTA_ESTADO = 'app.json';
const RUTA_HECHAS = 'hechas.json'; // que dia vio el sincronizador cada tarea marcada como hecha por el profesor
const CARPETA_PLANES = 'planes';
const SUBCARPETA = 'planificacion';
const ARCHIVO_PLAN = 'plan.json';
const ARCHIVO_ERROR = 'plan.ERROR.txt';
const ARCHIVO_AVISOS = 'plan.AVISOS.txt';
const ARCHIVO_PROGRESO = 'progreso.json';

const INTENTOS_LECTURA = 3; // una lectura y «un par» de reintentos
const PAUSA_LECTURA_MS = 700;
const MAX_CONFLICTOS = 3;
const REGISTRO_MAXIMO = 200 * 1024;
const PLAZO_GH_MS = 15000;

export const AYUDA_TOKEN = [
  'No encuentro un token de GitHub, así que no puedo sincronizar.',
  'Lo más cómodo es usar GitHub CLI (gh):',
  '  1. Instálalo:        winget install --id GitHub.cli     (o descárgalo de https://cli.github.com)',
  '  2. Inicia sesión:    gh auth login     (elige GitHub.com, HTTPS y el inicio de sesión con el navegador)',
  '  3. Comprueba que va: gh auth status',
  'Otra opción: define la variable de entorno GH_TOKEN con un token personal que pueda leer y escribir',
  'el contenido del repositorio de datos.',
].join('\n');

const AYUDA_USO = [
  'Uso: node tools/sync.mjs [opciones]',
  '',
  '  --dry-run        No escribe nada (ni en GitHub ni en disco): solo dice lo que haría.',
  '  --verbose        Da más detalles de cada paso.',
  '  --config <ruta>  Archivo de configuración (por defecto, local/sync.config.json).',
  '  --gh <ruta>      Ruta completa de gh.exe (si no se da o no funciona, se busca «gh» en el PATH).',
  '  --help           Muestra esta ayuda.',
  '',
  'Una ruta que empiece por guion se da pegada a la opción con «=»: --config=<ruta>, --gh=<ruta>.',
  'El token se toma de GH_TOKEN o GITHUB_TOKEN y, si no están, de «gh auth token».',
  'El registro de cada ejecución se guarda en sync.log, junto al archivo de configuración.',
  'El repositorio de datos tiene que ser privado: si es público no se sube nada, salvo que la',
  'configuración lleve "permitirRepoPublico": true.',
].join('\n');

// ---------- utilidades ----------

function esObjeto(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function pausa(ms) {
  return new Promise((resolver) => setTimeout(resolver, ms));
}

function instante(ahora) {
  const v = typeof ahora === 'function' ? ahora() : ahora;
  const d = v instanceof Date ? v : new Date(v ?? Date.now());
  if (Number.isNaN(d.getTime())) throw new TypeError('«ahora» no es un instante válido.');
  return d;
}

function dos(n) {
  return String(n).padStart(2, '0');
}

// 'AAAA-MM-DD HH:MM:SS' en hora local.
function fechaHoraLocal(d) {
  return `${d.getFullYear()}-${dos(d.getMonth() + 1)}-${dos(d.getDate())} ${dos(d.getHours())}:${dos(d.getMinutes())}:${dos(d.getSeconds())}`;
}

// Los caracteres de windows-1252 para los bytes 0x80 a 0xFF. La tabla va escrita aqui porque el
// TextDecoder('windows-1252') de Node 24 decodifica como latin1 y deja 0x80-0x9F (el euro, las
// comillas tipograficas, la raya, los puntos suspensivos) convertidos en caracteres de control.
// De 0xA0 a 0xFF coincide con latin1; los cinco bytes sin caracter asignado se quedan como estan.
const TABLA_ANSI = (() => {
  const de80a9f = '€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008DŽ\u008F'
    + '\u0090‘’“”•–—˜™š›œ\u009DžŸ';
  const deA0aFf = Buffer.from(Uint8Array.from({ length: 96 }, (_, i) => i + 0xa0)).toString('latin1');
  return de80a9f + deA0aFf;
})();

// Cuantos bytes ocupa la secuencia UTF-8 valida (de 2 a 4 bytes) que empieza en i; 0 si ahi no hay
// ninguna. Estricto: sin formas largas, sin mitades de sustituto y sin pasar de U+10FFFF.
function largoUtf8(bytes, i) {
  const b0 = bytes[i];
  const sigue = (k) => i + k < bytes.length && (bytes[i + k] & 0xc0) === 0x80;
  if (b0 >= 0xc2 && b0 <= 0xdf) return sigue(1) ? 2 : 0;
  if (b0 >= 0xe0 && b0 <= 0xef) {
    if (!sigue(1) || !sigue(2)) return 0;
    if ((b0 === 0xe0 && bytes[i + 1] < 0xa0) || (b0 === 0xed && bytes[i + 1] > 0x9f)) return 0;
    return 3;
  }
  if (b0 >= 0xf0 && b0 <= 0xf4) {
    if (!sigue(1) || !sigue(2) || !sigue(3)) return 0;
    if ((b0 === 0xf0 && bytes[i + 1] < 0x90) || (b0 === 0xf4 && bytes[i + 1] > 0x8f)) return 0;
    return 4;
  }
  return 0;
}

// El caracter de la secuencia UTF-8 de `largo` bytes que empieza en i.
function puntoUtf8(bytes, i, largo) {
  let punto = bytes[i] & (0xff >> (largo + 1));
  for (let k = 1; k < largo; k += 1) punto = (punto << 6) | (bytes[i + k] & 0x3f);
  return punto;
}

// En un archivo que no es UTF-8 de principio a fin, una pareja de bytes de ANSI puede parecer por
// casualidad un caracter UTF-8: «QUÉ…» son los bytes C9 85, que en UTF-8 serian una letra rara
// (U+0245). Solo se toma por UTF-8 lo que da un caracter que un plan en español puede llevar:
// letras latinas con tilde, acentos sueltos, griego (formulas), comillas, rayas, flechas, simbolos
// y emojis. Las casualidades con mayusculas acentuadas (É, Í, Ó, Ú, Ñ, Ü) caen todas fuera.
function esCaracterEsperable(punto) {
  return (punto >= 0x00a0 && punto <= 0x017f)
    || (punto >= 0x0300 && punto <= 0x033f)
    || (punto >= 0x0370 && punto <= 0x03ff)
    || (punto >= 0x2000 && punto <= 0x2bff)
    || (punto >= 0xfe00 && punto <= 0xfe0f)
    || punto === 0xfeff
    || (punto >= 0x1f000 && punto <= 0x1faff);
}

// Texto de un archivo tal como lo guarda el profesor: UTF-8 con o sin BOM o UTF-16 con BOM (lo
// que escribe \u00ABOut-File\u00BB en Windows PowerShell). Si los bytes no son UTF-8 valido, los que no
// encajan se toman como \u00ABANSI\u00BB de Windows (windows-1252, lo que escribe \u00ABSet-Content\u00BB), para que
// las tildes no lleguen rotas a la app. Se decide trozo a trozo y no para el archivo entero: asi
// un archivo UTF-8 al que luego se le agrega una linea en ANSI (\u00ABAdd-Content\u00BB) tambien se lee bien.
// (Decidirlo para el archivo entero rompia todas las tildes buenas por un solo byte en ANSI.)
// Devuelve { texto (sin la marca BOM), codificacion: 'utf-8' | 'utf-16' | 'ansi' | 'mezcla',
// lineaMezcla: linea del primer byte que no es UTF-8 cuando hay mezcla }.
function decodificarBytes(entrada) {
  const bytes = Buffer.isBuffer(entrada) ? entrada : Buffer.from(entrada);
  const sinMarca = (texto) => texto.replace(/^\uFEFF/, '');
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return { texto: sinMarca(new TextDecoder('utf-16le').decode(bytes)), codificacion: 'utf-16', lineaMezcla: null };
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return { texto: sinMarca(new TextDecoder('utf-16be').decode(bytes)), codificacion: 'utf-16', lineaMezcla: null };
  }
  try {
    return { texto: sinMarca(new TextDecoder('utf-8', { fatal: true }).decode(bytes)), codificacion: 'utf-8', lineaMezcla: null };
  } catch {
    // no es UTF-8 valido de principio a fin: se mira byte a byte
  }
  const conMarca = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  const trozos = [];
  let inicio = conMarca ? 3 : 0; // principio del tramo que si es UTF-8 (o ASCII)
  let secuencias = 0; // caracteres UTF-8 de varios bytes bien formados
  let primerAnsi = -1;
  let i = inicio;
  while (i < bytes.length) {
    if (bytes[i] < 0x80) {
      i += 1;
      continue;
    }
    const largo = largoUtf8(bytes, i);
    if (largo > 0 && esCaracterEsperable(puntoUtf8(bytes, i, largo))) {
      secuencias += 1;
      i += largo;
      continue;
    }
    if (i > inicio) trozos.push(bytes.toString('utf8', inicio, i));
    trozos.push(TABLA_ANSI[bytes[i] - 0x80]);
    if (primerAnsi < 0) primerAnsi = i;
    i += 1;
    inicio = i;
  }
  if (bytes.length > inicio) trozos.push(bytes.toString('utf8', inicio));
  if (secuencias === 0 && !conMarca) return { texto: trozos.join(''), codificacion: 'ansi', lineaMezcla: null };
  let linea = 1;
  for (let k = 0; k < primerAnsi; k += 1) if (bytes[k] === 0x0a) linea += 1;
  return { texto: trozos.join(''), codificacion: 'mezcla', lineaMezcla: linea };
}

function decodificar(bytes) {
  return decodificarBytes(bytes).texto;
}

// El mismo sha que usa git (y la API de contenidos) para un archivo con ese texto.
function shaGit(texto) {
  const datos = Buffer.from(texto, 'utf8');
  return crypto.createHash('sha1').update(`blob ${datos.length}\0`).update(datos).digest('hex');
}

async function esCarpeta(ruta) {
  try {
    return (await fs.stat(ruta)).isDirectory();
  } catch {
    return false;
  }
}

async function leerTextoSiExiste(ruta) {
  try {
    return decodificar(await fs.readFile(ruta));
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
    throw error;
  }
}

async function renombrar(desde, hasta) {
  for (let intento = 1; ; intento += 1) {
    try {
      await fs.rename(desde, hasta);
      return;
    } catch (error) {
      // Tipico de las carpetas sincronizadas con la nube o del antivirus: el destino esta abierto un instante por otro programa.
      if (intento >= 4 || !['EPERM', 'EBUSY', 'EACCES'].includes(error.code)) throw error;
      await pausa(120 * intento);
    }
  }
}

// Si `ruta` es un archivo marcado como solo lectura, le quita la marca y devuelve los permisos que
// tenia (para reponerlos); si no, devuelve null. En Windows no se puede renombrar encima de un
// archivo de solo lectura: sin esto, un progreso.json con ese atributo no se actualizaria nunca.
async function quitarSoloLectura(ruta) {
  try {
    const info = await fs.stat(ruta);
    if (!info.isFile() || (info.mode & 0o200) !== 0) return null;
    await fs.chmod(ruta, (info.mode & 0o777) | 0o200);
    return info.mode & 0o777;
  } catch {
    return null; // no existe o no se deja tocar: el renombrado dira lo que pasa
  }
}

// Escritura atomica: archivo temporal en la misma carpeta y renombrado encima del destino. Solo se
// usa con archivos que genera el sincronizador. Si el destino era de solo lectura, el nuevo
// tambien queda asi (quien lo marco, por algo lo haria).
async function escribirAtomico(ruta, contenido) {
  const temporal = path.join(path.dirname(ruta), `.${path.basename(ruta)}.tmp-${crypto.randomBytes(4).toString('hex')}`);
  let permisos = null;
  try {
    await fs.writeFile(temporal, contenido, { flush: true });
    permisos = await quitarSoloLectura(ruta);
    await renombrar(temporal, ruta);
  } catch (error) {
    await fs.rm(temporal, { force: true }).catch(() => {});
    if (permisos !== null) await fs.chmod(ruta, permisos).catch(() => {});
    throw error;
  }
  if (permisos !== null) await fs.chmod(ruta, permisos).catch(() => {});
}

function codigoDe(error) {
  return typeof error?.code === 'string' ? error.code : 'error';
}

// Explicacion breve de un fallo al leer o escribir en disco. Nombra la causa solo cuando el
// codigo la deja clara: EPERM y EACCES en Windows pueden ser varias cosas y se dicen todas.
function motivoLocal(error) {
  const codigo = codigoDe(error);
  switch (codigo) {
    case 'EBUSY':
      return 'EBUSY: lo tiene abierto o bloqueado otro programa';
    case 'EPERM':
    case 'EACCES':
      return `${codigo}: el sistema no deja acceder; puede que lo tenga abierto otro programa, que esté marcado como solo lectura o que falten permisos en la carpeta`;
    case 'EISDIR':
      return 'EISDIR: hay una carpeta con ese nombre donde debería haber un archivo';
    case 'ENOTDIR':
      return 'ENOTDIR: hay un archivo donde debería haber una carpeta';
    case 'ENOSPC':
      return 'ENOSPC: no queda espacio en el disco';
    default:
      return codigo;
  }
}

function plural(n, uno, varios) {
  return `${n} ${n === 1 ? uno : varios}`;
}

// ---------- configuracion ----------

// Como se ve una ruta en el JSON de la configuracion (con sus barras dobles y sus \n a la vista).
function comoJson(texto) {
  return JSON.stringify(texto);
}

// Clave para saber si dos rutas de la configuracion son la misma carpeta (sin tocar el disco).
function claveCarpeta(raiz, carpeta) {
  const completa = path.resolve(raiz, carpeta);
  return process.platform === 'win32' ? completa.toLowerCase() : completa;
}

/**
 * Revisa el contenido de sync.config.json. Devuelve { config, errores } (config null si hay errores).
 * `raiz` es la carpeta contra la que se resuelven las carpetas relativas (para detectar repetidas).
 */
export function validarConfig(obj, { raiz = RAIZ_PROYECTO } = {}) {
  if (!esObjeto(obj)) {
    return { config: null, errores: ['La configuración debe ser un objeto JSON: { "repo": "usuario/repo", "asignaturas": [ … ] }.'] };
  }
  const errores = [];
  const repo = normalizarRepo(obj.repo);
  if (repo === null) errores.push('"repo" debe tener la forma "usuario/nombre" (el repositorio privado donde se guardan los datos).');

  const horas = {};
  for (const campo of ['horasMin', 'horasMax', 'horasDiaExamen']) {
    const v = obj[campo];
    if (v === undefined || v === null) continue;
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) errores.push(`"${campo}" debe ser un número de horas (por ejemplo 5).`);
    else horas[campo] = v;
  }

  let apiBase;
  if (obj.apiBase !== undefined && obj.apiBase !== null) {
    if (typeof obj.apiBase !== 'string' || obj.apiBase.trim() === '') errores.push('"apiBase", si se pone, debe ser la dirección de la API (normalmente no hace falta).');
    else apiBase = obj.apiBase.trim();
  }

  let permitirRepoPublico = false;
  if (obj.permitirRepoPublico !== undefined && obj.permitirRepoPublico !== null) {
    if (typeof obj.permitirRepoPublico !== 'boolean') errores.push('"permitirRepoPublico", si se pone, debe ser true o false (sin comillas).');
    else permitirRepoPublico = obj.permitirRepoPublico;
  }

  const asignaturas = [];
  if (!Array.isArray(obj.asignaturas) || obj.asignaturas.length === 0) {
    errores.push('"asignaturas" debe ser una lista con al menos una asignatura: { "id": "AAA", "carpeta": "C:\\\\ruta\\\\a\\\\AAA", "examen": "2027-01-24" }.');
  } else {
    const vistos = new Set();
    const carpetas = new Map(); // clave de la carpeta → donde se uso por primera vez
    obj.asignaturas.forEach((a, i) => {
      const donde = `asignaturas[${i}]`;
      if (!esObjeto(a)) {
        errores.push(`${donde} debe ser un objeto { "id", "carpeta", "examen" }.`);
        return;
      }
      const antes = errores.length;
      if (!esIdAsignatura(a.id)) {
        errores.push(`${donde}: "id" debe ser un identificador corto sin espacios ni tildes (por ejemplo "AAA").`);
      } else if (vistos.has(a.id.toLowerCase())) {
        errores.push(`${donde}: el id "${a.id}" está repetido.`);
      } else {
        vistos.add(a.id.toLowerCase());
      }
      if (typeof a.carpeta !== 'string' || a.carpeta.trim() === '') {
        errores.push(`${donde}: falta "carpeta" (la carpeta de la asignatura en este PC).`);
      } else if (/[\u0000-\u001f\u007f]/.test(a.carpeta.trim())) {
        // "D:\notas\tema" es JSON valido, pero ahi \n y \t son un salto de linea y un tabulador.
        errores.push(`${donde}: "carpeta" lleva caracteres que no pueden estar en una ruta (un salto de línea, un tabulador…): ${comoJson(a.carpeta.trim())}. Casi seguro que faltan barras: en JSON cada barra de la ruta va doble ("C:\\\\ruta\\\\a\\\\AAA"), o usa barras normales ("C:/ruta/a/AAA").`);
      } else {
        const clave = claveCarpeta(raiz, a.carpeta.trim());
        if (carpetas.has(clave)) {
          errores.push(`${donde}: la carpeta ${comoJson(a.carpeta.trim())} ya está puesta en ${carpetas.get(clave)}. Cada asignatura necesita su propia carpeta (¿copiaste una entrada y se te olvidó cambiarle la carpeta?).`);
        } else {
          carpetas.set(clave, donde);
        }
      }
      if (!esFechaReal(a.examen)) errores.push(`${donde}: "examen" debe ser una fecha AAAA-MM-DD (por ejemplo "2027-01-24").`);
      if (errores.length === antes) asignaturas.push({ id: a.id, carpeta: a.carpeta.trim(), examen: a.examen });
    });
  }

  if (errores.length > 0) return { config: null, errores };
  const config = { repo, apiBase, ...horas, asignaturas };
  if (permitirRepoPublico) config.permitirRepoPublico = true;
  return { config, errores };
}

/** Lee y revisa el archivo de configuracion. Devuelve { config, errores }. Nunca lanza. */
export async function leerConfig(ruta) {
  let texto;
  try {
    texto = decodificar(await fs.readFile(ruta));
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') {
      return {
        config: null,
        errores: [
          `No existe el archivo de configuración «${ruta}».`,
          'Créalo con este formato:',
          '  { "repo": "usuario/estudio-datos", "horasMin": 5, "horasMax": 8, "horasDiaExamen": 3,',
          '    "asignaturas": [ { "id": "AAA", "carpeta": "C:\\\\ruta\\\\a\\\\AAA", "examen": "2027-01-24" } ] }',
        ],
      };
    }
    return { config: null, errores: [`No se ha podido leer el archivo de configuración «${ruta}» (${motivoLocal(error)}).`] };
  }
  let obj;
  try {
    obj = JSON.parse(texto);
  } catch {
    return { config: null, errores: [`El archivo de configuración «${ruta}» no es un JSON válido. Revisa comas, comillas y llaves (y que las barras de las rutas vayan dobles: \\\\).`] };
  }
  const { config, errores } = validarConfig(obj);
  return { config, errores: errores.length > 0 ? [`El archivo de configuración «${ruta}» tiene errores:`, ...errores.map((e) => `  - ${e}`)] : [] };
}

// ---------- token ----------

function ejecutarArchivo(archivo, argumentos) {
  return new Promise((resolver) => {
    try {
      // Sin shell: los argumentos no se interpretan y no se abre ninguna ventana.
      execFile(archivo, argumentos, { windowsHide: true, timeout: PLAZO_GH_MS, encoding: 'utf8', maxBuffer: 64 * 1024 }, (error, stdout) => {
        resolver(error ? null : String(stdout));
      });
    } catch {
      resolver(null);
    }
  });
}

/**
 * Token de GitHub: GH_TOKEN, GITHUB_TOKEN o, si no estan, lo que diga «gh auth token».
 * `gh` es el programa que se ejecuta (nombre o ruta completa) o una lista de candidatos que se
 * prueban en orden. Devuelve null si no hay forma de conseguirlo. Nunca lanza ni escribe nada.
 */
export async function obtenerToken({ env = process.env, gh = 'gh', ejecutar = ejecutarArchivo } = {}) {
  for (const nombre of ['GH_TOKEN', 'GITHUB_TOKEN']) {
    const valor = env[nombre];
    if (typeof valor === 'string' && valor.trim() !== '') return valor.trim();
  }
  const candidatos = [...new Set((Array.isArray(gh) ? gh : [gh]).filter((c) => typeof c === 'string' && c !== ''))];
  for (const candidato of candidatos) {
    let salida = null;
    try {
      salida = await ejecutar(candidato, ['auth', 'token']);
    } catch {
      salida = null;
    }
    const token = typeof salida === 'string' ? salida.trim() : '';
    if (/^[\x21-\x7e]{1,500}$/.test(token)) return token;
  }
  return null;
}

// ---------- plan local ----------

// Un JSON que ni siquiera se puede analizar puede ser un archivo a medio guardar.
function pareceAMedias(texto) {
  if (texto.trim() === '') return true;
  try {
    JSON.parse(texto);
    return false;
  } catch {
    return true;
  }
}

// Aviso para el profesor cuando plan.json mezcla UTF-8 y ANSI (se ha leido trozo a trozo).
function avisoMezcla(linea) {
  return `plan.json mezcla dos codificaciones: parte del texto está en UTF-8 y parte en ANSI de Windows (el primer carácter que no es UTF-8 está en la línea ${linea}). Suele pasar al añadir texto a un archivo que ya existía con otro programa. Cada trozo se ha leído con su codificación, pero comprueba que las tildes y las eñes de los títulos y las notas se ven bien, y guarda el archivo entero en UTF-8.`;
}

// Lee y valida plan.json. Un archivo bloqueado o con el JSON a medias se vuelve a leer tras una
// pausa antes de darlo por malo. Devuelve:
//   { tipo: 'ausente' } | { tipo: 'bloqueado', codigo, motivo }
//   | { tipo: 'leido', texto, validacion, avisos }   (avisos: los de la validacion mas los de lectura)
async function leerPlanLocal(ruta, { idEsperado, leerArchivo, esperar, intentos, pausaMs }) {
  let ultimo = { tipo: 'ausente' };
  for (let intento = 1; intento <= intentos; intento += 1) {
    if (intento > 1) await esperar(pausaMs);
    try {
      const { texto, codificacion, lineaMezcla } = decodificarBytes(await leerArchivo(ruta));
      const validacion = validarTextoPlan(texto, { idEsperado });
      const avisos = codificacion === 'mezcla' ? [avisoMezcla(lineaMezcla), ...validacion.avisos] : validacion.avisos;
      ultimo = { tipo: 'leido', texto, validacion, avisos };
      if (validacion.ok || !pareceAMedias(texto)) return ultimo;
    } catch (error) {
      if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return { tipo: 'ausente' };
      ultimo = { tipo: 'bloqueado', codigo: codigoDe(error), motivo: motivoLocal(error) };
      if (ultimo.codigo === 'EISDIR') return ultimo; // una carpeta no se va a convertir en archivo esperando
    }
  }
  return ultimo;
}

// Contenido de plan.ERROR.txt. Lo lee el profesor (un modelo de lenguaje): directo y sin adornos.
// No lleva la hora de la revision para que, mientras plan.json no cambie, el texto sea identico.
function textoErrores({ id, guardado, lectura }) {
  const lineas = [];
  if (lectura.tipo === 'bloqueado') {
    lineas.push(
      'NO SE HA PODIDO LEER plan.json: EL PLAN NO SE HA SUBIDO A LA APP',
      '',
      `Asignatura: ${id}`,
      `Motivo: ${lectura.motivo}.`,
      '',
    );
    if (lectura.codigo === 'EISDIR') {
      lineas.push(
        'No es un error del contenido del plan: en esta carpeta hay una CARPETA que se llama plan.json, y',
        'plan.json tiene que ser un archivo. Borra o cambia de nombre esa carpeta y guarda el plan como un',
        'archivo plan.json aquí mismo. El sincronizador lo revisa cada pocos minutos: cuando pueda leerlo,',
        'este archivo desaparecerá.',
      );
    } else if (lectura.codigo === 'EPERM' || lectura.codigo === 'EACCES') {
      lineas.push(
        'No es un error del contenido del plan y no tienes que corregir nada en él. El sincronizador lo ha',
        'intentado varias veces y el sistema no le ha dejado leer el archivo. Volverá a intentarlo solo',
        'dentro de unos minutos; si entonces va bien, este archivo desaparecerá. Si sigue apareciendo, hay',
        'dos causas posibles: otro programa tiene abierto plan.json (ciérralo o guarda el plan de nuevo), o',
        'el archivo o su carpeta tienen los permisos restringidos (eso lo tiene que arreglar el alumno en',
        'las propiedades de la carpeta: avísale).',
      );
    } else {
      lineas.push(
        'No es un error del contenido del plan y no tienes que corregir nada en él. El sincronizador lo ha',
        'intentado varias veces y el archivo no se dejaba leer. Volverá a intentarlo solo dentro de unos',
        'minutos; si entonces va bien, este archivo desaparecerá. Si sigue apareciendo, cierra los programas',
        'que tengan abierto plan.json o guárdalo de nuevo.',
      );
    }
    return `${lineas.join('\n')}\n`;
  }
  const { errores } = lectura.validacion;
  const { avisos } = lectura;
  lineas.push(
    'ERRORES EN plan.json: EL PLAN NO SE HA SUBIDO A LA APP',
    '',
    `Asignatura: ${id}`,
  );
  if (guardado) lineas.push(`Versión revisada: plan.json guardado el ${guardado}`);
  lineas.push(
    '',
    'La app sigue usando la última versión válida del plan. Corrige en plan.json los errores de esta',
    'lista y guárdalo. El sincronizador lo revisa cada pocos minutos: cuando el plan sea válido lo',
    'subirá y borrará este archivo. No edites este archivo; se genera solo.',
    '',
    `Errores que hay que corregir (${errores.length}):`,
    ...errores.map((e, i) => `${i + 1}. ${e}`),
  );
  if (avisos.length > 0) {
    lineas.push(
      '',
      `Avisos (${avisos.length}; no impiden subir el plan, pero conviene arreglarlos):`,
      ...avisos.map((a, i) => `${i + 1}. ${a}`),
    );
  }
  lineas.push(
    '',
    'Recordatorio del formato de plan.json:',
    '{',
    '  "version": 1,',
    `  "asignatura": "${id}",`,
    '  "nombre": "Nombre completo de la asignatura",',
    '  "actualizado": "2026-12-01T18:30:00",',
    '  "notas": "Mensaje opcional para el alumno",',
    '  "tareas": [',
    '    { "id": "t1-teoria", "titulo": "Tema 1: teoría", "tema": "Tema 1", "tipo": "teoria", "horas": 2,',
    '      "estado": "pendiente", "ventana_final_dias": null, "notas": "Opcional" }',
    '  ]',
    '}',
    '- El archivo debe contener solo ese objeto JSON, con comillas dobles y sin texto alrededor.',
    '- "id" de cada tarea: minúsculas sin tilde, números y guiones; único en el plan y estable (no lo',
    '  cambies de una versión a otra: el progreso del alumno se apunta con ese id).',
    '- "horas": número mayor que 0 y como máximo 40. El orden de la lista es el orden de estudio.',
    '- "tipo" (opcional): teoria, practica, repaso, simulacro, entrega u otro.',
    '- "estado" (opcional): pendiente o hecha.',
    '- "ventana_final_dias" (opcional): número entero de días (1 o más) o null.',
  );
  return `${lineas.join('\n')}\n`;
}

// Contenido de plan.AVISOS.txt: lo que se ha ignorado o ajustado en un plan que si es valido.
// Sin esto, una errata en el nombre de un campo opcional se ignoraria sin que el profesor se entere.
function textoAvisos({ id, guardado, avisos }) {
  const lineas = [
    'AVISOS SOBRE plan.json: EL PLAN ES VÁLIDO Y SE SUBE A LA APP, PERO REVISA ESTO',
    '',
    `Asignatura: ${id}`,
  ];
  if (guardado) lineas.push(`Versión revisada: plan.json guardado el ${guardado}`);
  lineas.push(
    '',
    'El plan no tiene errores y la app lo usa, pero el sincronizador ha tenido que ignorar o ajustar lo',
    'que sale en esta lista. Mira si el resultado es el que querías: por ejemplo, un campo con el nombre',
    'mal escrito se ignora y es como si no lo hubieras puesto. Si algo no es lo que querías, corrígelo',
    'en plan.json y guárdalo. Este archivo se actualiza solo y desaparece cuando ya no quedan avisos.',
    'No lo edites.',
    '',
    `Avisos (${avisos.length}):`,
    ...avisos.map((a, i) => `${i + 1}. ${a}`),
  );
  return `${lineas.join('\n')}\n`;
}

// ---------- progreso ----------

// Frase para progreso.json.notas cuando el plan.json de la carpeta no se ha subido (errores o no se
// deja leer). El profesor empieza cada sesion leyendo progreso.json, y sin esto creeria que su
// ultima version ya esta en la app. `hayAnterior`: si la app tiene una version valida anterior.
function notaPlanSinSubir(ficha, hayAnterior) {
  const que = ficha.plan === 'bloqueado'
    ? 'plan.json no se ha podido leer y NO se ha subido'
    : `plan.json tiene ${plural(ficha.errores, 'error', 'errores')} y NO se ha subido`;
  const app = hayAnterior
    ? 'la app sigue con la versión anterior del plan'
    : 'la app todavía no tiene ningún plan de esta asignatura';
  return `ATENCIÓN: ${que}: ${app}. Corrígelo antes de nada: los detalles están en ${ARCHIVO_ERROR}, junto al plan.`;
}

// Compara con lo que ya hay en disco sin contar el campo «generado» (que cambia en cada ejecucion).
function mismoProgreso(textoPrevio, progreso) {
  let previo;
  try {
    previo = JSON.parse(textoPrevio);
  } catch {
    return false;
  }
  if (!esObjeto(previo)) return false;
  return JSON.stringify({ ...previo, generado: null }) === JSON.stringify({ ...progreso, generado: null });
}

// ---------- subida ----------

// Sube el plan; en conflicto relee el remoto y lo vuelve a intentar con el sha nuevo.
async function subirPlan(cliente, ruta, texto, shaRemoto, mensaje) {
  let sha = shaRemoto;
  for (let conflictos = 0; ; conflictos += 1) {
    try {
      await cliente.escribir(ruta, texto, { sha: sha ?? undefined, mensaje });
      return 'subido';
    } catch (error) {
      if (!(error instanceof ErrorGitHub) || error.tipo !== 'conflicto' || conflictos >= MAX_CONFLICTOS) throw error;
      const remoto = await cliente.leer(ruta);
      if (remoto !== null && remoto.contenido === texto) return 'sin-cambios';
      sha = remoto === null ? null : remoto.sha;
    }
  }
}

function esFalloGeneral(error) {
  return error instanceof ErrorGitHub && ['red', 'limite', 'auth', 'no-encontrado'].includes(error.tipo);
}

function estadoDeTexto(contenido) {
  try {
    const obj = JSON.parse(String(contenido).replace(/^\uFEFF/, ''));
    return esObjeto(obj) ? normalizarEstado(obj) : null;
  } catch {
    return null;
  }
}

// ---------- resumen ----------

function lineaResumen(ficha, dryRun) {
  if (ficha.plan === 'sin-carpeta') return `${ficha.id}: no existe la carpeta «${ficha.carpeta}»; revisa la configuración.`;
  const tareas = ficha.tareas === null ? '' : ` (${plural(ficha.tareas, 'tarea', 'tareas')})`;
  const partes = [];
  switch (ficha.plan) {
    case 'sin-plan': partes.push('sin plan.json'); break;
    case 'con-errores': partes.push(`plan.json con ${plural(ficha.errores, 'error', 'errores')}: no se sube (detalles en ${ARCHIVO_ERROR})`); break;
    case 'bloqueado': partes.push(`plan.json no se deja leer (${ficha.motivo}): no se sube`); break;
    case 'subido': partes.push(dryRun ? `se subiría el plan${tareas}` : `plan subido${tareas}`); break;
    case 'sin-cambios': partes.push('plan sin cambios'); break;
    case 'conflicto': partes.push('el plan no se ha podido subir porque cambiaba a la vez en GitHub; se reintentará'); break;
    case 'error-subida': partes.push(`el plan no se ha podido subir (${ficha.motivo})`); break;
    case 'error-local': partes.push(`no se ha podido revisar plan.json (${ficha.motivo})`); break;
    default: partes.push('plan válido, pendiente de subir');
  }
  if (ficha.avisos > 0) partes.push(`${plural(ficha.avisos, 'aviso', 'avisos')} para el profesor en ${ARCHIVO_AVISOS}`);
  switch (ficha.progreso) {
    case 'escrito': partes.push(dryRun ? `se actualizaría ${ARCHIVO_PROGRESO}` : `${ARCHIVO_PROGRESO} actualizado`); break;
    case 'sin-cambios': partes.push('progreso sin cambios'); break;
    case 'error': partes.push(`no se ha podido escribir ${ARCHIVO_PROGRESO}`); break;
    default: break;
  }
  return `${ficha.id}: ${partes.join('; ')}.`;
}

// Problema que sigue ahi aunque en esta ejecucion no haya cambiado nada (para el registro).
function problemaDe(ficha) {
  switch (ficha.plan) {
    case 'sin-carpeta': return 'carpeta no encontrada';
    case 'con-errores': return 'plan.json con errores';
    case 'bloqueado': return 'plan.json no se deja leer';
    case 'conflicto':
    case 'error-subida': return 'plan sin subir';
    case 'error-local': return 'plan.json sin revisar';
    default: return ficha.progreso === 'error' ? 'progreso.json sin escribir' : null;
  }
}

// ---------- sincronizacion ----------

/**
 * Una pasada completa de sincronizacion. Nunca lanza por fallos previsibles (red, permisos,
 * archivos): los cuenta por `log` y los refleja en el resultado.
 *
 * @param {object} entrada
 * @param {object} entrada.config contenido de sync.config.json (ya analizado)
 * @param {string} entrada.token token de GitHub
 * @param {Function} [entrada.fetch] fetch que usara el cliente (por defecto, el global)
 * @param {Date|string|number|Function} [entrada.ahora] reloj (por defecto, la hora actual)
 * @param {Function} [entrada.log] (nivel, texto, datos) con nivel 'resumen' | 'info' | 'detalle' | 'aviso' | 'error'
 * @param {boolean} [entrada.dryRun] true = no escribe nada, solo cuenta lo que haria
 * @param {string} [entrada.raiz] carpeta contra la que se resuelven las carpetas relativas de la config
 * @param {Function} [entrada.esperar] (ms) => Promise; pausa entre reintentos de lectura (para tests)
 * @param {Function} [entrada.leerArchivo] (ruta) => Promise<Buffer>; lectura de plan.json (para tests)
 * @returns {Promise<{ codigo: 0|1|2, motivo: string|null, dryRun: boolean, appCreado: boolean,
 *   asignaturas: Array<{ id, carpeta, plan, errores, avisos, tareas, progreso, novedad, problema, linea }>,
 *   escrituras: { remotas: string[], locales: string[] } }>}
 *   `escrituras` lista lo escrito o borrado (con dryRun, lo que se habria escrito o borrado).
 *   `motivo`: null | 'config' | 'sin-token' | 'auth' | 'repo' | 'repo-publico' | 'sin-red' | 'limite'
 *   | 'servidor' | 'error'. `avisos`: cuantos avisos tiene un plan valido (van a plan.AVISOS.txt).
 */
export async function sincronizar({
  config,
  token,
  fetch: fetchInyectado = globalThis.fetch,
  ahora = () => new Date(),
  log = () => {},
  dryRun = false,
  raiz = RAIZ_PROYECTO,
  esperar = pausa,
  leerArchivo = (ruta) => fs.readFile(ruta),
  intentosLectura = INTENTOS_LECTURA,
  pausaLecturaMs = PAUSA_LECTURA_MS,
} = {}) {
  const resultado = {
    codigo: 0,
    motivo: null,
    dryRun: dryRun === true,
    appCreado: false,
    asignaturas: [],
    escrituras: { remotas: [], locales: [] },
  };
  const secreto = typeof token === 'string' ? token.trim() : '';
  const limpio = (texto) => (secreto === '' ? String(texto) : String(texto).split(secreto).join('***'));
  const decir = (nivel, texto, datos) => {
    try {
      log(nivel, limpio(texto), datos);
    } catch {
      // un fallo al informar no debe parar la sincronizacion
    }
  };
  const fichas = [];
  const cerrar = (codigo, motivo) => {
    resultado.codigo = codigo;
    resultado.motivo = motivo;
    resultado.asignaturas = fichas.map((f) => ({
      id: f.id,
      carpeta: f.carpeta,
      plan: f.plan,
      errores: f.errores,
      avisos: f.avisos,
      tareas: f.tareas,
      progreso: f.progreso,
      novedad: f.novedad,
      problema: problemaDe(f),
      linea: lineaResumen(f, resultado.dryRun),
    }));
    return resultado;
  };
  const fallar = (codigo, motivo, texto) => {
    // Con codigo 0 (sin red, limite de peticiones…) no es un error: se reintentara sola.
    decir(codigo === 0 ? 'aviso' : 'error', texto);
    // Lo que si se ha hecho en disco antes del fallo tambien se cuenta.
    for (const f of fichas) {
      if (f.novedad || f.plan === 'sin-carpeta') decir('resumen', lineaResumen(f, resultado.dryRun), { novedad: f.novedad });
    }
    return cerrar(codigo, motivo);
  };

  const revisada = validarConfig(config, { raiz });
  if (revisada.config === null) {
    return fallar(1, 'config', ['La configuración del sincronizador no es válida:', ...revisada.errores.map((e) => `  - ${e}`)].join('\n'));
  }
  const cfg = revisada.config;
  // Dos rutas distintas tambien pueden acabar en la misma carpeta (un enlace, una unidad montada):
  // con dos asignaturas escribiendo en el mismo sitio, cada una pisaria los archivos de la otra.
  const reales = new Map(); // carpeta real → id
  for (const a of cfg.asignaturas) {
    let real;
    try {
      real = await fs.realpath(path.resolve(raiz, a.carpeta));
    } catch {
      continue; // no existe o no se deja mirar: se dira mas abajo
    }
    const clave = process.platform === 'win32' ? real.toLowerCase() : real;
    if (reales.has(clave)) {
      return fallar(1, 'config', `La configuración del sincronizador no es válida:\n  - Las carpetas de ${reales.get(clave)} y de ${a.id} son en realidad la misma («${real}»). Cada asignatura necesita su propia carpeta.`);
    }
    reales.set(clave, a.id);
  }
  if (secreto === '') return fallar(2, 'sin-token', AYUDA_TOKEN);

  let cliente;
  try {
    cliente = crearCliente({ token: secreto, repo: cfg.repo, apiBase: cfg.apiBase, fetch: fetchInyectado });
  } catch (error) {
    return fallar(1, error instanceof ErrorGitHub && error.tipo === 'auth' ? 'auth' : 'config', error.message);
  }

  const momento = instante(ahora);
  const hoy = hoyLocal(momento);

  // ----- Fase local: revisar cada plan.json (no necesita red) -----

  for (const a of cfg.asignaturas) {
    const ficha = {
      id: a.id,
      carpeta: path.resolve(raiz, a.carpeta),
      existe: false,
      plan: 'sin-plan',
      errores: 0,
      tareas: null,
      motivo: null,
      progreso: 'omitido',
      novedad: false,
      texto: null, // texto de plan.json si es valido
      validacion: null,
      avisos: 0, // avisos de un plan valido (estan en plan.AVISOS.txt)
    };
    fichas.push(ficha);
    // Deja un archivo generado con ese contenido (solo lo escribe si no lo tiene ya).
    const dejar = async (ruta, contenido) => {
      if ((await leerTextoSiExiste(ruta).catch(() => null)) === contenido) return;
      if (!dryRun) await escribirAtomico(ruta, contenido);
      resultado.escrituras.locales.push(ruta);
      ficha.novedad = true;
    };
    // Borra un archivo generado que ya no hace falta (si existe).
    const retirar = async (ruta) => {
      if ((await leerTextoSiExiste(ruta).catch(() => '')) === null) return;
      if (!dryRun) await fs.rm(ruta, { force: true });
      resultado.escrituras.locales.push(ruta);
      ficha.novedad = true;
      decir('detalle', `${a.id}: ${dryRun ? 'se borraría' : 'borrado'} ${path.basename(ruta)} (ya no hace falta).`);
    };
    try {
      ficha.existe = await esCarpeta(ficha.carpeta);
      if (!ficha.existe) {
        ficha.plan = 'sin-carpeta';
        continue;
      }
      const carpetaPlan = path.join(ficha.carpeta, SUBCARPETA);
      const rutaPlan = path.join(carpetaPlan, ARCHIVO_PLAN);
      const rutaError = path.join(carpetaPlan, ARCHIVO_ERROR);
      const rutaAvisos = path.join(carpetaPlan, ARCHIVO_AVISOS);
      const lectura = await leerPlanLocal(rutaPlan, {
        idEsperado: a.id,
        leerArchivo,
        esperar,
        intentos: intentosLectura,
        pausaMs: pausaLecturaMs,
      });
      if (lectura.tipo === 'ausente') {
        decir('detalle', `${a.id}: no hay ${SUBCARPETA}/${ARCHIVO_PLAN}.`);
        // Sin plan no hay nada que corregir ni que avisar: los informes anteriores sobran.
        await retirar(rutaError);
        await retirar(rutaAvisos);
        continue;
      }
      let guardado = null;
      try {
        guardado = fechaHoraLocal((await fs.stat(rutaPlan)).mtime);
      } catch {
        guardado = null;
      }
      if (lectura.tipo === 'leido' && lectura.validacion.ok) {
        ficha.plan = 'pendiente';
        ficha.texto = lectura.texto;
        ficha.validacion = lectura.validacion;
        ficha.tareas = lectura.validacion.plan.tareas.length;
        ficha.avisos = lectura.avisos.length;
        for (const aviso of lectura.avisos) decir('detalle', `${a.id}: aviso del plan: ${aviso}`);
        await retirar(rutaError);
        try {
          // Lo que se ha ignorado o ajustado se le cuenta al profesor en un archivo junto al plan:
          // la salida de este programa no la lee.
          if (ficha.avisos > 0) await dejar(rutaAvisos, textoAvisos({ id: a.id, guardado, avisos: lectura.avisos }));
          else await retirar(rutaAvisos);
        } catch (error) {
          // No poder dejar los avisos no impide subir un plan que es valido.
          decir('aviso', `${a.id}: no se ha podido actualizar ${ARCHIVO_AVISOS} (${motivoLocal(error)}).`);
        }
        continue;
      }
      // Plan con errores, o que no se deja leer ni tras los reintentos.
      if (lectura.tipo === 'bloqueado') {
        ficha.plan = 'bloqueado';
        ficha.motivo = lectura.motivo;
      } else {
        ficha.plan = 'con-errores';
        ficha.errores = lectura.validacion.errores.length;
        for (const e of lectura.validacion.errores) decir('detalle', `${a.id}: error del plan: ${e}`);
      }
      await dejar(rutaError, textoErrores({ id: a.id, guardado, lectura }));
      // Con errores, los avisos van dentro de plan.ERROR.txt. Si el plan no se deja leer, los avisos
      // de la version anterior se quedan como estan (no se sabe si siguen valiendo).
      if (lectura.tipo === 'leido') await retirar(rutaAvisos).catch(() => {});
    } catch (error) {
      ficha.plan = 'error-local';
      ficha.motivo = motivoLocal(error);
      ficha.novedad = true;
      decir('aviso', `${a.id}: no se ha podido revisar su carpeta (${ficha.motivo}).`);
    }
  }

  // ----- Fase remota -----

  try {
    // 1. app.json: se crea solo si no existe. Si existe, su configuracion no se toca.
    let estado = null;
    let estadoLeido = false;
    let creacionRechazada = false;
    // Antes de leer o escribir nada se mira el repositorio. Asi un 404 de app.json no se confunde
    // con «el repo no existe o no tengo acceso» y, sobre todo, no se sube nada a un repo publico:
    // la app pide confirmacion en ese caso, y este programa suele escribir antes de que se abra.
    const acceso = await cliente.comprobar();
    if (!acceso.privado) {
      if (cfg.permitirRepoPublico !== true) {
        return fallar(1, 'repo-publico', [
          `El repositorio ${cfg.repo} es público: cualquiera podría ver tus planes y tu progreso, así que no subo nada.`,
          'Hazlo privado en GitHub (en la página del repositorio: Settings → General → Danger Zone → Change repository visibility)',
          'o revisa "repo" en la configuración, por si no es el que querías.',
          'Si de verdad lo quieres público, añade "permitirRepoPublico": true a la configuración.',
        ].join('\n'));
      }
      decir('detalle', `El repositorio ${cfg.repo} es público (lo permite "permitirRepoPublico" en la configuración).`);
    }
    const remotoEstado = await cliente.leer(RUTA_ESTADO);
    if (remotoEstado === null) {
      const inicial = estadoInicial({
        asignaturas: cfg.asignaturas.map(({ id, examen }) => ({ id, examen })),
        horasMin: cfg.horasMin,
        horasMax: cfg.horasMax,
        horasDiaExamen: cfg.horasDiaExamen,
        ahora: momento,
      });
      estado = inicial;
      estadoLeido = true;
      let creado = true;
      if (!dryRun) {
        try {
          await cliente.escribir(RUTA_ESTADO, `${JSON.stringify(inicial, null, 2)}\n`, { mensaje: 'Crear app.json (sync)' });
        } catch (error) {
          if (!(error instanceof ErrorGitHub) || error.tipo !== 'conflicto') throw error;
          creado = false; // lo acaba de crear la app: vale el suyo (se relee en el paso 3)
          creacionRechazada = true;
        }
      }
      if (creado) {
        resultado.appCreado = true;
        resultado.escrituras.remotas.push(RUTA_ESTADO);
        decir('info', dryRun
          ? `Se crearía ${RUTA_ESTADO} en ${cfg.repo} con ${plural(cfg.asignaturas.length, 'asignatura', 'asignaturas')}.`
          : `Creado ${RUTA_ESTADO} en ${cfg.repo} con ${plural(cfg.asignaturas.length, 'asignatura', 'asignaturas')}.`);
      }
    } else {
      estado = estadoDeTexto(remotoEstado.contenido);
      estadoLeido = estado !== null;
    }

    // 2. Planes: se sube el texto original de cada plan valido que difiera del remoto.
    const remotos = new Map(); // id → { sha }
    for (const entrada of await cliente.listar(CARPETA_PLANES)) {
      const m = entrada.tipo === 'dir' ? null : /^(.+)\.json$/i.exec(entrada.nombre);
      if (m && esIdAsignatura(m[1])) remotos.set(m[1], entrada);
    }
    const iguales = new Map(); // id → validacion de un plan local que es identico al remoto
    for (const ficha of fichas) {
      if (ficha.texto === null) continue;
      const ruta = `${CARPETA_PLANES}/${ficha.id}.json`;
      const remoto = remotos.get(ficha.id) ?? null;
      if (remoto !== null && remoto.sha === shaGit(ficha.texto)) {
        ficha.plan = 'sin-cambios';
        iguales.set(ficha.id, ficha.validacion);
        continue;
      }
      if (dryRun) {
        ficha.plan = 'subido';
        ficha.novedad = true;
        iguales.set(ficha.id, ficha.validacion);
        resultado.escrituras.remotas.push(ruta);
        continue;
      }
      try {
        ficha.plan = await subirPlan(cliente, ruta, ficha.texto, remoto === null ? null : remoto.sha, `Plan de ${ficha.id} (sync)`);
        iguales.set(ficha.id, ficha.validacion);
        if (ficha.plan === 'subido') {
          ficha.novedad = true;
          resultado.escrituras.remotas.push(ruta);
        }
      } catch (error) {
        if (!(error instanceof ErrorGitHub) || esFalloGeneral(error)) throw error;
        ficha.plan = error.tipo === 'conflicto' ? 'conflicto' : 'error-subida';
        ficha.motivo = error.message;
        ficha.novedad = true;
      }
    }

    // 3. Progreso: estado y planes tal como han quedado en el repo, un solo calculo con todos.
    const releido = await cliente.leer(RUTA_ESTADO);
    if (releido !== null) {
      estado = estadoDeTexto(releido.contenido);
      estadoLeido = estado !== null;
    }
    if (releido === null && creacionRechazada) {
      // GitHub ha rechazado la creacion y el archivo sigue sin existir: sin estado no hay progreso.
      decir('aviso', `No se ha podido crear ${RUTA_ESTADO} en ${cfg.repo} (GitHub lo ha rechazado) y sigue sin existir: no actualizo ningún ${ARCHIVO_PROGRESO}. Se reintentará en la próxima ejecución; también puedes crearlo abriendo la app.`);
    } else if (!estadoLeido) {
      decir('aviso', `${RUTA_ESTADO} existe en ${cfg.repo} pero no se entiende: no lo toco y no actualizo ningún ${ARCHIVO_PROGRESO}. Abre la app para que lo repare.`);
    } else {
      const idsApp = estado.config.asignaturas.map((a) => a.id);
      const planes = {};
      await Promise.all(idsApp.map(async (id) => {
        let validacion = iguales.get(id) ?? null;
        if (validacion === null && remotos.has(id)) {
          // Plan que este PC no acaba de subir (carpeta ausente, plan local con errores…): vale el remoto.
          const remoto = await cliente.leer(`${CARPETA_PLANES}/${id}.json`);
          if (remoto !== null) validacion = validarTextoPlan(remoto.contenido, { idEsperado: id });
        }
        if (validacion !== null) planes[id] = { plan: validacion.plan, errores: validacion.errores, avisos: validacion.avisos };
      }));
      // Tareas que el profesor ha dado por hechas: se apunta el dia en que se ven hechas por primera
      // vez, para que la app las cuente como estudiadas ese dia (ver js/validar.js, actualizarHechas).
      let hechas = {};
      let shaHechas = null;
      const remotoHechas = await cliente.leer(RUTA_HECHAS);
      if (remotoHechas !== null) {
        shaHechas = remotoHechas.sha;
        try {
          hechas = normalizarHechas(JSON.parse(remotoHechas.contenido));
        } catch {
          decir('aviso', `${RUTA_HECHAS} no se entiende: lo rehago. Las tareas que el profesor ya tenía hechas quedarán sin fecha.`);
        }
      }
      const propuestas = { ...hechas };
      for (const id of idsApp) {
        const p = planes[id];
        if (!p || !p.plan || p.errores.length > 0) continue; // sin plan valido se conserva lo que habia
        propuestas[id] = actualizarHechas(Object.hasOwn(hechas, id) ? hechas[id] : undefined, p.plan, hoy);
      }
      const nuevas = normalizarHechas(propuestas);
      if (JSON.stringify(nuevas) !== JSON.stringify(hechas)) {
        resultado.escrituras.remotas.push(RUTA_HECHAS);
        if (!dryRun) {
          try {
            await cliente.escribir(RUTA_HECHAS, `${JSON.stringify(nuevas, null, 2)}\n`, { sha: shaHechas ?? undefined, mensaje: 'Tareas hechas por el profesor (sync)' });
          } catch (error) {
            decir('aviso', `No se ha podido actualizar ${RUTA_HECHAS} (${error?.message ?? error}). Se reintentará en la próxima ejecución.`);
          }
        }
      }
      for (const id of Object.keys(planes)) planes[id] = { ...planes[id], plan: anotarHechas(planes[id].plan, nuevas[id]) };

      const calculo = calcularPlan({ planes, estado, hoy });

      // Una vez creado app.json manda la configuracion de la app. Si alguien cambia un examen o las
      // horas en sync.config.json no pasa nada, y hay que decirselo donde lo vea (salida y registro).
      // Se compara con lo que la app guardaria a partir de esta configuracion, no con el texto.
      const desdeAqui = estadoInicial({
        asignaturas: cfg.asignaturas.map(({ id, examen }) => ({ id, examen })),
        horasMin: cfg.horasMin,
        horasMax: cfg.horasMax,
        horasDiaExamen: cfg.horasDiaExamen,
        ahora: momento,
      }).config;
      const distintos = [];
      for (const local of desdeAqui.asignaturas) {
        const enApp = estado.config.asignaturas.find((a) => a.id === local.id);
        if (enApp !== undefined && enApp.examen !== local.examen) distintos.push(`examen de ${local.id}: ${local.examen} aquí y ${enApp.examen} en la app`);
      }
      for (const campo of ['horasMin', 'horasMax', 'horasDiaExamen']) {
        // Solo cuenta lo que la configuracion de este PC dice expresamente.
        if (cfg[campo] !== undefined && desdeAqui[campo] !== estado.config[campo]) distintos.push(`${campo}: ${desdeAqui[campo]} aquí y ${estado.config[campo]} en la app`);
      }
      if (distintos.length > 0) {
        decir('aviso', `La configuración de este PC no coincide con la de la app, y manda la de la app (${distintos.join('; ')}). La de este PC solo se usa la primera vez, para crear ${RUTA_ESTADO}: si querías cambiar algo, cámbialo en la app (Ajustes); si lo bueno es lo de la app, pon esos mismos valores en la configuración de este PC y este aviso dejará de salir.`);
      }

      for (const ficha of fichas) {
        if (!ficha.existe) continue;
        if (!idsApp.includes(ficha.id)) {
          decir('aviso', `${ficha.id} está en la configuración de este PC pero no en la de la app: añádela desde la app para que entre en el plan.`);
        }
        try {
          const progreso = progresoParaProfesor({
            id: ficha.id,
            plan: Object.hasOwn(planes, ficha.id) ? planes[ficha.id] : null,
            estado,
            calculo,
            ahora: momento,
          });
          if (ficha.avisos > 0 && typeof progreso.notas === 'string') {
            // El profesor lee progreso.json seguro: aqui se le dice que tiene avisos esperando.
            const nota = `El sincronizador tiene ${plural(ficha.avisos, 'aviso', 'avisos')} sobre plan.json: ${ficha.avisos === 1 ? 'está' : 'están'} en ${ARCHIVO_AVISOS}, junto al plan.`;
            progreso.notas = progreso.notas === '' ? nota : `${progreso.notas} ${nota}`;
          }
          if ((ficha.plan === 'con-errores' || ficha.plan === 'bloqueado') && typeof progreso.notas === 'string') {
            // Lo mas urgente para el profesor va delante: su ultimo plan no ha llegado a la app.
            const nota = notaPlanSinSubir(ficha, Object.hasOwn(planes, ficha.id));
            progreso.notas = progreso.notas === '' ? nota : `${nota} ${progreso.notas}`;
          }
          const carpetaPlan = path.join(ficha.carpeta, SUBCARPETA);
          const destino = path.join(carpetaPlan, ARCHIVO_PROGRESO);
          const previo = await leerTextoSiExiste(destino);
          if (previo !== null && mismoProgreso(previo, progreso)) {
            ficha.progreso = 'sin-cambios';
            continue;
          }
          if (!dryRun) {
            // La carpeta de la asignatura existe (comprobado arriba); solo se crea la subcarpeta.
            await fs.mkdir(carpetaPlan).catch((error) => {
              if (error.code !== 'EEXIST') throw error;
            });
            if (!(await esCarpeta(carpetaPlan))) {
              throw Object.assign(new Error(`«${SUBCARPETA}» no es una carpeta`), { code: 'ENOTDIR' });
            }
            await escribirAtomico(destino, `${JSON.stringify(progreso, null, 2)}\n`);
          }
          ficha.progreso = 'escrito';
          ficha.novedad = true;
          resultado.escrituras.locales.push(destino);
        } catch (error) {
          ficha.progreso = 'error';
          ficha.novedad = true;
          decir('aviso', `${ficha.id}: no se ha podido escribir ${ARCHIVO_PROGRESO} (${motivoLocal(error)}); se reintentará.`);
        }
      }
    }
  } catch (error) {
    if (!(error instanceof ErrorGitHub)) throw error;
    switch (error.tipo) {
      case 'red':
        return fallar(0, 'sin-red', 'Sin conexión con GitHub; se reintentará en la próxima ejecución.');
      case 'limite':
        return fallar(0, 'limite', 'GitHub ha limitado las peticiones por ahora; se reintentará en la próxima ejecución.');
      case 'auth':
        return fallar(1, 'auth', `${error.message} Renueva la sesión con «gh auth login» (o revisa GH_TOKEN) y comprueba que esa cuenta puede leer y escribir en ${cfg.repo}.`);
      case 'no-encontrado':
        return fallar(1, 'repo', `GitHub dice que no encuentra «${cfg.repo}»: o el repositorio no existe, o esta cuenta no tiene acceso a él. Revisa "repo" en la configuración y la sesión de GitHub (gh auth status).`);
      default:
        if (error.status >= 500) return fallar(0, 'servidor', `GitHub ha fallado al responder (${error.status}); se reintentará en la próxima ejecución.`);
        return fallar(1, 'error', error.message);
    }
  }

  for (const ficha of fichas) decir('resumen', lineaResumen(ficha, resultado.dryRun), { novedad: ficha.novedad });
  return cerrar(0, null);
}

// ---------- registro (sync.log) ----------

/**
 * Añade lineas con fecha al registro. Si con ellas pasaria de `maximo` bytes, conserva solo la
 * mitad mas reciente (cortando por lineas enteras).
 */
export async function anotarEnRegistro(ruta, lineas, { ahora = new Date(), maximo = REGISTRO_MAXIMO } = {}) {
  const sueltas = lineas.flatMap((l) => String(l).split(/\r?\n/)).filter((l) => l.trim() !== '');
  if (sueltas.length === 0) return;
  const marca = fechaHoraLocal(instante(ahora));
  const nuevo = Buffer.from(sueltas.map((l) => `${marca}  ${l}\n`).join(''), 'utf8');
  let tamano = 0;
  try {
    tamano = (await fs.stat(ruta)).size;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  if (tamano + nuevo.length <= maximo) {
    await fs.appendFile(ruta, nuevo);
    return;
  }
  const previo = await fs.readFile(ruta);
  const conservar = Math.max(0, Math.floor(maximo / 2) - nuevo.length);
  let cola = previo.subarray(Math.max(0, previo.length - conservar));
  if (cola.length < previo.length) {
    const salto = cola.indexOf(0x0a);
    cola = salto < 0 ? Buffer.alloc(0) : cola.subarray(salto + 1);
  }
  await escribirAtomico(ruta, Buffer.concat([cola, nuevo]));
}

// ---------- linea de comandos ----------

function leerArgumentos(argv) {
  const opciones = { dryRun: false, verbose: false, config: null, gh: null, ayuda: false, errores: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const argumento = argv[i];
    const igual = argumento.startsWith('--') ? argumento.indexOf('=') : -1;
    const nombre = igual < 0 ? argumento : argumento.slice(0, igual);
    const conValor = (campo) => {
      let valor;
      if (igual >= 0) {
        valor = argumento.slice(igual + 1);
      } else if (typeof argv[i + 1] === 'string' && !argv[i + 1].startsWith('-')) {
        // Lo que empieza por guion es otra opcion, no la ruta: «--gh --dry-run» no puede acabar
        // tomando «--dry-run» como ruta y sincronizando de verdad.
        valor = argv[i += 1];
      }
      if (typeof valor !== 'string' || valor === '') opciones.errores.push(`Falta la ruta después de ${nombre}.`);
      else opciones[campo] = valor;
    };
    if (nombre === '--dry-run') opciones.dryRun = true;
    else if (nombre === '--verbose' || nombre === '-v') opciones.verbose = true;
    else if (nombre === '--help' || nombre === '-h') opciones.ayuda = true;
    else if (nombre === '--config') conValor('config');
    else if (nombre === '--gh') conValor('gh');
    else opciones.errores.push(`Opción desconocida: ${argumento}`);
  }
  return opciones;
}

/**
 * El programa de linea de comandos: envuelve a sincronizar(). Devuelve el codigo de salida.
 * `escribir` y `escribirError` reciben cada linea que se muestra (para tests).
 */
export async function principal(argv = process.argv.slice(2), {
  env = process.env,
  escribir = (texto) => process.stdout.write(`${texto}\n`),
  escribirError = (texto) => process.stderr.write(`${texto}\n`),
  fetch: fetchInyectado = globalThis.fetch,
  ahora = () => new Date(),
} = {}) {
  const opciones = leerArgumentos(argv);
  if (opciones.ayuda) {
    escribir(AYUDA_USO);
    return 0;
  }
  if (opciones.errores.length > 0) {
    escribirError([...opciones.errores, '', AYUDA_USO].join('\n'));
    return 1;
  }
  const rutaConfig = opciones.config === null ? CONFIG_POR_DEFECTO : path.resolve(opciones.config);
  const rutaRegistro = path.join(path.dirname(rutaConfig), NOMBRE_REGISTRO);

  let secreto = '';
  const limpio = (texto) => (secreto === '' ? String(texto) : String(texto).split(secreto).join('***'));
  const registro = []; // lineas para sync.log
  const log = (nivel, texto, datos) => {
    const t = limpio(texto);
    if (nivel === 'detalle') {
      if (!opciones.verbose) return;
      escribir(t);
      registro.push(t);
    } else if (nivel === 'error') {
      escribirError(t);
      registro.push(`ERROR: ${t}`);
    } else if (nivel === 'aviso') {
      escribir(`Aviso: ${t}`);
      registro.push(`Aviso: ${t}`);
    } else if (nivel === 'resumen') {
      escribir(t);
      if (datos?.novedad) registro.push(t);
    } else {
      escribir(t);
      registro.push(t);
    }
  };

  let codigo = 1;
  try {
    if (opciones.dryRun) escribir('Simulación (--dry-run): no se escribe nada, ni en GitHub ni en disco.');
    const leida = await leerConfig(rutaConfig);
    if (leida.config === null) {
      log('error', leida.errores.join('\n'));
      codigo = 1;
    } else {
      // Si la ruta de --gh ya no vale (GitHub CLI actualizado o movido), se prueba el del PATH.
      const token = await obtenerToken({ env, gh: opciones.gh === null ? 'gh' : [opciones.gh, 'gh'] });
      if (token === null) {
        log('error', AYUDA_TOKEN);
        codigo = 2;
      } else {
        secreto = token;
        const resultado = await sincronizar({
          config: leida.config,
          token,
          fetch: fetchInyectado,
          ahora,
          log,
          dryRun: opciones.dryRun,
          raiz: RAIZ_PROYECTO,
        });
        codigo = resultado.codigo;
        if (resultado.motivo === null && registro.length === 0) {
          const problemas = resultado.asignaturas.filter((a) => a.problema !== null).map((a) => `${a.id} (${a.problema})`);
          registro.push(`Sin cambios (${plural(resultado.asignaturas.length, 'asignatura', 'asignaturas')}).${problemas.length > 0 ? ` Sigue pendiente: ${problemas.join(', ')}.` : ''}`);
        }
      }
    }
  } catch (error) {
    log('error', `Error inesperado: ${error instanceof Error ? error.message : String(error)}`);
    codigo = 1;
  }
  if (!opciones.dryRun) {
    // Un fallo al escribir el registro no cambia el resultado de la sincronizacion.
    await anotarEnRegistro(rutaRegistro, registro, { ahora: instante(ahora) }).catch(() => {});
  }
  return codigo;
}

function esProgramaPrincipal() {
  if (!process.argv[1]) return false;
  // Node carga el programa por su ruta real: si se le llama a traves de un enlace o de una carpeta
  // redirigida, argv[1] y la URL del modulo no coinciden letra a letra y hay que comparar las reales.
  const real = (r) => {
    try {
      return realpathSync(path.resolve(r));
    } catch {
      return path.resolve(r);
    }
  };
  const igualar = (r) => (process.platform === 'win32' ? real(r).toLowerCase() : real(r));
  return igualar(process.argv[1]) === igualar(fileURLToPath(import.meta.url));
}

if (esProgramaPrincipal()) {
  process.exitCode = await principal();
}
