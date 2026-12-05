// Estado de la app (app.json): creacion, normalizacion, fusion entre dispositivos y consultas.
// Modulo puro: nada de DOM, red ni reloj implicito. Ninguna funcion muta sus argumentos.
// Los objetos-mapa (dias, registros, ajustes) solo admiten claves validadas, nunca nombres
// heredados de Object.prototype, y siempre se leen con Object.hasOwn.

import { esClaveSegura, esFechaReal, esIdAsignatura, esIdTarea } from './validar.js';

export const PALETA = Object.freeze([
  '#2563eb', '#dc2626', '#059669', '#d97706', '#7c3aed', '#db2777', '#0891b2', '#65a30d',
]);

const TS_CERO = '1970-01-01T00:00:00.000Z';
// Un ts igual o posterior a este limite no es «muy reciente», es basura: se trata como si faltara.
// Si se aceptara hasta el tope del formato, un valor colocado ahi (app.json corrupto) no podria
// ser superado por ningun cambio posterior y esa entrada quedaria bloqueada en todos los dispositivos.
const TS_LIMITE = '3000-01-01T00:00:00.000Z';
const HORAS_MIN = 5;
const HORAS_MAX = 8;
const HORAS_DIA_EXAMEN = 3;
const TOPE_DIA = 24;
const TOPE_EXTRA = 200;
const TOPE_GENERACION = 1e9;
const TOPE_POSICION = 1e6;
const CAMPOS_HORAS = Object.freeze(['horasMin', 'horasMax', 'horasDiaExamen']);
const HORAS_DEFECTO = Object.freeze({ horasMin: HORAS_MIN, horasMax: HORAS_MAX, horasDiaExamen: HORAS_DIA_EXAMEN });

const RE_TS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const RE_TS_LAXO = /^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const RE_ID_REGISTRO = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,99}$/;

// ---------- utilidades internas ----------

function esObjeto(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function propia(obj, clave) {
  return Object.hasOwn(obj, clave) ? obj[clave] : undefined;
}

function esNumero(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

// Redondea a medias horas y acota a [min, max].
function aMedias(n, min, max) {
  return Math.min(max, Math.max(min, Math.round(n * 2) / 2));
}

function isoSeguro(ms) {
  if (!Number.isFinite(ms)) return null;
  try {
    const s = new Date(ms).toISOString();
    return RE_TS.test(s) && s < TS_LIMITE ? s : null;
  } catch {
    return null;
  }
}

// Devuelve el ts en la forma exacta de toISOString(), o null si no es un instante UTC valido.
function tsCanonico(v) {
  if (typeof v !== 'string') return null;
  const m = RE_TS_LAXO.exec(v);
  if (!m) return null;
  const iso = isoSeguro(Date.parse(v));
  return iso !== null && iso.slice(0, 10) === m[1] ? iso : null;
}

// Convierte el reloj inyectado (Date, cadena ISO, milisegundos o funcion) en ts. Lanza si falta.
function tsDe(ahora) {
  let v = ahora;
  if (typeof v === 'function') v = v();
  let ts = null;
  if (v instanceof Date) ts = isoSeguro(v.getTime());
  else if (typeof v === 'number') ts = isoSeguro(v);
  else if (typeof v === 'string') ts = tsCanonico(v) ?? isoSeguro(Date.parse(v));
  if (ts === null) {
    throw new TypeError('Falta «ahora» o no es válido: pasa un Date, una cadena ISO, milisegundos o una función que lo devuelva.');
  }
  return ts;
}

// Un cambio nuevo siempre debe ganar al valor que sustituye, aunque el reloj local vaya atrasado.
function tsPosterior(nuevo, previo) {
  if (typeof previo !== 'string' || previo < nuevo) return nuevo;
  return isoSeguro(Date.parse(previo) + 1) ?? previo;
}

function esIdRegistro(k) {
  return typeof k === 'string' && RE_ID_REGISTRO.test(k) && esClaveSegura(k);
}

function partirClaveAjuste(k) {
  if (typeof k !== 'string') return null;
  const corte = k.indexOf('/');
  if (corte < 0) return null;
  const asignatura = k.slice(0, corte);
  const tarea = k.slice(corte + 1);
  return esIdAsignatura(asignatura) && esIdTarea(tarea) ? { asignatura, tarea } : null;
}

// Objeto-mapa con las claves ordenadas (forma canonica: mismo contenido → mismo JSON).
function mapaOrdenado(entradas) {
  const unicas = new Map(entradas);
  const claves = [...unicas.keys()].sort();
  return Object.fromEntries(claves.map((k) => [k, unicas.get(k)]));
}

function exigir(condicion, mensaje) {
  if (!condicion) throw new TypeError(mensaje);
}

function describir(v) {
  if (typeof v === 'string') return `«${v.slice(0, 40)}»`;
  if (v === null || v === undefined || typeof v === 'number' || typeof v === 'boolean') return String(v);
  return `un valor de tipo ${Array.isArray(v) ? 'lista' : typeof v}`;
}

// ---------- normalizacion ----------

function normalizarDia(fecha, v) {
  if (!esFechaReal(fecha) || !esObjeto(v)) return null;
  const horas = propia(v, 'horas');
  if (horas !== null && !esNumero(horas)) return null;
  return {
    horas: horas === null ? null : aMedias(horas, 0, TOPE_DIA),
    ts: tsCanonico(propia(v, 'ts')) ?? TS_CERO,
  };
}

function normalizarRegistro(id, v) {
  if (!esIdRegistro(id) || !esObjeto(v)) return null;
  const asignatura = propia(v, 'asignatura');
  const tarea = propia(v, 'tarea');
  const fecha = propia(v, 'fecha');
  const horas = propia(v, 'horas');
  if (!esIdAsignatura(asignatura) || !esIdTarea(tarea) || !esFechaReal(fecha)) return null;
  const registro = {
    asignatura,
    tarea,
    fecha,
    horas: esNumero(horas) ? aMedias(horas, 0, TOPE_DIA) : 0,
    completa: propia(v, 'completa') === true,
    borrado: propia(v, 'borrado') === true,
    ts: tsCanonico(propia(v, 'ts')) ?? TS_CERO,
  };
  // Opcional: generacion del registro (ver unirRegistros). Sin ella es un registro antiguo (0).
  const gen = propia(v, 'gen');
  if (Number.isInteger(gen) && gen >= 1) {
    registro.gen = Math.min(gen, TOPE_GENERACION);
    if (registro.borrado) {
      registro.horas = 0;
      registro.completa = false;
    }
  }
  return registro;
}

function generacionDe(registro) {
  return Number.isInteger(registro?.gen) && registro.gen >= 1 ? registro.gen : 0;
}

function normalizarAjuste(clave, v) {
  if (partirClaveAjuste(clave) === null || !esObjeto(v)) return null;
  const extra = propia(v, 'extraHoras');
  if (!esNumero(extra)) return null;
  const ajuste = { extraHoras: aMedias(extra, 0, TOPE_EXTRA), ts: tsCanonico(propia(v, 'ts')) ?? TS_CERO };
  // Opcionales: dia (local) del ultimo cambio y horas extra que habia al empezar ese dia.
  const fecha = propia(v, 'fecha');
  const antes = propia(v, 'antes');
  if (esFechaReal(fecha) && esNumero(antes)) {
    ajuste.fecha = fecha;
    ajuste.antes = aMedias(antes, 0, TOPE_EXTRA);
  }
  return ajuste;
}

// Normaliza un objeto-mapa entrada a entrada; lo que no valga (o lance al leerlo) se descarta.
function normalizarMapa(mapa, normalizarEntrada) {
  const entradas = [];
  let claves = [];
  try {
    if (esObjeto(mapa)) claves = Object.keys(mapa);
  } catch {
    claves = [];
  }
  for (const clave of claves) {
    try {
      const valor = normalizarEntrada(clave, mapa[clave]);
      if (valor !== null) entradas.push([clave, valor]);
    } catch {
      // entrada ilegible: se descarta
    }
  }
  return mapaOrdenado(entradas);
}

function normalizarAsignaturas(lista) {
  const salida = [];
  const vistos = new Set();
  if (!Array.isArray(lista)) return salida;
  for (let i = 0; i < lista.length; i += 1) {
    try {
      const a = lista[i];
      if (!esObjeto(a)) continue;
      const id = propia(a, 'id');
      const examen = propia(a, 'examen');
      if (!esIdAsignatura(id) || !esFechaReal(examen) || vistos.has(id)) continue;
      vistos.add(id);
      salida.push({ id, examen });
    } catch {
      // asignatura ilegible: se descarta
    }
  }
  return salida;
}

// ----- config -----
//
// La config se fusiona pieza a pieza: cada hora (horasMin, horasMax, horasDiaExamen) y cada
// asignatura lleva su propia marca de tiempo, y una asignatura quitada deja una marca de borrado.
// Asi dos dispositivos que cambian cosas distintas sin sincronizar entre medias conservan las dos.
//
// En app.json las marcas van en `config.marcas` (campo adicional y opcional):
//   marcas: {
//     horasMin: ts, horasMax: ts, horasDiaExamen: ts,
//     horasMinPedida: n,          // solo si el minimo pedido supera al maximo vigente (ver abajo)
//     base: ts,                   // hasta ese instante, la lista de asignaturas era justo esta
//     asignaturas: { ID: { pos, ts } | { borrada: true, ts } },
//   }
// Una config sin `marcas` (las de antes, o la recien creada) equivale a tener todas las marcas y
// la base en `modificado`: frente a otra config, una asignatura que no esta en su lista cuenta
// como quitada en ese instante. Cuando todas las marcas coinciden asi, `marcas` no se escribe.
// `modificado` es siempre la marca mas reciente. Los valores (examen, horas) se leen donde
// siempre: config.asignaturas[] y config.horas*.
//
// horasMin nunca supera a horasMax. Si dos dispositivos dejan un minimo mayor que el maximo, el
// minimo que se ve es el maximo y el pedido se guarda aparte (horasMinPedida): hace falta para
// que la fusion de el mismo resultado se junten los cambios en el orden que se junten.

// Forma interna: { campos: { horasMin|horasMax|horasDiaExamen: { valor, ts } }, base,
//   asignaturas: Map id → { ts, pos, examen } | { ts, borrada: true } }
function leerConfig(c) {
  const o = esObjeto(c) ? c : {};
  const numero = (campo, defecto) => {
    const v = propia(o, campo);
    return esNumero(v) ? v : defecto;
  };
  const modificado = tsCanonico(propia(o, 'modificado')) ?? TS_CERO;
  const marcas = propia(o, 'marcas');
  const conMarcas = esObjeto(marcas);
  const marca = (v) => (conMarcas ? (tsCanonico(v) ?? TS_CERO) : modificado);

  const horasMax = aMedias(numero('horasMax', HORAS_MAX), 0.5, TOPE_DIA);
  let horasMin = aMedias(numero('horasMin', HORAS_MIN), 0, horasMax);
  if (conMarcas) {
    const pedida = propia(marcas, 'horasMinPedida');
    if (esNumero(pedida) && aMedias(pedida, 0, TOPE_DIA) > horasMax) horasMin = aMedias(pedida, 0, TOPE_DIA);
  }
  const campos = {
    horasMin: { valor: horasMin, ts: marca(conMarcas ? propia(marcas, 'horasMin') : null) },
    horasMax: { valor: horasMax, ts: marca(conMarcas ? propia(marcas, 'horasMax') : null) },
    horasDiaExamen: {
      valor: aMedias(numero('horasDiaExamen', HORAS_DIA_EXAMEN), 0, TOPE_DIA),
      ts: marca(conMarcas ? propia(marcas, 'horasDiaExamen') : null),
    },
  };

  const base = marca(conMarcas ? propia(marcas, 'base') : null);
  const deAsignaturas = conMarcas ? propia(marcas, 'asignaturas') : undefined;
  const marcasAsignaturas = esObjeto(deAsignaturas) ? deAsignaturas : {};
  const asignaturas = new Map();
  const borradas = new Set();
  for (const id of Object.keys(marcasAsignaturas)) {
    const m = marcasAsignaturas[id];
    if (!esIdAsignatura(id) || !esObjeto(m) || propia(m, 'borrada') !== true) continue;
    borradas.add(id);
    const ts = tsCanonico(propia(m, 'ts')) ?? TS_CERO;
    if (ts > base) asignaturas.set(id, { ts, borrada: true }); // si no, ya lo dice la base
  }
  normalizarAsignaturas(propia(o, 'asignaturas')).forEach((a, i) => {
    if (borradas.has(a.id)) return;
    let ts = modificado;
    let pos = i;
    if (conMarcas) {
      const m = propia(marcasAsignaturas, a.id);
      const suya = esObjeto(m) ? tsCanonico(propia(m, 'ts')) : null;
      const suPos = esObjeto(m) ? propia(m, 'pos') : undefined;
      ts = suya !== null && suya > base ? suya : base; // nunca anterior a la base
      if (Number.isInteger(suPos) && suPos >= 0 && suPos <= TOPE_POSICION) pos = suPos;
    }
    asignaturas.set(a.id, { ts, pos, examen: a.examen });
  });
  return { campos, base, asignaturas };
}

function vivasEnOrden(cfg) {
  const vivas = [];
  for (const [id, e] of cfg.asignaturas) if (e.borrada !== true) vivas.push({ id, ...e });
  return vivas.sort((x, y) => x.pos - y.pos || (x.id < y.id ? -1 : 1));
}

// Forma canonica de app.json a partir de la interna (mismo contenido → mismo JSON).
function emitirConfig(cfg) {
  const vivas = vivasEnOrden(cfg);
  const { campos } = cfg;
  let modificado = cfg.base;
  for (const campo of CAMPOS_HORAS) if (campos[campo].ts > modificado) modificado = campos[campo].ts;
  for (const e of cfg.asignaturas.values()) if (e.ts > modificado) modificado = e.ts;
  const horasMax = campos.horasMax.valor;
  const pedida = campos.horasMin.valor;
  const config = {
    modificado,
    asignaturas: vivas.map((a) => ({ id: a.id, examen: a.examen })),
    horasMin: Math.min(pedida, horasMax),
    horasMax,
    horasDiaExamen: campos.horasDiaExamen.valor,
  };
  const sinMarcas = cfg.base === modificado
    && pedida <= horasMax
    && CAMPOS_HORAS.every((campo) => campos[campo].ts === modificado)
    && vivas.length === cfg.asignaturas.size
    && vivas.every((a, i) => a.ts === modificado && a.pos === i);
  if (sinMarcas) return config;
  const marcas = {
    asignaturas: mapaOrdenado([...cfg.asignaturas].map(([id, e]) => [id, e.borrada === true ? { borrada: true, ts: e.ts } : { pos: e.pos, ts: e.ts }])),
    base: cfg.base,
    horasDiaExamen: campos.horasDiaExamen.ts,
    horasMax: campos.horasMax.ts,
    horasMin: campos.horasMin.ts,
  };
  if (pedida > horasMax) marcas.horasMinPedida = pedida;
  config.marcas = marcas;
  return config;
}

function normalizarConfig(c) {
  return emitirConfig(leerConfig(c));
}

function configPorDefecto() {
  return normalizarConfig(null);
}

// Devuelve siempre un estado completo y canonico. Nunca lanza: lo que no entiende lo descarta.
export function normalizarEstado(obj) {
  const seccion = (clave, normalizar, defecto) => {
    try {
      return normalizar(esObjeto(obj) ? propia(obj, clave) : undefined);
    } catch {
      return defecto();
    }
  };
  return {
    version: 1,
    config: seccion('config', normalizarConfig, configPorDefecto),
    dias: seccion('dias', (m) => normalizarMapa(m, normalizarDia), () => ({})),
    registros: seccion('registros', (m) => normalizarMapa(m, normalizarRegistro), () => ({})),
    ajustes: seccion('ajustes', (m) => normalizarMapa(m, normalizarAjuste), () => ({})),
  };
}

// ---------- fusion ----------

// Orden total entre dos valores canonicos: primero el ts, luego su JSON.
function gana(a, b, campo) {
  if (a[campo] !== b[campo]) return a[campo] > b[campo];
  return JSON.stringify(a) >= JSON.stringify(b);
}

// Dos versiones del mismo registro del diario.
//  - Registros antiguos (sin `gen`): gana el de ts mas reciente, como siempre.
//  - Con generacion: gana la generacion mayor y, a igualdad, se UNEN: horas = el maximo,
//    completa = si lo esta en alguna, y vivo si lo esta en alguna. Asi volver a marcar un bloque en
//    un dispositivo con la copia atrasada nunca quita horas ni el «terminada» que puso otro.
// La generacion solo sube cuando se rebaja a proposito (deshacer, quitar horas, reabrir): eso si
// debe ganar a lo que hubiera. Ver registrar() y anularRegistros().
function unirRegistros(a, b) {
  const ga = generacionDe(a);
  const gb = generacionDe(b);
  if (ga !== gb) return ga > gb ? a : b;
  if (ga === 0) return gana(a, b, 'ts') ? a : b;
  const identidad = (r) => JSON.stringify([r.asignatura, r.tarea, r.fecha]);
  const de = identidad(a) >= identidad(b) ? a : b;
  const borrado = a.borrado && b.borrado;
  return {
    asignatura: de.asignatura,
    tarea: de.tarea,
    fecha: de.fecha,
    horas: borrado ? 0 : Math.max(a.borrado ? 0 : a.horas, b.borrado ? 0 : b.horas),
    completa: (!a.borrado && a.completa) || (!b.borrado && b.completa),
    borrado,
    ts: a.ts >= b.ts ? a.ts : b.ts,
    gen: ga,
  };
}

function unirMapas(x, y, unir = (a, b) => (gana(a, b, 'ts') ? a : b)) {
  const entradas = new Map(Object.entries(x));
  for (const [clave, valor] of Object.entries(y)) {
    const actual = entradas.get(clave);
    entradas.set(clave, actual === undefined ? valor : unir(actual, valor));
  }
  return mapaOrdenado(entradas);
}

// Una hora de la config: gana la marca mas reciente. A igualdad de marca pierde el valor por
// defecto (asi el estado vacio es el elemento neutro) y, entre dos distintos, gana el mayor.
function mejorCampo(a, b, defecto) {
  if (a.ts !== b.ts) return a.ts > b.ts ? a : b;
  if (a.valor === b.valor || b.valor === defecto) return a;
  if (a.valor === defecto) return b;
  return a.valor > b.valor ? a : b;
}

// Una asignatura en dos configs. La que no la tiene la da por quitada en su `base`. Gana la marca
// mas reciente; a igualdad, estar gana a no estar y, entre dos altas, la de JSON mayor.
function mejorAsignatura(a, b) {
  if (a.ts !== b.ts) return a.ts > b.ts ? a : b;
  const borradaA = a.borrada === true;
  if (borradaA !== (b.borrada === true)) return borradaA ? b : a;
  if (borradaA) return a;
  return JSON.stringify([a.examen, a.pos]) >= JSON.stringify([b.examen, b.pos]) ? a : b;
}

function fusionarConfig(x, y) {
  const a = leerConfig(x);
  const b = leerConfig(y);
  const campos = {};
  for (const campo of CAMPOS_HORAS) campos[campo] = mejorCampo(a.campos[campo], b.campos[campo], HORAS_DEFECTO[campo]);
  const base = a.base >= b.base ? a.base : b.base;
  const asignaturas = new Map();
  for (const id of new Set([...a.asignaturas.keys(), ...b.asignaturas.keys()])) {
    const elegida = mejorAsignatura(
      a.asignaturas.get(id) ?? { ts: a.base, borrada: true },
      b.asignaturas.get(id) ?? { ts: b.base, borrada: true },
    );
    // Una baja que no es posterior a la base ya la dice la base: no hace falta guardarla.
    if (elegida.borrada !== true || elegida.ts > base) asignaturas.set(id, elegida);
  }
  return emitirConfig({ campos, base, asignaturas });
}

// Une dos estados (dos dispositivos). Conmutativa, asociativa e idempotente.
export function fusionar(a, b) {
  const x = normalizarEstado(a);
  const y = normalizarEstado(b);
  return {
    version: 1,
    config: fusionarConfig(x.config, y.config),
    dias: unirMapas(x.dias, y.dias),
    registros: unirMapas(x.registros, y.registros, unirRegistros),
    ajustes: unirMapas(x.ajustes, y.ajustes),
  };
}

// ---------- creacion y cambios ----------

function exigirAsignaturas(lista) {
  exigir(Array.isArray(lista), 'asignaturas debe ser una lista de { id, examen }.');
  const vistos = new Set();
  lista.forEach((a, i) => {
    exigir(esObjeto(a), `asignaturas[${i}] debe ser un objeto { id, examen }.`);
    exigir(esIdAsignatura(a.id), `asignaturas[${i}]: el id ${describir(a.id)} no es válido (letras sin tilde, números, guiones y guiones bajos).`);
    exigir(esFechaReal(a.examen), `asignaturas[${i}] (${a.id}): la fecha de examen ${describir(a.examen)} no es una fecha AAAA-MM-DD válida.`);
    exigir(!vistos.has(a.id), `asignaturas[${i}]: el id «${a.id}» está repetido.`);
    vistos.add(a.id);
  });
}

function exigirHorasConfig(campo, v) {
  exigir(v === undefined || esNumero(v), `${campo} debe ser un número de horas y es ${describir(v)}.`);
}

export function estadoInicial({ asignaturas = [], horasMin, horasMax, horasDiaExamen, ahora } = {}) {
  exigirAsignaturas(asignaturas);
  exigirHorasConfig('horasMin', horasMin);
  exigirHorasConfig('horasMax', horasMax);
  exigirHorasConfig('horasDiaExamen', horasDiaExamen);
  return normalizarEstado({
    version: 1,
    config: { modificado: tsDe(ahora), asignaturas, horasMin, horasMax, horasDiaExamen },
    dias: {},
    registros: {},
    ajustes: {},
  });
}

export function claveAjuste(asignatura, tarea) {
  return `${asignatura}/${tarea}`;
}

function conEntrada(mapa, clave, valor) {
  return mapaOrdenado([...Object.entries(mapa), [clave, valor]]);
}

export function registrar(estado, datos, contexto) {
  const { asignatura, tarea, fecha, horas = 0, completa = false } = datos ?? {};
  const { id, ahora } = contexto ?? {};
  exigir(esIdAsignatura(asignatura), `registrar: la asignatura ${describir(asignatura)} no es válida.`);
  exigir(esIdTarea(tarea), `registrar: la tarea ${describir(tarea)} no es válida.`);
  exigir(esFechaReal(fecha), `registrar: la fecha ${describir(fecha)} no es una fecha AAAA-MM-DD válida.`);
  exigir(esNumero(horas) && horas >= 0, `registrar: las horas deben ser un número mayor o igual que 0 y son ${describir(horas)}.`);
  exigir(esIdRegistro(id), `registrar: el id de registro ${describir(id)} no es válido.`);
  const base = normalizarEstado(estado);
  const previo = propia(base.registros, id);
  const registro = {
    asignatura,
    tarea,
    fecha,
    horas: aMedias(horas, 0, TOPE_DIA),
    completa: completa === true,
    borrado: false,
    ts: tsPosterior(tsDe(ahora), previo?.ts),
    gen: 1,
  };
  if (previo !== undefined) {
    // Rebajar a proposito (menos horas, o quitar el «terminada») abre generacion nueva para ganar
    // a lo que hubiera; lo demas sigue en la misma y al fusionar se une con las otras copias.
    const rebaja = !previo.borrado && (registro.horas < previo.horas || (previo.completa && !registro.completa));
    registro.gen = Math.min(TOPE_GENERACION, Math.max(1, generacionDe(previo) + (rebaja ? 1 : 0)));
  }
  return { ...base, registros: conEntrada(base.registros, id, registro) };
}

// Convierte en lapidas los registros vivos de esa tarea (solo los de `fecha`; sin fecha, todos;
// con `salvo`, todos menos el de ese id). Anular es rebajar a proposito: sube la generacion.
export function anularRegistros(estado, filtro, contexto) {
  const { asignatura, tarea, fecha, salvo } = filtro ?? {};
  exigir(esIdAsignatura(asignatura), `anularRegistros: la asignatura ${describir(asignatura)} no es válida.`);
  exigir(esIdTarea(tarea), `anularRegistros: la tarea ${describir(tarea)} no es válida.`);
  exigir(fecha === undefined || esFechaReal(fecha), `anularRegistros: la fecha ${describir(fecha)} no es una fecha AAAA-MM-DD válida.`);
  const ts = tsDe(contexto?.ahora);
  const base = normalizarEstado(estado);
  const entradas = Object.entries(base.registros).map(([id, r]) => {
    const afectado = !r.borrado && id !== salvo && r.asignatura === asignatura && r.tarea === tarea && (fecha === undefined || r.fecha === fecha);
    if (!afectado) return [id, r];
    const gen = Math.min(TOPE_GENERACION, generacionDe(r) + 1);
    return [id, { ...r, horas: 0, completa: false, borrado: true, ts: tsPosterior(ts, r.ts), gen }];
  });
  return { ...base, registros: mapaOrdenado(entradas) };
}

// Fija la capacidad de un dia: 0 = «hoy no puedo estudiar»; null = volver al valor normal.
export function ponerDia(estado, fecha, horas, contexto) {
  exigir(esFechaReal(fecha), `ponerDia: la fecha ${describir(fecha)} no es una fecha AAAA-MM-DD válida.`);
  exigir(horas === null || (esNumero(horas) && horas >= 0), `ponerDia: las horas deben ser un número mayor o igual que 0, o null, y son ${describir(horas)}.`);
  const base = normalizarEstado(estado);
  const previo = propia(base.dias, fecha);
  const dia = {
    horas: horas === null ? null : aMedias(horas, 0, TOPE_DIA),
    ts: tsPosterior(tsDe(contexto?.ahora), previo?.ts),
  };
  return { ...base, dias: conEntrada(base.dias, fecha, dia) };
}

// Con `fecha` (el dia local en que se pide el cambio) el ajuste recuerda cuantas horas extra habia
// al empezar ese dia, para que el plan de ese mismo dia no se recoloque (ver extraDe).
export function ajustarTarea(estado, datos, contexto) {
  const { asignatura, tarea, extraHoras, fecha } = datos ?? {};
  exigir(esIdAsignatura(asignatura), `ajustarTarea: la asignatura ${describir(asignatura)} no es válida.`);
  exigir(esIdTarea(tarea), `ajustarTarea: la tarea ${describir(tarea)} no es válida.`);
  exigir(esNumero(extraHoras), `ajustarTarea: extraHoras debe ser un número y es ${describir(extraHoras)}.`);
  exigir(fecha === undefined || esFechaReal(fecha), `ajustarTarea: la fecha ${describir(fecha)} no es válida.`);
  const base = normalizarEstado(estado);
  const clave = claveAjuste(asignatura, tarea);
  const previo = propia(base.ajustes, clave);
  const ajuste = {
    extraHoras: aMedias(extraHoras, 0, TOPE_EXTRA),
    ts: tsPosterior(tsDe(contexto?.ahora), previo?.ts),
  };
  if (fecha !== undefined) {
    ajuste.fecha = fecha;
    ajuste.antes = previo?.fecha === fecha ? previo.antes : (previo?.extraHoras ?? 0);
  }
  return { ...base, ajustes: conEntrada(base.ajustes, clave, ajuste) };
}

// Cambia horasMin, horasMax, horasDiaExamen y/o asignaturas. Solo lo que de verdad cambia recibe
// marca de tiempo nueva (ver «config» arriba); si nada cambia, devuelve el estado tal cual.
// `asignaturas` es la lista completa que se quiere: las que falten se dan de baja.
export function cambiarConfig(estado, cambios, contexto) {
  const c = esObjeto(cambios) ? cambios : {};
  const ts = tsDe(contexto?.ahora);
  const base = normalizarEstado(estado);
  const cfg = leerConfig(base.config);
  let cambia = false;

  // --- horas ---
  const pedidas = {};
  for (const campo of CAMPOS_HORAS) {
    pedidas[campo] = propia(c, campo);
    exigirHorasConfig(campo, pedidas[campo]);
  }
  const poner = (campo, valor) => {
    const actual = cfg.campos[campo];
    if (actual.valor === valor) return;
    cfg.campos[campo] = { valor, ts: tsPosterior(ts, actual.ts) };
    cambia = true;
  };
  const maxAntes = cfg.campos.horasMax.valor;
  const minPedidoAntes = cfg.campos.horasMin.valor;
  const minAntes = Math.min(minPedidoAntes, maxAntes); // el que se veia
  if (pedidas.horasMax !== undefined) poner('horasMax', aMedias(pedidas.horasMax, 0.5, TOPE_DIA));
  if (pedidas.horasDiaExamen !== undefined) poner('horasDiaExamen', aMedias(pedidas.horasDiaExamen, 0, TOPE_DIA));
  const maxAhora = cfg.campos.horasMax.valor;
  const minNuevo = pedidas.horasMin === undefined ? minAntes : aMedias(pedidas.horasMin, 0, maxAhora);
  if (minNuevo !== minAntes) poner('horasMin', minNuevo);
  // Quien toca las horas lo hace viendo el minimo vigente: ese es el que queda (si no, al subir
  // el maximo reapareceria un minimo que nadie veia, o quedaria por encima del maximo nuevo).
  else if (cambia && (minPedidoAntes > maxAntes || minPedidoAntes > maxAhora)) poner('horasMin', Math.min(minAntes, maxAhora));

  // --- asignaturas ---
  const lista = propia(c, 'asignaturas');
  if (lista !== undefined) {
    exigirAsignaturas(lista);
    const antes = vivasEnOrden(cfg);
    const ids = lista.map((a) => a.id);
    const pedidos = new Set(ids);
    for (const a of antes) {
      if (pedidos.has(a.id)) continue;
      cfg.asignaturas.set(a.id, { ts: tsPosterior(ts, a.ts), borrada: true });
      cambia = true;
    }
    // Las que siguen conservan su sitio y las nuevas van al final; si la lista pedida trae otro
    // orden, todas toman el suyo.
    const siguen = antes.filter((a) => pedidos.has(a.id));
    const mismoOrden = siguen.every((a, i) => ids[i] === a.id);
    const ultima = siguen.reduce((max, a) => Math.max(max, a.pos), -1);
    lista.forEach((a, i) => {
      const previa = cfg.asignaturas.get(a.id);
      const viva = previa !== undefined && previa.borrada !== true;
      let pos = i;
      if (mismoOrden) pos = viva ? previa.pos : Math.min(TOPE_POSICION, ultima + 1 + (i - siguen.length));
      if (viva && previa.examen === a.examen && previa.pos === pos) return;
      const anterior = previa !== undefined && previa.ts > cfg.base ? previa.ts : cfg.base;
      cfg.asignaturas.set(a.id, { ts: tsPosterior(ts, anterior), pos, examen: a.examen });
      cambia = true;
    });
  }

  return cambia ? { ...base, config: emitirConfig(cfg) } : base;
}

// ---------- consultas (no normalizan: leen a la defensiva) ----------

function* recorrerRegistros(estado) {
  const registros = esObjeto(estado) ? propia(estado, 'registros') : undefined;
  if (!esObjeto(registros)) return;
  for (const id of Object.keys(registros)) {
    const r = registros[id];
    if (esObjeto(r) && r.borrado !== true) yield [id, r];
  }
}

// Registros no anulados, como lista [{ id, asignatura, tarea, fecha, horas, completa, ts }].
export function registrosVivos(estado) {
  const salida = [];
  for (const [id, r] of recorrerRegistros(estado)) {
    salida.push({
      id,
      asignatura: r.asignatura,
      tarea: r.tarea,
      fecha: r.fecha,
      horas: esNumero(r.horas) && r.horas > 0 ? r.horas : 0,
      completa: r.completa === true,
      ts: r.ts,
    });
  }
  return salida;
}

function enPlazo(r, antesDe, enFecha) {
  if (typeof r.fecha !== 'string') return false;
  if (typeof antesDe === 'string' && !(r.fecha < antesDe)) return false;
  if (typeof enFecha === 'string' && r.fecha !== enFecha) return false;
  return true;
}

export function horasRegistradas(estado, asignatura, tarea, opciones) {
  const { antesDe, enFecha } = opciones ?? {};
  let total = 0;
  for (const [, r] of recorrerRegistros(estado)) {
    if (r.asignatura !== asignatura || r.tarea !== tarea || !enPlazo(r, antesDe, enFecha)) continue;
    if (esNumero(r.horas) && r.horas > 0) total += r.horas;
  }
  return total;
}

export function tareaCompleta(estado, asignatura, tarea, opciones) {
  const { antesDe } = opciones ?? {};
  for (const [, r] of recorrerRegistros(estado)) {
    if (r.completa === true && r.asignatura === asignatura && r.tarea === tarea && enPlazo(r, antesDe)) return true;
  }
  return false;
}

// Horas extra de una tarea. Con `antesDe`, las que tenia antes de ese dia: un cambio hecho ese
// dia o despues (ajuste.fecha) no cuenta y vale lo que habia al empezarlo (ajuste.antes)... salvo
// que el cambio sea a menos: quitar tiempo extra no anade trabajo a ese dia, asi que se aplica ya
// (si no, quedaria en el plan del dia un bloque de horas que la tarea ya no tiene).
export function extraDe(estado, asignatura, tarea, opciones) {
  const { antesDe } = opciones ?? {};
  const ajustes = esObjeto(estado) ? propia(estado, 'ajustes') : undefined;
  if (!esObjeto(ajustes)) return 0;
  const ajuste = propia(ajustes, claveAjuste(asignatura, tarea));
  if (!esObjeto(ajuste)) return 0;
  const previo = typeof antesDe === 'string' && typeof ajuste.fecha === 'string' && ajuste.fecha >= antesDe && esNumero(ajuste.antes);
  const horas = previo && esNumero(ajuste.extraHoras) ? Math.min(ajuste.antes, ajuste.extraHoras) : ajuste.extraHoras;
  return esNumero(horas) && horas > 0 ? horas : 0;
}

// Tareas del plan a las que aun les quedan horas, en el orden del plan.
export function restantesDe(plan, estado, opciones) {
  const { antesDe } = opciones ?? {};
  if (!esObjeto(plan) || !Array.isArray(plan.tareas)) return [];
  const asignatura = plan.asignatura;

  // Un solo recorrido de los registros: horas y «completa» por tarea.
  const porTarea = new Map();
  for (const [, r] of recorrerRegistros(estado)) {
    if (r.asignatura !== asignatura || !enPlazo(r, antesDe)) continue;
    const acumulado = porTarea.get(r.tarea) ?? { horas: 0, completa: false };
    if (esNumero(r.horas) && r.horas > 0) acumulado.horas += r.horas;
    if (r.completa === true) acumulado.completa = true;
    porTarea.set(r.tarea, acumulado);
  }

  const salida = [];
  for (const t of plan.tareas) {
    if (!esObjeto(t) || !esNumero(t.horas) || t.estado === 'hecha') continue;
    const hecho = porTarea.get(t.id) ?? { horas: 0, completa: false };
    if (hecho.completa) continue;
    const restante = t.horas + extraDe(estado, asignatura, t.id, { antesDe }) - hecho.horas;
    const horas = Math.ceil(restante * 2 - 1e-9) / 2;
    if (horas > 0) {
      salida.push({ id: t.id, horas, ventanaFinalDias: Number.isInteger(t.ventanaFinalDias) ? t.ventanaFinalDias : null });
    }
  }
  return salida;
}

// Capacidades fijadas a mano: { 'YYYY-MM-DD': horas }, sin lapidas.
export function diasFijados(estado) {
  const dias = esObjeto(estado) ? propia(estado, 'dias') : undefined;
  if (!esObjeto(dias)) return {};
  const entradas = [];
  for (const fecha of Object.keys(dias)) {
    const d = dias[fecha];
    if (esFechaReal(fecha) && esObjeto(d) && esNumero(d.horas) && d.horas >= 0) entradas.push([fecha, d.horas]);
  }
  return Object.fromEntries(entradas);
}
