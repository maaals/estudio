import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  validarPlan,
  validarTextoPlan,
  esClaveSegura,
  esIdTarea,
  esIdAsignatura,
  esFechaReal,
  sugerirId,
  TIPOS,
  LIMITES,
} from '../js/validar.js';

// ---------- ayudas ----------

function planBase(cambios = {}) {
  return {
    version: 1,
    asignatura: 'AAA',
    nombre: 'Asignatura de prueba',
    actualizado: '2026-12-01T18:30:00',
    notas: 'Ánimo',
    tareas: [
      { id: 't1-teoria', titulo: 'Tema 1: teoría', tema: 'Tema 1', tipo: 'teoria', horas: 2, estado: 'pendiente', ventana_final_dias: null, notas: 'Opcional' },
      { id: 't1-practica', titulo: 'Tema 1: problemas', horas: 1.5 },
    ],
    ...cambios,
  };
}

function conTarea(cambios) {
  return planBase({ tareas: [{ id: 't1', titulo: 'Tarea', horas: 1, ...cambios }] });
}

function congelar(v) {
  if (v !== null && typeof v === 'object' && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const k of Object.keys(v)) congelar(v[k]);
  }
  return v;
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

function comprobarForma(r) {
  assert.equal(typeof r, 'object');
  assert.equal(typeof r.ok, 'boolean');
  assert.ok(Array.isArray(r.errores));
  assert.ok(Array.isArray(r.avisos));
  for (const m of [...r.errores, ...r.avisos]) {
    assert.equal(typeof m, 'string');
    assert.ok(m.length > 0);
  }
  assert.equal(r.ok, r.errores.length === 0, 'ok equivale a no tener errores');
  if (r.ok) comprobarPlanNormalizado(r.plan);
  else assert.equal(r.plan, null);
}

function comprobarPlanNormalizado(plan) {
  assert.deepEqual(Object.keys(plan), ['version', 'asignatura', 'nombre', 'actualizado', 'notas', 'tareas']);
  assert.equal(plan.version, 1);
  assert.ok(esIdAsignatura(plan.asignatura));
  assert.equal(typeof plan.nombre, 'string');
  assert.ok(plan.nombre.length > 0 && plan.nombre.length <= LIMITES.nombre);
  assert.ok(plan.actualizado === null || esFechaReal(plan.actualizado.slice(0, 10)));
  assert.equal(typeof plan.notas, 'string');
  assert.ok(plan.notas.length <= LIMITES.notas);
  assert.ok(plan.tareas.length <= LIMITES.tareas);
  const ids = new Set();
  for (const t of plan.tareas) {
    assert.deepEqual(Object.keys(t), ['id', 'titulo', 'tema', 'tipo', 'horas', 'estado', 'ventanaFinalDias', 'notas']);
    assert.ok(esIdTarea(t.id), `id válido: ${t.id}`);
    assert.ok(!ids.has(t.id), 'ids únicos');
    ids.add(t.id);
    assert.ok(t.titulo.length > 0 && t.titulo.length <= LIMITES.titulo);
    assert.ok(t.tema.length <= LIMITES.tema);
    assert.ok(t.notas.length <= LIMITES.notas);
    assert.ok(TIPOS.includes(t.tipo));
    assert.ok(t.horas > 0 && t.horas <= LIMITES.horas && Number.isInteger(t.horas * 2));
    assert.ok(t.estado === 'pendiente' || t.estado === 'hecha');
    assert.ok(t.ventanaFinalDias === null || (Number.isInteger(t.ventanaFinalDias) && t.ventanaFinalDias >= 1));
  }
}

// ---------- plan correcto ----------

test('un plan correcto se normaliza a camelCase con valores por defecto', () => {
  const r = validarPlan(planBase(), { idEsperado: 'AAA' });
  assert.equal(r.ok, true);
  assert.deepEqual(r.errores, []);
  assert.deepEqual(r.avisos, []);
  assert.deepEqual(r.plan, {
    version: 1,
    asignatura: 'AAA',
    nombre: 'Asignatura de prueba',
    actualizado: '2026-12-01T18:30:00',
    notas: 'Ánimo',
    tareas: [
      { id: 't1-teoria', titulo: 'Tema 1: teoría', tema: 'Tema 1', tipo: 'teoria', horas: 2, estado: 'pendiente', ventanaFinalDias: null, notas: 'Opcional' },
      { id: 't1-practica', titulo: 'Tema 1: problemas', tema: '', tipo: 'otro', horas: 1.5, estado: 'pendiente', ventanaFinalDias: null, notas: '' },
    ],
  });
  comprobarForma(r);
});

test('funciona sin segundo argumento y con opciones nulas', () => {
  assert.equal(validarPlan(planBase()).ok, true);
  assert.equal(validarPlan(planBase(), null).ok, true);
  assert.equal(validarPlan(planBase(), undefined).ok, true);
  assert.equal(validarPlan(planBase(), { idEsperado: '' }).ok, true);
});

test('el orden de las tareas se conserva', () => {
  const tareas = ['c', 'a', 'b', 'z9', '0x'].map((id) => ({ id, titulo: id, horas: 1 }));
  const r = validarPlan(planBase({ tareas }));
  assert.deepEqual(r.plan.tareas.map((t) => t.id), ['c', 'a', 'b', 'z9', '0x']);
});

test('no muta la entrada', () => {
  const entrada = congelar(planBase({ tareas: [{ id: ' t1 ', titulo: '  Con espacios  ', horas: 1.2, sobra: 1 }] }));
  const copia = JSON.stringify(entrada);
  const r = validarPlan(entrada);
  assert.equal(r.ok, true);
  assert.equal(JSON.stringify(entrada), copia);
});

test('volver a validar un plan ya normalizado da el mismo plan y ningún aviso', () => {
  const tareas = [
    { id: 'a', titulo: 'A', horas: 1.2, tipo: 'Práctica', estado: 'Hecho', ventana_final_dias: 2.5 },
    { id: 'b', titulo: 'B', horas: '3', notas: '  x  ' },
  ];
  const uno = validarPlan(planBase({ tareas }));
  assert.equal(uno.ok, true);
  const dos = validarPlan(JSON.parse(JSON.stringify(uno.plan)));
  assert.equal(dos.ok, true);
  assert.deepEqual(dos.plan, uno.plan);
  assert.deepEqual(dos.avisos, []);
});

// ---------- forma general ----------

test('entradas que no son un objeto dan error claro y plan nulo', () => {
  for (const entrada of [undefined, null, 0, 7, true, [], [1, 2], () => {}, Symbol('x'), 10n]) {
    const r = validarPlan(entrada);
    comprobarForma(r);
    assert.equal(r.ok, false);
    assert.equal(r.errores.length, 1);
  }
  assert.match(validarPlan([{ id: 'a' }]).errores[0], /no una lista/);
  assert.match(validarPlan(null).errores[0], /vacío/);
});

test('falta la lista de tareas o no es una lista', () => {
  const sin = planBase();
  delete sin.tareas;
  assert.match(validarPlan(sin).errores[0], /Falta el campo "tareas"/);
  assert.match(validarPlan(planBase({ tareas: { a: 1 } })).errores[0], /"tareas" debe ser una lista/);
  assert.match(validarPlan(planBase({ tareas: 'ninguna' })).errores[0], /"tareas" debe ser una lista/);
});

test('una lista de tareas vacía es válida pero avisa', () => {
  const r = validarPlan(planBase({ tareas: [] }));
  assert.equal(r.ok, true);
  assert.deepEqual(r.plan.tareas, []);
  assert.ok(r.avisos.some((a) => /ninguna tarea/.test(a)));
});

test('version: falta (aviso), "1" (aviso), otra (error)', () => {
  const sin = planBase();
  delete sin.version;
  const r1 = validarPlan(sin);
  assert.equal(r1.ok, true);
  assert.equal(r1.plan.version, 1);
  assert.ok(r1.avisos.some((a) => /"version"/.test(a)));

  const r2 = validarPlan(planBase({ version: '1' }));
  assert.equal(r2.ok, true);
  assert.ok(r2.avisos.some((a) => /"version"/.test(a)));

  for (const v of [2, 0, '2', 1.5, true, {}]) {
    const r = validarPlan(planBase({ version: v }));
    assert.equal(r.ok, false);
    assert.ok(r.errores.some((e) => /"version" debe ser 1/.test(e)));
  }
});

test('máximo de tareas: 400 vale, 401 es error', () => {
  const hacer = (n) => Array.from({ length: n }, (_, i) => ({ id: `t${i}`, titulo: `Tarea ${i}`, horas: 1 }));
  const bien = validarPlan(planBase({ tareas: hacer(400) }));
  assert.equal(bien.ok, true);
  assert.equal(bien.plan.tareas.length, 400);
  const mal = validarPlan(planBase({ tareas: hacer(401) }));
  assert.equal(mal.ok, false);
  assert.match(mal.errores[0], /401 tareas y el máximo es 400/);
});

// ---------- asignatura ----------

test('asignatura distinta de la esperada es un error que dice cuál poner', () => {
  const r = validarPlan(planBase({ asignatura: 'BBB' }), { idEsperado: 'AAA' });
  assert.equal(r.ok, false);
  assert.equal(r.plan, null);
  assert.match(r.errores[0], /"asignatura" es "BBB"/);
  assert.match(r.errores[0], /"asignatura": "AAA"/);
});

test('asignatura con otras mayúsculas o espacios se tolera con aviso', () => {
  const r = validarPlan(planBase({ asignatura: ' aaa ' }), { idEsperado: 'AAA' });
  assert.equal(r.ok, true);
  assert.equal(r.plan.asignatura, 'AAA');
  assert.equal(r.avisos.length, 1);
});

test('asignatura ausente: se asume la esperada; sin esperada es error', () => {
  const sin = planBase();
  delete sin.asignatura;
  const r1 = validarPlan(sin, { idEsperado: 'AAA' });
  assert.equal(r1.ok, true);
  assert.equal(r1.plan.asignatura, 'AAA');
  assert.ok(r1.avisos.some((a) => /Falta el campo "asignatura"/.test(a)));
  const r2 = validarPlan(sin);
  assert.equal(r2.ok, false);
  assert.match(r2.errores[0], /Falta el campo "asignatura"/);
});

test('asignatura con formato no válido o reservada es error', () => {
  for (const asignatura of ['con espacio', 'a/b', 'ñu', '../x', '__proto__', 'constructor', 'toString', 'x'.repeat(41), 5, {}]) {
    const r = validarPlan(planBase({ asignatura }));
    assert.equal(r.ok, false, String(asignatura));
    assert.ok(r.errores.some((e) => /"asignatura"/.test(e)));
  }
  const r = validarPlan(planBase({ asignatura: 'constructor' }), { idEsperado: 'constructor' });
  assert.equal(r.ok, false);
});

test('nombre: por defecto el id; se recorta si es larguísimo', () => {
  const sin = planBase();
  delete sin.nombre;
  assert.equal(validarPlan(sin).plan.nombre, 'AAA');
  const r = validarPlan(planBase({ nombre: 'n'.repeat(500) }));
  assert.equal(r.plan.nombre.length, LIMITES.nombre);
  assert.equal(r.avisos.length, 1);
});

test('actualizado: formatos aceptados y rechazados', () => {
  const lee = (v) => validarPlan(planBase({ actualizado: v }));
  assert.equal(lee('2026-12-01T18:30:00').plan.actualizado, '2026-12-01T18:30:00');
  assert.equal(lee('2026-12-01 18:30').plan.actualizado, '2026-12-01T18:30');
  assert.equal(lee('2026-12-01').plan.actualizado, '2026-12-01');
  assert.equal(lee(' 2026-12-01T18:30:00.123Z ').plan.actualizado, '2026-12-01T18:30:00.123Z');
  assert.equal(lee('2026-12-01T18:30:00+01:00').plan.actualizado, '2026-12-01T18:30:00+01:00');
  for (const malo of ['ayer', '2026-02-30T10:00:00', '2026-13-01', '2026-12-01T25:00:00', '1/12/2026', 20261201, {}, true]) {
    const r = lee(malo);
    assert.equal(r.ok, true, 'un actualizado incorrecto no invalida el plan');
    assert.equal(r.plan.actualizado, null);
    assert.ok(r.avisos.some((a) => /"actualizado"/.test(a)));
  }
  const sin = planBase();
  delete sin.actualizado;
  const r = validarPlan(sin);
  assert.equal(r.plan.actualizado, null);
  assert.ok(r.avisos.some((a) => /Falta el campo "actualizado"/.test(a)));
});

test('actualizado: lo aceptado sale en forma canonica, interpretable y estable al revalidar', () => {
  const lee = (v) => validarPlan(planBase({ actualizado: v }));
  const canonicos = [
    ['2026-12-01T18:30:00 +01:00', '2026-12-01T18:30:00+01:00'],
    ['2026-12-01 18:30:00 +01:00', '2026-12-01T18:30:00+01:00'],
    ['2026-12-01   18:30:00\t+0100', '2026-12-01T18:30:00+01:00'],
    ['2026-12-01T18:30:00 Z', '2026-12-01T18:30:00Z'],
    ['2026-12-01t18:30:00z', '2026-12-01T18:30:00Z'],
    ['2026-12-01T18:30:00,5', '2026-12-01T18:30:00.500'],
    ['2026-12-01T18:30:00.123456', '2026-12-01T18:30:00.123'],
    ['2026-12-01 18:30 -0530', '2026-12-01T18:30-05:30'],
    ['2026-12-01T18:30:00+14:00', '2026-12-01T18:30:00+14:00'],
    ['2026-12-01T18:30:00-00:00', '2026-12-01T18:30:00-00:00'],
  ];
  for (const [entrada, esperado] of canonicos) {
    const r = lee(entrada);
    assert.equal(r.plan.actualizado, esperado, JSON.stringify(entrada));
    assert.ok(!r.avisos.some((a) => a.includes('"actualizado"')), JSON.stringify(entrada));
  }
  // Zonas imposibles y separadores raros: se descartan avisando, no se dejan pasar a medias.
  const rechazados = [
    '2026-12-01T18:30:00+2400', '2026-12-01T18:30:00-99:99', '2026-12-01T18:30:00+14:01', '2026-12-01T18:30:00+01:60',
    '2026-12-01T18:30:00\n+01:00', '2026-12-01\n18:30:00', '2026-12-01T18:30:60', '2026-12-01T18:30:00 +01:00 Z', '2026-12-01TT18:30',
  ];
  for (const entrada of rechazados) {
    const r = lee(entrada);
    assert.equal(r.ok, true);
    assert.equal(r.plan.actualizado, null, JSON.stringify(entrada));
    assert.ok(r.avisos.some((a) => a.includes('"actualizado"')), JSON.stringify(entrada));
  }
  // Propiedad general: o null con aviso, o una fecha que Date.parse entiende y que no cambia mas.
  const piezas = {
    fecha: ['2026-12-01', '2026-02-29', '2028-02-29'],
    sep: ['T', 't', ' ', '  ', '\t'],
    hora: ['18:30', '18:30:00', '00:00:59', '23:59:59.9', '18:30:00,25', '24:00', '18:60'],
    hueco: ['', ' ', '  '],
    zona: ['', 'Z', 'z', '+01:00', '-0130', '+14:00', '+15:00', '+2400', '-99:99'],
  };
  let aceptados = 0;
  for (const fecha of piezas.fecha) {
    for (const sep of piezas.sep) {
      for (const hora of piezas.hora) {
        for (const hueco of piezas.hueco) {
          for (const zona of piezas.zona) {
            const entrada = `${fecha}${sep}${hora}${hueco}${zona}`;
            const r = lee(entrada);
            if (r.plan.actualizado === null) {
              assert.ok(r.avisos.some((a) => a.includes('"actualizado"')), `${JSON.stringify(entrada)}: descartado sin aviso`);
              continue;
            }
            aceptados += 1;
            assert.ok(Number.isFinite(Date.parse(r.plan.actualizado)), `${JSON.stringify(entrada)} → ${r.plan.actualizado}`);
            const otra = validarPlan(r.plan);
            assert.equal(otra.plan.actualizado, r.plan.actualizado, `${JSON.stringify(entrada)}: no es estable`);
            assert.ok(!otra.avisos.some((a) => a.includes('"actualizado"')));
          }
        }
      }
    }
  }
  assert.ok(aceptados > 200);
});

test('campos desconocidos van a avisos y no al plan', () => {
  const plan = planBase({ autor: 'x', prioridad: 3 });
  plan.tareas[0].dificultad = 'alta';
  plan.tareas[1].dificultad = 'baja';
  plan.tareas[1].enlace = 'x';
  const r = validarPlan(plan);
  assert.equal(r.ok, true);
  assert.equal('autor' in r.plan, false);
  assert.equal('dificultad' in r.plan.tareas[0], false);
  assert.ok(r.avisos.some((a) => /"autor", "prioridad"/.test(a)));
  assert.ok(r.avisos.some((a) => /"dificultad" en 2 tareas/.test(a)));
  assert.ok(r.avisos.some((a) => /"enlace" en la tarea 2 \(tareas\[1\]\)/.test(a)));
});

// ---------- id de tarea ----------

test('ids no válidos: error con índice, id y sugerencia', () => {
  const r = validarPlan(conTarea({ id: 'Tema 1: Teoría' }));
  assert.equal(r.ok, false);
  assert.equal(r.errores.length, 1);
  assert.match(r.errores[0], /^Tarea 1 \(tareas\[0\], id «Tema 1: Teoría»\)/);
  assert.match(r.errores[0], /"id" no es válido/);
  assert.match(r.errores[0], /"tema-1-teoria"/);

  for (const id of ['T1', 't_1', '-t1', 't 1', 'año', 't1.', 'a/b', '../x']) {
    const mal = validarPlan(conTarea({ id }));
    assert.equal(mal.ok, false, id);
    assert.match(mal.errores[0], /"id"/);
  }
});

test('ids reservados (constructor, __proto__) son error', () => {
  const r = validarPlan(conTarea({ id: 'constructor' }));
  assert.equal(r.ok, false);
  assert.match(r.errores[0], /palabra reservada/);
  assert.equal(validarPlan(conTarea({ id: '__proto__' })).ok, false);
  assert.equal(validarPlan(conTarea({ id: 'prototype' })).ok, false);
});

test('id ausente, vacío o de tipo raro es error; el mensaje sugiere uno a partir del título', () => {
  const r = validarPlan(planBase({ tareas: [{ titulo: 'Repaso final', horas: 1 }] }));
  assert.equal(r.ok, false);
  assert.match(r.errores[0], /^Tarea 1 \(tareas\[0\], «Repaso final»\): falta el campo "id"/);
  assert.match(r.errores[0], /"repaso-final"/);
  for (const id of ['', '   ', null, {}, [], true, 1.5, -1]) {
    assert.equal(validarPlan(conTarea({ id })).ok, false, JSON.stringify(id));
  }
});

test('id con espacios alrededor o numérico se tolera con aviso', () => {
  const r1 = validarPlan(conTarea({ id: '  t1-a ' }));
  assert.equal(r1.ok, true);
  assert.equal(r1.plan.tareas[0].id, 't1-a');
  assert.equal(r1.avisos.length, 1);
  const r2 = validarPlan(conTarea({ id: 12 }));
  assert.equal(r2.ok, true);
  assert.equal(r2.plan.tareas[0].id, '12');
  assert.equal(r2.avisos.length, 1);
});

test('ids duplicados: error que nombra las dos tareas', () => {
  const tareas = [
    { id: 'a', titulo: 'A', horas: 1 },
    { id: 'b', titulo: 'B', horas: 1 },
    { id: 'a', titulo: 'Otra A', horas: 1 },
  ];
  const r = validarPlan(planBase({ tareas }));
  assert.equal(r.ok, false);
  assert.equal(r.errores.length, 1);
  assert.match(r.errores[0], /^Tarea 3 \(tareas\[2\], id «a»\): el id "a" está repetido; ya lo usa la tarea 1 \(tareas\[0\]\)/);
});

test('id demasiado largo es error', () => {
  assert.equal(validarPlan(conTarea({ id: 'a'.repeat(100) })).ok, true);
  const r = validarPlan(conTarea({ id: 'a'.repeat(101) }));
  assert.equal(r.ok, false);
  assert.match(r.errores[0], /101 caracteres/);
});

// ---------- horas ----------

test('horas: se redondean hacia arriba a medias horas, con aviso', () => {
  const casos = [[2, 2], [0.5, 0.5], [1.2, 1.5], [0.1, 0.5], [1.5, 1.5], [1.51, 2], [39.6, 40], [40, 40], [0.30000000000000004 * 5, 1.5], [2.0000000000001, 2]];
  for (const [entrada, esperado] of casos) {
    const r = validarPlan(conTarea({ horas: entrada }));
    assert.equal(r.ok, true, String(entrada));
    assert.equal(r.plan.tareas[0].horas, esperado, String(entrada));
    const cambiada = Math.abs(esperado - entrada) > 1e-9;
    assert.equal(r.avisos.length, cambiada ? 1 : 0, String(entrada));
    if (cambiada) assert.match(r.avisos[0], /tareas\[0\], id «t1»\): el campo "horas" era .* redondeado hacia arriba/);
  }
});

test('horas no válidas: error que nombra la tarea y el campo', () => {
  for (const horas of [0, -1, 40.01, 41, 1000, NaN, Infinity, -Infinity, 'muchas', '', '-2', true, {}, [], [2]]) {
    const r = validarPlan(conTarea({ horas }));
    assert.equal(r.ok, false, String(horas));
    assert.equal(r.errores.length, 1);
    assert.match(r.errores[0], /^Tarea 1 \(tareas\[0\], id «t1»\): .*"horas"/);
  }
  const falta = validarPlan(planBase({ tareas: [{ id: 't1', titulo: 'x' }] }));
  assert.match(falta.errores[0], /falta el campo "horas"/);
  const nulo = validarPlan(conTarea({ horas: null }));
  assert.match(nulo.errores[0], /falta el campo "horas"/);
  assert.match(validarPlan(conTarea({ horas: 41 })).errores[0], /Divide la tarea/);
});

test('horas escritas como texto numérico se toleran con aviso', () => {
  const casos = [['2', 2], ['2,5', 2.5], ['2.5', 2.5], [' 3 h ', 3], ['1,5 horas', 1.5], ['1 hora', 1]];
  for (const [texto, esperado] of casos) {
    const r = validarPlan(conTarea({ horas: texto }));
    assert.equal(r.ok, true, texto);
    assert.equal(r.plan.tareas[0].horas, esperado);
    assert.ok(r.avisos.some((a) => /como texto/.test(a)));
  }
});

// ---------- resto de campos de tarea ----------

test('titulo: obligatorio, recortado, alias con tilde', () => {
  assert.match(validarPlan(planBase({ tareas: [{ id: 't1', horas: 1 }] })).errores[0], /tareas\[0\], id «t1»\): falta el campo "titulo"/);
  assert.match(validarPlan(conTarea({ titulo: '   ' })).errores[0], /"titulo" está vacío/);
  assert.match(validarPlan(conTarea({ titulo: ['a'] })).errores[0], /"titulo" debe ser un texto/);

  const largo = validarPlan(conTarea({ titulo: `  ${'x'.repeat(300)}  ` }));
  assert.equal(largo.ok, true);
  assert.equal(largo.plan.tareas[0].titulo.length, 200);
  assert.match(largo.avisos[0], /"titulo" tiene 300 caracteres y el máximo es 200/);

  const alias = validarPlan(planBase({ tareas: [{ id: 't1', 'título': 'Con tilde', horas: 1 }] }));
  assert.equal(alias.ok, true);
  assert.equal(alias.plan.tareas[0].titulo, 'Con tilde');
  assert.equal(alias.avisos.length, 1);

  const numero = validarPlan(conTarea({ titulo: 2026 }));
  assert.equal(numero.plan.tareas[0].titulo, '2026');
});

test('recortar no parte un emoji por la mitad', () => {
  const r = validarPlan(conTarea({ titulo: `${'x'.repeat(199)}😀😀` }));
  const titulo = r.plan.tareas[0].titulo;
  assert.equal(titulo, 'x'.repeat(199));
  assert.equal(titulo.isWellFormed(), true);
});

test('tema y notas: opcionales, recortados, tipos raros se ignoran con aviso', () => {
  const r = validarPlan(conTarea({ tema: 't'.repeat(150), notas: 'n'.repeat(2500) }));
  assert.equal(r.plan.tareas[0].tema.length, 100);
  assert.equal(r.plan.tareas[0].notas.length, 2000);
  assert.equal(r.avisos.length, 2);
  const raro = validarPlan(conTarea({ tema: null, notas: ['a', 'b'] }));
  assert.equal(raro.ok, true);
  assert.equal(raro.plan.tareas[0].tema, '');
  assert.equal(raro.plan.tareas[0].notas, '');
  assert.equal(raro.avisos.length, 1);
});

test('tipo: tolera mayúsculas y tildes; desconocido pasa a "otro" con aviso', () => {
  assert.equal(validarPlan(conTarea({ tipo: 'Teoría' })).plan.tareas[0].tipo, 'teoria');
  assert.equal(validarPlan(conTarea({ tipo: ' PRÁCTICA ' })).plan.tareas[0].tipo, 'practica');
  assert.deepEqual(validarPlan(conTarea({ tipo: 'Teoría' })).avisos, []);
  for (const tipo of TIPOS) assert.equal(validarPlan(conTarea({ tipo })).plan.tareas[0].tipo, tipo);
  for (const tipo of ['lectura', 7, {}, 'constructor']) {
    const r = validarPlan(conTarea({ tipo }));
    assert.equal(r.ok, true);
    assert.equal(r.plan.tareas[0].tipo, 'otro');
    assert.equal(r.avisos.length, 1);
  }
  assert.equal(validarPlan(conTarea({ tipo: null })).plan.tareas[0].tipo, 'otro');
});

test('estado: sinónimos con aviso; valores desconocidos son error', () => {
  assert.equal(validarPlan(conTarea({ estado: 'hecha' })).plan.tareas[0].estado, 'hecha');
  assert.deepEqual(validarPlan(conTarea({ estado: 'hecha' })).avisos, []);
  assert.deepEqual(validarPlan(conTarea({ estado: ' Hecha ' })).avisos, []);
  for (const estado of ['Hecho', 'completada', 'TERMINADA', 'done']) {
    const r = validarPlan(conTarea({ estado }));
    assert.equal(r.plan.tareas[0].estado, 'hecha', estado);
    assert.equal(r.avisos.length, 1);
  }
  assert.equal(validarPlan(conTarea({ estado: null })).plan.tareas[0].estado, 'pendiente');
  // E2E-5: el «en-curso» de progreso.json no bloquea el plan
  for (const estado of ['en-curso', 'En curso', 'en progreso', 'a medias', 'in progress']) {
    const r = validarPlan(conTarea({ estado }));
    assert.equal(r.ok, true, estado);
    assert.equal(r.plan.tareas[0].estado, 'pendiente', estado);
    assert.equal(r.avisos.length, 1, estado);
  }
  for (const estado of ['cancelada', 'empezada?', true, 1, {}, 'constructor']) {
    const r = validarPlan(conTarea({ estado }));
    assert.equal(r.ok, false, String(estado));
    assert.match(r.errores[0], /tareas\[0\], id «t1»\): el campo "estado" debe ser "pendiente" o "hecha"/);
  }
});

test('ventana_final_dias: entero ≥ 1, null o ausente', () => {
  const lee = (v) => validarPlan(conTarea({ ventana_final_dias: v }));
  assert.equal(lee(3).plan.tareas[0].ventanaFinalDias, 3);
  assert.equal(lee(1).plan.tareas[0].ventanaFinalDias, 1);
  assert.equal(lee(null).plan.tareas[0].ventanaFinalDias, null);
  assert.equal(validarPlan(conTarea({})).plan.tareas[0].ventanaFinalDias, null);

  const decimal = lee(2.5);
  assert.equal(decimal.plan.tareas[0].ventanaFinalDias, 3);
  assert.equal(decimal.avisos.length, 1);
  const texto = lee('4');
  assert.equal(texto.plan.tareas[0].ventanaFinalDias, 4);
  assert.equal(texto.avisos.length, 1);
  const enorme = lee(5000);
  assert.equal(enorme.plan.tareas[0].ventanaFinalDias, LIMITES.ventana);
  assert.equal(enorme.avisos.length, 1);

  for (const malo of [0, -2, 0.5, 'tres', true, NaN, Infinity, {}, []]) {
    const r = lee(malo);
    assert.equal(r.ok, false, String(malo));
    assert.match(r.errores[0], /tareas\[0\], id «t1»\): el campo "ventana_final_dias"/);
  }
});

test('se acepta ventanaFinalDias en camelCase sin aviso; si difieren gana el oficial', () => {
  const camel = validarPlan(conTarea({ ventanaFinalDias: 2 }));
  assert.equal(camel.plan.tareas[0].ventanaFinalDias, 2);
  assert.deepEqual(camel.avisos, []);
  const ambos = validarPlan(conTarea({ ventana_final_dias: 5, ventanaFinalDias: 2 }));
  assert.equal(ambos.plan.tareas[0].ventanaFinalDias, 5);
  assert.equal(ambos.avisos.length, 1);
});

test('una tarea que no es un objeto es error con su índice', () => {
  const r = validarPlan(planBase({ tareas: [{ id: 'a', titulo: 'A', horas: 1 }, 'Tema 2', null, [1]] }));
  assert.equal(r.ok, false);
  assert.equal(r.errores.length, 3);
  assert.match(r.errores[0], /^Tarea 2 \(tareas\[1\]\): debe ser un objeto/);
  assert.match(r.errores[1], /^Tarea 3 \(tareas\[2\]\)/);
  assert.match(r.errores[2], /^Tarea 4 \(tareas\[3\]\)/);
});

test('se informan todos los errores de una vez, cada uno con su tarea', () => {
  const tareas = [
    { id: 'a', titulo: 'A', horas: 0 },
    { id: 'B', titulo: 'B', horas: 1 },
    { id: 'c', horas: 50, estado: 'quizá' },
  ];
  const r = validarPlan(planBase({ tareas, asignatura: 'ZZZ' }), { idEsperado: 'AAA' });
  assert.equal(r.ok, false);
  assert.equal(r.plan, null);
  assert.equal(r.errores.length, 6);
  assert.ok(r.errores.some((e) => /tareas\[0\], id «a»\).*"horas"/.test(e)));
  assert.ok(r.errores.some((e) => /tareas\[1\], id «B»\).*"id"/.test(e)));
  assert.ok(r.errores.some((e) => /tareas\[2\], id «c»\).*"titulo"/.test(e)));
  assert.ok(r.errores.some((e) => /tareas\[2\], id «c»\).*"horas"/.test(e)));
  assert.ok(r.errores.some((e) => /tareas\[2\], id «c»\).*"estado"/.test(e)));
});

test('con muchísimos errores la lista se acota y lo dice', () => {
  const tareas = Array.from({ length: 300 }, (_, i) => ({ id: `t${i}`, titulo: 'x', horas: -1 }));
  const r = validarPlan(planBase({ tareas }));
  assert.equal(r.ok, false);
  assert.equal(r.errores.length, LIMITES.mensajes + 1);
  assert.match(r.errores.at(-1), /240 errores más/);
});

// ---------- claves peligrosas ----------

test('un JSON con __proto__ no contamina nada', () => {
  const texto = '{"version":1,"asignatura":"AAA","__proto__":{"contaminado":true},"tareas":[{"id":"t1","titulo":"x","horas":1,"__proto__":{"horas":99,"contaminado":true},"constructor":{"prototype":{"contaminado":true}}}]}';
  for (const r of [validarPlan(JSON.parse(texto)), validarTextoPlan(texto)]) {
    assert.equal(r.ok, true);
    assert.equal(r.plan.tareas[0].horas, 1);
    assert.equal(Object.getPrototypeOf(r.plan), Object.prototype);
    assert.equal(Object.getPrototypeOf(r.plan.tareas[0]), Object.prototype);
    assert.equal(r.plan.contaminado, undefined);
    assert.equal(r.plan.tareas[0].contaminado, undefined);
    assert.equal({}.contaminado, undefined);
    assert.ok(r.avisos.some((a) => /__proto__/.test(a)));
  }
});

test('los campos heredados del prototipo no cuentan como campos del plan', () => {
  const heredado = Object.create({ version: 1, asignatura: 'AAA', tareas: [] });
  const r = validarPlan(heredado);
  assert.equal(r.ok, false);
  const tarea = Object.create({ id: 't1', titulo: 'x', horas: 1 });
  assert.equal(validarPlan(planBase({ tareas: [tarea] })).ok, false);
});

test('objetos sin prototipo se validan con normalidad', () => {
  const plan = Object.assign(Object.create(null), planBase());
  plan.tareas = plan.tareas.map((t) => Object.assign(Object.create(null), t));
  assert.equal(validarPlan(plan).ok, true);
});

// ---------- nunca lanza ----------

test('nunca lanza con entradas hostiles', () => {
  const ciclico = planBase();
  ciclico.tareas.push(ciclico);
  ciclico.yo = ciclico;
  const conGetter = planBase();
  Object.defineProperty(conGetter, 'tareas', { enumerable: true, get() { throw new Error('trampa'); } });
  const tareaConGetter = planBase();
  tareaConGetter.tareas = [Object.defineProperty({ id: 't1', titulo: 'x' }, 'horas', { enumerable: true, get() { throw new Error('trampa'); } })];
  const proxy = new Proxy({}, {
    get() { throw new Error('trampa'); },
    has() { throw new Error('trampa'); },
    ownKeys() { throw new Error('trampa'); },
    getOwnPropertyDescriptor() { throw new Error('trampa'); },
  });
  const revocado = Proxy.revocable({}, {});
  revocado.revoke();
  const hostiles = [
    ciclico, conGetter, tareaConGetter, proxy, revocado.proxy,
    planBase({ tareas: proxy }), planBase({ tareas: [proxy] }), planBase({ asignatura: proxy }),
    planBase({ tareas: [{ id: { toString() { throw new Error('trampa'); } }, titulo: 'x', horas: 1 }] }),
    planBase({ tareas: [{ id: 't1', titulo: 'x', horas: { valueOf() { throw new Error('trampa'); } } }] }),
    planBase({ tareas: [{ id: 't1', titulo: Symbol('s'), horas: 10n }] }),
    planBase({ tareas: new Array(5) }),
    new Date(), new Map(), /x/, Object.create(null), new (class Rara {})(),
    '', '   ', '{', '[]', '"texto"', 'null', '﻿', '```json\n```', '\ud800',
  ];
  for (const entrada of hostiles) {
    for (const opciones of [undefined, null, { idEsperado: 'AAA' }, { idEsperado: proxy }, 'x', 5]) {
      let r;
      assert.doesNotThrow(() => { r = validarPlan(entrada, opciones); });
      comprobarForma(r);
      assert.doesNotThrow(() => { r = validarTextoPlan(entrada, opciones); });
      comprobarForma(r);
    }
  }
  assert.doesNotThrow(() => validarPlan(planBase(), proxy));
});

test('propiedad (con semilla): planes deformados al azar nunca lanzan y el resultado es coherente', () => {
  const azar = crearAzar(20261201);
  const elegir = (lista) => lista[Math.floor(azar() * lista.length)];
  const basura = [
    undefined, null, true, false, 0, 1, -1, 0.3, 2.75, 41, 1e9, NaN, Infinity, '', ' ', 'x', 'AAA', 'hecha', 'teoria',
    '2', '2,5', 'T1', 't1', 'constructor', '__proto__', 'a'.repeat(250), [], [1], {}, { id: 'x' }, '2026-12-01', '😀',
  ];
  const camposPlan = ['version', 'asignatura', 'nombre', 'actualizado', 'notas', 'tareas', 'extra', '__proto__'];
  const camposTarea = ['id', 'titulo', 'tema', 'tipo', 'horas', 'estado', 'ventana_final_dias', 'ventanaFinalDias', 'notas', 'otra', 'constructor'];
  let validos = 0;
  let invalidos = 0;
  for (let n = 0; n < 1500; n += 1) {
    const plan = planBase();
    plan.tareas = Array.from({ length: Math.floor(azar() * 6) }, (_, i) => ({
      id: azar() < 0.9 ? `t${i}` : 't0',
      titulo: `Tarea ${i}`,
      horas: Math.ceil(azar() * 12) / (azar() < 0.8 ? 2 : 7),
    }));
    const cambios = Math.floor(azar() * 3);
    for (let c = 0; c < cambios; c += 1) {
      if (azar() < 0.4 || !Array.isArray(plan.tareas) || plan.tareas.length === 0) {
        const campo = elegir(camposPlan);
        if (azar() < 0.2) delete plan[campo];
        else Object.defineProperty(plan, campo, { value: elegir(basura), enumerable: true, writable: true, configurable: true });
      } else {
        const tarea = elegir(plan.tareas);
        const campo = elegir(camposTarea);
        if (tarea === null || typeof tarea !== 'object') continue;
        if (azar() < 0.2) delete tarea[campo];
        else Object.defineProperty(tarea, campo, { value: elegir(basura), enumerable: true, writable: true, configurable: true });
      }
    }
    const opciones = azar() < 0.5 ? { idEsperado: elegir(['AAA', 'BBB', 'aaa']) } : undefined;
    let r;
    assert.doesNotThrow(() => { r = validarPlan(plan, opciones); });
    comprobarForma(r);
    if (r.ok) {
      validos += 1;
      // Lo normalizado vuelve a validar igual (idempotencia).
      const otra = validarPlan(JSON.parse(JSON.stringify(r.plan)), opciones);
      assert.equal(otra.ok, true);
      assert.deepEqual(otra.plan, r.plan);
    } else {
      invalidos += 1;
    }
  }
  assert.ok(validos > 100 && invalidos > 100, `el generador cubre ambos casos (${validos}/${invalidos})`);
  assert.equal({}.contaminado, undefined);
});

// ---------- texto JSON ----------

test('validarTextoPlan: texto correcto, con BOM y con valla de código', () => {
  const texto = JSON.stringify(planBase(), null, 2);
  assert.deepEqual(validarTextoPlan(texto).plan, validarPlan(planBase()).plan);
  assert.deepEqual(validarTextoPlan(texto).avisos, []);
  assert.equal(validarTextoPlan(`﻿${texto}\n`).ok, true);
  const vallado = validarTextoPlan(`\`\`\`json\n${texto}\n\`\`\`\n`, { idEsperado: 'AAA' });
  assert.equal(vallado.ok, true);
  assert.ok(vallado.avisos.some((a) => /valla de código/.test(a)));
});

test('validarPlan también acepta el texto del archivo', () => {
  const r = validarPlan(JSON.stringify(planBase()), { idEsperado: 'AAA' });
  assert.equal(r.ok, true);
  assert.equal(r.plan.tareas.length, 2);
});

test('texto JSON con comas finales y comentarios se tolera con aviso', () => {
  const texto = `{
    // plan de prueba
    "version": 1,
    "asignatura": "AAA",
    "actualizado": "2026-12-01T18:30:00",
    "notas": "una coma, } y // dentro de una cadena no se tocan \\"ni esto\\", ]",
    "tareas": [
      { "id": "t1", "titulo": "Uno", "horas": 1, }, /* comentario
      de varias líneas */
      { "id": "t2", "titulo": "Dos", "horas": 2 }, // otro
    ],
  }`;
  const r = validarTextoPlan(texto);
  assert.equal(r.ok, true);
  assert.equal(r.plan.tareas.length, 2);
  assert.equal(r.plan.notas, 'una coma, } y // dentro de una cadena no se tocan "ni esto", ]');
  assert.ok(r.avisos.some((a) => /comas sobrantes/.test(a)));
});

test('texto que no es JSON: un error en español con la línea', () => {
  const texto = '{\n  "version": 1,\n  "asignatura": "AAA"\n  "tareas": []\n}';
  const r = validarTextoPlan(texto);
  assert.equal(r.ok, false);
  assert.equal(r.plan, null);
  assert.equal(r.errores.length, 1);
  assert.match(r.errores[0], /no es un JSON válido/);
  assert.match(r.errores[0], /línea 4/);
  for (const malo of ['', '   ', 'Aquí tienes el plan: {}', "{'version': 1}", '{"version": 1', 'undefined']) {
    const rr = validarTextoPlan(malo);
    assert.equal(rr.ok, false, malo);
    assert.equal(rr.errores.length, 1);
  }
  assert.match(validarTextoPlan('').errores[0], /vacío/);
  assert.equal(validarTextoPlan(42).ok, false);
  assert.equal(validarTextoPlan(null).ok, false);
});

// ---------- utilidades exportadas ----------

test('esClaveSegura, esIdTarea, esIdAsignatura', () => {
  for (const k of ['__proto__', 'constructor', 'prototype', 'toString', 'valueOf', 'hasOwnProperty', '', null, 5]) {
    assert.equal(esClaveSegura(k), false, String(k));
  }
  assert.equal(esClaveSegura('t1'), true);
  assert.equal(esIdTarea('t1-teoria'), true);
  assert.equal(esIdTarea('0'), true);
  for (const k of ['T1', '-a', 'a b', 'constructor', '', 'a'.repeat(101), 1, null]) assert.equal(esIdTarea(k), false, String(k));
  for (const k of ['AAA', 'bbb', 'A1', 'a_b-c']) assert.equal(esIdAsignatura(k), true, k);
  for (const k of ['', 'a/b', 'a b', '_a', 'constructor', 'toString', '__proto__', 'a'.repeat(41), 7]) assert.equal(esIdAsignatura(k), false, String(k));
});

test('esFechaReal', () => {
  for (const f of ['2026-12-01', '2027-01-31', '2028-02-29', '2000-02-29']) assert.equal(esFechaReal(f), true, f);
  for (const f of ['2027-02-29', '1900-02-29', '2026-13-01', '2026-00-10', '2026-04-31', '2026-1-1', '2026-12-01T00:00', '', null, 20261201]) {
    assert.equal(esFechaReal(f), false, String(f));
  }
});

test('sugerirId', () => {
  assert.equal(sugerirId('Tema 1: Teoría'), 'tema-1-teoria');
  assert.equal(sugerirId('  Año nuevo / ÑU  '), 'ano-nuevo-nu');
  assert.equal(sugerirId('constructor'), null);
  assert.equal(sugerirId('¿?'), null);
  assert.equal(sugerirId(null), null);
});

// ---------- hechas.json ----------

test('normalizarHechas, anotarHechas y actualizarHechas', async () => {
  const { normalizarHechas, anotarHechas, actualizarHechas } = await import('../js/validar.js');
  assert.deepEqual(normalizarHechas(null), {});
  assert.deepEqual(normalizarHechas([1]), {});
  const sucio = JSON.parse('{"BBB":{"t2":"2026-03-02","t1":null,"x":"2026-02-30","y":5},"__proto__":{"t":null},"aaa bbb":{},"AAA":[]}');
  assert.deepEqual(normalizarHechas(sucio), { BBB: { t1: null, t2: '2026-03-02' } });
  assert.deepEqual(Object.keys(normalizarHechas({ BBB: {}, AAA: {} })), ['AAA', 'BBB']);

  const plan = { actualizado: '2026-03-02T10:00:00', tareas: [{ id: 'a', estado: 'hecha' }, { id: 'b', estado: 'pendiente' }, { id: 'c', estado: 'hecha' }] };
  assert.deepEqual(actualizarHechas(undefined, plan, '2026-03-02'), { a: null, c: null });
  assert.deepEqual(actualizarHechas({}, plan, '2026-03-02'), { a: '2026-03-02', c: '2026-03-02' });
  assert.deepEqual(actualizarHechas({ a: null, b: '2026-02-01' }, plan, '2026-03-03'), { a: null, c: '2026-03-02' }); // «actualizado» de ayer
  assert.deepEqual(actualizarHechas({ a: null }, { ...plan, actualizado: '2026-02-01' }, '2026-03-03'), { a: null, c: '2026-03-03' }); // viejo: hoy
  assert.deepEqual(actualizarHechas({ a: null }, { ...plan, actualizado: '2026-03-09' }, '2026-03-03'), { a: null, c: '2026-03-03' }); // futuro: hoy
  assert.deepEqual(actualizarHechas({ a: null }, null, '2026-03-03'), {});

  const anotado = anotarHechas(plan, { a: null, b: '2026-03-01', c: '2026-03-02' });
  assert.deepEqual(anotado.tareas, [{ id: 'a', estado: 'hecha' }, { id: 'b', estado: 'pendiente' }, { id: 'c', estado: 'hecha', hechaEl: '2026-03-02' }]);
  assert.equal(plan.tareas[2].hechaEl, undefined); // no toca el original
  assert.equal(anotarHechas(null, {}), null);
  assert.deepEqual(anotarHechas(plan, undefined).tareas, plan.tareas);
});
