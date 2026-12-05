// Arranque de la interfaz: conexion, datos, navegacion por hash, repintado y sincronizacion.

import { hoyLocal } from './fechas.js';
import { crearCliente } from './github.js';
import {
  apiBasePorDefecto, borrarConexion, borrarDatosLocales, crearAlmacen, guardarConexion, guardarPlanesVistos, leerConexion,
  leerPlanesVistos,
} from './datos.js';
import { calcularPlan } from './plan-dia.js';
import { crearAcciones } from './vistas/acciones.js';
import { boton, cerrarDialogos, el, icono } from './vistas/dom.js';
import {
  avisoDeSync, cambiosDePlan, esModoPruebas, huellasPlanes, leerRuta, mensajeError, textoSync,
} from './vistas/modelo.js';
import { pintarAlta, pintarCargando, pintarConexion, pintarErrorLectura } from './vistas/inicio.js';
import { pintarHoy } from './vistas/hoy.js';
import { pintarPlan } from './vistas/plan.js';
import { pintarAsignaturas } from './vistas/asignaturas.js';
import { dialogoToken, pintarAjustes } from './vistas/ajustes.js';

// Los modulos han cargado: la red de seguridad de js/arranque.js ya no hace falta.
document.documentElement.dataset.arranque = 'ok';

const NOMBRE_APP = 'Plan de estudio';
const PESTANAS = Object.freeze({
  hoy: { titulo: 'Hoy', icono: 'hoy', pintar: pintarHoy },
  plan: { titulo: 'Plan', icono: 'plan', pintar: pintarPlan },
  asignaturas: { titulo: 'Asignaturas', icono: 'asignaturas', pintar: pintarAsignaturas },
  ajustes: { titulo: 'Ajustes', icono: 'ajustes', pintar: pintarAjustes },
});
const ICONOS_SYNC = Object.freeze({
  ok: 'visto', pendiente: 'subir', sincronizando: 'girar', 'sin-conexion': 'sin-red', error: 'error',
});
// Limites de frecuencia de la sincronizacion automatica.
const ESPERA_AL_VOLVER_MS = 60 * 1000;
const ESPERA_AL_RECUPERAR_RED_MS = 5 * 1000;
const ESPERA_AL_ENTRAR_EN_AJUSTES_MS = 15 * 1000;
const COMPROBAR_DIA_MS = 60 * 1000;
// Al volver a la app se pregunta si hay version nueva de la app, como mucho una vez por hora.
const BUSCAR_VERSION_CADA_MS = 60 * 60 * 1000;
// Con la app abierta y a la vista se sincroniza cada cierto tiempo, para recoger lo de otros dispositivos.
const SINCRONIZAR_CADA_MS = 5 * 60 * 1000;
// Tras un fallo de red se vuelve a intentar unas pocas veces (la red del movil tarda en despertar).
const REINTENTOS_RED_MS = Object.freeze([3000, 10000, 30000]);
// Una peticion que lleva mas de esto ya ha terminado o ha vencido su plazo.
const CADUCIDAD_PETICION_MS = 2 * 60 * 1000;
// Un envio hecho al ocultarse la app sobrevive al cierre de la pagina solo si es pequeno (keepalive).
const TOPE_KEEPALIVE = 30000;
// Si el control pulsado desaparece al repintar, el foco pasa a su relevo.
const RELEVOS_DE_FOCO = Object.freeze([
  [/^dia:(libre|horas)$/, ['dia:normal']],
  [/^dia:normal$/, ['dia:libre']],
  [/^adelantar:abrir$/, ['adelantar:cerrar']],
  [/^adelantar:cerrar$/, ['adelantar:abrir']],
  [/^asignatura:.*:(quitar|editar)$/, ['asignatura:anadir']],
  [/^sync:(token|reintentar)$/, ['sync:ahora']],
]);
const CLAVES_DATOS = new Set(['estudio:estado', 'estudio:planes']);
const CLAVE_CONEXION = 'estudio:conexion';

const nodos = {
  vista: document.getElementById('vista'),
  titulo: document.getElementById('titulo-vista'),
  pestanas: document.getElementById('pestanas'),
  sync: document.getElementById('sync'),
  syncIcono: document.getElementById('sync-icono'),
  syncTexto: document.getElementById('sync-texto'),
  avisos: document.getElementById('avisos'),
  anuncios: document.getElementById('anuncios'),
  saltar: document.getElementById('saltar'),
};

// ---------- estado de la interfaz ----------

let fase = 'cargando'; // 'conexion' | 'cargando' | 'alta' | 'error-lectura' | 'app'
let conexion = null;
let cliente = null;
let almacen = null;
let desuscribir = null;
let hoy = hoyLocal();
let ruta = leerRuta(location.hash);
let calculo = null; // resultado de calcularPlan en cache (null = hay que recalcular)
let errorCalculo = null;
let ultimoResultado = null; // ultimo resultado de cargar()/sincronizar()
let errorConexion = null;
let ultimaPeticion = 0;
let ultimoFallo = false; // el ultimo intento de sincronizar acabo en error
let enCurso = null; // sincronizacion en marcha (promesa) o null
let intentosRed = 0;
let relojRed = null;
let cortarPeticiones = null; // corta las peticiones en vuelo de la conexion vigente
let pintadoProgramado = false;
let syncPintado = '';
let falloAnunciado = false; // se ha anunciado un fallo de sincronizacion y aun no su arreglo
let avisoSyncPintado = '';
let ultimoToque = null; // { clave, momento } del ultimo control tocado en la vista
let avisoInstalar = null;
let versionNueva = false; // el service worker de una version nueva ya ha tomado el control
let ultimaBusquedaVersion = Date.now();
let relojAviso = null;
const desplazamientos = new Map();

function invalidar() {
  calculo = null;
  errorCalculo = null;
}

function obtenerCalculo() {
  if (almacen === null) return null;
  if (calculo === null && errorCalculo === null) {
    try {
      calculo = calcularPlan({ planes: almacen.planes(), estado: almacen.estado(), hoy });
    } catch (error) {
      errorCalculo = error;
    }
  }
  return calculo;
}

// ---------- planes cambiados por el profesor ----------

// Cambios de plan desde la ultima vez que el estudiante los vio en este dispositivo. La primera
// vez, y para asignaturas nuevas aqui, solo se apunta lo que hay (no se avisa de nada).
function cambiosDePlanPendientes() {
  if (almacen === null) return [];
  try {
    const actuales = huellasPlanes(almacen.planes());
    const vistas = leerPlanesVistos();
    if (vistas === null) {
      guardarPlanesVistos(actuales);
      return [];
    }
    const nuevas = Object.keys(actuales).filter((id) => !Object.hasOwn(vistas, id));
    if (nuevas.length > 0) {
      for (const id of nuevas) Object.defineProperty(vistas, id, { value: actuales[id], enumerable: true, writable: true, configurable: true });
      guardarPlanesVistos(vistas);
    }
    return cambiosDePlan(vistas, actuales);
  } catch {
    return [];
  }
}

function marcarPlanesVistos() {
  if (almacen === null) return;
  try {
    guardarPlanesVistos(huellasPlanes(almacen.planes()));
  } catch {
    // sin almacenamiento: el aviso volvera a salir, no pasa nada
  }
  programarPintado();
}

// ---------- avisos breves ----------

function avisar(texto) {
  nodos.avisos.textContent = texto;
  nodos.avisos.hidden = false;
  clearTimeout(relojAviso);
  relojAviso = setTimeout(() => {
    nodos.avisos.hidden = true;
    nodos.avisos.textContent = '';
  }, 6000);
}

// ---------- acciones ----------

const accionesBase = crearAcciones({ almacen: () => almacen, hoy: () => hoy });
const acciones = {};
for (const [nombre, fn] of Object.entries(accionesBase)) {
  if (nombre === 'hayRegistrosHoy') {
    acciones[nombre] = fn;
    continue;
  }
  acciones[nombre] = (...argumentos) => {
    if (almacen === null) return null;
    try {
      const resultado = fn(...argumentos);
      if (!almacen.guardaEnLocal()) avisar('Este dispositivo no deja guardar datos: el cambio se perderá si cierras la app sin conexión.');
      return resultado;
    } catch {
      avisar('No se ha podido guardar el cambio. Vuelve a intentarlo.');
      return null;
    } finally {
      invalidar();
      programarPintado();
    }
  };
}

// ---------- contexto para las vistas ----------

const ctx = {
  get calculo() { return obtenerCalculo(); },
  get errorCalculo() { return errorCalculo; },
  get estado() { return almacen ? almacen.estado() : null; },
  get planes() { return almacen ? almacen.planes() : {}; },
  get hoy() { return hoy; },
  get ruta() { return ruta; },
  get conexion() { return conexion; },
  get almacen() { return almacen; },
  get modoPruebas() { return esModoPruebas(location.hostname); },
  get anfitrion() { return location.hostname; },
  get errorConexion() { return errorConexion; },
  get ultimoResultado() { return ultimoResultado; },
  get cambiosDePlan() { return cambiosDePlanPendientes(); },
  planesVistos: marcarPlanesVistos,
  acciones,
  avisar,
  repintar: programarPintado,
  navegar(destino) {
    if (location.hash === destino) programarPintado();
    else location.hash = destino;
  },
  conectar,
  cambiarToken,
  comprobarConexion,
  desconectar,
  sincronizar: () => sincronizar({ forzar: true }),
  instalacion: {
    get disponible() { return avisoInstalar !== null; },
    get instalada() {
      return window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
    },
    async pedir() {
      const aviso = avisoInstalar;
      if (aviso === null) return;
      avisoInstalar = null;
      try {
        await aviso.prompt();
        await aviso.userChoice;
      } catch {
        // el navegador no ha querido mostrarlo: no pasa nada
      }
      programarPintado();
    },
  },
};

// ---------- pintado ----------

function tituloActual() {
  return fase === 'app' ? PESTANAS[ruta.pestana].titulo : NOMBRE_APP;
}

function pintarMarco() {
  const enApp = fase === 'app';
  nodos.pestanas.hidden = !enApp;
  nodos.sync.hidden = !(enApp || fase === 'alta');
  document.body.classList.toggle('sin-pestanas', !enApp);
  nodos.titulo.textContent = tituloActual();
  document.title = enApp ? `${tituloActual()} · ${NOMBRE_APP}` : NOMBRE_APP;
  for (const enlace of nodos.pestanas.querySelectorAll('.pestana')) {
    if (enApp && enlace.dataset.pestana === ruta.pestana) enlace.setAttribute('aria-current', 'page');
    else enlace.removeAttribute('aria-current');
  }
  pintarSync();
}

// Explicacion del estado de la sincronizacion, con la causa concreta si ha fallado.
function explicacionSync(estado) {
  const { etiqueta, descripcion } = textoSync(estado);
  const fallo = almacen ? almacen.ultimoError() : null;
  if (estado === 'error' && fallo) return `No se ha podido sincronizar. ${mensajeError(fallo)}`;
  return `${etiqueta}. ${descripcion}`;
}

function pintarSync() {
  const estado = almacen ? almacen.sync() : 'ok';
  if (estado === syncPintado) return;
  syncPintado = estado;
  const { etiqueta, descripcion, tono } = textoSync(estado);
  nodos.sync.className = `sync sync-${tono}`;
  nodos.syncIcono.replaceChildren(icono(ICONOS_SYNC[estado] ?? 'visto'));
  nodos.syncTexto.textContent = etiqueta;
  nodos.sync.setAttribute('aria-label', `${etiqueta}. ${descripcion} Pulsa para sincronizar ahora.`);
  nodos.sync.title = descripcion;
  // Quien usa lector de pantalla se entera de que se ha quedado sin conexion, de que la
  // sincronizacion falla y de que vuelve a ir (los pasos intermedios no se anuncian).
  if (almacen === null) {
    falloAnunciado = false;
    nodos.anuncios.textContent = '';
  } else if (estado === 'sin-conexion' || estado === 'error') {
    falloAnunciado = true;
    nodos.anuncios.textContent = explicacionSync(estado);
  } else if (estado === 'ok' && falloAnunciado) {
    falloAnunciado = false;
    nodos.anuncios.textContent = 'Sincronizado de nuevo.';
  }
}

// Aviso visible en la pantalla cuando la sincronizacion falla por algo que no se arregla solo.
function avisoSyncActual() {
  if (almacen === null || fase !== 'app') return null;
  return avisoDeSync(almacen.ultimoError());
}

function claveAvisoSync() {
  const aviso = avisoSyncActual();
  return aviso === null ? '' : `${aviso.accion}|${aviso.titulo}|${aviso.texto}`;
}

function tarjetaAvisoSync() {
  const aviso = avisoSyncActual();
  if (aviso === null) return null;
  return el('section', { clase: 'aviso aviso-mal aviso-sync', 'aria-label': 'Problema al sincronizar' },
    icono('error'),
    el('div', { clase: 'aviso-cuerpo' },
      el('p', { clase: 'aviso-titulo', texto: aviso.titulo }),
      el('p', { clase: 'aviso-texto', texto: aviso.texto }),
      el('div', { clase: 'aviso-acciones' },
        aviso.accion === 'token'
          ? boton('Cambiar token', { variante: 'primario', icono: 'llave', clave: 'sync:token', 'aria-haspopup': 'dialog', alPulsar: () => dialogoToken(ctx) })
          : null,
        boton('Reintentar', { variante: 'secundario', icono: 'girar', clave: 'sync:reintentar', alPulsar: () => sincronizar({ forzar: true }) }))));
}

// Hay una version nueva de la app lista: la pagina abierta sigue con la anterior hasta recargar.
function tarjetaVersionNueva() {
  if (!versionNueva || fase !== 'app') return null;
  return el('section', { clase: 'aviso aviso-aviso', 'aria-label': 'Versión nueva' },
    icono('info'),
    el('div', { clase: 'aviso-cuerpo' },
      el('p', { clase: 'aviso-titulo', texto: 'Hay una versión nueva de la app' }),
      el('p', { clase: 'aviso-texto', texto: 'Actualiza para usarla. Tus datos no se pierden.' }),
      el('div', { clase: 'aviso-acciones' },
        boton('Actualizar', { variante: 'primario', icono: 'girar', clave: 'version:actualizar', alPulsar: () => location.reload() }))));
}

function contenidoDeFase() {
  switch (fase) {
    case 'conexion': return pintarConexion(ctx);
    case 'cargando': return pintarCargando();
    case 'alta': return pintarAlta(ctx);
    case 'error-lectura': return pintarErrorLectura(ctx);
    default: return PESTANAS[ruta.pestana].pintar(ctx);
  }
}

function buscarPorClave(clave) {
  for (const candidato of nodos.vista.querySelectorAll('[data-clave]')) {
    if (candidato.dataset.clave === clave && !candidato.disabled) return candidato;
  }
  return null;
}

// Control que sirve de ancla al repintar: el ultimo que se ha tocado (o el que tiene el foco), si
// esta a la vista. Tras repintar se deja a la misma altura, para que nada salte bajo el dedo.
function anclaDeRepintado(activo) {
  const reciente = ultimoToque !== null && Date.now() - ultimoToque.momento < 3000 ? ultimoToque.clave : undefined;
  const clave = reciente ?? (activo instanceof HTMLElement && nodos.vista.contains(activo) ? activo.dataset.clave : undefined);
  if (!clave || clave.startsWith('auto:')) return null;
  const nodo = buscarPorClave(clave);
  if (nodo === null) return null;
  const caja = nodo.getBoundingClientRect();
  if (caja.bottom < 0 || caja.top > window.innerHeight) return null;
  return { clave, arriba: caja.top };
}

// Repinta la vista activa conservando el desplazamiento y el foco (por data-clave).
function pintar() {
  pintadoProgramado = false;
  pintarMarco();
  const activo = document.activeElement;
  const clave = activo instanceof HTMLElement && nodos.vista.contains(activo) ? activo.dataset.clave : undefined;
  const y = window.scrollY;
  const ancla = anclaDeRepintado(activo);
  let contenido;
  try {
    contenido = contenidoDeFase();
  } catch {
    contenido = el('div', { clase: 'vacio' },
      el('h2', { clase: 'vacio-titulo', texto: 'Algo ha fallado al mostrar esta pantalla' }),
      el('p', { clase: 'vacio-texto', texto: 'Prueba a recargar la app. Tus datos están a salvo.' }),
      el('div', { clase: 'vacio-acciones' },
        boton('Recargar', { variante: 'primario', icono: 'girar', clave: 'error:recargar', alPulsar: () => location.reload() })));
  }
  const avisoSync = tarjetaAvisoSync();
  avisoSyncPintado = claveAvisoSync();
  nodos.vista.replaceChildren(...[tarjetaVersionNueva(), avisoSync, contenido].filter(Boolean));
  // Clave de respaldo (por posicion) para los controles que no tienen una propia.
  let n = 0;
  for (const control of nodos.vista.querySelectorAll('a[href], button, input, select, textarea, summary')) {
    if (!control.dataset.clave) control.dataset.clave = `auto:${n}`;
    n += 1;
  }
  if (clave) {
    let destino = buscarPorClave(clave);
    if (destino === null) {
      // El control que tenia el foco ha desaparecido: el foco pasa a su relevo o, si no lo hay,
      // al contenido (nunca se queda perdido en <body>).
      for (const [patron, relevos] of RELEVOS_DE_FOCO) {
        if (!patron.test(clave)) continue;
        for (const relevo of relevos) {
          destino = buscarPorClave(relevo);
          if (destino !== null) break;
        }
        break;
      }
    }
    if (document.querySelector('dialog[open]') === null || destino !== null) (destino ?? nodos.vista).focus({ preventScroll: true });
  }
  if (window.scrollY !== y) window.scrollTo(0, y);
  if (ancla !== null) {
    const nodo = buscarPorClave(ancla.clave);
    const salto = nodo === null ? 0 : Math.round(nodo.getBoundingClientRect().top - ancla.arriba);
    if (salto !== 0) window.scrollBy(0, salto);
  }
}

function programarPintado() {
  if (pintadoProgramado) return;
  pintadoProgramado = true;
  Promise.resolve().then(() => {
    if (!pintadoProgramado) return;
    if (fase === 'app') pintar();
    else {
      pintadoProgramado = false;
      pintarMarco();
    }
  });
}

function cambiarFase(nueva) {
  // El formulario de alta y el de conexion no se repintan solos: se perderia lo escrito.
  if (nueva === fase && (nueva === 'alta' || nueva === 'conexion')) {
    pintarMarco();
    return;
  }
  const cambia = nueva !== fase;
  fase = nueva;
  if (cambia) cerrarDialogos();
  pintar();
  if (cambia) window.scrollTo(0, 0);
}

// ---------- datos ----------

function alCambiarDatos(evento) {
  if (evento?.datos) invalidar();
  if (almacen !== null && fase !== 'app' && fase !== 'conexion' && almacen.estado() !== null) {
    cambiarFase('app');
    return;
  }
  pintarSync();
  if (evento?.datos || ruta.pestana === 'ajustes' || claveAvisoSync() !== avisoSyncPintado) programarPintado();
}

function resolverFase(resultado) {
  ultimoResultado = resultado;
  invalidar();
  if (almacen.estado() !== null) cambiarFase('app');
  // Una vez ofrecida el alta, un fallo al sincronizar no saca de ella: el indicador avisa del
  // fallo y lo escrito en el formulario se conserva.
  else if (resultado?.primeraVez === true || fase === 'alta') cambiarFase('alta');
  else cambiarFase('error-lectura');
}

// fetch de la conexion vigente: `cortar()` aborta lo que este en vuelo y rechaza lo que venga
// despues, para que al desconectar no salga ni una peticion mas con el token.
function crearFetchCortable() {
  const vivos = new Map(); // AbortController → momento en que empezo la peticion
  let cortado = false;
  const pedir = (url, opciones = {}) => {
    if (cortado) return Promise.reject(new DOMException('Conexión cerrada.', 'AbortError'));
    const ahora = Date.now();
    for (const [control, momento] of vivos) if (ahora - momento > CADUCIDAD_PETICION_MS) vivos.delete(control);
    const control = new AbortController();
    vivos.set(control, ahora);
    const propia = opciones.signal;
    if (propia) {
      if (propia.aborted) control.abort();
      else propia.addEventListener('abort', () => control.abort(), { once: true });
    }
    const extra = { signal: control.signal };
    if (document.visibilityState === 'hidden' && opciones.method === 'PUT' && typeof opciones.body === 'string' && opciones.body.length < TOPE_KEEPALIVE) {
      extra.keepalive = true;
    }
    return fetch(url, { ...opciones, ...extra });
  };
  const cortar = () => {
    cortado = true;
    for (const control of vivos.keys()) control.abort();
    vivos.clear();
  };
  return { pedir, cortar };
}

function detenerAlmacen() {
  if (desuscribir) desuscribir();
  if (almacen) almacen.cerrar();
  if (cortarPeticiones) cortarPeticiones();
  clearTimeout(relojRed);
  relojRed = null;
  intentosRed = 0;
  ultimoFallo = false;
  enCurso = null;
  cortarPeticiones = null;
  desuscribir = null;
  almacen = null;
  cliente = null;
  ultimoResultado = null;
  syncPintado = '';
  invalidar();
}

// Apunta como ha ido un intento de sincronizar y, si ha fallado por la red, programa otro.
function trasSincronizar(resultado) {
  const error = resultado?.error ?? null;
  ultimoFallo = error !== null;
  clearTimeout(relojRed);
  relojRed = null;
  if (error === null) {
    intentosRed = 0;
    return;
  }
  if (error.tipo !== 'red' || intentosRed >= REINTENTOS_RED_MS.length) return;
  const propio = almacen;
  relojRed = setTimeout(() => {
    relojRed = null;
    if (propio === almacen && document.visibilityState === 'visible') sincronizar({ forzar: true, automatico: true });
  }, REINTENTOS_RED_MS[intentosRed]);
  intentosRed += 1;
}

function leerConexionGuardada() {
  try {
    return leerConexion();
  } catch {
    return null;
  }
}

function iniciar() {
  detenerAlmacen();
  conexion = leerConexionGuardada();
  if (conexion === null) {
    cambiarFase('conexion');
    return;
  }
  const red = crearFetchCortable();
  try {
    cliente = crearCliente({ ...conexion, fetch: red.pedir });
    almacen = crearAlmacen({ cliente });
    cortarPeticiones = red.cortar;
  } catch (error) {
    cliente = null;
    almacen = null;
    errorConexion = error;
    fase = '';
    cambiarFase('conexion');
    return;
  }
  errorConexion = null;
  desuscribir = almacen.suscribir(alCambiarDatos);
  fase = '';
  cambiarFase(almacen.estado() !== null ? 'app' : 'cargando');
  ultimaPeticion = Date.now();
  const propio = almacen;
  const carga = propio.cargar().then((resultado) => {
    if (propio !== almacen) return resultado;
    if (enCurso === carga) enCurso = null;
    trasSincronizar(resultado);
    resolverFase(resultado);
    return resultado;
  });
  enCurso = carga;
}

/**
 * Sincroniza con el repositorio. Sin `forzar` respeta una espera minima desde el ultimo intento,
 * salvo que ese intento fallara: entonces se vuelve a probar siempre (al recuperar la red, al
 * volver a la app...). Si ya hay una sincronizacion en marcha, se espera a esa.
 */
function sincronizar({ forzar = false, espera = ESPERA_AL_VOLVER_MS, automatico = false } = {}) {
  if (almacen === null) return Promise.resolve(null);
  if (enCurso !== null) return enCurso;
  const ahora = Date.now();
  // Si lo ultimo ha fallado (un ciclo completo o un envio suelto del almacen), no se espera.
  const fallando = ultimoFallo || almacen.ultimoError() !== null;
  if (!forzar && !fallando && ahora - ultimaPeticion < espera) return Promise.resolve(null);
  if (!automatico) intentosRed = 0;
  ultimaPeticion = ahora;
  const propio = almacen;
  const intento = propio.sincronizar().then((resultado) => {
    if (propio !== almacen) return resultado;
    if (enCurso === intento) enCurso = null;
    trasSincronizar(resultado);
    resolverFase(resultado);
    return resultado;
  });
  enCurso = intento;
  return intento;
}

// ---------- conexion ----------

async function comprobarCliente(candidato, { aceptarPublico = false } = {}) {
  const resultado = await candidato.comprobar();
  if (!resultado.puedeEscribir) throw Object.assign(new Error('El token no puede escribir.'), { tipo: 'solo-lectura' });
  if (!resultado.privado && !aceptarPublico) throw Object.assign(new Error('El repositorio es público.'), { tipo: 'publico' });
  return resultado;
}

/** Comprueba el repositorio y el token, guarda la conexion y carga los datos. Lanza si algo falla. */
async function conectar({ repo, token, aceptarPublico = false }) {
  const candidato = crearCliente({ token, repo, apiBase: apiBasePorDefecto() });
  await comprobarCliente(candidato, { aceptarPublico });
  guardarConexion({ token, repo: candidato.repo });
  iniciar();
}

async function cambiarToken(token) {
  if (conexion === null) return;
  const candidato = crearCliente({ token, repo: conexion.repo, apiBase: conexion.apiBase });
  await comprobarCliente(candidato, { aceptarPublico: true });
  guardarConexion({ token, repo: conexion.repo });
  iniciar();
}

/** → { ok: true, privado } o { ok: false, mensaje }. */
async function comprobarConexion() {
  if (cliente === null) return { ok: false, mensaje: 'No hay conexión guardada.' };
  try {
    const resultado = await cliente.comprobar();
    if (!resultado.puedeEscribir) return { ok: false, mensaje: mensajeError({ tipo: 'solo-lectura' }) };
    return { ok: true, privado: resultado.privado };
  } catch (error) {
    return { ok: false, mensaje: mensajeError(error) };
  }
}

/**
 * Desconecta este dispositivo: corta la sincronizacion (tambien la que este en vuelo) y borra el
 * token y las copias locales de los datos. Si hay cambios sin enviar, antes intenta enviarlos; si
 * no lo consigue devuelve false sin desconectar, salvo con `forzar` (entonces se pierden).
 * → Promise<boolean> true si ha desconectado.
 */
async function desconectar({ forzar = false } = {}) {
  const propio = almacen;
  if (propio !== null && !forzar && propio.hayPendientes()) {
    try {
      await propio.enviarAhora();
    } catch {
      // se comprueba abajo si ha quedado algo sin enviar
    }
    if (propio !== almacen) return true; // entretanto ya se ha cambiado de conexion
    if (propio.hayPendientes()) return false;
  }
  detenerAlmacen();
  try {
    borrarConexion();
    borrarDatosLocales();
  } catch {
    // sin almacenamiento no hay nada que borrar
  }
  conexion = null;
  errorConexion = null;
  cambiarFase('conexion');
  return true;
}

// ---------- refrescos automaticos ----------

function comprobarDia() {
  const ahora = hoyLocal();
  if (ahora === hoy) return false;
  hoy = ahora;
  // Un dialogo abierto habla del dia anterior (sus bloques y sus horas): se cierra.
  cerrarDialogos();
  invalidar();
  programarPintado();
  return true;
}

// Al pasar la app a segundo plano se envia ya lo pendiente: el sistema puede congelar la pagina
// antes de que salte el temporizador de envio.
function alOcultar() {
  if (almacen === null) return;
  try {
    almacen.enviarAhora().catch(() => {});
  } catch {
    // el almacen ya estaba cerrado
  }
}

function alVolver() {
  if (document.visibilityState !== 'visible') {
    alOcultar();
    return;
  }
  comprobarDia();
  buscarVersionNueva();
  if (almacen === null) return;
  // estado() incorpora lo que haya guardado otra pestana en este mismo dispositivo.
  const antes = calculo;
  invalidar();
  if (fase === 'app' && JSON.stringify(obtenerCalculo()) !== JSON.stringify(antes)) programarPintado();
  intentosRed = 0;
  sincronizar({ espera: ESPERA_AL_VOLVER_MS });
}

// La red ha vuelto: si lo ultimo fallo (o esta fallando ahora mismo) se reintenta sin esperas.
function alRecuperarRed() {
  intentosRed = 0;
  const pendiente = enCurso;
  if (pendiente === null) {
    sincronizar({ espera: ESPERA_AL_RECUPERAR_RED_MS });
    return;
  }
  const propio = almacen;
  pendiente.then((resultado) => {
    if (propio === almacen && resultado?.error) sincronizar({ forzar: true });
  });
}

function alCambiarAlmacenamiento(evento) {
  if (evento.storageArea !== window.localStorage) return;
  if (evento.key === CLAVE_CONEXION || evento.key === null) {
    const guardada = leerConexionGuardada();
    if (JSON.stringify(guardada) !== JSON.stringify(conexion)) iniciar();
    return;
  }
  if (CLAVES_DATOS.has(evento.key) && almacen !== null) {
    invalidar();
    alCambiarDatos({ datos: true });
  }
}

function alCambiarRuta() {
  const anterior = `${ruta.pestana}/${ruta.detalle}`;
  desplazamientos.set(anterior, window.scrollY);
  ruta = leerRuta(location.hash);
  if (fase !== 'app') return;
  cerrarDialogos();
  ultimoToque = null;
  pintar();
  window.scrollTo(0, desplazamientos.get(`${ruta.pestana}/${ruta.detalle}`) ?? 0);
  // Al entrar en Ajustes se trae lo ultimo del repositorio: la configuracion se guarda entera y un
  // cambio hecho aqui sobre datos viejos pisaria lo que se haya cambiado en otro dispositivo.
  if (ruta.pestana === 'ajustes') sincronizar({ espera: ESPERA_AL_ENTRAR_EN_AJUSTES_MS });
  // Si el control que tenia el foco ha desaparecido con la pantalla anterior, el foco pasa al contenido.
  if (document.activeElement === null || document.activeElement === document.body) nodos.vista.focus({ preventScroll: true });
}

// ---------- arranque ----------

for (const enlace of nodos.pestanas.querySelectorAll('.pestana')) {
  const definicion = PESTANAS[enlace.dataset.pestana];
  if (definicion) enlace.querySelector('.pestana-icono')?.replaceChildren(icono(definicion.icono));
}

// Tocar el indicador sincroniza y dice en claro como ha ido (el indicador solo no explica nada).
nodos.sync.addEventListener('click', async () => {
  if (almacen === null) return;
  const propio = almacen;
  await sincronizar({ forzar: true });
  if (propio !== almacen) return;
  const estado = propio.sync();
  if (estado === 'ok') avisar('Todo sincronizado.');
  else if (estado === 'error' || estado === 'sin-conexion') avisar(explicacionSync(estado));
});

// Ultimo control tocado en la vista: es el ancla del siguiente repintado.
nodos.vista.addEventListener('pointerdown', (evento) => {
  const control = evento.target instanceof Element ? evento.target.closest('[data-clave]') : null;
  // Una casilla se toca a traves de su etiqueta: el control con clave es el <input> de dentro.
  const casilla = control ?? (evento.target instanceof Element ? evento.target.closest('label')?.querySelector('[data-clave]') : null);
  ultimoToque = casilla ? { clave: casilla.dataset.clave, momento: Date.now() } : null;
}, { passive: true });

nodos.saltar.addEventListener('click', (evento) => {
  evento.preventDefault();
  nodos.vista.focus();
});

window.addEventListener('hashchange', alCambiarRuta);
document.addEventListener('visibilitychange', alVolver);
window.addEventListener('focus', alVolver);
window.addEventListener('pagehide', alOcultar);
window.addEventListener('online', alRecuperarRed);
window.addEventListener('storage', alCambiarAlmacenamiento);
setInterval(comprobarDia, COMPROBAR_DIA_MS);
setInterval(() => {
  if (document.visibilityState === 'visible' && !document.querySelector('dialog[open]')) sincronizar({ espera: SINCRONIZAR_CADA_MS, automatico: true });
}, SINCRONIZAR_CADA_MS);

window.addEventListener('beforeinstallprompt', (evento) => {
  evento.preventDefault();
  avisoInstalar = evento;
  if (ruta.pestana === 'ajustes') programarPintado();
});
window.addEventListener('appinstalled', () => {
  avisoInstalar = null;
  if (ruta.pestana === 'ajustes') programarPintado();
});

// ---------- service worker y versiones ----------

// Pregunta (al abrir y despues como mucho una vez por hora) si hay una version nueva de la app publicada.
function buscarVersionNueva({ ya = false } = {}) {
  if (!('serviceWorker' in navigator) || (!ya && Date.now() - ultimaBusquedaVersion < BUSCAR_VERSION_CADA_MS)) return;
  ultimaBusquedaVersion = Date.now();
  navigator.serviceWorker.getRegistration().then((registro) => registro?.update()).catch(() => {});
}

// El service worker es un extra: si no se puede registrar, la app funciona igual. Cada version de
// la app tiene el suyo (sw.js) con su copia completa: cuando el de una version nueva toma el
// control, la pagina abierta sigue con la anterior y se ofrece actualizar.
function registrarServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  const habiaControl = navigator.serviceWorker.controller !== null;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    // La primera vez que se instala no hay nada que actualizar: la pagina ya es la de esa version.
    if (!habiaControl || versionNueva) return;
    versionNueva = true;
    if (fase === 'app') programarPintado();
  });
  window.addEventListener('load', () => {
    try {
      // Si ya habia una version instalada, se pregunta enseguida por otra nueva (el navegador, por
      // su cuenta, puede tardar en hacerlo y el alumno cerrar la app antes).
      navigator.serviceWorker.register('./sw.js').then(() => {
        if (habiaControl) buscarVersionNueva({ ya: true });
      }).catch(() => {});
    } catch {
      // registro no permitido en este contexto
    }
  });
}

// Dentro de un marco de otra pagina la app no arranca: alguien podria presentarla dentro de una
// pagina enganosa (la pantalla de conexion pide el token).
function enmarcada() {
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

if (enmarcada()) {
  nodos.vista.replaceChildren(el('div', { clase: 'vacio' },
    el('h2', { clase: 'vacio-titulo', texto: 'Esta app no funciona dentro de otra página' }),
    el('p', { clase: 'vacio-texto' },
      el('a', { href: location.href, target: '_top', rel: 'noopener', texto: 'Ábrela en su propia pestaña' }))));
} else {
  registrarServiceWorker();
  iniciar();
}
