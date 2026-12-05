import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  PALETA,
  estadoInicial,
  normalizarEstado,
  fusionar,
  registrar,
  anularRegistros,
  ponerDia,
  ajustarTarea,
  cambiarConfig,
  horasRegistradas,
  tareaCompleta,
  extraDe,
  restantesDe,
  diasFijados,
  claveAjuste,
  registrosVivos,
} from '../js/estado.js';

// ---------- ayudas ----------

const T0 = '2026-12-01T10:00:00.000Z';
const T1 = '2026-12-01T11:00:00.000Z';
const T2 = '2026-12-02T09:30:00.000Z';
const T3 = '2026-12-03T20:15:00.000Z';
const TS_CERO = '1970-01-01T00:00:00.000Z';

function congelar(v) {
  if (v !== null && typeof v === 'object' && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const k of Object.keys(v)) congelar(v[k]);
  }
  return v;
}

function inicial(cambios = {}) {
  return estadoInicial({
    asignaturas: [{ id: 'AAA', examen: '2027-01-24' }, { id: 'BBB', examen: '2027-01-29' }],
    ahora: T0,
    ...cambios,
  });
}

// Generador pseudoaleatorio con semilla (mulberry32).
function crearAzar(semilla) {
  let a = semilla >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Igualdad estricta de contenido y tambien de JSON (orden de claves incluido).
function iguales(a, b, mensaje) {
  assert.deepEqual(a, b, mensaje);
  assert.equal(JSON.stringify(a), JSON.stringify(b), mensaje);
}

function comprobarCanonico(e) {
  assert.deepEqual(Object.keys(e), ['version', 'config', 'dias', 'registros', 'ajustes']);
  assert.equal(e.version, 1);
  // `marcas` (marcas de tiempo por campo y por asignatura) es opcional y va al final.
  assert.deepEqual(Object.keys(e.config).filter((k) => k !== 'marcas'), ['modificado', 'asignaturas', 'horasMin', 'horasMax', 'horasDiaExamen']);
  if ('marcas' in e.config) {
    assert.equal(Object.keys(e.config).at(-1), 'marcas');
    const { marcas } = e.config;
    assert.deepEqual(Object.keys(marcas).filter((k) => k !== 'horasMinPedida'), ['asignaturas', 'base', 'horasDiaExamen', 'horasMax', 'horasMin']);
    const ids = Object.keys(marcas.asignaturas);
    assert.deepEqual(ids, [...ids].sort());
    const vivas = ids.filter((id) => marcas.asignaturas[id].borrada !== true);
    assert.deepEqual([...vivas].sort(), e.config.asignaturas.map((a) => a.id).sort(), 'cada asignatura viva tiene su marca');
    for (const id of ids) {
      const m = marcas.asignaturas[id];
      assert.ok(m.ts <= e.config.modificado);
      assert.ok(m.borrada === true ? m.ts > marcas.base : m.ts >= marcas.base, 'ninguna marca de asignatura es anterior a la base');
    }
    for (const campo of ['base', 'horasMin', 'horasMax', 'horasDiaExamen']) assert.ok(marcas[campo] <= e.config.modificado);
    if ('horasMinPedida' in marcas) assert.ok(marcas.horasMinPedida > e.config.horasMax && e.config.horasMin === e.config.horasMax);
  }
  const medias = (n) => Number.isInteger(n * 2);
  assert.ok(medias(e.config.horasMin) && medias(e.config.horasMax) && medias(e.config.horasDiaExamen));
  assert.ok(e.config.horasMin >= 0 && e.config.horasMin <= e.config.horasMax && e.config.horasMax <= 24);
  assert.match(e.config.modificado, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  for (const mapa of [e.dias, e.registros, e.ajustes]) {
    assert.equal(Object.getPrototypeOf(mapa), Object.prototype);
    const claves = Object.keys(mapa);
    assert.deepEqual(claves, [...claves].sort(), 'claves ordenadas');
    for (const k of claves) {
      assert.ok(!(k in Object.prototype), `clave segura: ${k}`);
      assert.match(mapa[k].ts, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    }
  }
  for (const d of Object.values(e.dias)) assert.ok(d.horas === null || (medias(d.horas) && d.horas >= 0 && d.horas <= 24));
  for (const r of Object.values(e.registros)) {
    // `gen` (generacion) es opcional y va al final; una lapida con generacion no lleva horas.
    assert.deepEqual(Object.keys(r).filter((k) => k !== 'gen'), ['asignatura', 'tarea', 'fecha', 'horas', 'completa', 'borrado', 'ts']);
    if ('gen' in r) {
      assert.ok(Number.isInteger(r.gen) && r.gen >= 1);
      if (r.borrado) assert.deepEqual([r.horas, r.completa], [0, false]);
    }
    assert.ok(medias(r.horas) && r.horas >= 0);
    assert.equal(typeof r.completa, 'boolean');
    assert.equal(typeof r.borrado, 'boolean');
  }
  for (const a of Object.values(e.ajustes)) assert.ok(medias(a.extraHoras) && a.extraHoras >= 0);
}

// ---------- PALETA y estadoInicial ----------

test('PALETA: al menos 6 colores hex distintos', () => {
  assert.ok(PALETA.length >= 6);
  for (const c of PALETA) assert.match(c, /^#[0-9a-f]{6}$/i);
  assert.equal(new Set(PALETA).size, PALETA.length);
  assert.ok(Object.isFrozen(PALETA));
});

test('estadoInicial crea un estado completo con valores por defecto', () => {
  const e = inicial();
  assert.deepEqual(e, {
    version: 1,
    config: {
      modificado: T0,
      asignaturas: [{ id: 'AAA', examen: '2027-01-24' }, { id: 'BBB', examen: '2027-01-29' }],
      horasMin: 5,
      horasMax: 8,
      horasDiaExamen: 3,
    },
    dias: {},
    registros: {},
    ajustes: {},
  });
  comprobarCanonico(e);
  const otro = inicial({ horasMin: 4, horasMax: 6.5, horasDiaExamen: 2 });
  assert.deepEqual([otro.config.horasMin, otro.config.horasMax, otro.config.horasDiaExamen], [4, 6.5, 2]);
  assert.deepEqual(estadoInicial({ ahora: T0 }).config.asignaturas, []);
});

test('el reloj se inyecta: Date, cadena ISO, milisegundos o función; si falta, lanza', () => {
  const ms = Date.parse(T0);
  for (const ahora of [T0, new Date(ms), ms, () => new Date(ms), () => T0, '2026-12-01T10:00:00Z']) {
    assert.equal(estadoInicial({ ahora }).config.modificado, T0);
  }
  for (const ahora of [undefined, null, 'ayer', NaN, new Date(NaN), {}, () => undefined]) {
    assert.throws(() => estadoInicial({ ahora }), TypeError);
  }
  assert.throws(() => registrar(inicial(), { asignatura: 'AAA', tarea: 't1', fecha: '2026-12-01', horas: 1 }, { id: 'r1' }), TypeError);
  assert.throws(() => ponerDia(inicial(), '2026-12-01', 0), TypeError);
  assert.throws(() => ponerDia(inicial(), '2026-12-01', 0, {}), TypeError);
});

test('estadoInicial rechaza asignaturas no válidas con un mensaje claro', () => {
  const malas = [
    [{ id: 'AAA' }],
    [{ id: 'AAA', examen: '2027-02-30' }],
    [{ id: 'a/b', examen: '2027-01-24' }],
    [{ id: '__proto__', examen: '2027-01-24' }],
    [{ id: 'constructor', examen: '2027-01-24' }],
    [{ id: 'AAA', examen: '2027-01-24' }, { id: 'AAA', examen: '2027-01-25' }],
    ['AAA'],
    'AAA',
  ];
  for (const asignaturas of malas) {
    assert.throws(() => estadoInicial({ asignaturas, ahora: T0 }), TypeError, JSON.stringify(asignaturas));
  }
  assert.throws(() => estadoInicial({ asignaturas: [], horasMax: '8', ahora: T0 }), /horasMax/);
});

// ---------- normalizarEstado ----------

test('normalizarEstado: de cualquier cosa saca un estado vacío válido, sin lanzar', () => {
  const proxy = new Proxy({}, {
    get() { throw new Error('trampa'); },
    has() { throw new Error('trampa'); },
    ownKeys() { throw new Error('trampa'); },
    getOwnPropertyDescriptor() { throw new Error('trampa'); },
  });
  const revocado = Proxy.revocable({}, {});
  revocado.revoke();
  const conGetter = Object.defineProperty({}, 'registros', { enumerable: true, get() { throw new Error('trampa'); } });
  const ciclico = { registros: {} };
  ciclico.registros.r1 = ciclico;
  ciclico.config = ciclico;
  const vacio = {
    version: 1,
    config: { modificado: TS_CERO, asignaturas: [], horasMin: 5, horasMax: 8, horasDiaExamen: 3 },
    dias: {},
    registros: {},
    ajustes: {},
  };
  const entradas = [
    undefined, null, 0, 1, NaN, '', 'texto', true, [], [1, 2], () => {}, Symbol('s'), 10n, new Date(), new Map(),
    {}, Object.create(null), proxy, revocado.proxy, conGetter, ciclico,
    { config: proxy, dias: proxy, registros: proxy, ajustes: proxy },
    { config: 'x', dias: [], registros: 7, ajustes: null },
    { config: { asignaturas: proxy } }, { config: { asignaturas: [proxy, null, 5, 'AAA'] } },
    { registros: { r1: proxy, r2: null, r3: 'x', r4: [] } },
  ];
  for (const entrada of entradas) {
    let e;
    assert.doesNotThrow(() => { e = normalizarEstado(entrada); });
    assert.deepEqual(e, vacio);
    comprobarCanonico(e);
  }
});

test('normalizarEstado: una parte ilegible no arrastra a las demás', () => {
  const trampa = new Proxy({}, { ownKeys() { throw new Error('trampa'); }, get() { throw new Error('trampa'); } });
  const e = normalizarEstado({
    config: { modificado: T0, asignaturas: [{ id: 'AAA', examen: '2027-01-24' }], horasMin: 4 },
    dias: trampa,
    registros: {
      bueno: { asignatura: 'AAA', tarea: 't1', fecha: '2026-12-01', horas: 2, completa: false, borrado: false, ts: T1 },
      malo: Object.defineProperty({}, 'asignatura', { enumerable: true, get() { throw new Error('trampa'); } }),
    },
    ajustes: { 'AAA/t1': { extraHoras: 1, ts: T1 } },
  });
  assert.equal(e.config.horasMin, 4);
  assert.deepEqual(e.dias, {});
  assert.deepEqual(Object.keys(e.registros), ['bueno']);
  assert.deepEqual(e.ajustes, { 'AAA/t1': { extraHoras: 1, ts: T1 } });
});

test('normalizarEstado: conserva lo válido, rellena lo que falta y descarta la basura', () => {
  const e = normalizarEstado({
    version: 7,
    sobra: true,
    config: {
      modificado: '2026-12-01T10:00:00Z',
      asignaturas: [
        { id: 'AAA', examen: '2027-01-24', color: 'rojo' },
        { id: 'AAA', examen: '2027-01-25' },
        { id: 'BBB', examen: '2027-02-30' },
        { id: 'con espacio', examen: '2027-01-24' },
        { id: 'CCC' },
        null,
        'DDD',
      ],
      horasMin: 5.3,
      horasMax: '8',
      horasDiaExamen: -2,
      tema: 'oscuro',
    },
    dias: {
      '2026-12-24': { horas: 0, ts: T0 },
      '2026-12-25': { horas: null, ts: T0, extra: 1 },
      '2026-12-26': { horas: 3.2 },
      '2026-12-27': { horas: 99, ts: T0 },
      '2026-12-28': { horas: 'cero', ts: T0 },
      '2026-12-29': { horas: -1, ts: T0 },
      '2026-02-30': { horas: 1, ts: T0 },
      hoy: { horas: 1, ts: T0 },
      '2026-12-30': null,
    },
    registros: {
      r1: { asignatura: 'AAA', tarea: 't1', fecha: '2026-12-01', horas: 2, completa: false, borrado: false, ts: T1 },
      r2: { asignatura: 'AAA', tarea: 't1', fecha: '2026-12-02', horas: 1.3, completa: 'sí', borrado: 1, ts: 'nunca', sobra: 9 },
      r3: { asignatura: 'AAA', tarea: 'T1', fecha: '2026-12-02', horas: 1, ts: T1 },
      r4: { asignatura: 'AAA', tarea: 't1', fecha: '2026-12-32', horas: 1, ts: T1 },
      r5: { tarea: 't1', fecha: '2026-12-02', horas: 1, ts: T1 },
      r6: { asignatura: 'AAA', tarea: 't1', fecha: '2026-12-02', completa: true, ts: T1 },
      'con espacio': { asignatura: 'AAA', tarea: 't1', fecha: '2026-12-02', horas: 1, ts: T1 },
      r7: 'no soy un registro',
    },
    ajustes: {
      'AAA/t1': { extraHoras: 1.2, ts: T1 },
      'AAA/t2': { extraHoras: -3, ts: T1 },
      'AAA/t3': { extraHoras: 'una', ts: T1 },
      'AAA': { extraHoras: 1, ts: T1 },
      '/t1': { extraHoras: 1, ts: T1 },
      'AAA/T1': { extraHoras: 1, ts: T1 },
      'AAA/a/b': { extraHoras: 1, ts: T1 },
    },
  });
  assert.deepEqual(e, {
    version: 1,
    config: {
      modificado: T0,
      asignaturas: [{ id: 'AAA', examen: '2027-01-24' }],
      horasMin: 5.5,
      horasMax: 8,
      horasDiaExamen: 0,
    },
    dias: {
      '2026-12-24': { horas: 0, ts: T0 },
      '2026-12-25': { horas: null, ts: T0 },
      '2026-12-26': { horas: 3, ts: TS_CERO },
      '2026-12-27': { horas: 24, ts: T0 },
      '2026-12-29': { horas: 0, ts: T0 },
    },
    registros: {
      r1: { asignatura: 'AAA', tarea: 't1', fecha: '2026-12-01', horas: 2, completa: false, borrado: false, ts: T1 },
      r2: { asignatura: 'AAA', tarea: 't1', fecha: '2026-12-02', horas: 1.5, completa: false, borrado: false, ts: TS_CERO },
      r6: { asignatura: 'AAA', tarea: 't1', fecha: '2026-12-02', horas: 0, completa: true, borrado: false, ts: T1 },
    },
    ajustes: {
      'AAA/t1': { extraHoras: 1, ts: T1 },
      'AAA/t2': { extraHoras: 0, ts: T1 },
    },
  });
  comprobarCanonico(e);
});

test('normalizarEstado: horasMin nunca supera horasMax', () => {
  assert.deepEqual(
    [normalizarEstado({ config: { horasMin: 9, horasMax: 6 } }).config.horasMin, normalizarEstado({ config: { horasMin: 9, horasMax: 6 } }).config.horasMax],
    [6, 6],
  );
  assert.equal(normalizarEstado({ config: { horasMax: 0 } }).config.horasMax, 0.5);
  assert.equal(normalizarEstado({ config: { horasMax: 3 } }).config.horasMin, 3);
});

test('normalizarEstado: los ts se llevan a la forma de toISOString o se sustituyen', () => {
  const lee = (ts) => normalizarEstado({ dias: { '2026-12-24': { horas: 0, ts } } }).dias['2026-12-24'].ts;
  assert.equal(lee('2026-12-01T10:00:00.000Z'), '2026-12-01T10:00:00.000Z');
  assert.equal(lee('2026-12-01T10:00:00Z'), '2026-12-01T10:00:00.000Z');
  assert.equal(lee('2026-12-01T10:00:00.5Z'), '2026-12-01T10:00:00.500Z');
  for (const malo of ['2026-12-01', '2026-12-01T10:00:00', '2026-02-30T10:00:00.000Z', '2026-12-01T10:00:00+01:00', 'zzz', 5, null, {}]) {
    assert.equal(lee(malo), TS_CERO, String(malo));
  }
});

test('normalizarEstado: descarta claves peligrosas y no contamina prototipos', () => {
  const registro = JSON.stringify({ asignatura: 'AAA', tarea: 't1', fecha: '2026-12-01', horas: 9, completa: true, borrado: false, ts: T3, contaminado: true });
  const dia = JSON.stringify({ horas: 0, ts: T3 });
  const ajuste = JSON.stringify({ extraHoras: 5, ts: T3 });
  // Se escribe como texto porque JSON.parse crea «__proto__» como propiedad propia:
  // es el caso real de un app.json malicioso.
  const texto = `{
    "__proto__": { "contaminado": true },
    "constructor": { "prototype": { "contaminado": true } },
    "config": { "__proto__": { "horasMax": 1, "contaminado": true }, "asignaturas": [ { "__proto__": { "id": "ZZZ", "examen": "2027-01-01" } } ] },
    "dias": { "__proto__": ${dia}, "constructor": ${dia}, "toString": ${dia} },
    "registros": {
      "__proto__": ${registro}, "constructor": ${registro}, "prototype": ${registro},
      "hasOwnProperty": ${registro}, "valueOf": ${registro},
      "r1": { "__proto__": { "borrado": true, "contaminado": true }, "asignatura": "AAA", "tarea": "t1", "fecha": "2026-12-01", "horas": 9, "ts": "${T3}" }
    },
    "ajustes": { "__proto__": ${ajuste}, "AAA/constructor": ${ajuste}, "constructor/t1": ${ajuste}, "__proto__/t1": ${ajuste}, "AAA/__proto__": ${ajuste} }
  }`;
  const hostil = JSON.parse(texto);
  assert.ok(Object.hasOwn(hostil, '__proto__') && Object.hasOwn(hostil.registros, '__proto__'), 'el caso de prueba contiene de verdad la clave __proto__');

  const e = normalizarEstado(hostil);
  comprobarCanonico(e);
  assert.deepEqual(e.dias, {});
  assert.deepEqual(Object.keys(e.registros), ['r1']);
  assert.equal(e.registros.r1.borrado, false);
  assert.equal(e.registros.r1.contaminado, undefined);
  assert.deepEqual(e.ajustes, {});
  assert.deepEqual(e.config.asignaturas, []);
  assert.equal(e.config.horasMax, 8);
  for (const o of [e, e.config, e.dias, e.registros, e.ajustes, e.registros.r1]) {
    assert.equal(Object.getPrototypeOf(o), Object.prototype);
    assert.equal(o.contaminado, undefined);
  }
  assert.equal({}.contaminado, undefined);
  assert.equal(Object.prototype.contaminado, undefined);

  // Lo mismo pasando por fusionar.
  const f = fusionar(hostil, hostil);
  iguales(f, e);
  assert.equal({}.contaminado, undefined);
});

test('normalizarEstado: no cuenta lo heredado del prototipo', () => {
  const heredado = Object.create({ registros: { r1: { asignatura: 'AAA', tarea: 't1', fecha: '2026-12-01', horas: 1, ts: T0 } } });
  assert.deepEqual(normalizarEstado(heredado).registros, {});
  const registro = Object.create({ asignatura: 'AAA', tarea: 't1', fecha: '2026-12-01', horas: 1, ts: T0 });
  assert.deepEqual(normalizarEstado({ registros: { r1: registro } }).registros, {});
});

test('normalizarEstado es idempotente y no muta la entrada', () => {
  const sucio = congelar({
    config: { modificado: '2026-12-01T10:00:00Z', asignaturas: [{ id: 'AAA', examen: '2027-01-24', x: 1 }], horasMin: 5.3 },
    dias: { '2026-12-26': { horas: 3.2 }, zzz: 1 },
    registros: { b: { asignatura: 'AAA', tarea: 't1', fecha: '2026-12-01', horas: 1.3 }, a: { asignatura: 'AAA', tarea: 't1', fecha: '2026-12-01', horas: 1, ts: T0 } },
    ajustes: { 'AAA/t1': { extraHoras: 1.2 } },
  });
  const copia = JSON.stringify(sucio);
  const uno = normalizarEstado(sucio);
  assert.equal(JSON.stringify(sucio), copia);
  iguales(normalizarEstado(uno), uno);
  iguales(normalizarEstado(JSON.parse(JSON.stringify(uno))), uno);
  assert.deepEqual(Object.keys(uno.registros), ['a', 'b']);
});

// ---------- fusionar: casos concretos ----------

test('fusionar: unión de claves y gana el ts mayor', () => {
  let a = inicial();
  a = registrar(a, { asignatura: 'AAA', tarea: 't1', fecha: '2026-12-01', horas: 2 }, { id: 'ra', ahora: T1 });
  a = ponerDia(a, '2026-12-24', 0, { ahora: T1 });
  a = ajustarTarea(a, { asignatura: 'AAA', tarea: 't1', extraHoras: 1 }, { ahora: T1 });
  let b = inicial();
  b = registrar(b, { asignatura: 'BBB', tarea: 't9', fecha: '2026-12-01', horas: 1 }, { id: 'rb', ahora: T2 });
  b = ponerDia(b, '2026-12-24', 4, { ahora: T2 });
  b = ponerDia(b, '2026-12-25', 0, { ahora: T2 });
  b = ajustarTarea(b, { asignatura: 'AAA', tarea: 't1', extraHoras: 3 }, { ahora: T0 });

  const f = fusionar(a, b);
  comprobarCanonico(f);
  assert.deepEqual(Object.keys(f.registros), ['ra', 'rb']);
  assert.deepEqual(f.dias, { '2026-12-24': { horas: 4, ts: T2 }, '2026-12-25': { horas: 0, ts: T2 } });
  assert.deepEqual(f.ajustes, { 'AAA/t1': { extraHoras: 1, ts: T1 } });
  iguales(fusionar(b, a), f);
});

test('fusionar: una lápida más reciente gana a un registro, y al revés', () => {
  const base = registrar(inicial(), { asignatura: 'AAA', tarea: 't1', fecha: '2026-12-01', horas: 2 }, { id: 'r1', ahora: T1 });
  const anulado = anularRegistros(base, { asignatura: 'AAA', tarea: 't1', fecha: '2026-12-01' }, { ahora: T2 });
  assert.equal(fusionar(base, anulado).registros.r1.borrado, true);
  assert.equal(fusionar(anulado, base).registros.r1.borrado, true);
  const rehecho = registrar(anulado, { asignatura: 'AAA', tarea: 't1', fecha: '2026-12-01', horas: 3 }, { id: 'r1', ahora: T3 });
  assert.deepEqual(fusionar(anulado, rehecho).registros.r1, { asignatura: 'AAA', tarea: 't1', fecha: '2026-12-01', horas: 3, completa: false, borrado: false, ts: T3, gen: 2 });
  // Lo mismo con registros antiguos (sin generacion): manda el ts.
  const viejo = { registros: { r1: { asignatura: 'AAA', tarea: 't1', fecha: '2026-12-01', horas: 2, ts: T1 } } };
  const viejoAnulado = { registros: { r1: { asignatura: 'AAA', tarea: 't1', fecha: '2026-12-01', horas: 2, borrado: true, ts: T2 } } };
  const viejoRehecho = { registros: { r1: { asignatura: 'AAA', tarea: 't1', fecha: '2026-12-01', horas: 1, ts: T3 } } };
  assert.equal(fusionar(viejo, viejoAnulado).registros.r1.borrado, true);
  assert.deepEqual(fusionar(viejoAnulado, viejoRehecho).registros.r1, { asignatura: 'AAA', tarea: 't1', fecha: '2026-12-01', horas: 1, completa: false, borrado: false, ts: T3 });
  assert.equal(fusionar(viejoRehecho, fusionar(viejo, viejoAnulado)).registros.r1.horas, 1);

  const libre = ponerDia(inicial(), '2026-12-24', 0, { ahora: T1 });
  const normal = ponerDia(libre, '2026-12-24', null, { ahora: T2 });
  assert.deepEqual(fusionar(libre, normal).dias, { '2026-12-24': { horas: null, ts: T2 } });
  assert.deepEqual(diasFijados(fusionar(normal, libre)), {});
});

test('fusionar: con el mismo ts el resultado no depende del orden', () => {
  const a = { dias: { '2026-12-24': { horas: 0, ts: T1 } }, registros: { r1: { asignatura: 'AAA', tarea: 't1', fecha: '2026-12-01', horas: 1, ts: T1 } } };
  const b = { dias: { '2026-12-24': { horas: 4, ts: T1 } }, registros: { r1: { asignatura: 'AAA', tarea: 't1', fecha: '2026-12-01', horas: 2, ts: T1 } } };
  iguales(fusionar(a, b), fusionar(b, a));
  const f = fusionar(a, b);
  assert.ok([0, 4].includes(f.dias['2026-12-24'].horas));
});

test('fusionar: entre dos configs sin marcas (formato anterior) gana entera la de modificado mayor', () => {
  const a = { config: { modificado: T1, asignaturas: [{ id: 'AAA', examen: '2027-01-24' }, { id: 'BBB', examen: '2027-01-29' }], horasMin: 4, horasMax: 6, horasDiaExamen: 2 } };
  const b = { config: { modificado: T2, asignaturas: [{ id: 'CCC', examen: '2027-02-01' }, { id: 'AAA', examen: '2027-01-25' }], horasMin: 5, horasMax: 9, horasDiaExamen: 3 } };
  for (const f of [fusionar(a, b), fusionar(b, a)]) {
    // La mas reciente no tiene BBB: cuenta como quitada. El resultado sigue sin `marcas`.
    assert.deepEqual(f.config, normalizarEstado(b).config);
    assert.equal('marcas' in f.config, false);
  }
  const c = { config: { modificado: T2, asignaturas: [], horasMin: 1, horasMax: 2, horasDiaExamen: 1 } };
  iguales(fusionar(b, c), fusionar(c, b));
});

test('fusionar: la config se fusiona por campo y por asignatura (dos dispositivos cambian cosas distintas)', () => {
  const comun = inicial(); // AAA y BBB, 5-8 h, T0
  // El movil sube el minimo y anade CCC; el PC, sin haber sincronizado, cambia el examen de BBB y quita AAA.
  let movil = cambiarConfig(comun, { horasMin: 6 }, { ahora: T1 });
  movil = cambiarConfig(movil, { asignaturas: [...movil.config.asignaturas, { id: 'CCC', examen: '2027-02-01' }] }, { ahora: T1 });
  let pc = cambiarConfig(comun, { asignaturas: [{ id: 'AAA', examen: '2027-01-24' }, { id: 'BBB', examen: '2027-01-30' }] }, { ahora: T2 });
  pc = cambiarConfig(pc, { asignaturas: pc.config.asignaturas.filter((a) => a.id !== 'AAA') }, { ahora: T3 });
  pc = cambiarConfig(pc, { horasDiaExamen: 2 }, { ahora: T3 });

  const unido = fusionar(movil, pc);
  iguales(fusionar(pc, movil), unido);
  comprobarCanonico(unido);
  assert.deepEqual(unido.config.asignaturas, [{ id: 'BBB', examen: '2027-01-30' }, { id: 'CCC', examen: '2027-02-01' }]);
  assert.deepEqual([unido.config.horasMin, unido.config.horasMax, unido.config.horasDiaExamen], [6, 8, 2]);
  assert.equal(unido.config.modificado, T3);
  assert.equal(unido.config.marcas.asignaturas.AAA.borrada, true, 'la baja deja marca de borrado');
  // Con el estado comun de partida (o cualquier copia atrasada) no reaparece nada.
  iguales(fusionar(unido, comun), unido);
  iguales(fusionar(comun, fusionar(movil, fusionar(comun, pc))), unido);
  iguales(normalizarEstado(JSON.parse(JSON.stringify(unido))), unido);
});

test('fusionar: en la misma asignatura gana el cambio mas reciente (baja, edicion o nueva alta)', () => {
  const comun = inicial();
  const editada = cambiarConfig(comun, { asignaturas: [{ id: 'AAA', examen: '2027-02-02' }, { id: 'BBB', examen: '2027-01-29' }] }, { ahora: T1 });
  const quitada = cambiarConfig(comun, { asignaturas: [{ id: 'BBB', examen: '2027-01-29' }] }, { ahora: T2 });
  // Baja posterior a la edicion: se queda quitada.
  assert.deepEqual(fusionar(editada, quitada).config.asignaturas, [{ id: 'BBB', examen: '2027-01-29' }]);
  // Edicion posterior a la baja: vuelve con la fecha nueva.
  const editadaDespues = cambiarConfig(comun, { asignaturas: [{ id: 'AAA', examen: '2027-02-03' }, { id: 'BBB', examen: '2027-01-29' }] }, { ahora: T3 });
  for (const f of [fusionar(quitada, editadaDespues), fusionar(editadaDespues, quitada)]) {
    assert.deepEqual(f.config.asignaturas, [{ id: 'AAA', examen: '2027-02-03' }, { id: 'BBB', examen: '2027-01-29' }]);
  }
  // Quitarla y volver a darla de alta en el mismo dispositivo: gana el alta, aunque el reloj no avance.
  const otraVez = cambiarConfig(quitada, { asignaturas: [...quitada.config.asignaturas, { id: 'AAA', examen: '2027-03-01' }] }, { ahora: T1 });
  assert.deepEqual(otraVez.config.asignaturas, [{ id: 'BBB', examen: '2027-01-29' }, { id: 'AAA', examen: '2027-03-01' }], 'la que vuelve va al final');
  iguales(fusionar(otraVez, quitada), otraVez);
  iguales(fusionar(comun, otraVez), otraVez);
  // Dos altas a la vez en dispositivos distintos: se quedan las dos, en un orden que no depende de quien fusione.
  const conC = cambiarConfig(comun, { asignaturas: [...comun.config.asignaturas, { id: 'CCC', examen: '2027-02-01' }] }, { ahora: T1 });
  const conD = cambiarConfig(comun, { asignaturas: [...comun.config.asignaturas, { id: 'DDD', examen: '2027-02-05' }] }, { ahora: T2 });
  assert.deepEqual(fusionar(conD, conC).config.asignaturas.map((a) => a.id), ['AAA', 'BBB', 'CCC', 'DDD']);
  iguales(fusionar(conC, conD), fusionar(conD, conC));
});

test('fusionar: una config sin marcas mas reciente (otra version de la app, o escrita a mano) manda sobre las marcas anteriores', () => {
  const conMarcas = cambiarConfig(cambiarConfig(inicial(), { horasMin: 6 }, { ahora: T1 }), { asignaturas: [{ id: 'AAA', examen: '2027-01-24' }, { id: 'BBB', examen: '2027-01-29' }, { id: 'CCC', examen: '2027-02-01' }] }, { ahora: T1 });
  const antigua = { config: { modificado: T3, asignaturas: [{ id: 'BBB', examen: '2027-01-31' }], horasMin: 4, horasMax: 7, horasDiaExamen: 3 } };
  for (const f of [fusionar(conMarcas, antigua), fusionar(antigua, conMarcas)]) assert.deepEqual(f.config, normalizarEstado(antigua).config);
  // Y un cambio posterior hecho con marcas gana a esa config, solo en lo que toca.
  const despues = cambiarConfig(fusionar(conMarcas, antigua), { horasMax: 9 }, { ahora: T3 });
  const f = fusionar(despues, antigua);
  assert.deepEqual([f.config.horasMin, f.config.horasMax], [4, 9]);
  assert.deepEqual(f.config.asignaturas, [{ id: 'BBB', examen: '2027-01-31' }]);
});

test('fusionar: si dos dispositivos dejan el minimo por encima del maximo, se ve el maximo y no se pierde la asociatividad', () => {
  const comun = inicial(); // 5-8
  const sube = cambiarConfig(comun, { horasMin: 7 }, { ahora: T1 });
  const baja = cambiarConfig(comun, { horasMax: 6 }, { ahora: T2 });
  const amplia = cambiarConfig(baja, { horasMax: 8 }, { ahora: T3 });
  const unido = fusionar(sube, baja);
  comprobarCanonico(unido);
  assert.deepEqual([unido.config.horasMin, unido.config.horasMax], [6, 6]);
  assert.equal(unido.config.marcas.horasMinPedida, 7);
  iguales(normalizarEstado(JSON.parse(JSON.stringify(unido))), unido);
  iguales(fusionar(fusionar(sube, baja), amplia), fusionar(sube, fusionar(baja, amplia)));
  assert.deepEqual([fusionar(unido, amplia).config.horasMin, fusionar(unido, amplia).config.horasMax], [7, 8]);
  // Quien cambia las horas viendo «minimo 6» deja ese 6: no reaparece el 7 que nadie veia.
  const tocado = cambiarConfig(unido, { horasMax: 9 }, { ahora: T3 });
  assert.deepEqual([tocado.config.horasMin, tocado.config.horasMax], [6, 9]);
  assert.equal('horasMinPedida' in (tocado.config.marcas ?? {}), false);
  iguales(fusionar(tocado, unido), tocado);
  // Y en un solo dispositivo, bajar el maximo por debajo del minimo baja tambien el minimo, para siempre.
  const bajado = cambiarConfig(comun, { horasMax: 4 }, { ahora: T1 });
  assert.equal(cambiarConfig(bajado, { horasMax: 8 }, { ahora: T2 }).config.horasMin, 4);
});

test('normalizarEstado: con marcas incompletas o rotas no se pierde ninguna asignatura de la lista', () => {
  const e = normalizarEstado({ config: {
    modificado: T2,
    asignaturas: [{ id: 'AAA', examen: '2027-01-24' }, { id: 'BBB', examen: '2027-01-29' }, { id: 'CCC', examen: '2027-02-01' }],
    horasMin: 5, horasMax: 8, horasDiaExamen: 3,
    marcas: { base: T1, horasMin: 'x', asignaturas: { AAA: { pos: 5, ts: T2 }, CCC: 7, ZZZ: { borrada: true, ts: T0 }, YYY: { borrada: true, ts: T3 }, __proto__: { borrada: true, ts: T3 } } },
  } });
  comprobarCanonico(e);
  assert.deepEqual(e.config.asignaturas.map((a) => a.id), ['BBB', 'CCC', 'AAA'], 'vale la posicion marcada; sin marca, el sitio en la lista');
  assert.deepEqual(e.config.marcas.asignaturas, { AAA: { pos: 5, ts: T2 }, BBB: { pos: 1, ts: T1 }, CCC: { pos: 2, ts: T1 }, YYY: { borrada: true, ts: T3 } });
  assert.equal(e.config.marcas.horasMin, TS_CERO);
  assert.equal(e.config.modificado, T3);
  iguales(normalizarEstado(e), e);
});

test('fusionar: con basura o con nada devuelve el otro estado normalizado', () => {
  const a = registrar(inicial(), { asignatura: 'AAA', tarea: 't1', fecha: '2026-12-01', horas: 2 }, { id: 'r1', ahora: T1 });
  for (const nada of [undefined, null, {}, 'x', 7, []]) {
    iguales(fusionar(a, nada), a);
    iguales(fusionar(nada, a), a);
  }
  assert.doesNotThrow(() => fusionar(undefined, undefined));
  comprobarCanonico(fusionar(null, 'x'));
});

test('fusionar no muta sus argumentos ni comparte objetos con ellos', () => {
  const a = congelar(registrar(inicial(), { asignatura: 'AAA', tarea: 't1', fecha: '2026-12-01', horas: 2 }, { id: 'r1', ahora: T1 }));
  const b = congelar(ponerDia(inicial(), '2026-12-24', 0, { ahora: T2 }));
  const ja = JSON.stringify(a);
  const jb = JSON.stringify(b);
  const f = fusionar(a, b);
  assert.equal(JSON.stringify(a), ja);
  assert.equal(JSON.stringify(b), jb);
  assert.notEqual(f.registros, a.registros);
  assert.notEqual(f.registros.r1, a.registros.r1);
  assert.notEqual(f.config, a.config);
  assert.notEqual(f.config.asignaturas, b.config.asignaturas);
  f.registros.r1.horas = 99;
  assert.equal(a.registros.r1.horas, 2);
});

// ---------- fusionar: propiedades con semilla ----------

function estadoAlAzar(azar, { sucio = false } = {}) {
  const elegir = (lista) => lista[Math.floor(azar() * lista.length)];
  const tss = [T0, T1, T2, T3, '2026-12-01T10:00:00.001Z'];
  const fechas = ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-24'];
  const asigs = ['AAA', 'BBB', 'CCC'];
  const tareas = ['t1', 't2', 't3'];
  const horas = [0, 0.5, 1, 2, 3.5];
  const basura = [undefined, null, 'x', -1, 1.3, {}, [], '__proto__', 'constructor', true];
  const quiza = (valor) => (sucio && azar() < 0.15 ? elegir(basura) : valor);
  const clavesMalas = ['constructor', 'toString', 'con espacio', '', 'AAA', 'prototype'];

  const dias = {};
  const registros = {};
  const ajustes = {};
  for (let i = Math.floor(azar() * 5); i > 0; i -= 1) {
    dias[sucio && azar() < 0.15 ? elegir(clavesMalas) : elegir(fechas)] = quiza({ horas: quiza(azar() < 0.2 ? null : elegir(horas)), ts: quiza(elegir(tss)) });
  }
  for (let i = Math.floor(azar() * 8); i > 0; i -= 1) {
    registros[sucio && azar() < 0.15 ? elegir(clavesMalas) : `r${Math.floor(azar() * 6)}`] = quiza({
      asignatura: quiza(elegir(asigs)),
      tarea: quiza(elegir(tareas)),
      fecha: quiza(elegir(fechas)),
      horas: quiza(elegir(horas)),
      completa: quiza(azar() < 0.3),
      borrado: quiza(azar() < 0.3),
      ts: quiza(elegir(tss)),
      ...(azar() < 0.7 ? { gen: quiza(elegir([1, 1, 1, 2])) } : {}),
    });
  }
  for (let i = Math.floor(azar() * 4); i > 0; i -= 1) {
    ajustes[sucio && azar() < 0.15 ? elegir(clavesMalas) : `${elegir(asigs)}/${elegir(tareas)}`] = quiza({ extraHoras: quiza(elegir(horas)), ts: quiza(elegir(tss)) });
  }
  // La mitad de las configs llevan marcas por campo y por asignatura (a veces rotas).
  const marcas = () => {
    const deAsignaturas = {};
    for (const id of [...asigs, 'DDD']) {
      if (azar() < 0.6) deAsignaturas[id] = quiza(azar() < 0.3 ? { borrada: quiza(true), ts: quiza(elegir(tss)) } : { pos: quiza(Math.floor(azar() * 3)), ts: quiza(elegir(tss)) });
    }
    return {
      asignaturas: quiza(deAsignaturas),
      base: quiza(elegir(tss)),
      horasMin: quiza(elegir(tss)),
      horasMax: quiza(elegir(tss)),
      horasDiaExamen: quiza(elegir(tss)),
      ...(azar() < 0.3 ? { horasMinPedida: quiza(elegir([5, 7, 9])) } : {}),
    };
  };
  const estado = {
    version: 1,
    config: quiza({
      modificado: quiza(elegir(tss)),
      asignaturas: quiza(asigs.filter(() => azar() < 0.6).map((id) => quiza({ id, examen: quiza(elegir(['2027-01-24', '2027-01-29'])) }))),
      horasMin: quiza(elegir([4, 5])),
      horasMax: quiza(elegir([6, 8])),
      horasDiaExamen: quiza(elegir([2, 3])),
      ...(azar() < 0.5 ? { marcas: quiza(marcas()) } : {}),
    }),
    dias: quiza(dias),
    registros: quiza(registros),
    ajustes: quiza(ajustes),
  };
  if (sucio && azar() < 0.1) delete estado.registros;
  return estado;
}

for (const sucio of [false, true]) {
  test(`propiedad (con semilla): fusionar es conmutativa, asociativa e idempotente${sucio ? ' también con estados sucios' : ''}`, () => {
    const azar = crearAzar(sucio ? 987654321 : 123456789);
    let colisiones = 0;
    const con = { uniones: 0, marcas: 0, mezclas: 0 };
    for (let n = 0; n < 600; n += 1) {
      const a = congelar(estadoAlAzar(azar, { sucio }));
      const b = congelar(estadoAlAzar(azar, { sucio }));
      const c = congelar(estadoAlAzar(azar, { sucio }));
      const [ja, jb, jc] = [a, b, c].map((x) => JSON.stringify(x));

      const ab = fusionar(a, b);
      comprobarCanonico(ab);
      iguales(fusionar(b, a), ab, 'conmutativa');
      iguales(fusionar(fusionar(a, b), c), fusionar(a, fusionar(b, c)), 'asociativa');
      iguales(fusionar(a, a), normalizarEstado(a), 'idempotente');
      iguales(fusionar(ab, ab), ab, 'idempotente sobre el resultado');
      iguales(fusionar(a, ab), ab, 'absorbente');
      iguales(fusionar(ab, b), ab, 'absorbente');
      iguales(normalizarEstado(ab), ab, 'el resultado ya está normalizado');
      iguales(fusionar(a, null), normalizarEstado(a), 'elemento neutro');

      // Cada clave del resultado viene de a o de b, y es la de mayor ts. Los registros con
      // generacion son la excepcion: gana la generacion mayor y, a igualdad, se unen.
      const na = normalizarEstado(a);
      const nb = normalizarEstado(b);
      for (const mapa of ['dias', 'registros', 'ajustes']) {
        const claves = new Set([...Object.keys(na[mapa]), ...Object.keys(nb[mapa])]);
        assert.deepEqual(Object.keys(ab[mapa]), [...claves].sort());
        for (const k of claves) {
          const va = Object.hasOwn(na[mapa], k) ? na[mapa][k] : undefined;
          const vb = Object.hasOwn(nb[mapa], k) ? nb[mapa][k] : undefined;
          const r = ab[mapa][k];
          if (va && vb) colisiones += 1;
          const [ga, gb] = [va, vb].map((v) => v?.gen ?? 0);
          if (mapa === 'registros' && va && vb && ga !== gb) {
            assert.deepEqual(r, ga > gb ? va : vb, 'gana la generacion mayor');
          } else if (mapa === 'registros' && va && vb && ga > 0) {
            con.uniones += 1;
            const vivos = [va, vb].filter((v) => !v.borrado);
            assert.equal(r.gen, ga);
            assert.equal(r.borrado, vivos.length === 0);
            assert.equal(r.horas, Math.max(0, ...vivos.map((v) => v.horas)), 'horas: el maximo');
            assert.equal(r.completa, vivos.some((v) => v.completa), 'completa: si lo esta en alguna');
            assert.equal(r.ts, va.ts > vb.ts ? va.ts : vb.ts);
          } else {
            const tsMax = [va, vb].filter(Boolean).map((v) => v.ts).sort().at(-1);
            assert.equal(r.ts, tsMax);
            assert.ok([va, vb].some((v) => v && JSON.stringify(v) === JSON.stringify(r)));
          }
        }
      }
      // Config: pieza a pieza. Cada hora y cada asignatura del resultado viene de a o de b.
      assert.ok(ab.config.modificado >= na.config.modificado && ab.config.modificado >= nb.config.modificado);
      for (const campo of ['horasMax', 'horasDiaExamen']) assert.ok([na, nb].some((x) => x.config[campo] === ab.config[campo]), campo);
      const pedida = (x) => x.config.marcas?.horasMinPedida ?? x.config.horasMin;
      assert.ok([na, nb].some((x) => pedida(x) === pedida(ab)), 'horasMin');
      for (const asig of ab.config.asignaturas) {
        assert.ok([na, nb].some((x) => x.config.asignaturas.some((y) => y.id === asig.id && y.examen === asig.examen)), `asignatura ${asig.id}`);
      }
      if ('marcas' in na.config || 'marcas' in nb.config) con.marcas += 1;
      if (JSON.stringify(na.config) !== JSON.stringify(ab.config) && JSON.stringify(nb.config) !== JSON.stringify(ab.config)) con.mezclas += 1;

      assert.deepEqual([a, b, c].map((x) => JSON.stringify(x)), [ja, jb, jc], 'no muta');
    }
    assert.ok(colisiones > 200, `el generador produce claves repetidas (${colisiones})`);
    assert.ok(con.uniones > (sucio ? 8 : 30), `el generador produce registros de la misma generacion (${con.uniones})`);
    assert.ok(con.marcas > 200 && con.mezclas > 50, `el generador produce configs con marcas que se mezclan (${JSON.stringify(con)})`);
    assert.equal({}.contaminado, undefined);
  });
}

test('propiedad (con semilla): el orden en que llegan los estados de varios dispositivos da igual', () => {
  const azar = crearAzar(424242);
  for (let n = 0; n < 150; n += 1) {
    const estados = Array.from({ length: 5 }, () => estadoAlAzar(azar, { sucio: n % 2 === 1 }));
    const referencia = estados.reduce((acc, e) => fusionar(acc, e), null);
    const barajados = [...estados, ...estados].sort(() => azar() - 0.5);
    iguales(barajados.reduce((acc, e) => fusionar(acc, e), undefined), referencia);
    iguales(barajados.reduceRight((acc, e) => fusionar(e, acc), undefined), referencia);
  }
});

// ---------- registrar y anularRegistros ----------

test('registrar añade un registro sin mutar el estado', () => {
  const e0 = congelar(inicial());
  const e1 = registrar(e0, { asignatura: 'AAA', tarea: 't1-teoria', fecha: '2026-12-01', horas: 2 }, { id: 'id-1', ahora: T1 });
  assert.deepEqual(e0.registros, {});
  assert.deepEqual(e1.registros, {
    'id-1': { asignatura: 'AAA', tarea: 't1-teoria', fecha: '2026-12-01', horas: 2, completa: false, borrado: false, ts: T1, gen: 1 },
  });
  assert.deepEqual(e1.config, e0.config);
  comprobarCanonico(e1);
  const e2 = registrar(congelar(e1), { asignatura: 'AAA', tarea: 't1-teoria', fecha: '2026-12-02', horas: 0.5, completa: true }, { id: 'id-0', ahora: () => new Date(Date.parse(T2)) });
  assert.deepEqual(Object.keys(e2.registros), ['id-0', 'id-1']);
  assert.equal(e2.registros['id-0'].completa, true);
  assert.equal(e2.registros['id-0'].ts, T2);
});

test('registrar: horas a medias horas, por defecto 0; acepta un uuid como id', () => {
  const datos = { asignatura: 'AAA', tarea: 't1', fecha: '2026-12-01' };
  const id = '3f2b8c1e-9d4a-4e6f-8a7b-0c1d2e3f4a5b';
  assert.equal(registrar(inicial(), { ...datos, horas: 1.3 }, { id, ahora: T1 }).registros[id].horas, 1.5);
  assert.equal(registrar(inicial(), { ...datos, horas: 1.2 }, { id, ahora: T1 }).registros[id].horas, 1);
  assert.equal(registrar(inicial(), { ...datos, completa: true }, { id, ahora: T1 }).registros[id].horas, 0);
  assert.equal(registrar(inicial(), { ...datos, horas: 30 }, { id, ahora: T1 }).registros[id].horas, 24);
});

test('registrar rechaza argumentos no válidos (incluidas claves peligrosas)', () => {
  const bien = { asignatura: 'AAA', tarea: 't1', fecha: '2026-12-01', horas: 1 };
  const ctx = { id: 'r1', ahora: T1 };
  const casos = [
    [{ ...bien, asignatura: '__proto__' }, ctx],
    [{ ...bien, asignatura: 'a/b' }, ctx],
    [{ ...bien, asignatura: undefined }, ctx],
    [{ ...bien, tarea: 'constructor' }, ctx],
    [{ ...bien, tarea: 'T1' }, ctx],
    [{ ...bien, fecha: '2026-02-30' }, ctx],
    [{ ...bien, fecha: new Date() }, ctx],
    [{ ...bien, horas: -1 }, ctx],
    [{ ...bien, horas: NaN }, ctx],
    [{ ...bien, horas: '2' }, ctx],
    [bien, { ...ctx, id: '__proto__' }],
    [bien, { ...ctx, id: 'constructor' }],
    [bien, { ...ctx, id: 'toString' }],
    [bien, { ...ctx, id: '' }],
    [bien, { ...ctx, id: undefined }],
    [bien, { ...ctx, id: 5 }],
    [bien, undefined],
    [undefined, ctx],
  ];
  for (const [datos, contexto] of casos) {
    assert.throws(() => registrar(inicial(), datos, contexto), TypeError, JSON.stringify([datos, contexto]));
  }
  assert.equal({}.r1, undefined);
});

test('registrar sobre un estado nulo o basura parte de un estado vacío', () => {
  const e = registrar(null, { asignatura: 'AAA', tarea: 't1', fecha: '2026-12-01', horas: 1 }, { id: 'r1', ahora: T1 });
  comprobarCanonico(e);
  assert.deepEqual(Object.keys(e.registros), ['r1']);
});

test('un cambio posterior siempre gana en la fusión aunque el reloj local vaya atrasado', () => {
  // Dispositivo A (reloj adelantado) marca día libre; B, con el reloj atrasado, lo deshace después.
  const enA = ponerDia(inicial(), '2026-12-24', 0, { ahora: T3 });
  const enB = ponerDia(enA, '2026-12-24', null, { ahora: T1 });
  assert.ok(enB.dias['2026-12-24'].ts > T3);
  assert.equal(enB.dias['2026-12-24'].ts, '2026-12-03T20:15:00.001Z');
  assert.equal(fusionar(enA, enB).dias['2026-12-24'].horas, null);

  const r0 = registrar(inicial(), { asignatura: 'AAA', tarea: 't1', fecha: '2026-12-01', horas: 2 }, { id: 'r1', ahora: T3 });
  const r1 = anularRegistros(r0, { asignatura: 'AAA', tarea: 't1', fecha: '2026-12-01' }, { ahora: T1 });
  assert.equal(fusionar(r0, r1).registros.r1.borrado, true);
  const r2 = registrar(r1, { asignatura: 'AAA', tarea: 't1', fecha: '2026-12-01', horas: 1 }, { id: 'r1', ahora: T0 });
  assert.equal(fusionar(fusionar(r0, r1), r2).registros.r1.horas, 1);

  const a0 = ajustarTarea(inicial(), { asignatura: 'AAA', tarea: 't1', extraHoras: 1 }, { ahora: T3 });
  const a1 = ajustarTarea(a0, { asignatura: 'AAA', tarea: 't1', extraHoras: 2 }, { ahora: T1 });
  assert.equal(extraDe(fusionar(a0, a1), 'AAA', 't1'), 2);

  const c0 = inicial({ ahora: T3 });
  const c1 = cambiarConfig(c0, { horasMax: 9 }, { ahora: T1 });
  assert.equal(fusionar(c0, c1).config.horasMax, 9);
});

test('un ts imposible (app.json corrupto) no bloquea la entrada: los cambios posteriores ganan la fusión', () => {
  for (const tope of ['9999-12-31T23:59:59.999Z', '9999-12-31T23:59:59.998Z', '3000-01-01T00:00:00.000Z', '4567-08-09T10:11:12.131Z']) {
    const crudo = {
      config: { modificado: tope, asignaturas: [{ id: 'AAA', examen: '2027-01-24' }], horasMin: 5, horasMax: 8 },
      dias: { '2026-12-24': { horas: 8, ts: tope } },
      registros: { r1: { asignatura: 'AAA', tarea: 't1', fecha: '2026-12-01', horas: 2, ts: tope } },
      ajustes: { 'AAA/t1': { extraHoras: 5, ts: tope } },
    };
    const remoto = normalizarEstado(crudo);
    // El valor se conserva, pero su ts cuenta como si faltara.
    assert.equal(remoto.dias['2026-12-24'].horas, 8, tope);
    assert.equal(remoto.dias['2026-12-24'].ts, TS_CERO, tope);
    assert.equal(remoto.registros.r1.ts, TS_CERO);
    assert.equal(remoto.ajustes['AAA/t1'].ts, TS_CERO);
    assert.equal(remoto.config.modificado, TS_CERO);
    assert.equal(remoto.config.horasMax, 8);

    // Cada cambio local gana tanto al estado normalizado como al archivo crudo, en cualquier orden.
    const gana = (local, leer) => {
      for (const otro of [remoto, crudo]) {
        assert.deepEqual(leer(fusionar(local, otro)), leer(local), tope);
        assert.deepEqual(leer(fusionar(otro, local)), leer(local), tope);
      }
    };
    gana(ponerDia(remoto, '2026-12-24', 0, { ahora: T0 }), (e) => e.dias['2026-12-24']);
    gana(ajustarTarea(remoto, { asignatura: 'AAA', tarea: 't1', extraHoras: 2 }, { ahora: T0 }), (e) => e.ajustes['AAA/t1']);
    gana(cambiarConfig(remoto, { horasMax: 6 }, { ahora: T0 }), (e) => e.config);
    gana(anularRegistros(remoto, { asignatura: 'AAA', tarea: 't1' }, { ahora: T0 }), (e) => e.registros.r1);
    gana(registrar(remoto, { asignatura: 'AAA', tarea: 't1', fecha: '2026-12-01', horas: 1 }, { id: 'r1', ahora: T0 }), (e) => e.registros.r1);
  }

  // Un reloj simplemente adelantado (dentro del limite) sigue valiendo y se supera con +1 ms.
  const adelantado = '2999-06-01T00:00:00.000Z';
  const conFuturo = normalizarEstado({ dias: { '2026-12-24': { horas: 8, ts: adelantado } } });
  assert.equal(conFuturo.dias['2026-12-24'].ts, adelantado);
  const libre = ponerDia(conFuturo, '2026-12-24', 0, { ahora: T0 });
  assert.equal(libre.dias['2026-12-24'].ts, '2999-06-01T00:00:00.001Z');
  assert.equal(fusionar(conFuturo, libre).dias['2026-12-24'].horas, 0);

  // Un reloj inyectado fuera del limite no produce ts que luego se descartarian: se rechaza.
  assert.throws(() => ponerDia(conFuturo, '2026-12-24', 0, { ahora: '3000-01-01T00:00:00.000Z' }), TypeError);
  assert.throws(() => ponerDia(conFuturo, '2026-12-24', 0, { ahora: new Date(Date.UTC(9999, 11, 31)) }), TypeError);
});

test('anularRegistros pone lápidas solo a los registros de esa tarea y ese día', () => {
  let e = inicial();
  e = registrar(e, { asignatura: 'AAA', tarea: 't1', fecha: '2026-12-01', horas: 1 }, { id: 'a', ahora: T1 });
  e = registrar(e, { asignatura: 'AAA', tarea: 't1', fecha: '2026-12-01', horas: 0.5, completa: true }, { id: 'b', ahora: T1 });
  e = registrar(e, { asignatura: 'AAA', tarea: 't1', fecha: '2026-12-02', horas: 2 }, { id: 'c', ahora: T1 });
  e = registrar(e, { asignatura: 'AAA', tarea: 't2', fecha: '2026-12-01', horas: 3 }, { id: 'd', ahora: T1 });
  e = registrar(e, { asignatura: 'BBB', tarea: 't1', fecha: '2026-12-01', horas: 4 }, { id: 'e', ahora: T1 });
  congelar(e);

  const f = anularRegistros(e, { asignatura: 'AAA', tarea: 't1', fecha: '2026-12-01' }, { ahora: T2 });
  assert.deepEqual(Object.keys(f.registros), ['a', 'b', 'c', 'd', 'e'], 'nunca se eliminan claves');
  assert.deepEqual(Object.entries(f.registros).map(([k, r]) => [k, r.borrado, r.ts]), [
    ['a', true, T2], ['b', true, T2], ['c', false, T1], ['d', false, T1], ['e', false, T1],
  ]);
  assert.deepEqual(f.registros.a, { asignatura: 'AAA', tarea: 't1', fecha: '2026-12-01', horas: 0, completa: false, borrado: true, ts: T2, gen: 2 }, 'la lápida sube de generación y no lleva horas');
  assert.equal(e.registros.a.borrado, false, 'no muta');
  assert.equal(horasRegistradas(f, 'AAA', 't1'), 2);
  assert.equal(tareaCompleta(f, 'AAA', 't1'), false);

  // Repetir no cambia nada (las lápidas no se vuelven a tocar).
  iguales(anularRegistros(f, { asignatura: 'AAA', tarea: 't1', fecha: '2026-12-01' }, { ahora: T3 }), f);
  // Sin fecha: todos los días de esa tarea.
  const g = anularRegistros(e, { asignatura: 'AAA', tarea: 't1' }, { ahora: T2 });
  assert.deepEqual(Object.values(g.registros).map((r) => r.borrado), [true, true, true, false, false]);
  // Con `salvo`, ese registro se queda como esta.
  const h = anularRegistros(e, { asignatura: 'AAA', tarea: 't1', fecha: '2026-12-01', salvo: 'b' }, { ahora: T2 });
  assert.deepEqual([h.registros.a.borrado, h.registros.b.borrado], [true, false]);
  iguales(h.registros.b, e.registros.b);
  // Sin coincidencias: mismo contenido.
  iguales(anularRegistros(e, { asignatura: 'BBB', tarea: 't7', fecha: '2026-12-01' }, { ahora: T2 }), e);
  assert.throws(() => anularRegistros(e, { asignatura: 'AAA', tarea: 't1', fecha: 'hoy' }, { ahora: T2 }), TypeError);
  assert.throws(() => anularRegistros(e, { asignatura: 'AAA' }, { ahora: T2 }), TypeError);
});

// ---------- ponerDia, ajustarTarea, cambiarConfig ----------

test('ponerDia: «hoy no puedo estudiar» y volver al valor normal', () => {
  const e0 = congelar(inicial());
  const libre = ponerDia(e0, '2026-12-01', 0, { ahora: T1 });
  assert.deepEqual(libre.dias, { '2026-12-01': { horas: 0, ts: T1 } });
  assert.deepEqual(diasFijados(libre), { '2026-12-01': 0 });
  assert.deepEqual(e0.dias, {});

  const mas = ponerDia(congelar(libre), '2026-12-05', 10.2, { ahora: T1 });
  assert.deepEqual(diasFijados(mas), { '2026-12-01': 0, '2026-12-05': 10 }, 'lo fijado a mano puede superar horasMax');

  const normal = ponerDia(congelar(mas), '2026-12-01', null, { ahora: T2 });
  assert.deepEqual(normal.dias['2026-12-01'], { horas: null, ts: T2 }, 'queda la lápida');
  assert.deepEqual(diasFijados(normal), { '2026-12-05': 10 });
  comprobarCanonico(normal);

  for (const [fecha, horas] of [['2026-13-01', 0], ['hoy', 0], ['__proto__', 0], [undefined, 0], ['2026-12-01', -1], ['2026-12-01', '0'], ['2026-12-01', undefined], ['2026-12-01', NaN]]) {
    assert.throws(() => ponerDia(e0, fecha, horas, { ahora: T1 }), TypeError, `${fecha} ${horas}`);
  }
});

test('ajustarTarea guarda las horas extra como valor absoluto', () => {
  const e0 = congelar(inicial());
  const e1 = ajustarTarea(e0, { asignatura: 'AAA', tarea: 't1-teoria', extraHoras: 1 }, { ahora: T1 });
  assert.deepEqual(e1.ajustes, { 'AAA/t1-teoria': { extraHoras: 1, ts: T1 } });
  assert.equal(extraDe(e1, 'AAA', 't1-teoria'), 1);
  assert.deepEqual(e0.ajustes, {});
  const e2 = ajustarTarea(congelar(e1), { asignatura: 'AAA', tarea: 't1-teoria', extraHoras: 2.7 }, { ahora: T2 });
  assert.equal(extraDe(e2, 'AAA', 't1-teoria'), 2.5);
  const e3 = ajustarTarea(e2, { asignatura: 'AAA', tarea: 't1-teoria', extraHoras: 0 }, { ahora: T3 });
  assert.deepEqual(e3.ajustes, { 'AAA/t1-teoria': { extraHoras: 0, ts: T3 } });
  assert.equal(ajustarTarea(e0, { asignatura: 'AAA', tarea: 't1', extraHoras: -4 }, { ahora: T1 }).ajustes['AAA/t1'].extraHoras, 0);
  assert.equal(claveAjuste('AAA', 't1'), 'AAA/t1');
  for (const datos of [{ asignatura: 'A/A', tarea: 't1', extraHoras: 1 }, { asignatura: 'AAA', tarea: 'constructor', extraHoras: 1 }, { asignatura: 'AAA', tarea: 't1' }, { asignatura: 'AAA', tarea: 't1', extraHoras: '1' }, undefined]) {
    assert.throws(() => ajustarTarea(e0, datos, { ahora: T1 }), TypeError);
  }
});

test('cambiarConfig cambia solo lo indicado y actualiza modificado', () => {
  const e0 = congelar(inicial());
  const e1 = cambiarConfig(e0, { horasMin: 4, horasMax: 7.5 }, { ahora: T1 });
  assert.deepEqual(e1.config, {
    ...e0.config, modificado: T1, horasMin: 4, horasMax: 7.5,
    // Solo lo cambiado lleva la marca nueva; lo demas conserva la suya.
    marcas: { asignaturas: { AAA: { pos: 0, ts: T0 }, BBB: { pos: 1, ts: T0 } }, base: T0, horasDiaExamen: T0, horasMax: T1, horasMin: T1 },
  });
  assert.equal(e0.config.horasMin, 5);
  assert.equal('marcas' in e0.config, false, 'una config recien creada no lleva marcas');

  const lista = [{ id: 'CCC', examen: '2027-01-28' }, { id: 'AAA', examen: '2027-01-24' }];
  const e2 = cambiarConfig(congelar(e1), { asignaturas: congelar(lista), ignorado: 1, modificado: 'x' }, { ahora: T2 });
  assert.deepEqual(e2.config.asignaturas, lista);
  assert.notEqual(e2.config.asignaturas, lista);
  assert.equal(e2.config.modificado, T2);
  assert.equal(e2.config.horasMax, 7.5);
  assert.equal('ignorado' in e2.config, false);
  assert.deepEqual(e2.config.marcas.asignaturas, { AAA: { pos: 1, ts: T2 }, BBB: { borrada: true, ts: T2 }, CCC: { pos: 0, ts: T2 } });
  assert.deepEqual([e2.config.marcas.horasMin, e2.config.marcas.horasMax, e2.config.marcas.horasDiaExamen], [T1, T1, T0]);
  comprobarCanonico(e2);
  // Cambiar solo un examen: solo esa asignatura lleva marca nueva.
  const e3 = cambiarConfig(e2, { asignaturas: [{ id: 'CCC', examen: '2027-01-28' }, { id: 'AAA', examen: '2027-01-25' }] }, { ahora: T3 });
  assert.deepEqual(e3.config.marcas.asignaturas, { AAA: { pos: 1, ts: T3 }, BBB: { borrada: true, ts: T2 }, CCC: { pos: 0, ts: T2 } });
  // Un cambio siempre gana a lo que sustituye aunque el reloj vaya atrasado.
  const e4 = cambiarConfig(e3, { horasMin: 3, asignaturas: [{ id: 'CCC', examen: '2027-01-28' }] }, { ahora: T0 });
  assert.ok(e4.config.marcas.horasMin > T1 && e4.config.marcas.asignaturas.AAA.ts > T3);
  iguales(fusionar(e3, e4), e4);
});

// ---------- registros: generaciones ----------

test('registros con generacion: a igualdad se unen (maximo de horas, «completa» si alguna); rebajar a proposito gana', () => {
  const dato = { asignatura: 'AAA', tarea: 't1', fecha: '2026-12-01' };
  const id = 'd:2026-12-01:AAA:t1';
  const comun = registrar(inicial(), { ...dato, horas: 2 }, { id, ahora: T1 });
  assert.equal(comun.registros[id].gen, 1);

  // Un dispositivo sube las horas; otro, con la copia atrasada, vuelve a apuntar las mismas despues.
  const adelantado = registrar(comun, { ...dato, horas: 4 }, { id, ahora: T2 });
  const repetido = registrar(comun, { ...dato, horas: 2 }, { id, ahora: T3 });
  assert.deepEqual([adelantado.registros[id].gen, repetido.registros[id].gen], [1, 1], 'subir o repetir no cambia de generacion');
  for (const f of [fusionar(adelantado, repetido), fusionar(repetido, adelantado)]) {
    assert.deepEqual(f.registros[id], { ...dato, horas: 4, completa: false, borrado: false, ts: T3, gen: 1 });
  }
  // Uno la da por terminada; el otro, atrasado, solo la marca.
  const terminada = registrar(comun, { ...dato, horas: 2, completa: true }, { id, ahora: T2 });
  assert.equal(fusionar(terminada, repetido).registros[id].completa, true);
  assert.equal(tareaCompleta(fusionar(repetido, terminada), 'AAA', 't1'), true);

  // Rebajar a proposito abre generacion y gana a todo lo anterior, tambien a lo que llegue despues con mas horas.
  const menos = registrar(adelantado, { ...dato, horas: 1 }, { id, ahora: T2 });
  assert.equal(menos.registros[id].gen, 2);
  assert.equal(fusionar(menos, adelantado).registros[id].horas, 1);
  assert.equal(fusionar(repetido, menos).registros[id].horas, 1);
  const reabierta = registrar(terminada, { ...dato, horas: 2 }, { id, ahora: T2 });
  assert.equal(reabierta.registros[id].gen, 2);
  assert.equal(fusionar(terminada, reabierta).registros[id].completa, false);
  const anulado = anularRegistros(adelantado, dato, { ahora: T2 });
  assert.equal(anulado.registros[id].gen, 2);
  assert.equal(fusionar(anulado, repetido).registros[id].borrado, true, 'deshacer gana a una marca hecha con la copia atrasada');
  // Volver a marcar despues de deshacer: misma generacion que la lapida, y vivo gana.
  const rehecho = registrar(anulado, { ...dato, horas: 1.5 }, { id, ahora: T1 });
  assert.equal(rehecho.registros[id].gen, 2);
  assert.deepEqual([fusionar(anulado, rehecho).registros[id].borrado, fusionar(rehecho, anulado).registros[id].horas], [false, 1.5]);
});

test('registros antiguos (sin generacion): el primer cambio nuevo les da generacion y gana a cualquier copia antigua', () => {
  const dato = { asignatura: 'AAA', tarea: 't1', fecha: '2026-12-01' };
  const antiguo = normalizarEstado({ registros: { r1: { ...dato, horas: 2, ts: T2 } } });
  assert.equal('gen' in antiguo.registros.r1, false);
  const otraCopia = normalizarEstado({ registros: { r1: { ...dato, horas: 3, ts: T3 } } });
  const subido = registrar(antiguo, { ...dato, horas: 2.5 }, { id: 'r1', ahora: T1 });
  assert.equal(subido.registros.r1.gen, 1);
  assert.equal(fusionar(subido, otraCopia).registros.r1.horas, 2.5);
  const anulado = anularRegistros(antiguo, dato, { ahora: T1 });
  assert.equal(anulado.registros.r1.gen, 1);
  assert.equal(fusionar(otraCopia, anulado).registros.r1.borrado, true);
});

test('cambiarConfig: sin cambios reales no toca modificado; valores acotados', () => {
  const e0 = inicial();
  for (const cambios of [{}, undefined, null, { horasMin: 5 }, { asignaturas: [...e0.config.asignaturas] }, { otra: 1 }]) {
    iguales(cambiarConfig(e0, cambios, { ahora: T3 }), e0);
  }
  assert.equal(cambiarConfig(e0, { horasMax: 3 }, { ahora: T1 }).config.horasMin, 3);
  assert.equal(cambiarConfig(e0, { horasMin: 12 }, { ahora: T1 }).config.horasMin, 8);
  assert.equal(cambiarConfig(e0, { horasMax: 99 }, { ahora: T1 }).config.horasMax, 24);
  assert.throws(() => cambiarConfig(e0, { horasMax: '9' }, { ahora: T1 }), TypeError);
  assert.throws(() => cambiarConfig(e0, { asignaturas: [{ id: 'AAA', examen: 'mañana' }] }, { ahora: T1 }), TypeError);
  assert.throws(() => cambiarConfig(e0, { asignaturas: [{ id: '__proto__', examen: '2027-01-24' }] }, { ahora: T1 }), TypeError);
  assert.throws(() => cambiarConfig(e0, { horasMax: 9 }), TypeError);
});

// ---------- consultas ----------

function conRegistros() {
  let e = inicial();
  const poner = (id, asignatura, tarea, fecha, horas, completa = false) => {
    e = registrar(e, { asignatura, tarea, fecha, horas, completa }, { id, ahora: T1 });
  };
  poner('r1', 'AAA', 't1', '2026-12-01', 1);
  poner('r2', 'AAA', 't1', '2026-12-02', 0.5);
  poner('r3', 'AAA', 't1', '2026-12-02', 1.5);
  poner('r4', 'AAA', 't1', '2026-12-03', 2, true);
  poner('r5', 'AAA', 't2', '2026-12-02', 3);
  poner('r6', 'BBB', 't1', '2026-12-02', 4);
  poner('r7', 'AAA', 't1', '2026-12-02', 8);
  e = anularRegistros(e, { asignatura: 'BBB', tarea: 't1', fecha: '2026-12-02' }, { ahora: T2 });
  // r7 se anula a mano para dejar una lápida entre registros vivos del mismo día.
  return congelar({ ...e, registros: { ...e.registros, r7: { ...e.registros.r7, borrado: true, ts: T2 } } });
}

test('horasRegistradas suma los registros vivos, con filtros antesDe y enFecha', () => {
  const e = conRegistros();
  assert.equal(horasRegistradas(e, 'AAA', 't1'), 5);
  assert.equal(horasRegistradas(e, 'AAA', 't1', {}), 5);
  assert.equal(horasRegistradas(e, 'AAA', 't1', null), 5);
  assert.equal(horasRegistradas(e, 'AAA', 't1', { antesDe: '2026-12-02' }), 1);
  assert.equal(horasRegistradas(e, 'AAA', 't1', { antesDe: '2026-12-03' }), 3);
  assert.equal(horasRegistradas(e, 'AAA', 't1', { antesDe: '2026-12-01' }), 0);
  assert.equal(horasRegistradas(e, 'AAA', 't1', { enFecha: '2026-12-02' }), 2);
  assert.equal(horasRegistradas(e, 'AAA', 't1', { enFecha: '2026-12-09' }), 0);
  assert.equal(horasRegistradas(e, 'AAA', 't1', { antesDe: '2026-12-02', enFecha: '2026-12-02' }), 0);
  assert.equal(horasRegistradas(e, 'AAA', 't2'), 3);
  assert.equal(horasRegistradas(e, 'BBB', 't1'), 0, 'los anulados no cuentan');
  assert.equal(horasRegistradas(e, 'AAA', 'no-existe'), 0);
});

test('tareaCompleta: algún registro vivo con completa, respetando antesDe', () => {
  const e = conRegistros();
  assert.equal(tareaCompleta(e, 'AAA', 't1'), true);
  assert.equal(tareaCompleta(e, 'AAA', 't1', { antesDe: '2026-12-03' }), false);
  assert.equal(tareaCompleta(e, 'AAA', 't1', { antesDe: '2026-12-04' }), true);
  assert.equal(tareaCompleta(e, 'AAA', 't2'), false);
  assert.equal(tareaCompleta(e, 'BBB', 't1'), false);
  const anulada = anularRegistros(e, { asignatura: 'AAA', tarea: 't1', fecha: '2026-12-03' }, { ahora: T3 });
  assert.equal(tareaCompleta(anulada, 'AAA', 't1'), false);
});

test('las consultas no fallan con estados vacíos, nulos o con nombres peligrosos', () => {
  for (const e of [undefined, null, {}, 'x', 7, [], { registros: null, ajustes: 5, dias: 'x' }, { registros: { r1: null, r2: 'x', r3: {} } }]) {
    assert.equal(horasRegistradas(e, 'AAA', 't1'), 0);
    assert.equal(tareaCompleta(e, 'AAA', 't1'), false);
    assert.equal(extraDe(e, 'AAA', 't1'), 0);
    assert.deepEqual(diasFijados(e), {});
    assert.deepEqual(registrosVivos(e).filter((r) => r.asignatura), []);
    assert.deepEqual(restantesDe({ asignatura: 'AAA', tareas: [{ id: 't1', horas: 2, estado: 'pendiente', ventanaFinalDias: null }] }, e), [
      { id: 't1', horas: 2, ventanaFinalDias: null },
    ]);
  }
  const e = conRegistros();
  for (const nombre of ['__proto__', 'constructor', 'toString', 'hasOwnProperty', undefined, null, 5, {}]) {
    assert.equal(horasRegistradas(e, nombre, nombre), 0);
    assert.equal(tareaCompleta(e, nombre, nombre), false);
    assert.equal(extraDe(e, nombre, nombre), 0);
    assert.equal(extraDe(e, 'AAA', nombre), 0);
    assert.deepEqual(restantesDe({ asignatura: nombre, tareas: [] }, e), []);
  }
  assert.equal(extraDe({ ajustes: Object.create({ 'AAA/t1': { extraHoras: 3 } }) }, 'AAA', 't1'), 0, 'no lee ajustes heredados');
});

test('diasFijados devuelve solo las capacidades vigentes', () => {
  const e = normalizarEstado({
    dias: {
      '2026-12-24': { horas: 0, ts: T0 },
      '2026-12-25': { horas: null, ts: T0 },
      '2026-12-26': { horas: 9.5, ts: T0 },
    },
  });
  const d = diasFijados(e);
  assert.deepEqual(d, { '2026-12-24': 0, '2026-12-26': 9.5 });
  d['2026-12-24'] = 7;
  assert.equal(e.dias['2026-12-24'].horas, 0, 'devuelve un objeto nuevo');
  assert.deepEqual(diasFijados({ dias: { constructor: { horas: 1 }, hoy: { horas: 1 }, '2026-12-24': { horas: '3' }, '2026-12-25': { horas: 2 } } }), { '2026-12-25': 2 });
});

test('registrosVivos lista los no anulados con su id', () => {
  const vivos = registrosVivos(conRegistros());
  assert.deepEqual(vivos.map((r) => r.id), ['r1', 'r2', 'r3', 'r4', 'r5']);
  assert.deepEqual(vivos[3], { id: 'r4', asignatura: 'AAA', tarea: 't1', fecha: '2026-12-03', horas: 2, completa: true, ts: T1 });
});

// ---------- restantesDe ----------

const PLAN = congelar({
  version: 1,
  asignatura: 'AAA',
  nombre: 'Prueba',
  actualizado: null,
  notas: '',
  tareas: [
    { id: 't1', titulo: 'Uno', tema: '', tipo: 'teoria', horas: 4, estado: 'pendiente', ventanaFinalDias: null, notas: '' },
    { id: 't2', titulo: 'Dos', tema: '', tipo: 'practica', horas: 2, estado: 'pendiente', ventanaFinalDias: null, notas: '' },
    { id: 't3', titulo: 'Tres', tema: '', tipo: 'otro', horas: 3, estado: 'hecha', ventanaFinalDias: null, notas: '' },
    { id: 't4', titulo: 'Simulacro', tema: '', tipo: 'simulacro', horas: 2.5, estado: 'pendiente', ventanaFinalDias: 3, notas: '' },
  ],
});

test('restantesDe: sin registros devuelve las tareas pendientes en orden', () => {
  assert.deepEqual(restantesDe(PLAN, inicial()), [
    { id: 't1', horas: 4, ventanaFinalDias: null },
    { id: 't2', horas: 2, ventanaFinalDias: null },
    { id: 't4', horas: 2.5, ventanaFinalDias: 3 },
  ]);
  assert.deepEqual(restantesDe(PLAN, null), restantesDe(PLAN, inicial()));
});

test('restantesDe: descuenta lo registrado, suma el extra y quita lo completo', () => {
  let e = inicial();
  e = registrar(e, { asignatura: 'AAA', tarea: 't1', fecha: '2026-12-01', horas: 1.5 }, { id: 'r1', ahora: T1 });
  e = registrar(e, { asignatura: 'AAA', tarea: 't2', fecha: '2026-12-01', horas: 0.5, completa: true }, { id: 'r2', ahora: T1 });
  e = registrar(e, { asignatura: 'BBB', tarea: 't1', fecha: '2026-12-01', horas: 3 }, { id: 'r3', ahora: T1 });
  e = registrar(e, { asignatura: 'AAA', tarea: 't4', fecha: '2026-12-01', horas: 5 }, { id: 'r4', ahora: T1 });
  congelar(e);
  assert.deepEqual(restantesDe(PLAN, e), [{ id: 't1', horas: 2.5, ventanaFinalDias: null }], 't2 completa; t4 con horas de sobra');

  const conExtra = ajustarTarea(e, { asignatura: 'AAA', tarea: 't4', extraHoras: 3.5 }, { ahora: T2 });
  assert.deepEqual(restantesDe(PLAN, conExtra), [
    { id: 't1', horas: 2.5, ventanaFinalDias: null },
    { id: 't4', horas: 1, ventanaFinalDias: 3 },
  ]);

  // El extra no resucita una tarea completa ni una que el profesor da por hecha.
  let f = ajustarTarea(e, { asignatura: 'AAA', tarea: 't2', extraHoras: 5 }, { ahora: T2 });
  f = ajustarTarea(f, { asignatura: 'AAA', tarea: 't3', extraHoras: 5 }, { ahora: T2 });
  assert.deepEqual(restantesDe(PLAN, f).map((t) => t.id), ['t1']);

  // Anular el registro que la completó la devuelve a la lista.
  const reabierta = anularRegistros(e, { asignatura: 'AAA', tarea: 't2', fecha: '2026-12-01' }, { ahora: T3 });
  assert.deepEqual(restantesDe(PLAN, reabierta).map((t) => [t.id, t.horas]), [['t1', 2.5], ['t2', 2]]);
});

test('restantesDe con antesDe: solo cuentan los registros de días anteriores', () => {
  let e = inicial();
  e = registrar(e, { asignatura: 'AAA', tarea: 't1', fecha: '2026-12-01', horas: 1 }, { id: 'r1', ahora: T1 });
  e = registrar(e, { asignatura: 'AAA', tarea: 't1', fecha: '2026-12-02', horas: 2 }, { id: 'r2', ahora: T2 });
  e = registrar(e, { asignatura: 'AAA', tarea: 't2', fecha: '2026-12-02', horas: 1, completa: true }, { id: 'r3', ahora: T2 });
  const horasDe = (lista) => lista.map((t) => [t.id, t.horas]);
  assert.deepEqual(horasDe(restantesDe(PLAN, e, { antesDe: '2026-12-02' })), [['t1', 3], ['t2', 2], ['t4', 2.5]]);
  assert.deepEqual(horasDe(restantesDe(PLAN, e, { antesDe: '2026-12-03' })), [['t1', 1], ['t4', 2.5]]);
  assert.deepEqual(horasDe(restantesDe(PLAN, e)), [['t1', 1], ['t4', 2.5]]);
  assert.deepEqual(horasDe(restantesDe(PLAN, e, null)), [['t1', 1], ['t4', 2.5]]);
});

test('ajustarTarea con fecha: recuerda el extra que había al empezar ese día', () => {
  const dia = '2026-12-02';
  const tarea = { asignatura: 'AAA', tarea: 't1' };
  const e0 = congelar(inicial());
  const e1 = ajustarTarea(e0, { ...tarea, extraHoras: 1, fecha: dia }, { ahora: T1 });
  assert.deepEqual(e1.ajustes, { 'AAA/t1': { extraHoras: 1, ts: T1, fecha: dia, antes: 0 } });
  // Otro cambio el mismo día conserva el punto de partida; al día siguiente parte de lo último.
  const e2 = ajustarTarea(congelar(e1), { ...tarea, extraHoras: 2.5, fecha: dia }, { ahora: T2 });
  assert.deepEqual(e2.ajustes['AAA/t1'], { extraHoras: 2.5, ts: T2, fecha: dia, antes: 0 });
  const e3 = ajustarTarea(congelar(e2), { ...tarea, extraHoras: 0.5, fecha: '2026-12-03' }, { ahora: T3 });
  assert.deepEqual(e3.ajustes['AAA/t1'], { extraHoras: 0.5, ts: T3, fecha: '2026-12-03', antes: 2.5 });
  // Sin fecha, el ajuste queda como siempre (sin campos nuevos).
  const e4 = ajustarTarea(e3, { ...tarea, extraHoras: 1 }, { ahora: '2026-12-04T10:00:00.000Z' });
  assert.deepEqual(e4.ajustes['AAA/t1'], { extraHoras: 1, ts: '2026-12-04T10:00:00.000Z' });
  assert.throws(() => ajustarTarea(e0, { ...tarea, extraHoras: 1, fecha: '2026-02-30' }, { ahora: T1 }), TypeError);
  assert.throws(() => ajustarTarea(e0, { ...tarea, extraHoras: 1, fecha: 20261202 }, { ahora: T1 }), TypeError);

  // Los campos sobreviven a normalizar y a fusionar; si llegan rotos, se descartan los dos.
  assert.deepEqual(normalizarEstado(JSON.parse(JSON.stringify(e2))).ajustes, e2.ajustes);
  assert.deepEqual(fusionar(e1, e2).ajustes, e2.ajustes);
  assert.deepEqual(fusionar(e2, e1).ajustes, e2.ajustes);
  for (const roto of [{ fecha: 'ayer', antes: 1 }, { fecha: dia }, { antes: 1 }, { fecha: dia, antes: 'dos' }]) {
    const e = normalizarEstado({ ...inicial(), ajustes: { 'AAA/t1': { extraHoras: 1, ts: T1, ...roto } } });
    assert.deepEqual(e.ajustes['AAA/t1'], { extraHoras: 1, ts: T1 });
  }
  const raro = normalizarEstado({ ...inicial(), ajustes: { 'AAA/t1': { extraHoras: 1, ts: T1, fecha: dia, antes: -3.2 } } });
  assert.equal(raro.ajustes['AAA/t1'].antes, 0);
});

test('extraDe y restantesDe con antesDe: el tiempo pedido ese día no cuenta al empezarlo', () => {
  const dia = '2026-12-02';
  let e = ajustarTarea(inicial(), { asignatura: 'AAA', tarea: 't1', extraHoras: 1, fecha: '2026-12-01' }, { ahora: T1 });
  e = ajustarTarea(e, { asignatura: 'AAA', tarea: 't1', extraHoras: 3, fecha: dia }, { ahora: T2 });
  congelar(e);
  assert.equal(extraDe(e, 'AAA', 't1'), 3);
  assert.equal(extraDe(e, 'AAA', 't1', { antesDe: dia }), 1, 'al empezar el día 2 solo había 1 h extra');
  assert.equal(extraDe(e, 'AAA', 't1', { antesDe: '2026-12-01' }), 1, 'un cambio posterior tampoco cuenta');
  assert.equal(extraDe(e, 'AAA', 't1', { antesDe: '2026-12-03' }), 3, 'al día siguiente ya cuenta entero');
  assert.equal(extraDe(e, 'AAA', 't1', null), 3);
  const horasDe = (lista) => lista.map((t) => [t.id, t.horas]);
  assert.deepEqual(horasDe(restantesDe(PLAN, e, { antesDe: dia })), [['t1', 5], ['t2', 2], ['t4', 2.5]]);
  assert.deepEqual(horasDe(restantesDe(PLAN, e, { antesDe: '2026-12-03' })), [['t1', 7], ['t2', 2], ['t4', 2.5]]);
  assert.deepEqual(horasDe(restantesDe(PLAN, e)), [['t1', 7], ['t2', 2], ['t4', 2.5]]);
  // Un ajuste sin fecha (datos antiguos) cuenta siempre entero.
  const viejo = ajustarTarea(inicial(), { asignatura: 'AAA', tarea: 't1', extraHoras: 2 }, { ahora: T2 });
  assert.equal(extraDe(viejo, 'AAA', 't1', { antesDe: dia }), 2);
});

test('restantesDe: planes vacíos o nulos dan lista vacía; no muta nada', () => {
  for (const plan of [null, undefined, {}, { asignatura: 'AAA' }, { asignatura: 'AAA', tareas: 'x' }, 'plan', []]) {
    assert.deepEqual(restantesDe(plan, inicial()), []);
  }
  assert.deepEqual(restantesDe({ asignatura: 'AAA', tareas: [null, 'x', { id: 'a' }, { id: 'b', horas: 'dos' }, { id: 'c', horas: 1 }] }, inicial()), [
    { id: 'c', horas: 1, ventanaFinalDias: null },
  ]);
  const e = conRegistros();
  const antes = JSON.stringify(e);
  restantesDe(PLAN, e, { antesDe: '2026-12-02' });
  assert.equal(JSON.stringify(e), antes);
});

test('propiedad (con semilla): restantesDe coincide con la definición y da medias horas positivas', () => {
  const azar = crearAzar(5550123);
  const elegir = (lista) => lista[Math.floor(azar() * lista.length)];
  const fechas = ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04'];
  for (let n = 0; n < 300; n += 1) {
    const plan = {
      asignatura: 'AAA',
      tareas: Array.from({ length: 1 + Math.floor(azar() * 6) }, (_, i) => ({
        id: `t${i}`,
        horas: (1 + Math.floor(azar() * 10)) / 2,
        estado: azar() < 0.15 ? 'hecha' : 'pendiente',
        ventanaFinalDias: azar() < 0.2 ? 1 + Math.floor(azar() * 4) : null,
      })),
    };
    let e = inicial();
    for (let i = Math.floor(azar() * 12); i > 0; i -= 1) {
      const accion = azar();
      const tarea = `t${Math.floor(azar() * 7)}`;
      const asignatura = azar() < 0.85 ? 'AAA' : 'BBB';
      if (accion < 0.65) {
        e = registrar(e, { asignatura, tarea, fecha: elegir(fechas), horas: Math.floor(azar() * 7) / 2, completa: azar() < 0.1 }, { id: `r${i}`, ahora: T1 });
      } else if (accion < 0.85) {
        e = ajustarTarea(e, { asignatura, tarea, extraHoras: Math.floor(azar() * 6) / 2 }, { ahora: T1 });
      } else {
        e = anularRegistros(e, { asignatura, tarea, fecha: elegir(fechas) }, { ahora: T2 });
      }
    }
    const antesDe = azar() < 0.5 ? elegir(fechas) : undefined;
    const obtenido = restantesDe(plan, e, { antesDe });
    const esperado = [];
    for (const t of plan.tareas) {
      const resto = Math.max(0, t.horas + extraDe(e, 'AAA', t.id) - horasRegistradas(e, 'AAA', t.id, { antesDe }));
      if (t.estado !== 'hecha' && !tareaCompleta(e, 'AAA', t.id, { antesDe }) && resto > 0) {
        esperado.push({ id: t.id, horas: resto, ventanaFinalDias: t.ventanaFinalDias });
      }
    }
    assert.deepEqual(obtenido, esperado);
    for (const t of obtenido) assert.ok(t.horas > 0 && Number.isInteger(t.horas * 2));
  }
});

// ---------- flujo completo ----------

test('flujo: dos dispositivos trabajan sin conexión y al fusionar no se pierde nada', () => {
  const comun = inicial();
  let movil = registrar(comun, { asignatura: 'AAA', tarea: 't1', fecha: '2026-12-01', horas: 2 }, { id: 'm1', ahora: T1 });
  movil = ponerDia(movil, '2026-12-02', 0, { ahora: T1 });
  let pc = registrar(comun, { asignatura: 'AAA', tarea: 't2', fecha: '2026-12-01', horas: 2, completa: true }, { id: 'p1', ahora: T2 });
  pc = ajustarTarea(pc, { asignatura: 'AAA', tarea: 't1', extraHoras: 1 }, { ahora: T2 });

  const unido = fusionar(movil, pc);
  iguales(fusionar(pc, movil), unido);
  // Pasar por JSON (ida y vuelta al repositorio de datos) no cambia nada.
  iguales(normalizarEstado(JSON.parse(JSON.stringify(unido))), unido);
  assert.deepEqual(restantesDe(PLAN, unido), [
    { id: 't1', horas: 3, ventanaFinalDias: null },
    { id: 't4', horas: 2.5, ventanaFinalDias: 3 },
  ]);
  assert.deepEqual(diasFijados(unido), { '2026-12-02': 0 });
});
