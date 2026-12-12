// Datos de la app: conexion guardada, copia local (cache) y sincronizacion con el repo de datos.
//
// Idea central: el estado es fusionable (ver fusionar() en estado.js), asi que «lo pendiente de
// enviar» es simplemente el estado local marcado como pendiente. Se guarda en el almacen local en
// cada cambio; si la app se cierra o no hay red, se envia en la siguiente ocasion. Ante un
// conflicto se relee el remoto, se fusiona y se reintenta: nunca se pisa trabajo de otro dispositivo.
// Todas las operaciones remotas van en serie, de una en una.
//
// La copia local puede compartirse entre varias pestanas: antes de reescribirla siempre se
// incorpora lo que haya guardado otra. Y nunca se descarta por lo que diga el remoto: si app.json
// no aparece, se vuelve a crear a partir de ella.

import { ErrorGitHub, normalizarRepo } from './github.js';
import { fusionar, normalizarEstado } from './estado.js';
import { esIdAsignatura, validarPlan, validarTextoPlan, anotarHechas, normalizarHechas } from './validar.js';

const CLAVE_CONEXION = 'estudio:conexion';
const CLAVE_ESTADO = 'estudio:estado';
const CLAVE_PLANES = 'estudio:planes';
const CLAVE_RESCATE = 'estudio:rescate';
const CLAVE_PLANES_VISTOS = 'estudio:planes-vistos';

const RUTA_ESTADO = 'app.json';
const CARPETA_PLANES = 'planes';
const RUTA_HECHAS = 'hechas.json'; // lo escribe el sincronizador: que dia dio el profesor cada tarea por hecha
const MENSAJE_COMMIT = 'Progreso desde la app';
const API_PUBLICA = 'https://api.github.com';

const ESPERA_ENVIO_MS = 1500;
const REINTENTO_MS = 30000;
const REINTENTO_MAXIMO_MS = 5 * 60 * 1000;
const ESPERA_LIMITE_MAXIMA_MS = 60 * 60 * 1000;
const MAX_CONFLICTOS = 5;
const RESCATE_MAXIMO = 500000;

// ---------- utilidades ----------

function esObjeto(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function leerClave(almacen, clave) {
  try {
    const valor = almacen.getItem(clave);
    return typeof valor === 'string' ? valor : null;
  } catch {
    return null;
  }
}

function ponerClave(almacen, clave, valor) {
  try {
    almacen.setItem(clave, valor);
    return true;
  } catch {
    return false; // sin espacio o almacenamiento desactivado
  }
}

function quitarClave(almacen, clave) {
  try {
    almacen.removeItem(clave);
  } catch {
    // nada que hacer
  }
}

function comoJson(texto) {
  try {
    return JSON.parse(texto.replace(/^﻿/, ''));
  } catch {
    return undefined;
  }
}

function comoError(error) {
  if (error instanceof ErrorGitHub) return error;
  if (esObjeto(error) && typeof error.tipo === 'string') return error;
  return new ErrorGitHub('Ha fallado la sincronización con GitHub.', { tipo: 'otro' });
}

function exigirAlmacen(almacen) {
  if (!almacen || typeof almacen.getItem !== 'function' || typeof almacen.setItem !== 'function' || typeof almacen.removeItem !== 'function') {
    throw new TypeError('Hace falta un almacén con getItem, setItem y removeItem (por ejemplo localStorage).');
  }
}

// ---------- conexion ----------

// En desarrollo (localhost) la app habla con la API falsa de tools/servidor.mjs.
export function apiBasePorDefecto(ubicacion = globalThis.location) {
  const anfitrion = ubicacion?.hostname;
  if ((anfitrion === 'localhost' || anfitrion === '127.0.0.1') && typeof ubicacion.origin === 'string') {
    return `${ubicacion.origin}/fake-api`;
  }
  return API_PUBLICA;
}

// → { token, repo, apiBase } | null
export function leerConexion(almacen = globalThis.localStorage) {
  exigirAlmacen(almacen);
  const texto = leerClave(almacen, CLAVE_CONEXION);
  const guardada = texto === null ? undefined : comoJson(texto);
  if (!esObjeto(guardada)) return null;
  const token = typeof guardada.token === 'string' ? guardada.token.trim() : '';
  const repo = normalizarRepo(guardada.repo);
  if (token === '' || repo === null) return null;
  const apiBase = typeof guardada.apiBase === 'string' && guardada.apiBase !== '' ? guardada.apiBase : apiBasePorDefecto();
  return { token, repo, apiBase };
}

// Guarda { token, repo, apiBase? } y devuelve la conexion normalizada. Lanza si no es valida.
export function guardarConexion(conexion, almacen = globalThis.localStorage) {
  exigirAlmacen(almacen);
  const token = typeof conexion?.token === 'string' ? conexion.token.trim() : '';
  const repo = normalizarRepo(conexion?.repo);
  if (token === '') throw new Error('Falta el token de acceso.');
  if (repo === null) throw new Error('El repositorio debe tener la forma «usuario/nombre».');
  const apiBase = typeof conexion.apiBase === 'string' && conexion.apiBase.trim() !== '' ? conexion.apiBase.trim() : null;
  const guardada = apiBase === null ? { token, repo } : { token, repo, apiBase };
  if (!ponerClave(almacen, CLAVE_CONEXION, JSON.stringify(guardada))) {
    throw new Error('No se ha podido guardar la conexión en este dispositivo.');
  }
  return { token, repo, apiBase: apiBase ?? apiBasePorDefecto() };
}

// Borra solo la conexion: la copia local de los datos (y lo pendiente de enviar) se conserva.
export function borrarConexion(almacen = globalThis.localStorage) {
  exigirAlmacen(almacen);
  quitarClave(almacen, CLAVE_CONEXION);
}

// Borra de este dispositivo las copias de los datos: estado (con lo pendiente de enviar), planes
// y rescate. No toca la conexion. Para «desconectar» de verdad en un dispositivo compartido.
export function borrarDatosLocales(almacen = globalThis.localStorage) {
  exigirAlmacen(almacen);
  for (const clave of [CLAVE_ESTADO, CLAVE_PLANES, CLAVE_RESCATE, CLAVE_PLANES_VISTOS]) quitarClave(almacen, clave);
}

// Huella de los planes que el estudiante ya ha visto en este dispositivo (ver huellasPlanes en
// vistas/modelo.js), para avisarle cuando un profesor cambia el suyo. → objeto | null
export function leerPlanesVistos(almacen = globalThis.localStorage) {
  exigirAlmacen(almacen);
  const texto = leerClave(almacen, CLAVE_PLANES_VISTOS);
  const vistos = texto === null ? undefined : comoJson(texto);
  return esObjeto(vistos) ? vistos : null;
}

export function guardarPlanesVistos(huellas, almacen = globalThis.localStorage) {
  exigirAlmacen(almacen);
  return esObjeto(huellas) && ponerClave(almacen, CLAVE_PLANES_VISTOS, JSON.stringify(huellas));
}

// ---------- almacen de datos ----------

export function crearAlmacen({
  cliente,
  almacen = globalThis.localStorage,
  ahora = () => new Date(),
  esperaMs = ESPERA_ENVIO_MS, // debounce del envio tras actualizar()
  reintentoMs = REINTENTO_MS, // primer reintento automatico tras un fallo (0 = sin reintentos)
} = {}) {
  if (!cliente || ['leer', 'listar', 'escribir', 'comprobar'].some((m) => typeof cliente[m] !== 'function')) {
    throw new TypeError('crearAlmacen necesita un cliente creado con crearCliente().');
  }
  exigirAlmacen(almacen);

  // La cache es de un repo concreto: la de otro repo no se mezcla. GitHub no distingue mayusculas
  // en «usuario/repositorio», asi que la identidad tampoco.
  const identidad = `${cliente.apiBase ?? ''}|${cliente.repo ?? ''}`;
  const identidadPlana = identidad.toLowerCase();
  const esEsteRepo = (id) => typeof id === 'string' && id.toLowerCase() === identidadPlana;

  let estado = null; // siempre normalizado (o null si aun no hay datos)
  let sha = null; // sha del app.json remoto que creemos vigente
  let pendiente = false; // hay cambios locales sin confirmar en remoto
  let revision = 0; // sube con cada cambio local; sirve para saber si un envio lo incluia todo
  let textoGuardado; // ultimo texto visto en CLAVE_ESTADO (undefined = aun no se ha leido)
  let persistente = true; // false si el almacen local rechaza las escrituras
  // Estado creado aqui desde cero (alta inicial) que aun no se ha contrastado con el remoto: si
  // resulta que ya habia un app.json con su config, esa config manda sobre la recien creada.
  let provisional = false;
  let remotoVisto = false; // el ultimo ciclo consiguio leer (o descartar que exista) app.json
  let remotoIlegible = false; // en la ultima lectura, app.json existia pero no era un estado legible

  let cachePlanes = {}; // { ID: { sha, texto, bueno } }  (bueno = ultimo plan valido, normalizado)
  let hechas = {}; // { ID: { tarea: 'AAAA-MM-DD' | null } }
  let vistaPlanes = {}; // { ID: { plan, errores, avisos, anterior } }
  let planesLeidos = false;

  let enCurso = 0;
  let fallo = null;
  let ultimaSync = null;
  let cola = Promise.resolve();
  let cicloEnCola = null;
  let relojEnvio = null;
  let relojReintento = null;
  let esperaReintento = reintentoMs;
  let cerrado = false;
  let syncAvisado = 'ok';
  const oyentes = new Set();

  const huella = (v) => JSON.stringify(v);
  const configVacia = huella(normalizarEstado(null).config);

  // Devuelve `mio` con la config de `establecido`, o null si este no trae una config de verdad.
  function cederConfig(mio, establecido) {
    if (huella(establecido.config) === configVacia) return null;
    return { ...mio, config: establecido.config };
  }

  function instante() {
    try {
      const v = ahora();
      const fecha = v instanceof Date ? v : new Date(v);
      return Number.isFinite(fecha.getTime()) ? fecha : new Date();
    } catch {
      return new Date();
    }
  }

  // ----- avisos -----

  function sync() {
    if (enCurso > 0) return 'sincronizando';
    if (fallo !== null) return fallo.tipo === 'red' ? 'sin-conexion' : 'error';
    return pendiente ? 'pendiente' : 'ok';
  }

  function avisar(hayDatosNuevos) {
    const actual = sync();
    if (!hayDatosNuevos && actual === syncAvisado) return;
    syncAvisado = actual;
    for (const oyente of [...oyentes]) {
      try {
        oyente({ datos: hayDatosNuevos, sync: actual });
      } catch {
        // un oyente roto no debe parar la sincronizacion
      }
    }
  }

  // ----- copia local -----

  // Tras cerrar() no se hace ninguna peticion mas ni se vuelve a escribir en el almacen local.
  function exigirAbierto() {
    if (cerrado) throw new ErrorGitHub('La conexión se ha cerrado.', { tipo: 'cerrado' });
  }

  function rescatar(motivo, texto) {
    if (cerrado) return;
    ponerClave(almacen, CLAVE_RESCATE, JSON.stringify({ motivo, cuando: instante().toISOString(), texto: texto.slice(0, RESCATE_MAXIMO) }));
  }

  function guardarEstadoLocal() {
    if (cerrado) return;
    const copia = { v: 1, id: identidad, pendiente, sha, guardado: instante().toISOString(), estado };
    if (provisional && estado !== null) copia.provisional = true;
    const texto = JSON.stringify(copia);
    persistente = ponerClave(almacen, CLAVE_ESTADO, texto);
    if (persistente) textoGuardado = texto;
  }

  // Incorpora lo que haya en el almacen local si no lo escribio esta instancia (arranque de la app
  // u otra pestana). Devuelve true si cambia el estado en memoria. Se llama al empezar cada
  // operacion y tambien justo antes de reescribir la copia local tras una espera de red: asi lo
  // que otra pestana haya guardado entretanto nunca se pisa.
  // Con `programar` (llamadas de fuera de la cola), si lo absorbido trae cambios sin enviar se
  // programa su envio: la pestana que los hizo puede haberse cerrado antes de mandarlos.
  function absorberLocal({ programar = false } = {}) {
    const texto = leerClave(almacen, CLAVE_ESTADO);
    if (texto === null || texto === textoGuardado) {
      if (textoGuardado === undefined) textoGuardado = null;
      return false;
    }
    textoGuardado = texto;
    const copia = comoJson(texto);
    if (!esObjeto(copia)) {
      rescatar('copia local ilegible', texto);
      return false;
    }
    if (!esEsteRepo(copia.id)) {
      if (copia.pendiente === true) rescatar('cambios sin enviar de otro repositorio', texto);
      return false;
    }
    if (!esObjeto(copia.estado)) return false;
    const suyo = normalizarEstado(copia.estado);
    const suPendiente = copia.pendiente === true;
    const suSha = typeof copia.sha === 'string' && copia.sha !== '' ? copia.sha : null;
    const suProvisional = copia.provisional === true;
    let cambia = true;
    if (estado === null) {
      estado = suyo;
      pendiente = suPendiente;
      sha = suSha;
      provisional = suProvisional;
      revision += 1;
    } else {
      let mio = estado;
      let otro = suyo;
      if (provisional && !suProvisional) {
        const cedido = cederConfig(mio, otro);
        if (cedido !== null) {
          mio = cedido;
          provisional = false;
        }
      } else if (!provisional && suProvisional) {
        otro = cederConfig(otro, mio) ?? otro;
      }
      const fusionado = fusionar(mio, otro);
      const despues = huella(fusionado);
      cambia = despues !== huella(estado);
      if (cambia) {
        estado = fusionado;
        revision += 1; // un envio en vuelo ya no lo incluye todo
      }
      if (suPendiente) {
        if (cambia) pendiente = true;
        if (sha === null) sha = suSha;
      } else if (despues === huella(suyo)) {
        // La otra instancia ya ha confirmado en remoto un estado que contiene todo lo de esta.
        const estabaPendiente = pendiente;
        pendiente = false;
        sha = suSha;
        if (estabaPendiente) alExito();
      } else if (!pendiente) {
        sha = suSha; // dos copias ya enviadas: vale el sha de la mas reciente
      }
    }
    if (programar && suPendiente && cambia) programarEnvio();
    return cambia;
  }

  function interpretarPlan(id, entrada) {
    const nuevo = validarTextoPlan(entrada.texto, { idEsperado: id });
    if (nuevo.ok) {
      entrada.bueno = nuevo.plan;
      return { plan: anotarHechas(nuevo.plan, hechas[id]), errores: nuevo.errores, avisos: nuevo.avisos, anterior: false };
    }
    // El plan nuevo tiene errores: se sigue usando el ultimo que estaba bien, avisando.
    if (entrada.bueno !== null) {
      const previo = validarPlan(entrada.bueno, { idEsperado: id });
      if (previo.ok) return { plan: anotarHechas(previo.plan, hechas[id]), errores: nuevo.errores, avisos: nuevo.avisos, anterior: true };
      entrada.bueno = null;
    }
    return { plan: null, errores: nuevo.errores, avisos: nuevo.avisos, anterior: false };
  }

  function recalcularPlanes() {
    const vista = {};
    for (const id of Object.keys(cachePlanes)) vista[id] = interpretarPlan(id, cachePlanes[id]);
    const cambia = huella(vista) !== huella(vistaPlanes);
    vistaPlanes = vista;
    return cambia;
  }

  function leerPlanesLocales() {
    if (planesLeidos) return;
    planesLeidos = true;
    const texto = leerClave(almacen, CLAVE_PLANES);
    const copia = texto === null ? undefined : comoJson(texto);
    if (!esObjeto(copia) || !esEsteRepo(copia.id) || !esObjeto(copia.planes)) return;
    const cache = {};
    for (const id of Object.keys(copia.planes)) {
      const e = copia.planes[id];
      if (!esIdAsignatura(id) || !esObjeto(e) || typeof e.texto !== 'string') continue;
      cache[id] = { sha: typeof e.sha === 'string' ? e.sha : null, texto: e.texto, bueno: esObjeto(e.bueno) ? e.bueno : null };
    }
    cachePlanes = cache;
    hechas = normalizarHechas(copia.hechas);
    recalcularPlanes();
  }

  function guardarPlanesLocales() {
    if (cerrado) return;
    ponerClave(almacen, CLAVE_PLANES, JSON.stringify({ v: 1, id: identidad, planes: cachePlanes, hechas }));
  }

  function asegurarLocal(opciones) {
    leerPlanesLocales();
    return absorberLocal(opciones);
  }

  // ----- remoto: estado -----

  // Lee app.json y lo combina con lo local. Solo se llama dentro de la cola.
  async function traerEstado({ comprobarSiFalta = false } = {}) {
    exigirAbierto();
    const remoto = await cliente.leer(RUTA_ESTADO);
    exigirAbierto();
    // Un 404 tambien puede ser «sin acceso al repo»: se confirma antes de darlo por inexistente.
    if (remoto === null && comprobarSiFalta) {
      await cliente.comprobar();
      exigirAbierto();
    }
    const antes = huella(estado);
    absorberLocal(); // lo que otra pestana haya guardado durante la espera
    remotoVisto = true;
    remotoIlegible = false;
    if (remoto === null) {
      // No existe (o la lectura ha fallado de forma pasajera). La copia local nunca se descarta:
      // si hay estado se vuelve a crear el archivo. Si en realidad seguia ahi, el envio sin sha
      // da conflicto y se resuelve releyendo y fusionando, como cualquier otro.
      sha = null;
      if (estado !== null) pendiente = true;
    } else {
      sha = remoto.sha;
      const leido = comoJson(remoto.contenido);
      if (!esObjeto(leido)) {
        // app.json remoto ilegible: si hay copia local, se reenvia (el historial de git guarda lo anterior).
        remotoIlegible = true;
        if (estado !== null) pendiente = true;
      } else {
        const suyo = normalizarEstado(leido);
        let mio = estado;
        if (mio !== null && provisional) {
          const cedido = cederConfig(mio, suyo);
          if (cedido !== null) {
            mio = cedido;
            provisional = false;
          }
        }
        // Siempre se fusiona, tambien sin cambios pendientes: asi una lectura atrasada del remoto
        // nunca hace retroceder lo que ya se ve en este dispositivo.
        estado = mio === null ? suyo : fusionar(mio, suyo);
        pendiente = huella(estado) !== huella(suyo); // false si el remoto ya lo tiene todo
      }
    }
    guardarEstadoLocal();
    if (huella(estado) !== antes) avisar(true);
  }

  // Envia el estado local mientras haya algo pendiente. Solo se llama dentro de la cola.
  async function empujar() {
    let conflictos = 0;
    while (pendiente && estado !== null) {
      const revisionEnviada = revision;
      const shaUsado = sha;
      const texto = `${JSON.stringify(estado, null, 2)}\n`;
      try {
        exigirAbierto();
        const resultado = await cliente.escribir(RUTA_ESTADO, texto, { sha: shaUsado ?? undefined, mensaje: MENSAJE_COMMIT });
        exigirAbierto();
        // Antes de reescribir la copia local: lo que otra pestana haya guardado durante el envio.
        const absorbido = absorberLocal();
        sha = resultado.sha;
        provisional = false;
        remotoIlegible = false; // lo que hubiera se acaba de sustituir por un estado bueno
        if (revision === revisionEnviada) pendiente = false; // si no, hubo cambios durante el envio: otra vuelta
        guardarEstadoLocal();
        if (absorbido) avisar(true);
      } catch (error) {
        const e = comoError(error);
        // Conflicto (o archivo desaparecido): releer, fusionar y volver a intentarlo.
        const reintentable = e.tipo === 'conflicto' || (e.tipo === 'no-encontrado' && shaUsado !== null);
        if (!reintentable || conflictos >= MAX_CONFLICTOS) throw e;
        conflictos += 1;
        await traerEstado();
      }
    }
  }

  // ----- remoto: planes -----

  async function traerPlanes() {
    exigirAbierto();
    const lista = await cliente.listar(CARPETA_PLANES);
    exigirAbierto();
    const archivos = new Map();
    for (const a of lista) {
      const m = a.tipo === 'dir' ? null : /^(.+)\.json$/i.exec(a.nombre);
      if (m && esIdAsignatura(m[1])) archivos.set(m[1], a);
    }
    const leidos = new Map();
    const errores = [];
    // Fechas de las tareas que el profesor ha dado por hechas. Si no se puede leer, vale lo que habia.
    let hechasNuevas = hechas;
    const leerHechas = (async () => {
      try {
        const remoto = await cliente.leer(RUTA_HECHAS);
        hechasNuevas = remoto === null ? {} : normalizarHechas(comoJson(remoto.contenido));
      } catch (error) {
        errores.push(comoError(error));
      }
    })();
    await Promise.all([leerHechas, ...[...archivos].map(async ([id, archivo]) => {
      const previa = Object.hasOwn(cachePlanes, id) ? cachePlanes[id] : null;
      // Mismo sha que la copia guardada: no hace falta descargarlo otra vez.
      if (previa !== null && previa.sha !== null && previa.sha === archivo.sha) {
        leidos.set(id, previa);
        return;
      }
      try {
        exigirAbierto();
        const remoto = await cliente.leer(archivo.ruta);
        if (remoto !== null) leidos.set(id, { sha: remoto.sha, texto: remoto.contenido, bueno: previa?.bueno ?? null });
      } catch (error) {
        errores.push(comoError(error));
        if (previa !== null) leidos.set(id, previa);
      }
    })]);
    exigirAbierto();
    const cache = {};
    for (const id of archivos.keys()) {
      if (leidos.has(id)) cache[id] = leidos.get(id);
    }
    const antes = huella([cachePlanes, hechas]);
    cachePlanes = cache;
    hechas = hechasNuevas;
    const cambiaVista = recalcularPlanes(); // tambien actualiza «bueno»
    if (huella([cachePlanes, hechas]) !== antes) guardarPlanesLocales();
    if (cambiaVista) avisar(true);
    if (errores.length > 0) throw errores[0];
  }

  // ----- cola, temporizadores y resultado -----

  function enSerie(tarea) {
    const resultado = cola.then(async () => {
      enCurso += 1;
      avisar(false);
      try {
        return await tarea();
      } finally {
        enCurso -= 1;
        avisar(false);
      }
    });
    cola = resultado.catch(() => {});
    return resultado;
  }

  function quitarReloj(reloj) {
    if (reloj !== null) clearTimeout(reloj);
    return null;
  }

  function ponerReloj(ms, alVencer) {
    const reloj = setTimeout(alVencer, Math.max(0, ms));
    if (typeof reloj === 'object' && typeof reloj.unref === 'function') reloj.unref(); // en Node no retiene el proceso
    return reloj;
  }

  function alExito() {
    fallo = null;
    ultimaSync = instante().toISOString();
    esperaReintento = reintentoMs;
    relojReintento = quitarReloj(relojReintento);
  }

  function alFallo(error) {
    fallo = comoError(error);
    relojReintento = quitarReloj(relojReintento);
    // Un token rechazado no se arregla solo; el resto se reintenta con esperas crecientes.
    if (cerrado || !pendiente || !(reintentoMs > 0) || fallo.tipo === 'auth') return;
    let espera = esperaReintento;
    if (typeof fallo.reintentarEn === 'number') {
      espera = Math.max(espera, Math.min(fallo.reintentarEn - Date.now(), ESPERA_LIMITE_MAXIMA_MS));
    }
    esperaReintento = Math.min(esperaReintento * 2, Math.max(reintentoMs, REINTENTO_MAXIMO_MS));
    relojReintento = ponerReloj(espera, () => {
      relojReintento = null;
      enSerie(soloEnviar);
    });
  }

  async function soloEnviar() {
    if (cerrado) return;
    try {
      if (absorberLocal()) avisar(true);
      if (!pendiente) return; // ya lo envio otro ciclo: no hay nada que confirmar ni que borrar
      await empujar();
      alExito();
    } catch (error) {
      alFallo(error);
    }
  }

  function programarEnvio() {
    if (cerrado) return;
    relojEnvio = quitarReloj(relojEnvio);
    relojEnvio = ponerReloj(esperaMs, () => {
      relojEnvio = null;
      enSerie(soloEnviar);
    });
  }

  // true solo si se ha comprobado con el repositorio que aun no hay datos (app.json no existe o no
  // contiene un estado legible) y tampoco hay copia local: unico caso en que procede el alta inicial.
  // Con estado null y primeraVez false no se sabe si hay datos (sin red, sin acceso...).
  function primeraVez() {
    return estado === null && remotoVisto;
  }

  function instantanea(error) {
    return { estado, planes: vistaPlanes, desdeCache: error !== null, error, primeraVez: primeraVez(), ilegible: remotoIlegible };
  }

  // Ciclo completo: traer el estado remoto, fusionar, enviar lo pendiente y refrescar los planes.
  async function ciclo() {
    let error = null;
    try {
      remotoVisto = false;
      if (asegurarLocal()) avisar(true);
      await traerEstado({ comprobarSiFalta: true });
      await empujar();
    } catch (e) {
      error = comoError(e);
    }
    // Sin red, sin acceso o sin repositorio a la vista (un 404 del repo: token sin permiso, repo
    // movido o borrado) no se tocan los planes: se sirve la copia local, con su «ultimo plan bueno».
    // Si no, la lista vacia de un 404 se tomaria por «ya no hay planes» y los borraria.
    if (error === null || !['red', 'auth', 'no-encontrado', 'cerrado'].includes(error.tipo)) {
      try {
        await traerPlanes();
      } catch (e) {
        error ??= comoError(e);
      }
    }
    if (error === null) alExito();
    else alFallo(error);
    return instantanea(error);
  }

  function pedirCiclo() {
    relojEnvio = quitarReloj(relojEnvio);
    relojReintento = quitarReloj(relojReintento);
    if (cicloEnCola !== null) return cicloEnCola; // ya hay uno esperando turno: vale el mismo
    const promesa = enSerie(() => {
      cicloEnCola = null;
      return ciclo();
    });
    cicloEnCola = promesa;
    return promesa;
  }

  // ----- API publica -----

  function actualizar(fn) {
    if (typeof fn !== 'function') throw new TypeError('actualizar necesita una función (estado) → estado nuevo.');
    if (cerrado) return estado;
    const absorbido = asegurarLocal({ programar: true });
    const previo = estado;
    const propuesto = fn(previo);
    if (propuesto === null || propuesto === undefined) {
      if (absorbido) avisar(true);
      return estado;
    }
    if (!esObjeto(propuesto)) throw new TypeError('La función de actualizar debe devolver un estado.');
    // Fusionar con lo anterior garantiza que ningun cambio puede borrar registros por error:
    // los cambios legitimos llevan un `ts` posterior y ganan igualmente.
    const nuevo = previo === null ? normalizarEstado(propuesto) : fusionar(previo, propuesto);
    if (previo !== null && huella(nuevo) === huella(previo)) {
      if (absorbido) avisar(true);
      return estado;
    }
    estado = nuevo;
    if (previo === null) provisional = true;
    revision += 1;
    pendiente = true;
    guardarEstadoLocal();
    programarEnvio();
    avisar(true);
    return estado;
  }

  return Object.freeze({
    // Carga inicial: nunca lanza. Con fallos de red o de acceso devuelve la copia local con
    // desdeCache: true y el motivo en `error` (un ErrorGitHub). `estado: null` solo significa
    // «todavia no hay datos» si ademas `primeraVez` es true.
    cargar: () => pedirCiclo(),
    actualizar,
    sincronizar: () => pedirCiclo(),
    estado() {
      asegurarLocal({ programar: true });
      return estado;
    },
    planes() {
      asegurarLocal({ programar: true });
      return vistaPlanes;
    },
    sync,
    suscribir(fn) {
      if (typeof fn !== 'function') throw new TypeError('suscribir necesita una función.');
      oyentes.add(fn);
      return () => {
        oyentes.delete(fn);
      };
    },
    // Extras
    primeraVez,
    // true si en la ultima lectura app.json existia pero no se pudo entender (con primeraVez true,
    // dar de alta lo sustituiria: la interfaz debe avisarlo antes).
    remotoIlegible: () => remotoIlegible,
    // Envia ya lo pendiente, sin esperar al temporizador (p. ej. al pasar la app a segundo plano).
    enviarAhora() {
      if (cerrado || !pendiente || estado === null) return Promise.resolve();
      relojEnvio = quitarReloj(relojEnvio);
      return enSerie(soloEnviar);
    },
    hayPendientes: () => pendiente,
    ultimoError: () => fallo,
    ultimaSincronizacion: () => ultimaSync,
    guardaEnLocal: () => persistente,
    // Cierra el almacen (p. ej. al desconectar): para los temporizadores y corta lo que este en
    // marcha. Desde aqui no se lanza ninguna peticion mas con el token ni se escribe en el almacen
    // local; lo que hubiera guardado sigue ahi hasta que se borre con borrarDatosLocales().
    cerrar() {
      cerrado = true;
      relojEnvio = quitarReloj(relojEnvio);
      relojReintento = quitarReloj(relojReintento);
    },
  });
}
