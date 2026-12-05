// Tests de la interfaz que no necesitan navegador: logica pura de presentacion (js/vistas/modelo.js),
// acciones sobre el estado (js/vistas/acciones.js), generador de datos de prueba
// (tools/datos-prueba.mjs) y comprobaciones estaticas del armazon (CSP, rutas relativas, sin
// innerHTML). Asignaturas inventadas (AAA, BBB…).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile, mkdir } from 'node:fs/promises';
import { readFileSync, readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

import * as modelo from '../js/vistas/modelo.js';
import { crearAcciones, idDelDia } from '../js/vistas/acciones.js';
import { calcularPlan } from '../js/plan-dia.js';
import { estadoInicial, fusionar, normalizarEstado, registrosVivos, PALETA } from '../js/estado.js';
import { validarPlan, validarTextoPlan } from '../js/validar.js';
import { diasEntre, sumarDias } from '../js/fechas.js';
import { EXAMENES, escribirDatos, generarDatos, leerArgumentos } from '../tools/datos-prueba.mjs';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const enRaiz = (...partes) => path.join(RAIZ, ...partes);
const leer = (...partes) => readFileSync(enRaiz(...partes), 'utf8');

const HOY = '2026-03-04'; // miercoles

// ---------- utilidades ----------

function plan(id, tareas, extra = {}) {
  const r = validarPlan({
    version: 1,
    asignatura: id,
    nombre: `Asignatura ${id}`,
    actualizado: '2026-03-03T10:00:00',
    tareas: tareas.map(([tid, horas, mas]) => ({ id: tid, titulo: `Tarea ${tid}`, horas, ...mas })),
    ...extra,
  }, { idEsperado: id });
  assert.ok(r.ok, r.errores.join('\n'));
  return r.plan;
}

// Almacen en memoria con el mismo contrato minimo que crearAlmacen (estado, actualizar).
function almacenFalso(inicial = null) {
  let estado = inicial;
  return {
    estado: () => estado,
    actualizar(fn) {
      const propuesto = fn(estado);
      if (propuesto === null || propuesto === undefined) return estado;
      estado = estado === null ? normalizarEstado(propuesto) : fusionar(estado, propuesto);
      return estado;
    },
  };
}

function escenario({ planes, asignaturas, hoy = HOY }) {
  let n = 0;
  const base = Date.UTC(2026, 2, 4, 9, 0, 0);
  const ahora = () => new Date(base + (n += 1) * 1000);
  const almacen = almacenFalso(estadoInicial({ asignaturas, horasMin: 5, horasMax: 8, horasDiaExamen: 3, ahora: new Date(base) }));
  const acciones = crearAcciones({ almacen: () => almacen, hoy: () => hoy, ahora });
  const calcular = () => calcularPlan({ planes, estado: almacen.estado(), hoy });
  return { almacen, acciones, calcular };
}

// ---------- horas ----------

test('textoHoras: «2 h», «1,5 h», «30 min» y nada raro con entradas raras', () => {
  assert.equal(modelo.textoHoras(2), '2 h');
  assert.equal(modelo.textoHoras(1.5), '1,5 h');
  assert.equal(modelo.textoHoras(0.5), '30 min');
  assert.equal(modelo.textoHoras(1), '1 h');
  assert.equal(modelo.textoHoras(10.5), '10,5 h');
  assert.equal(modelo.textoHoras(0), '0 h');
  assert.equal(modelo.textoHoras(-3), '0 h');
  assert.equal(modelo.textoHoras(1.26), '1,5 h', 'redondea a medias horas');
  for (const raro of [undefined, null, NaN, Infinity, '2', {}, []]) assert.equal(modelo.textoHoras(raro), '0 h');
});

test('textoHorasDe y ajustarPaso', () => {
  assert.equal(modelo.textoHorasDe(2, 5), '2 h de 5 h');
  assert.equal(modelo.textoHorasDe(0.5, 1.5), '30 min de 1,5 h');
  assert.equal(modelo.ajustarPaso(2, 0.5), 2.5);
  assert.equal(modelo.ajustarPaso(2, -0.5), 1.5);
  assert.equal(modelo.ajustarPaso(0, -0.5), 0, 'no baja del minimo');
  assert.equal(modelo.ajustarPaso(16, 0.5), 16, 'no pasa del maximo');
  assert.equal(modelo.ajustarPaso(7.8, 0, 0.5, 8), 8);
  assert.equal(modelo.ajustarPaso(0.2, 0, 0.5, 8), 0.5);
  assert.equal(modelo.ajustarPaso(undefined, 0.5, 1, 8), 1.5, 'sin valor parte del minimo');
  assert.equal(modelo.ajustarPaso(3, NaN), 3);
});

// ---------- fechas ----------

test('fechaTitulo separa el dia de la semana del resto', () => {
  assert.deepEqual(modelo.fechaTitulo('2026-12-02'), { diaSemana: 'Miércoles', resto: '2 de diciembre' });
  assert.deepEqual(modelo.fechaTitulo('2027-01-23'), { diaSemana: 'Sábado', resto: '23 de enero' });
  assert.deepEqual(modelo.fechaTitulo('no es fecha'), { diaSemana: '', resto: '' });
  assert.equal(modelo.capitalizar('éxito'), 'Éxito');
  assert.equal(modelo.capitalizar(''), '');
  assert.equal(modelo.capitalizar(null), '');
});

test('cuenta atras de examenes y «faltan N dias»', () => {
  assert.equal(modelo.cuentaAtras(0), 'hoy');
  assert.equal(modelo.cuentaAtras(1), 'mañana');
  assert.equal(modelo.cuentaAtras(12), 'en 12 días');
  assert.equal(modelo.cuentaAtras(-1), 'ayer');
  assert.equal(modelo.cuentaAtras(-3), 'hace 3 días');
  assert.equal(modelo.cuentaAtras(null), '');
  assert.equal(modelo.cuentaAtras(1.5), '');
  assert.equal(modelo.textoFaltan(0), 'Es hoy');
  assert.equal(modelo.textoFaltan(1), 'Es mañana');
  assert.equal(modelo.textoFaltan(40), 'Faltan 40 días');
  assert.equal(modelo.textoFaltan(-1), 'Fue ayer');
  assert.equal(modelo.textoFaltan(-9), 'Fue hace 9 días');
  assert.equal(modelo.textoFaltan(undefined), '');
});

test('fechaCercana: hoy, mañana, ayer o la fecha corta', () => {
  assert.equal(modelo.fechaCercana(HOY, HOY), 'hoy');
  assert.equal(modelo.fechaCercana('2026-03-05', HOY), 'mañana');
  assert.equal(modelo.fechaCercana('2026-03-03', HOY), 'ayer');
  assert.equal(modelo.fechaCercana('2026-03-09', HOY), 'lun 9 mar');
  assert.equal(modelo.fechaCercana('2026-03-09', null), 'lun 9 mar');
  assert.equal(modelo.fechaCercana('basura', HOY), '');
});

test('proximosExamenes: del mas cercano al mas lejano, sin los pasados', () => {
  const calculo = {
    orden: ['AAA', 'BBB', 'CCC', 'DDD'],
    asignaturas: {
      AAA: { nombre: 'Asignatura AAA', color: '#111111', examen: '2026-04-01', diasHastaExamen: 28 },
      BBB: { nombre: '', color: '#222222', examen: '2026-03-04', diasHastaExamen: 0 },
      CCC: { nombre: 'Asignatura CCC', color: '#333333', examen: '2026-03-01', diasHastaExamen: -3 },
      DDD: { nombre: 'Asignatura DDD', color: '#444444', examen: '2026-04-01', diasHastaExamen: 28 },
    },
  };
  const lista = modelo.proximosExamenes(calculo);
  assert.deepEqual(lista.map((e) => e.id), ['BBB', 'AAA', 'DDD'], 'empate: orden de la config');
  assert.deepEqual(lista[0], { id: 'BBB', nombre: 'BBB', color: '#222222', examen: '2026-03-04', dias: 0, texto: 'hoy' });
  assert.equal(lista[1].texto, 'en 28 días');
  assert.equal(modelo.proximosExamenes(calculo, 1).length, 1);
  assert.deepEqual(modelo.proximosExamenes(null), []);
  assert.deepEqual(modelo.proximosExamenes({ orden: ['XXX'], asignaturas: {} }), []);
});

// ---------- semanas ----------

test('tituloSemana: esta semana, la que viene y rangos de fechas', () => {
  assert.equal(modelo.tituloSemana('2026-03-02', HOY), 'Esta semana');
  assert.equal(modelo.tituloSemana('2026-03-09', HOY), 'La semana que viene');
  assert.equal(modelo.tituloSemana('2026-03-16', HOY), 'Del 16 al 22 de mar');
  assert.equal(modelo.tituloSemana('2026-03-30', HOY), 'Del 30 de mar al 5 de abr');
  assert.equal(modelo.tituloSemana('2026-12-28', '2026-12-02'), 'Del 28 de dic al 3 de ene');
  assert.equal(modelo.tituloSemana('2026-03-02', null), 'Del 2 al 8 de mar');
  assert.equal(modelo.tituloSemana('basura', HOY), '');
});

test('agruparPorSemanas: de lunes a domingo, con las horas de cada semana', () => {
  const dias = [];
  for (let i = 0; i < 12; i += 1) dias.push({ fecha: sumarDias(HOY, i), horas: i === 0 ? undefined : 2, horasPlanificadas: i === 0 ? 5 : undefined });
  const semanas = modelo.agruparPorSemanas(dias, HOY);
  assert.deepEqual(semanas.map((s) => s.lunes), ['2026-03-02', '2026-03-09']);
  assert.deepEqual(semanas.map((s) => s.titulo), ['Esta semana', 'La semana que viene']);
  assert.deepEqual(semanas.map((s) => s.dias.length), [5, 7], 'miercoles a domingo y semana entera');
  assert.equal(semanas[0].horas, 5 + 4 * 2, 'hoy cuenta con horasPlanificadas');
  assert.equal(semanas[1].horas, 14);
  assert.equal(semanas[0].dias[0], dias[0], 'conserva los objetos de entrada');
  // un domingo es el ultimo dia de su semana y el lunes abre la siguiente
  const finde = modelo.agruparPorSemanas([{ fecha: '2026-03-08', horas: 1 }, { fecha: '2026-03-09', horas: 1 }], HOY);
  assert.deepEqual(finde.map((s) => s.lunes), ['2026-03-02', '2026-03-09']);
  assert.deepEqual(modelo.agruparPorSemanas(null, HOY), []);
  assert.deepEqual(modelo.agruparPorSemanas([null, { fecha: 'x' }, {}], HOY), []);
});

// ---------- bloques ----------

test('agotaTarea: el bloque es la ultima parte de lo que queda de su tarea', () => {
  assert.equal(modelo.agotaTarea({ antes: 0, horas: 2, total: 2 }), true);
  assert.equal(modelo.agotaTarea({ antes: 3, horas: 2, total: 5 }), true);
  assert.equal(modelo.agotaTarea({ antes: 0, horas: 2, total: 5 }), false);
  assert.equal(modelo.agotaTarea({ antes: 1, horas: 1.5, total: 3 }), false);
  assert.equal(modelo.agotaTarea({ horas: 2 }), false, 'sin total no se pregunta');
  assert.equal(modelo.agotaTarea(null), false);
});

test('textoParte: solo si la tarea esta partida', () => {
  assert.equal(modelo.textoParte({ horas: 2, horasTarea: 5 }), 'Parte: 2 h de 5 h');
  assert.equal(modelo.textoParte({ horas: 0.5, horasTarea: 1.5 }), 'Parte: 30 min de 1,5 h');
  assert.equal(modelo.textoParte({ horas: 2, horasTarea: 2 }), null);
  assert.equal(modelo.textoParte({ horas: 3, horasTarea: 2 }), null);
  assert.equal(modelo.textoParte({ horas: 2 }), null);
  assert.equal(modelo.textoParte(null), null);
});

test('detalleBloque: tema, tipo y recta final sin repetirse', () => {
  assert.equal(modelo.detalleBloque({ tema: 'Tema 1', tipo: 'teoria' }), 'Tema 1 · Teoría');
  assert.equal(modelo.detalleBloque({ tema: 'Repaso', tipo: 'repaso' }), 'Repaso', 'no repite el tipo si ya esta en el tema');
  assert.equal(modelo.detalleBloque({ tema: '', tipo: 'otro' }), '');
  assert.equal(modelo.detalleBloque({ tema: 'Tema 9', tipo: 'simulacro', final: true }), 'Tema 9 · Simulacro · Recta final');
  assert.equal(modelo.detalleBloque({ tipo: 'entrega' }), 'Entrega');
  assert.equal(modelo.detalleBloque(undefined), '');
  assert.equal(modelo.textoTipo('practica'), 'Práctica');
  assert.equal(modelo.textoTipo('constructor'), '');
});

test('agruparBloques: por asignatura y en el orden de la config', () => {
  const bloques = [
    { asignatura: 'BBB', tarea: 't1', horas: 1, hecho: false },
    { asignatura: 'AAA', tarea: 't1', horas: 2, hecho: true },
    { asignatura: 'BBB', tarea: 't2', horas: 0.5, hecho: true },
    { asignatura: 'ZZZ', tarea: 't1', horas: 1, hecho: false },
    null,
  ];
  const grupos = modelo.agruparBloques(bloques, ['AAA', 'BBB']);
  assert.deepEqual(grupos.map((g) => g.asignatura), ['AAA', 'BBB', 'ZZZ'], 'las que no estan en la config, al final');
  assert.deepEqual(grupos.map((g) => g.horas), [2, 1.5, 1]);
  assert.deepEqual(grupos.map((g) => g.pendientes), [0, 1, 1]);
  assert.deepEqual(grupos[1].bloques.map((b) => b.tarea), ['t1', 't2'], 'conserva el orden de los bloques');
  assert.deepEqual(modelo.agruparBloques(undefined), []);
});

test('progresoDia y textoProgreso', () => {
  const dia = {
    bloques: [
      { horas: 2, hecho: true, horasHoy: 2 },
      { horas: 2, hecho: false, horasHoy: 0.5 },
      { horas: 1, hecho: false, horasHoy: 0 },
    ],
    extras: [{ horas: 1.5 }],
  };
  const p = modelo.progresoDia(dia);
  assert.deepEqual(p, { hechas: 2.5, planificadas: 5, fraccion: 0.5, completo: false, pendientes: 2, extra: 1.5 });
  // lo adelantado de la continuacion de un bloque de hoy (su `exceso`) tambien es extra
  const conExceso = { bloques: [{ asignatura: 'AAA', tarea: 't1', titulo: 'Tarea t1', horas: 1.5, hecho: true, horasHoy: 2, exceso: 0.5 }], extras: [{ asignatura: 'BBB', tarea: 't9', titulo: 'Tarea t9', horas: 1, completa: true }] };
  assert.equal(modelo.progresoDia(conExceso).extra, 1.5);
  assert.deepEqual(modelo.extrasDelDia(conExceso), [
    { asignatura: 'AAA', tarea: 't1', titulo: 'Tarea t1', horas: 0.5, completa: false, continuacion: true },
    { asignatura: 'BBB', tarea: 't9', titulo: 'Tarea t9', horas: 1, completa: true, continuacion: false, fueraDelPlan: false },
  ]);
  // E2E-7: una tarea que el profesor ha quitado del plan se marca como tal
  assert.equal(modelo.extrasDelDia({ extras: [{ asignatura: 'BBB', tarea: 'vieja', titulo: 'vieja', horas: 1, enPlan: false }] })[0].fueraDelPlan, true);
  assert.deepEqual(modelo.extrasDelDia(null), []);
  assert.equal(modelo.textoProgreso(p), 'Te quedan 2,5 h en 2 bloques');
  const casi = modelo.progresoDia({ bloques: [{ horas: 2, hecho: true }, { horas: 0.5, hecho: false, horasHoy: 0 }] });
  assert.equal(modelo.textoProgreso(casi), 'Te quedan 30 min en 1 bloque');
  // un bloque dado por terminado antes de gastar sus horas cuenta entero; pasarse no pasa del 100 %
  const hecho = modelo.progresoDia({ bloques: [{ horas: 3, hecho: true, horasHoy: 1 }, { horas: 1, hecho: true, horasHoy: 4 }], extras: [] });
  assert.equal(hecho.fraccion, 1);
  assert.equal(hecho.completo, true);
  assert.equal(modelo.textoProgreso(hecho), '¡Todo lo de hoy está hecho!');
  const vacio = modelo.progresoDia({ bloques: [], extras: [] });
  assert.deepEqual(vacio, { hechas: 0, planificadas: 0, fraccion: 0, completo: false, pendientes: 0, extra: 0 });
  assert.equal(modelo.textoProgreso(vacio), 'Hoy no hay nada planificado');
  assert.equal(modelo.progresoDia(null).planificadas, 0);
});

test('siguienteDiaConTrabajo y hayAlgunPlan', () => {
  const proximos = [{ fecha: '2026-03-05', bloques: [] }, { fecha: '2026-03-06', bloques: [{}] }, { fecha: '2026-03-07', bloques: [{}] }];
  assert.equal(modelo.siguienteDiaConTrabajo(proximos).fecha, '2026-03-06');
  assert.equal(modelo.siguienteDiaConTrabajo([{ bloques: [] }]), null);
  assert.equal(modelo.siguienteDiaConTrabajo(undefined), null);
  assert.equal(modelo.hayAlgunPlan({ asignaturas: { AAA: { tienePlan: false, horasTotales: 0 }, BBB: { tienePlan: true, horasTotales: 3 } } }), true);
  assert.equal(modelo.hayAlgunPlan({ asignaturas: { AAA: { tienePlan: true, horasTotales: 0 } } }), false, 'un plan vacio no cuenta');
  assert.equal(modelo.hayAlgunPlan(null), false);
});

// ---------- estados y avisos ----------

test('textoEstado: una etiqueta y un tono por cada estado de asignatura', () => {
  const tonos = { bien: 'bien', justa: 'aviso', 'no-cabe': 'mal', completada: 'bien', examinada: 'neutro', 'sin-plan': 'neutro' };
  for (const [estado, tono] of Object.entries(tonos)) {
    const t = modelo.textoEstado(estado);
    assert.equal(t.tono, tono, estado);
    assert.ok(t.etiqueta.length > 0 && t.explicacion.length > 0, estado);
  }
  assert.equal(modelo.textoEstado('no-cabe').etiqueta, 'No cabe');
  assert.equal(modelo.textoEstado('sin-plan').etiqueta, 'Sin plan');
  assert.deepEqual(modelo.textoEstado('toString'), { etiqueta: 'Sin datos', tono: 'neutro', explicacion: '' });
  assert.deepEqual(modelo.textoEstado(undefined), { etiqueta: 'Sin datos', tono: 'neutro', explicacion: '' });
});

test('estadoAsignatura: distingue «sin plan» de «plan con errores» y de «plan vacio»', () => {
  assert.equal(modelo.estadoAsignatura({ estado: 'sin-plan', tienePlan: false, erroresPlan: [] }).etiqueta, 'Sin plan');
  const errores = modelo.estadoAsignatura({ estado: 'sin-plan', tienePlan: false, erroresPlan: ['falta el titulo'] });
  assert.equal(errores.etiqueta, 'Plan con errores');
  assert.equal(errores.tono, 'aviso');
  const vacio = modelo.estadoAsignatura({ estado: 'sin-plan', tienePlan: true, erroresPlan: [] });
  assert.equal(vacio.etiqueta, 'Sin plan');
  assert.match(vacio.explicacion, /no tiene tareas/);
  // con plan anterior valido, los errores del nuevo no cambian el estado
  assert.equal(modelo.estadoAsignatura({ estado: 'bien', tienePlan: true, erroresPlan: ['x'] }).etiqueta, 'Vas bien');
  assert.equal(modelo.estadoAsignatura(null).etiqueta, 'Sin datos');
  // el dia del examen todavia no esta «examinada»
  const hoyExamen = modelo.estadoAsignatura({ estado: 'examinada', diasHastaExamen: 0, tienePlan: true, erroresPlan: [] });
  assert.equal(hoyExamen.etiqueta, 'Examen hoy');
  assert.doesNotMatch(hoyExamen.explicacion, /ha pasado/);
  assert.equal(modelo.estadoAsignatura({ estado: 'examinada', diasHastaExamen: -1, tienePlan: true, erroresPlan: [] }).etiqueta, 'Examinada');
});

test('textoAviso: un texto claro por cada tipo de aviso', () => {
  const calculo = { asignaturas: { AAA: { tienePlan: true, horasSinPlanificar: 4, diasSinActualizar: 9 }, BBB: { tienePlan: false } } };
  const noCabe = modelo.textoAviso({ tipo: 'no-cabe', asignatura: 'AAA', horas: 3.5, texto: 'x' }, calculo);
  assert.equal(noCabe.titulo, 'No caben 3,5 h de AAA antes del examen');
  assert.match(noCabe.texto, /profesor de AAA/);
  assert.match(noCabe.texto, /Ajustes/);
  assert.equal(noCabe.tono, 'mal');
  assert.equal(modelo.textoAviso({ tipo: 'no-cabe', asignatura: 'AAA', horas: 1 }, calculo).titulo, 'No cabe 1 h de AAA antes del examen');
  assert.equal(modelo.textoAviso({ tipo: 'no-cabe', asignatura: 'AAA', horas: 0.5 }, calculo).titulo, 'No caben 30 min de AAA antes del examen', '«30 min» es plural');
  assert.equal(modelo.textoAviso({ tipo: 'no-cabe', asignatura: 'AAA' }, calculo).titulo, 'No caben 4 h de AAA antes del examen', 'sin horas usa las de la asignatura');
  assert.equal(modelo.textoAviso({ tipo: 'no-cabe', asignatura: 'CCC' }, calculo).titulo, 'No cabe todo de CCC antes del examen');

  const sinPlan = modelo.textoAviso({ tipo: 'sin-plan', asignatura: 'BBB' }, calculo);
  assert.deepEqual(sinPlan, { titulo: 'Aún no hay plan de BBB', texto: 'Pídeselo a tu profesor.', tono: 'neutro' });
  assert.equal(modelo.textoAviso({ tipo: 'sin-plan', asignatura: 'AAA' }, calculo).titulo, 'El plan de AAA está vacío');

  assert.match(modelo.textoAviso({ tipo: 'plan-con-errores', asignatura: 'AAA' }, calculo).texto, /anterior/);
  assert.match(modelo.textoAviso({ tipo: 'plan-con-errores', asignatura: 'BBB' }, calculo).texto, /No se puede usar/);
  assert.equal(modelo.textoAviso({ tipo: 'plan-con-errores', asignatura: 'BBB' }, calculo).tono, 'aviso');

  assert.equal(modelo.textoAviso({ tipo: 'plan-antiguo', asignatura: 'AAA', dias: 12 }, calculo).titulo, 'El plan de AAA lleva 12 días sin actualizarse');
  assert.equal(modelo.textoAviso({ tipo: 'plan-antiguo', asignatura: 'AAA' }, calculo).titulo, 'El plan de AAA lleva 9 días sin actualizarse');
  assert.equal(modelo.textoAviso({ tipo: 'plan-antiguo', asignatura: 'BBB' }, calculo).titulo, 'El plan de BBB lleva varios días sin actualizarse');

  const ventana = modelo.textoAviso({ tipo: 'ventana', asignatura: 'AAA', texto: 'Texto del planificador.' }, calculo);
  assert.equal(ventana.texto, 'Texto del planificador.');
  assert.equal(ventana.tono, 'aviso');

  assert.deepEqual(modelo.textoAviso({ tipo: 'otro-tipo', asignatura: 'AAA', texto: 'Algo.' }, calculo), { titulo: 'Aviso de AAA', texto: 'Algo.', tono: 'neutro' });
  assert.deepEqual(modelo.textoAviso(null, null), { titulo: 'Aviso', texto: '', tono: 'neutro' });
});

test('avisosOrdenados: los graves primero, aunque lleguen los ultimos', () => {
  const calculo = { asignaturas: { AAA: { tienePlan: true }, BBB: { tienePlan: true }, CCC: { tienePlan: false }, DDD: { tienePlan: false } } };
  const avisos = [
    { tipo: 'plan-antiguo', asignatura: 'BBB', dias: 9 },
    { tipo: 'sin-plan', asignatura: 'CCC' },
    { tipo: 'plan-con-errores', asignatura: 'DDD' },
    { tipo: 'no-cabe', asignatura: 'AAA', horas: 4 },
  ];
  const orden = modelo.avisosOrdenados(avisos, calculo);
  assert.deepEqual(orden.map((a) => a.tono), ['mal', 'aviso', 'neutro', 'neutro']);
  assert.deepEqual(orden.map((a) => `${a.tipo}:${a.asignatura}`), ['no-cabe:AAA', 'plan-con-errores:DDD', 'plan-antiguo:BBB', 'sin-plan:CCC'], 'a igual gravedad, el orden de llegada');
  assert.equal(orden[0].titulo, 'No caben 4 h de AAA antes del examen');
  assert.deepEqual(modelo.avisosOrdenados(null, calculo), []);
});

test('textoSync: los cinco estados de sincronizacion', () => {
  for (const estado of ['ok', 'pendiente', 'sincronizando', 'sin-conexion', 'error']) {
    const t = modelo.textoSync(estado);
    assert.equal(t.tono, estado);
    assert.ok(t.etiqueta.length > 0 && t.descripcion.length > 0);
  }
  assert.equal(modelo.textoSync('ok').etiqueta, 'Sincronizado');
  assert.equal(modelo.textoSync('sin-conexion').etiqueta, 'Sin conexión');
  assert.equal(modelo.textoSync('desconocido').tono, 'ok');
});

test('resumenPlan: carga diaria y si todo cabe', () => {
  const base = { asignaturas: { AAA: { tienePlan: true, horasTotales: 10 } } };
  assert.deepEqual(modelo.resumenPlan({ ...base, cargaDiaria: 5.5, factible: true, horasSinPlanificar: 0 }),
    { carga: '5,5 h', cabe: true, titulo: 'Todo cabe', texto: 'Con este ritmo llegas a todos los exámenes.' });
  const mal = modelo.resumenPlan({ ...base, cargaDiaria: 8, factible: false, horasSinPlanificar: 6 });
  assert.equal(mal.cabe, false);
  assert.equal(mal.titulo, 'No caben 6 h');
  assert.equal(modelo.resumenPlan({ ...base, cargaDiaria: 8, factible: false, horasSinPlanificar: 1 }).titulo, 'No cabe 1 h');
  assert.equal(modelo.resumenPlan({ ...base, cargaDiaria: 8, factible: false, horasSinPlanificar: 0.5 }).titulo, 'No caben 30 min');
  assert.equal(modelo.resumenPlan({ asignaturas: {}, cargaDiaria: 5, factible: true }), null);
  assert.equal(modelo.resumenPlan(null), null);
});

test('situacionDia y horasPropuestas: el dialogo de fijar un dia', () => {
  assert.equal(modelo.situacionDia({ libre: true, fijado: true, capacidad: 0 }), 'Ahora mismo: día libre.');
  // lo fijado es un tope, no las horas que se van a estudiar
  assert.equal(modelo.situacionDia({ libre: false, fijado: true, capacidad: 3 }), 'Ahora mismo: tope fijado en 3 h, sin nada planificado.');
  assert.equal(modelo.situacionDia({ libre: false, fijado: true, capacidad: 10, horas: 5 }), 'Ahora mismo: tope fijado en 10 h, con 5 h de estudio.');
  assert.equal(modelo.situacionDia({ libre: false, fijado: false, capacidad: 3, horas: 0, examenes: ['AAA'] }), 'Ahora mismo: día de examen (como mucho 3 h de estudio), sin nada planificado.');
  assert.equal(modelo.situacionDia({ libre: false, fijado: false, capacidad: 8, horas: 5 }), 'Ahora mismo: día normal, con 5 h de estudio.');
  assert.equal(modelo.situacionDia({ libre: false, fijado: false, capacidad: 8, horasPlanificadas: 4.5 }), 'Ahora mismo: día normal, con 4,5 h de estudio.');
  assert.equal(modelo.situacionDia({ libre: false, fijado: false, capacidad: 8, horas: 0 }), 'Ahora mismo: día normal, sin nada planificado.');

  assert.equal(modelo.horasPropuestas({ fijado: true, capacidad: 3, horas: 3 }, { propuesta: 6 }), 3, 'lo ya fijado manda');
  assert.equal(modelo.horasPropuestas({ fijado: false, capacidad: 8, horasPlanificadas: 5 }, { propuesta: 4 }), 4);
  assert.equal(modelo.horasPropuestas({ fijado: false, capacidad: 8, horas: 4.5 }), 4.5, 'sin propuesta, lo planificado');
  assert.equal(modelo.horasPropuestas({ fijado: false, capacidad: 8, horas: 0 }, { horasMin: 6 }), 6, 'sin nada planificado, el minimo diario');
  assert.equal(modelo.horasPropuestas({ fijado: true, capacidad: 0, libre: true, horas: 0 }), 5, 'dia libre: minimo por defecto');
  assert.equal(modelo.horasPropuestas({ fijado: false, horas: 0 }, { propuesta: 0 }), 0.5, 'nunca menos de media hora');
  assert.equal(modelo.horasPropuestas({ fijado: false, horas: 40 }), modelo.TOPE_HORAS_DIA);
  assert.equal(modelo.horasPropuestas({ fijado: false, capacidad: 3, horas: 0, examenes: ['AAA'] }, { horasMin: 5 }), 3, 'en dia de examen no se propone mas que su tope');
});

// ---------- tareas de una asignatura ----------

test('textoPlanificada: para que dias esta planificada una tarea', () => {
  assert.equal(modelo.textoPlanificada([HOY], HOY), 'hoy');
  assert.equal(modelo.textoPlanificada([HOY, '2026-03-05'], HOY), 'hoy y mañana');
  assert.equal(modelo.textoPlanificada(['2026-03-09', '2026-03-10', '2026-03-11'], HOY), 'lun 9 mar, mar 10 mar y 1 día más');
  assert.equal(modelo.textoPlanificada(['2026-03-09', '2026-03-10', '2026-03-11', '2026-03-12'], HOY), 'lun 9 mar, mar 10 mar y 2 días más');
  assert.equal(modelo.textoPlanificada(['2026-03-09', '2026-03-10', '2026-03-11'], HOY, 3), 'lun 9 mar, mar 10 mar y mié 11 mar');
  assert.equal(modelo.textoPlanificada([], HOY), '');
  assert.equal(modelo.textoPlanificada(['basura'], HOY), '');
  assert.equal(modelo.textoPlanificada(null, HOY), '');
});

test('textoHorasTarea y textoActualizado', () => {
  assert.equal(modelo.textoHorasTarea({ estado: 'pendiente', horasEstimadas: 2, horasExtraPedidas: 0, horasDedicadas: 0 }), '2 h');
  assert.equal(modelo.textoHorasTarea({ estado: 'en-curso', horasEstimadas: 3, horasExtraPedidas: 1, horasDedicadas: 1.5 }), '1,5 h de 4 h');
  assert.equal(modelo.textoHorasTarea({ estado: 'hecha', horasEstimadas: 0.5, horasExtraPedidas: 0, horasDedicadas: 2 }), '30 min');
  assert.equal(modelo.textoHorasTarea(null), '0 h');
  assert.equal(modelo.textoActualizado(0), 'hoy');
  assert.equal(modelo.textoActualizado(1), 'ayer');
  assert.equal(modelo.textoActualizado(5), 'hace 5 días');
  assert.equal(modelo.textoActualizado(null), '');
  assert.equal(modelo.textoActualizado(-2), '');
});

test('textoMomento: cuando fue la ultima sincronizacion', () => {
  const ahora = new Date(2026, 2, 4, 18, 0, 0);
  assert.equal(modelo.textoMomento(new Date(2026, 2, 4, 17, 59, 30), ahora), 'hace un momento');
  assert.equal(modelo.textoMomento(new Date(2026, 2, 4, 17, 55, 0), ahora), 'hace 5 min');
  assert.equal(modelo.textoMomento(new Date(2026, 2, 4, 9, 5, 0), ahora), 'hoy a las 9:05');
  assert.equal(modelo.textoMomento(new Date(2026, 2, 3, 23, 30, 0), ahora), 'ayer a las 23:30');
  assert.equal(modelo.textoMomento(new Date(2026, 1, 20, 12, 0, 0), ahora), 'el 20 feb a las 12:00');
  assert.equal(modelo.textoMomento(new Date(2026, 2, 4, 17, 59, 30).toISOString(), ahora), 'hace un momento', 'admite cadenas ISO');
  assert.equal(modelo.textoMomento(null, ahora), '');
  assert.equal(modelo.textoMomento('basura', ahora), '');
  assert.equal(modelo.textoMomento(ahora, undefined), '');
});

// ---------- conexion ----------

test('repoPropuesto y esModoPruebas', () => {
  assert.equal(modelo.repoPropuesto('usuaria-inventada.github.io'), 'usuaria-inventada/estudio-datos');
  assert.equal(modelo.repoPropuesto('Otra123.GitHub.io'), 'Otra123/estudio-datos');
  assert.equal(modelo.repoPropuesto('example.com'), '');
  assert.equal(modelo.repoPropuesto('a.b.github.io'), '');
  assert.equal(modelo.repoPropuesto('github.io'), '');
  assert.equal(modelo.repoPropuesto(undefined), '');
  assert.equal(modelo.repoPropuesto('127.0.0.1'), 'pruebas/estudio-datos');
  assert.equal(modelo.esModoPruebas('localhost'), true);
  assert.equal(modelo.esModoPruebas('127.0.0.1'), true);
  assert.equal(modelo.esModoPruebas('usuaria-inventada.github.io'), false);
  assert.equal(modelo.ENLACE_TOKEN, 'https://github.com/settings/personal-access-tokens/new');
});

test('mensajeError: un mensaje distinto y claro por tipo de fallo', () => {
  const tipos = [
    { tipo: 'auth', status: 401 }, { tipo: 'auth', status: 403 }, { tipo: 'no-encontrado', status: 404 },
    { tipo: 'red', status: 0 }, { tipo: 'limite', status: 429 }, { tipo: 'solo-lectura' },
  ];
  const mensajes = tipos.map((e) => modelo.mensajeError(e));
  assert.equal(new Set(mensajes).size, tipos.length, 'todos distintos');
  assert.match(mensajes[0], /token/);
  assert.match(mensajes[1], /Contents: Read and write/);
  assert.match(mensajes[2], /repositorio/);
  assert.match(mensajes[3], /conexión a internet/);
  assert.match(mensajes[4], /Espera/);
  assert.match(mensajes[5], /solo puede leer/);
  assert.equal(modelo.mensajeError({ tipo: 'otro', message: '  Detalle concreto.  ' }), 'Detalle concreto.');
  assert.equal(modelo.mensajeError(new Error('El repositorio debe tener la forma «usuario/nombre».')), 'El repositorio debe tener la forma «usuario/nombre».');
  assert.match(modelo.mensajeError({ tipo: 'otro', message: '' }), /Algo ha fallado/);
  assert.match(modelo.mensajeError(null), /Algo ha fallado/);
  // Token mal pegado: no se ha llegado a preguntar a GitHub, asi que no se dice que lo haya rechazado.
  const malPegado = modelo.mensajeError({ tipo: 'auth', status: 0, message: 'El token contiene espacios o caracteres no válidos. Cópialo de nuevo.' });
  assert.equal(malPegado, 'El token contiene espacios o caracteres no válidos. Cópialo de nuevo.');
  assert.match(modelo.mensajeError({ tipo: 'auth', status: 401, message: 'x' }), /GitHub ha rechazado el token/);
});

test('avisoDeSync: aviso visible cuando la sincronizacion falla por algo que no se arregla solo', () => {
  assert.equal(modelo.avisoDeSync(null), null);
  assert.equal(modelo.avisoDeSync({ tipo: 'red', status: 0 }), null, 'sin red ya lo dice el indicador y se arregla solo');
  assert.equal(modelo.avisoDeSync({ tipo: 'cerrado' }), null);
  const caducado = modelo.avisoDeSync({ tipo: 'auth', status: 401 });
  assert.equal(caducado.accion, 'token');
  assert.match(caducado.titulo, /token/);
  assert.match(caducado.texto, /caducado/);
  assert.match(caducado.texto, /solo en este dispositivo/);
  assert.equal(modelo.avisoDeSync({ tipo: 'auth', status: 403 }).titulo, 'El token no tiene permiso');
  assert.equal(modelo.avisoDeSync({ tipo: 'no-encontrado', status: 404 }).accion, 'token');
  assert.equal(modelo.avisoDeSync({ tipo: 'limite', status: 429 }).accion, 'reintentar');
});

// ---------- formularios ----------

test('validarHoras: minimo <= maximo y valores razonables', () => {
  assert.equal(modelo.validarHoras({ horasMin: 5, horasMax: 8, horasDiaExamen: 3 }), null);
  assert.equal(modelo.validarHoras({ horasMin: 8, horasMax: 8, horasDiaExamen: 0 }), null);
  assert.match(modelo.validarHoras({ horasMin: 8.5, horasMax: 8, horasDiaExamen: 3 }), /mínimo.*mayor que el máximo/);
  assert.match(modelo.validarHoras({ horasMin: 0, horasMax: 0, horasDiaExamen: 3 }), /al menos 30 min/);
  assert.match(modelo.validarHoras({ horasMin: 5, horasMax: 25, horasDiaExamen: 3 }), /24 horas/);
  assert.match(modelo.validarHoras({ horasMin: 5.25, horasMax: 8, horasDiaExamen: 3 }), /media hora/);
  assert.match(modelo.validarHoras({ horasMin: '5', horasMax: 8, horasDiaExamen: 3 }), /media hora/);
  assert.match(modelo.validarHoras({ horasMin: -1, horasMax: 8, horasDiaExamen: 3 }), /media hora/);
  assert.match(modelo.validarHoras(), /media hora/);
});

test('validarAsignatura: identificador, repetidos y fecha de examen', () => {
  assert.equal(modelo.validarAsignatura({ id: 'CCC', examen: '2026-04-01' }, ['AAA', 'BBB'], HOY), null);
  assert.equal(modelo.validarAsignatura({ id: '  CCC ', examen: '2026-04-01' }, [], HOY), null, 'ignora espacios alrededor');
  assert.match(modelo.validarAsignatura({ id: '', examen: '2026-04-01' }, [], HOY), /identificador/);
  assert.match(modelo.validarAsignatura({ id: 'con espacios', examen: '2026-04-01' }, [], HOY), /sin espacios/);
  assert.match(modelo.validarAsignatura({ id: 'Cálculo', examen: '2026-04-01' }, [], HOY), /sin tilde/);
  assert.match(modelo.validarAsignatura({ id: '__proto__', examen: '2026-04-01' }, [], HOY), /identificador/);
  assert.match(modelo.validarAsignatura({ id: 'AAA', examen: '2026-04-01' }, ['AAA'], HOY), /Ya tienes/);
  assert.match(modelo.validarAsignatura({ id: 'CCC', examen: '' }, [], HOY), /fecha del examen/);
  assert.match(modelo.validarAsignatura({ id: 'CCC', examen: '2026-02-30' }, [], HOY), /fecha del examen/);
  assert.match(modelo.validarAsignatura({ id: 'CCC', examen: HOY }, [], HOY), /posterior a hoy/);
  assert.equal(modelo.validarAsignatura({ id: 'CCC', examen: '2020-01-01' }, [], null), null, 'sin hoy no se exige que sea futura');
  assert.equal(modelo.limpiarId(undefined), '');
  // solo cambian las mayusculas: es la misma asignatura (y el mismo archivo de plan en Windows)
  assert.equal(modelo.validarAsignatura({ id: 'aaa', examen: '2026-04-01' }, ['AAA'], HOY), 'Ya tienes una asignatura «AAA».');
  // el plan del repositorio se llama igual salvo por las mayusculas: hay que escribirlo igual
  assert.match(modelo.validarAsignatura({ id: 'bbb', examen: '2026-04-01' }, ['AAA'], HOY, ['AAA', 'BBB']), /el plan se llama «BBB»/);
  assert.equal(modelo.validarAsignatura({ id: 'BBB', examen: '2026-04-01' }, ['AAA'], HOY, ['AAA', 'BBB']), null);
  // un ano mal tecleado
  assert.match(modelo.validarAsignatura({ id: 'CCC', examen: '2207-01-11' }, [], HOY), /más de dos años/);
  assert.deepEqual(modelo.errorAsignatura({ id: '', examen: '' }, [], HOY), { campo: 'id', mensaje: 'Escribe el identificador de la asignatura.' });
  assert.equal(modelo.errorAsignatura({ id: 'CCC', examen: HOY }, [], HOY).campo, 'examen');
  assert.equal(modelo.errorAsignatura({ id: 'CCC', examen: '2026-04-01' }, [], HOY), null);
});

test('validarExamen: fecha valida, posterior a hoy y a no mas de dos anos', () => {
  assert.equal(modelo.validarExamen('2026-04-01', HOY), null);
  assert.equal(modelo.validarExamen(sumarDias(HOY, modelo.MAX_DIAS_EXAMEN), HOY), null);
  assert.match(modelo.validarExamen(sumarDias(HOY, modelo.MAX_DIAS_EXAMEN + 1), HOY), /más de dos años/);
  assert.match(modelo.validarExamen('9999-12-31', HOY), /más de dos años/);
  assert.match(modelo.validarExamen(HOY, HOY), /posterior a hoy/);
  assert.match(modelo.validarExamen('2026-01-16', HOY), /posterior a hoy/, 'una fecha pasada (ano equivocado) no vale');
  assert.match(modelo.validarExamen('', HOY), /Elige la fecha/);
  assert.equal(modelo.validarExamen('2020-01-01'), null, 'sin hoy solo se comprueba que sea una fecha');
});

test('leerRuta: navegacion por hash', () => {
  assert.deepEqual(modelo.leerRuta('#hoy'), { pestana: 'hoy', detalle: '' });
  assert.deepEqual(modelo.leerRuta('#plan'), { pestana: 'plan', detalle: '' });
  assert.deepEqual(modelo.leerRuta('#/ajustes'), { pestana: 'ajustes', detalle: '' });
  assert.deepEqual(modelo.leerRuta('#asignaturas/AAA'), { pestana: 'asignaturas', detalle: 'AAA' });
  assert.deepEqual(modelo.leerRuta('#asignaturas/A%20B'), { pestana: 'asignaturas', detalle: 'A B' });
  assert.deepEqual(modelo.leerRuta('#asignaturas/%E0%A4%A'), { pestana: 'asignaturas', detalle: '' }, 'codificacion rota');
  assert.deepEqual(modelo.leerRuta(''), { pestana: 'hoy', detalle: '' });
  assert.deepEqual(modelo.leerRuta('#vista'), { pestana: 'hoy', detalle: '' });
  assert.deepEqual(modelo.leerRuta('#constructor/x'), { pestana: 'hoy', detalle: '' });
  assert.deepEqual(modelo.leerRuta(undefined), { pestana: 'hoy', detalle: '' });
});

// ---------- acciones sobre el estado ----------

// ---------- revision 3: textos de la interfaz ----------

test('detalleBloque: «Recta final» no se repite si ya es el tema (E11)', () => {
  assert.equal(modelo.detalleBloque({ tema: 'Recta final', tipo: 'repaso', final: true }), 'Recta final · Repaso');
  assert.equal(modelo.detalleBloque({ tema: 'Tema 3', tipo: 'repaso', final: true }), 'Tema 3 · Repaso · Recta final');
});

test('textoAviso: «No cabe» a un dia del examen no manda hablar con el profesor (E4)', () => {
  const lejos = modelo.textoAviso({ tipo: 'no-cabe', asignatura: 'AAA', horas: 0.5 }, { asignaturas: { AAA: { diasHastaExamen: 9 } } });
  assert.match(lejos.texto, /Habla con tu profesor/);
  const manana = modelo.textoAviso({ tipo: 'no-cabe', asignatura: 'AAA', horas: 0.5 }, { asignaturas: { AAA: { diasHastaExamen: 1 } } });
  assert.equal(manana.tono, 'mal');
  assert.doesNotMatch(manana.texto, /profesor/);
  assert.match(manana.texto, /mañana.*Adelantar trabajo/);
});

test('textoAviso: ritmo mas lento de lo previsto (E3)', () => {
  const t = modelo.textoAviso({ tipo: 'ritmo', asignatura: 'AAA', ritmo: 1.3, horas: 12 }, { asignaturas: {} });
  assert.equal(t.tono, 'aviso');
  assert.match(t.titulo, /30 % más/);
  assert.match(t.texto, /12 h más/);
});

test('estadoAsignatura: «Vas justo» explica la causa y «solo queda el repaso final» (E5, E8)', () => {
  const sinMargen = modelo.estadoAsignatura({ estado: 'justa', motivoJusta: 'colchon', colchonDias: 0 });
  assert.equal(sinMargen.etiqueta, 'Vas justo');
  assert.match(sinMargen.explicacion, /sin ningún día de margen/);
  assert.match(modelo.estadoAsignatura({ estado: 'justa', motivoJusta: 'colchon', colchonDias: 1 }).explicacion, /1 día de margen/);
  assert.match(modelo.estadoAsignatura({ estado: 'justa', motivoJusta: 'carga' }).explicacion, /muy cargados/);
  assert.match(modelo.estadoAsignatura({ estado: 'justa', motivoJusta: 'ritmo' }).explicacion, /ritmo/);
  const final = modelo.estadoAsignatura({ estado: 'bien', soloFinales: true });
  assert.equal(final.etiqueta, 'Vas bien');
  assert.match(final.explicacion, /repaso final/);
});

test('resumenPlan: la cifra es el dia mas cargado que se ve y «justo» no se pinta como «Todo cabe» (E6, E8)', () => {
  const base = { factible: true, cargaDiaria: 5, cargaMaxima: 7, dia: { horasPlanificadas: 5.5 }, asignaturas: { AAA: { tienePlan: true, horasTotales: 10, estado: 'bien' } } };
  assert.equal(modelo.resumenPlan(base).carga, '7 h');
  assert.equal(modelo.resumenPlan({ ...base, cargaMaxima: 5, dia: { horasPlanificadas: 7.5 } }).carga, '7,5 h');
  assert.equal(modelo.resumenPlan(base).justo, undefined);
  const justo = modelo.resumenPlan({ ...base, asignaturas: { AAA: { id: 'AAA', tienePlan: true, horasTotales: 10, estado: 'justa', motivoJusta: 'colchon', colchonDias: 0 } } });
  assert.equal(justo.cabe, true);
  assert.equal(justo.justo, true);
  assert.equal(justo.titulo, 'Cabe, sin margen');
});

test('textoMasTiempo: dice a donde va el tiempo pedido (N1, E4)', () => {
  const bloque = { asignatura: 'AAA', tarea: 'r' };
  assert.match(modelo.textoMasTiempo({ dia: { bloques: [] }, sinPlanificar: [] }, bloque, 1), /próximos días/);
  const hoy = modelo.textoMasTiempo({ dia: { bloques: [{ asignatura: 'AAA', tarea: 'r', extraHoy: 1 }] }, sinPlanificar: [] }, bloque, 1);
  assert.match(hoy, /lo tienes hoy/);
  assert.doesNotMatch(hoy, /próximos días/);
  assert.match(modelo.textoMasTiempo({ dia: { bloques: [] }, sinPlanificar: [{ asignatura: 'AAA', tarea: 'r', horas: 1 }] }, bloque, 1), /No cabe/);
});

test('cambios de plan del profesor: huellas, diferencias y texto (E9)', () => {
  const antes = modelo.huellasPlanes({ AAA: { plan: plan('AAA', [['t1', 2], ['t2', 3]]) }, BBB: plan('BBB', [['t1', 1]]), CCC: { plan: null } });
  assert.deepEqual(Object.keys(antes), ['AAA', 'BBB']);
  assert.deepEqual(antes.AAA, { actualizado: '2026-03-03T10:00:00', tareas: 2, horas: 5 });
  assert.deepEqual(modelo.cambiosDePlan(antes, antes), []);
  const nuevo = validarPlan({ version: 1, asignatura: 'AAA', nombre: 'A', actualizado: '2026-03-05T09:00:00', tareas: [['t1', 2], ['t2', 3], ['t3', 4], ['t4', 6]].map(([id, horas]) => ({ id, titulo: id, horas })) }, { idEsperado: 'AAA' }).plan;
  const ahora = modelo.huellasPlanes({ AAA: { plan: nuevo }, BBB: plan('BBB', [['t1', 1]]), DDD: plan('DDD', [['t1', 1]]) });
  const cambios = modelo.cambiosDePlan(antes, ahora);
  assert.deepEqual(cambios, [{ asignatura: 'AAA', tareas: 2, horas: 10 }], 'DDD es nueva aqui: no cuenta');
  assert.equal(modelo.textoCambioPlan(cambios[0], { asignaturas: { AAA: { nombre: 'AAA' } } }), 'Tu profesor de AAA ha cambiado el plan: 2 tareas más, +10 h.');
  assert.equal(modelo.textoCambioPlan({ asignatura: 'AAA', tareas: 0, horas: 0 }), 'Tu profesor de AAA ha cambiado el plan.');
  assert.deepEqual(modelo.cambiosDePlan(null, ahora), []);
});

const ASIGNATURAS = [{ id: 'AAA', examen: '2026-04-10' }, { id: 'BBB', examen: '2026-04-20' }];
const PLANES = () => ({
  AAA: plan('AAA', [['t1', 2], ['t2', 4], ['t3', 3], ['t4', 3], ['t5', 2]]),
  BBB: plan('BBB', [['t1', 1.5], ['t2', 3], ['t3', 2]]),
});

test('acciones: marcar un bloque lo da por hecho y desmarcarlo lo deshace', () => {
  const { acciones, calcular, almacen } = escenario({ planes: PLANES(), asignaturas: ASIGNATURAS });
  const antes = calcular();
  const bloque = antes.dia.bloques[0];
  assert.equal(bloque.hecho, false);
  assert.equal(acciones.hayRegistrosHoy(bloque), false);

  acciones.marcar(bloque);
  const despues = calcular();
  assert.deepEqual(despues.dia.bloques.map((b) => b.tarea), antes.dia.bloques.map((b) => b.tarea), 'la lista de hoy no cambia al marcar');
  assert.equal(despues.dia.bloques[0].hecho, true);
  assert.equal(despues.dia.horasHechas, bloque.horas);
  assert.equal(acciones.hayRegistrosHoy(bloque), true);
  const vivos = registrosVivos(almacen.estado());
  assert.equal(vivos.length, 1);
  assert.deepEqual({ ...vivos[0], ts: undefined, id: undefined },
    { asignatura: bloque.asignatura, tarea: bloque.tarea, fecha: HOY, horas: bloque.pendiente, completa: false, ts: undefined, id: undefined });

  acciones.deshacerHoy(bloque);
  const vuelta = calcular();
  assert.equal(vuelta.dia.bloques[0].hecho, false);
  assert.equal(vuelta.dia.horasHechas, 0);
  assert.equal(registrosVivos(almacen.estado()).length, 0);
  assert.equal(Object.keys(almacen.estado().registros).length, 1, 'queda la lapida, no se borra la clave');
});

test('acciones: un bloque a medias se completa apuntando solo lo que falta', () => {
  const { acciones, calcular, almacen } = escenario({ planes: PLANES(), asignaturas: ASIGNATURAS });
  const bloque = calcular().dia.bloques[0];
  assert.ok(bloque.horas >= 1);
  almacen.actualizar((e) => ({ ...e, registros: { previo: { asignatura: bloque.asignatura, tarea: bloque.tarea, fecha: HOY, horas: 0.5, completa: false, borrado: false, ts: '2026-03-04T08:00:00.000Z' } } }));
  const aMedias = calcular().dia.bloques[0];
  assert.equal(aMedias.hecho, false);
  assert.equal(aMedias.pendiente, bloque.horas - 0.5);
  acciones.marcar(aMedias);
  const hecho = calcular().dia.bloques[0];
  assert.equal(hecho.hecho, true);
  assert.equal(hecho.horasHoy, bloque.horas, 'no se apuntan horas de mas');
});

test('acciones: «terminada del todo» y «necesito mas tiempo»', () => {
  const { acciones, calcular, almacen } = escenario({ planes: PLANES(), asignaturas: ASIGNATURAS });
  const inicio = calcular();
  const bloque = inicio.dia.bloques.find((b) => b.asignatura === 'AAA');
  const restantes = inicio.asignaturas.AAA.horasRestantes;

  // Terminar antes de tiempo: la tarea entera deja de estar pendiente.
  acciones.terminar(bloque);
  let c = calcular();
  assert.equal(c.dia.bloques.find((b) => b.tarea === bloque.tarea && b.asignatura === 'AAA').hecho, true);
  assert.equal(c.asignaturas.AAA.horasRestantes, restantes - bloque.horasTarea);
  assert.ok(registrosVivos(almacen.estado()).some((r) => r.completa && r.horas === bloque.pendiente));
  assert.ok(!c.proximos.some((d) => d.bloques.some((b) => b.asignatura === 'AAA' && b.tarea === bloque.tarea)), 'ya no aparece en los dias siguientes');

  // Marcar «terminada» tras apuntar las horas: no se apuntan otra vez (un solo registro por tarea y dia).
  acciones.deshacerHoy(bloque);
  acciones.marcar(bloque);
  acciones.terminar(bloque, { conHoras: false });
  const hoy = registrosVivos(almacen.estado()).filter((r) => r.tarea === bloque.tarea && r.asignatura === 'AAA');
  assert.deepEqual(hoy.map((r) => [r.horas, r.completa]), [[bloque.pendiente, true]]);

  // Pedir mas tiempo suma sobre lo ya pedido (extraHoras es un valor absoluto).
  acciones.deshacerHoy(bloque);
  acciones.masTiempo(bloque, 1);
  c = calcular();
  assert.equal(almacen.estado().ajustes[`AAA/${bloque.tarea}`].extraHoras, 1);
  assert.equal(c.asignaturas.AAA.horasRestantes, restantes + 1);
  const conExtra = c.dia.bloques.find((b) => b.asignatura === 'AAA' && b.tarea === bloque.tarea);
  assert.equal(conExtra.extraHoras, 1);
  acciones.masTiempo(conExtra, 0.5);
  assert.equal(almacen.estado().ajustes[`AAA/${bloque.tarea}`].extraHoras, 1.5);
  assert.equal(calcular().asignaturas.AAA.horasRestantes, restantes + 1.5);
});

test('acciones: dia libre, horas fijadas y vuelta a lo normal', () => {
  const { acciones, calcular } = escenario({ planes: PLANES(), asignaturas: ASIGNATURAS });
  const normal = calcular();
  assert.ok(normal.dia.bloques.length > 0);

  acciones.fijarDia(HOY, 0);
  let c = calcular();
  assert.equal(c.dia.libre, true);
  assert.equal(c.dia.bloques.length, 0);

  acciones.fijarDia(HOY, 2);
  c = calcular();
  assert.equal(c.dia.libre, false);
  assert.equal(c.dia.fijado, true);
  assert.equal(c.dia.capacidad, 2);
  assert.ok(c.dia.horasPlanificadas <= 2);

  acciones.fijarDia(HOY, null);
  c = calcular();
  assert.equal(c.dia.fijado, false);
  assert.deepEqual(c.dia.bloques.map((b) => [b.asignatura, b.tarea, b.horas]), normal.dia.bloques.map((b) => [b.asignatura, b.tarea, b.horas]));

  const manana = sumarDias(HOY, 1);
  acciones.fijarDia(manana, 0);
  assert.equal(calcular().proximos[0].libre, true);
});

test('acciones: adelantar un bloque de otro dia lo deja en «extra de hoy»', () => {
  const { acciones, calcular } = escenario({ planes: PLANES(), asignaturas: ASIGNATURAS });
  let c = calcular();
  for (const b of c.dia.bloques) acciones.marcar(b);
  c = calcular();
  assert.equal(modelo.progresoDia(c.dia).completo, true);
  const siguiente = modelo.siguienteDiaConTrabajo(c.proximos);
  assert.ok(siguiente);
  const adelantado = siguiente.bloques[0];
  const restantes = c.asignaturas[adelantado.asignatura].horasRestantes;

  acciones.marcar(adelantado);
  c = calcular();
  // Va a «extras» si su tarea no tenia bloque hoy; si lo tenia, cuenta como horas de mas de ese bloque.
  const enExtras = c.dia.extras.find((e) => e.asignatura === adelantado.asignatura && e.tarea === adelantado.tarea);
  const enHoy = c.dia.bloques.find((b) => b.asignatura === adelantado.asignatura && b.tarea === adelantado.tarea);
  assert.ok(enExtras || enHoy);
  if (enExtras) assert.equal(enExtras.horas, adelantado.horas);
  else assert.equal(enHoy.horasHoy, enHoy.horas + adelantado.horas);
  assert.equal(c.asignaturas[adelantado.asignatura].horasRestantes, restantes - adelantado.horas, 'adelantar reduce lo que queda');

  acciones.deshacerHoy(adelantado);
  assert.equal(calcular().dia.extras.length, 0);
});

test('acciones: cambiarConfig y alta inicial', () => {
  const almacen = almacenFalso(null);
  const acciones = crearAcciones({ almacen: () => almacen, hoy: () => HOY, ahora: () => new Date(Date.UTC(2026, 2, 4, 9)) });
  acciones.altaInicial({ asignaturas: [{ id: 'AAA', examen: '2026-04-10' }], horasMin: 5, horasMax: 8, horasDiaExamen: 3 });
  let config = almacen.estado().config;
  assert.deepEqual(config.asignaturas, [{ id: 'AAA', examen: '2026-04-10' }]);
  assert.deepEqual([config.horasMin, config.horasMax, config.horasDiaExamen], [5, 8, 3]);

  const otro = crearAcciones({ almacen: () => almacen, hoy: () => HOY, ahora: () => new Date(Date.UTC(2026, 2, 4, 10)) });
  otro.cambiarConfig({ horasMin: 4, asignaturas: [...config.asignaturas, { id: 'BBB', examen: '2026-04-20' }] });
  config = almacen.estado().config;
  assert.equal(config.horasMin, 4);
  assert.deepEqual(config.asignaturas.map((a) => a.id), ['AAA', 'BBB']);
  assert.throws(() => otro.cambiarConfig({ asignaturas: [{ id: 'mal id', examen: '2026-04-20' }] }));
  assert.deepEqual(almacen.estado().config.asignaturas.map((a) => a.id), ['AAA', 'BBB'], 'un cambio no valido no toca nada');
});

test('acciones: un registro por tarea y dia, con un id que sale de (dia, asignatura, tarea)', () => {
  const almacen = almacenFalso(estadoInicial({ asignaturas: ASIGNATURAS, ahora: new Date(Date.UTC(2026, 2, 4, 8)) }));
  const acciones = crearAcciones({ almacen: () => almacen, hoy: () => HOY });
  for (let i = 0; i < 5; i += 1) acciones.marcar({ asignatura: 'AAA', tarea: `t${i}`, horas: 1, pendiente: 1, hecho: false });
  assert.equal(registrosVivos(almacen.estado()).length, 5);
  assert.deepEqual(Object.keys(almacen.estado().registros).sort(), [0, 1, 2, 3, 4].map((i) => idDelDia('AAA', `t${i}`, HOY)).sort());
  assert.equal(idDelDia('AAA', 't1', HOY), `d:${HOY}:AAA:t1`);
  // un id muy largo se resume, pero sigue siendo estable y distinto por tarea
  const asignatura = 'A'.repeat(40);
  const larga = 'x'.repeat(60);
  const resumido = idDelDia(asignatura, larga, HOY);
  assert.ok(resumido.length <= 100);
  assert.equal(resumido, idDelDia(asignatura, larga, HOY));
  assert.notEqual(resumido, idDelDia(asignatura, `${larga.slice(1)}y`, HOY));
  acciones.marcar({ asignatura, tarea: larga, horas: 1, pendiente: 1, hecho: false });
  assert.ok(Object.hasOwn(almacen.estado().registros, resumido), 'el estado acepta el id resumido');
});

test('acciones: marcar el mismo bloque en dos dispositivos no lo cuenta dos veces', () => {
  const inicial = estadoInicial({ asignaturas: ASIGNATURAS, horasMin: 5, horasMax: 8, horasDiaExamen: 3, ahora: new Date(Date.UTC(2026, 2, 4, 8)) });
  const planes = PLANES();
  const movil = almacenFalso(inicial);
  const pc = almacenFalso(inicial);
  const enMovil = crearAcciones({ almacen: () => movil, hoy: () => HOY, ahora: () => new Date(Date.UTC(2026, 2, 4, 9)) });
  const enPc = crearAcciones({ almacen: () => pc, hoy: () => HOY, ahora: () => new Date(Date.UTC(2026, 2, 4, 9, 5)) });
  const antes = calcularPlan({ planes, estado: inicial, hoy: HOY });
  const bloque = antes.dia.bloques.find((b) => b.horas < b.horasTarea) ?? antes.dia.bloques[0];
  const restantes = antes.asignaturas[bloque.asignatura].horasRestantes;

  // Ninguno de los dos ha visto la marca del otro.
  enMovil.marcar(bloque);
  enPc.marcar(bloque);
  enPc.marcar(bloque); // y repetirlo en el mismo dispositivo tampoco suma
  const fusion = fusionar(movil.estado(), pc.estado());
  const vivos = registrosVivos(fusion).filter((r) => r.asignatura === bloque.asignatura && r.tarea === bloque.tarea);
  assert.equal(vivos.length, 1, 'al fusionar es el mismo registro');
  assert.equal(vivos[0].horas, bloque.horas);
  const despues = calcularPlan({ planes, estado: fusion, hoy: HOY });
  const hecho = despues.dia.bloques.find((b) => b.asignatura === bloque.asignatura && b.tarea === bloque.tarea);
  assert.equal(hecho.horasHoy, bloque.horas, 'las horas de hoy no se duplican');
  assert.equal(despues.asignaturas[bloque.asignatura].horasRestantes, restantes - bloque.horas, 'lo que queda de la tarea sigue en el plan');

  // Los registros de versiones anteriores (con otro id) se absorben al volver a marcar.
  const viejo = almacenFalso(inicial);
  viejo.actualizar((e) => ({ ...e, registros: { 'id-antiguo': { asignatura: bloque.asignatura, tarea: bloque.tarea, fecha: HOY, horas: 0.5, completa: false, borrado: false, ts: '2026-03-04T08:30:00.000Z' } } }));
  const enViejo = crearAcciones({ almacen: () => viejo, hoy: () => HOY, ahora: () => new Date(Date.UTC(2026, 2, 4, 9)) });
  enViejo.marcar(calcularPlan({ planes, estado: viejo.estado(), hoy: HOY }).dia.bloques.find((b) => b.asignatura === bloque.asignatura && b.tarea === bloque.tarea));
  const deHoy = registrosVivos(viejo.estado());
  assert.equal(deHoy.length, 1);
  assert.equal(deHoy[0].horas, bloque.horas);
});

test('acciones: reabrir una tarea terminada por error, tambien de otro dia', () => {
  const { acciones, calcular, almacen } = escenario({ planes: PLANES(), asignaturas: ASIGNATURAS });
  const inicio = calcular();
  const restantes = inicio.asignaturas.AAA.horasRestantes;
  // t2 (4 h) se dio por terminada ayer con solo 1 h hecha.
  almacen.actualizar((e) => ({ ...e, registros: { ayer: { asignatura: 'AAA', tarea: 't2', fecha: '2026-03-03', horas: 1, completa: true, borrado: false, ts: '2026-03-03T18:00:00.000Z' } } }));
  let c = calcular();
  assert.equal(c.asignaturas.AAA.horasRestantes, restantes - 4, 'terminada: no le queda nada');
  assert.ok(![c.dia, ...c.proximos].some((d) => d.bloques.some((b) => b.asignatura === 'AAA' && b.tarea === 't2')));

  acciones.reabrir({ asignatura: 'AAA', tarea: 't2' });
  c = calcular();
  assert.equal(c.asignaturas.AAA.horasRestantes, restantes - 1, 'vuelve al plan con lo que le faltaba');
  assert.ok([c.dia, ...c.proximos].some((d) => d.bloques.some((b) => b.asignatura === 'AAA' && b.tarea === 't2')));
  const vivos = registrosVivos(almacen.estado()).filter((r) => r.tarea === 't2');
  assert.deepEqual(vivos.map((r) => [r.fecha, r.horas, r.completa]), [['2026-03-03', 1, false]], 'las horas hechas se conservan');

  // Reabrir algo que no esta terminado no cambia nada.
  const huella = JSON.stringify(almacen.estado());
  acciones.reabrir({ asignatura: 'AAA', tarea: 't3' });
  assert.equal(JSON.stringify(almacen.estado()), huella);
});

test('acciones: el tiempo extra pedido se puede reducir y quitar', () => {
  const { acciones, almacen } = escenario({ planes: PLANES(), asignaturas: ASIGNATURAS });
  const tarea = { asignatura: 'AAA', tarea: 't2' };
  acciones.masTiempo(tarea, 2);
  acciones.masTiempo(tarea, 0.5);
  assert.equal(almacen.estado().ajustes['AAA/t2'].extraHoras, 2.5);
  acciones.menosTiempo(tarea, 0.5);
  assert.equal(almacen.estado().ajustes['AAA/t2'].extraHoras, 2);
  acciones.menosTiempo(tarea);
  assert.equal(calcularPlan({ planes: PLANES(), estado: almacen.estado(), hoy: HOY }).dia.bloques.concat().every((b) => b.extraHoras === 0), true);
  // Quitar cuando no hay nada pedido no toca el estado.
  const huella = JSON.stringify(almacen.estado());
  acciones.menosTiempo({ asignatura: 'BBB', tarea: 't1' }, 1);
  assert.equal(JSON.stringify(almacen.estado()), huella);
});

test('acciones: lo adelantado de la continuacion de un bloque de hoy se ve y se deshace por separado', () => {
  const planes = { AAA: plan('AAA', [['t1', 2], ['t2', 6], ['t3', 3]]) };
  const { acciones, calcular } = escenario({ planes, asignaturas: [{ id: 'AAA', examen: '2026-04-10' }] });
  acciones.fijarDia(HOY, 3); // hoy: t1 entera (2 h) y 1 h de t2; el resto de t2, otro dia
  let c = calcular();
  assert.deepEqual(c.dia.bloques.map((b) => [b.tarea, b.horas]), [['t1', 2], ['t2', 1]]);
  for (const b of c.dia.bloques) acciones.marcar(b);
  c = calcular();
  assert.equal(modelo.progresoDia(c.dia).completo, true);
  const continuacion = modelo.siguienteDiaConTrabajo(c.proximos).bloques.find((b) => b.tarea === 't2');
  assert.ok(continuacion, 'la continuacion de t2 esta en el dia siguiente con trabajo');

  acciones.marcar(continuacion);
  c = calcular();
  const extras = modelo.extrasDelDia(c.dia);
  assert.deepEqual(extras.map((e) => [e.tarea, e.horas, e.continuacion]), [['t2', continuacion.horas, true]], 'sale en «Extra de hoy»');
  assert.equal(modelo.progresoDia(c.dia).extra, continuacion.horas);
  assert.equal(c.dia.horasHechas, 3 + continuacion.horas);

  // Deshacer lo adelantado deja el bloque de hoy como estaba: hecho, con su hora.
  acciones.quitarHorasHoy(extras[0], extras[0].horas);
  c = calcular();
  assert.deepEqual(modelo.extrasDelDia(c.dia), []);
  assert.equal(c.dia.horasHechas, 3);
  assert.equal(c.dia.bloques.find((b) => b.tarea === 't2').hecho, true);
});

// N2: volver a marcar un bloque en un dispositivo con la copia atrasada no borra lo que el otro
// dispositivo apunto despues (horas adelantadas o «terminada del todo").
test('acciones: marcar con la copia atrasada no quita horas adelantadas ni el «terminada» del otro dispositivo', () => {
  const planes = { AAA: plan('AAA', [['a1', 6], ['a2', 6]]), BBB: plan('BBB', [['b1', 4], ['b2', 4]]) };
  const asignaturas = [{ id: 'AAA', examen: '2026-04-10' }, { id: 'BBB', examen: '2026-04-20' }];
  const inicial = estadoInicial({ asignaturas, horasMin: 5, horasMax: 8, horasDiaExamen: 3, ahora: new Date(Date.UTC(2026, 2, 4, 8)) });
  const antes = calcularPlan({ planes, estado: inicial, hoy: HOY });
  const bloque = antes.dia.bloques.find((b) => b.asignatura === 'AAA' && b.tarea === 'a1');
  assert.ok(bloque && bloque.horas < 6, 'a1 esta partida: hoy solo una parte');
  const restantes = antes.asignaturas.AAA.horasRestantes;

  for (const caso of ['adelanta', 'termina']) {
    const pc = almacenFalso(inicial);
    const movil = almacenFalso(inicial);
    const enPc = crearAcciones({ almacen: () => pc, hoy: () => HOY, ahora: () => new Date(Date.UTC(2026, 2, 4, 9)) });
    const enMovil = crearAcciones({ almacen: () => movil, hoy: () => HOY, ahora: () => new Date(Date.UTC(2026, 2, 4, 10)) });
    enPc.marcar(bloque);
    let esperado;
    if (caso === 'adelanta') {
      const c = calcularPlan({ planes, estado: pc.estado(), hoy: HOY });
      const continuacion = c.proximos.flatMap((d) => d.bloques).find((b) => b.asignatura === 'AAA' && b.tarea === 'a1');
      enPc.marcar(continuacion);
      esperado = restantes - bloque.horas - continuacion.horas;
    } else {
      enPc.terminar(bloque);
      esperado = restantes - 6;
    }
    assert.equal(calcularPlan({ planes, estado: pc.estado(), hoy: HOY }).asignaturas.AAA.horasRestantes, esperado, caso);
    // El movil, que aun no ha visto nada de eso, marca el mismo bloque (mas tarde)
    enMovil.marcar(bloque);
    for (const fusion of [fusionar(pc.estado(), movil.estado()), fusionar(movil.estado(), pc.estado())]) {
      assert.equal(calcularPlan({ planes, estado: fusion, hoy: HOY }).asignaturas.AAA.horasRestantes, esperado, `${caso}: no vuelve trabajo al plan`);
    }
  }

  // Lo que rebaja a proposito (deshacer) si gana a lo que hubiera en el otro dispositivo
  const pc = almacenFalso(inicial);
  const enPc = crearAcciones({ almacen: () => pc, hoy: () => HOY, ahora: () => new Date(Date.UTC(2026, 2, 4, 9)) });
  enPc.marcar(bloque);
  const copia = pc.estado();
  enPc.deshacerHoy(bloque);
  assert.equal(calcularPlan({ planes, estado: fusionar(copia, pc.estado()), hoy: HOY }).asignaturas.AAA.horasRestantes, restantes);
});

// N3: un bloque que se quedo en pantalla (un dialogo abierto) al pasar la medianoche no apunta
// en el dia nuevo las horas que tenia el dia anterior.
test('acciones: «terminada del todo» desde un bloque calculado ayer no apunta hoy las horas de ayer', () => {
  let hoy = HOY;
  const planes = { AAA: plan('AAA', [['a1', 3], ['a2', 6]]), BBB: plan('BBB', [['b1', 4], ['b2', 4]]) };
  const almacen = almacenFalso(estadoInicial({ asignaturas: ASIGNATURAS, horasMin: 5, horasMax: 8, horasDiaExamen: 3, ahora: new Date(Date.UTC(2026, 2, 4, 8)) }));
  let n = 0;
  const acciones = crearAcciones({ almacen: () => almacen, hoy: () => hoy, ahora: () => new Date(Date.UTC(2026, 2, 4, 9) + (n += 1) * 60000) });
  const c = calcularPlan({ planes, estado: almacen.estado(), hoy });
  const bloque = c.dia.bloques.find((b) => b.asignatura === 'AAA' && b.tarea === 'a1');
  acciones.marcar(bloque);
  const enDialogo = calcularPlan({ planes, estado: almacen.estado(), hoy }).dia.bloques.find((b) => b.tarea === 'a1' && b.asignatura === 'AAA');
  assert.equal(enDialogo.horasHoy, 3);

  hoy = sumarDias(HOY, 1); // pasa la medianoche con el dialogo abierto
  acciones.terminar(enDialogo);
  const deA1 = registrosVivos(almacen.estado()).filter((r) => r.asignatura === 'AAA' && r.tarea === 'a1');
  assert.deepEqual(deA1.map((r) => [r.fecha, r.horas]).sort(), [[HOY, 3], [hoy, 0]], 'no se apuntan otra vez 3 h');
  acciones.marcar(enDialogo);
  assert.equal(registrosVivos(almacen.estado()).filter((r) => r.fecha === hoy && r.horas > 0).length, 0);
});

test('acciones: cambiarAsignaturas parte de la lista que hay ahora en el estado', () => {
  const almacen = almacenFalso(estadoInicial({ asignaturas: ASIGNATURAS, horasMin: 5, horasMax: 8, horasDiaExamen: 3, ahora: new Date(Date.UTC(2026, 2, 4, 8)) }));
  let n = 0;
  const acciones = crearAcciones({ almacen: () => almacen, hoy: () => HOY, ahora: () => new Date(Date.UTC(2026, 2, 4, 9, 0, (n += 1))) });
  // Un dialogo se abre con la lista [AAA, BBB]...
  const alAbrir = almacen.estado().config.asignaturas;
  // ...y mientras esta abierto llega EEE (otra pestana, otro dispositivo).
  acciones.cambiarAsignaturas((lista) => [...lista, { id: 'EEE', examen: '2026-05-01' }]);
  // Al guardar se anade FFF a la lista de ahora, no a la que habia al abrir.
  assert.deepEqual(alAbrir.map((a) => a.id), ['AAA', 'BBB']);
  acciones.cambiarAsignaturas((lista) => [...lista, { id: 'FFF', examen: '2026-05-02' }]);
  assert.deepEqual(almacen.estado().config.asignaturas.map((a) => a.id), ['AAA', 'BBB', 'EEE', 'FFF']);
  acciones.cambiarAsignaturas((lista) => lista.filter((a) => a.id !== 'BBB'));
  assert.deepEqual(almacen.estado().config.asignaturas.map((a) => a.id), ['AAA', 'EEE', 'FFF']);
  acciones.cambiarAsignaturas((lista) => lista.map((a) => (a.id === 'AAA' ? { id: a.id, examen: '2026-04-15' } : a)));
  assert.deepEqual(almacen.estado().config.asignaturas[0], { id: 'AAA', examen: '2026-04-15' });
  // Devolver null deja todo como estaba.
  const huella = JSON.stringify(almacen.estado());
  acciones.cambiarAsignaturas(() => null);
  assert.equal(JSON.stringify(almacen.estado()), huella);
});

// ---------- datos de prueba ----------

const AHORA_DATOS = new Date('2026-12-02T10:00:00.000Z');

test('datos de prueba: cuatro asignaturas inventadas con examenes a 40-56 dias', () => {
  const datos = generarDatos({ hoy: '2026-12-02', ahora: AHORA_DATOS });
  const estado = JSON.parse(datos['app.json']);
  assert.deepEqual(normalizarEstado(estado), estado, 'app.json ya esta en forma normal');
  assert.deepEqual(estado.config.asignaturas.map((a) => a.id), ['AAA', 'BBB', 'CCC', 'DDD']);
  for (const a of estado.config.asignaturas) {
    const dias = diasEntre('2026-12-02', a.examen);
    assert.ok(dias >= 40 && dias <= 56, `${a.id}: ${dias} dias`);
    assert.equal(dias, EXAMENES[a.id]);
  }
  assert.deepEqual([estado.config.horasMin, estado.config.horasMax], [5, 8]);
  const vivos = registrosVivos(estado);
  assert.ok(vivos.length >= 4);
  assert.ok(vivos.every((r) => r.fecha < '2026-12-02'), 'los registros son de dias anteriores');
  assert.deepEqual(Object.keys(datos).filter((r) => r.startsWith('planes/')).sort(), ['planes/AAA.json', 'planes/BBB.json', 'planes/DDD.json'], 'CCC no tiene plan');
  assert.deepEqual(generarDatos({ hoy: '2026-12-02', ahora: AHORA_DATOS }), datos, 'determinista');
  assert.throws(() => generarDatos({ hoy: '2026-02-30' }), TypeError);
});

test('datos de prueba: planes realistas, con recta final, titulo largo y HTML en los textos', () => {
  const datos = generarDatos({ hoy: '2026-12-02', ahora: AHORA_DATOS });
  for (const id of ['AAA', 'BBB']) {
    const r = validarTextoPlan(datos[`planes/${id}.json`], { idEsperado: id });
    assert.ok(r.ok, r.errores.join('\n'));
    assert.deepEqual(r.avisos, [], `${id} sin avisos del validador`);
    assert.ok(r.plan.tareas.length >= 20 && r.plan.tareas.length <= 30, `${id}: ${r.plan.tareas.length} tareas`);
    assert.ok(r.plan.tareas.every((t) => t.horas >= 0.5 && t.horas <= 3 && t.tema !== ''), `${id}: horas y temas`);
    assert.ok(r.plan.tareas.some((t) => t.ventanaFinalDias !== null), `${id}: alguna tarea de recta final`);
    assert.ok(r.plan.tareas.some((t) => t.notas !== ''), `${id}: alguna nota`);
  }
  const aaa = validarTextoPlan(datos['planes/AAA.json']).plan;
  assert.ok(aaa.tareas.some((t) => t.titulo.length > 150), 'un titulo muy largo');
  assert.ok(aaa.tareas.some((t) => t.titulo.includes('<b>') && t.titulo.includes('&')), 'caracteres de HTML en un titulo');
  assert.ok(aaa.tareas.some((t) => t.notas.includes('<script>')), 'y en unas notas');

  const ddd = validarTextoPlan(datos['planes/DDD.json'], { idEsperado: 'DDD' });
  assert.equal(ddd.ok, false);
  assert.ok(ddd.errores.length >= 3);
});

test('datos de prueba: el calculo del plan los acepta y refleja cada caso', () => {
  const hoy = '2026-12-02';
  const datos = generarDatos({ hoy, ahora: AHORA_DATOS });
  const planes = {};
  for (const id of ['AAA', 'BBB', 'DDD']) {
    const r = validarTextoPlan(datos[`planes/${id}.json`], { idEsperado: id });
    planes[id] = { plan: r.ok ? r.plan : null, errores: r.errores, avisos: r.avisos };
  }
  const c = calcularPlan({ planes, estado: JSON.parse(datos['app.json']), hoy });
  assert.ok(c.dia.bloques.length >= 2, 'hoy hay trabajo');
  assert.ok(c.dia.bloques.some((b) => modelo.textoParte(b) !== null), 'alguna tarea partida');
  assert.equal(c.factible, true);
  assert.deepEqual(c.avisos.map((a) => `${a.tipo}:${a.asignatura}`).sort(), ['plan-antiguo:BBB', 'plan-con-errores:DDD', 'sin-plan:CCC']);
  assert.equal(c.asignaturas.CCC.estado, 'sin-plan');
  assert.equal(modelo.estadoAsignatura(c.asignaturas.DDD).etiqueta, 'Plan con errores');
  assert.equal(modelo.estadoAsignatura(c.asignaturas.CCC).etiqueta, 'Sin plan');
  assert.ok(c.asignaturas.AAA.horasHechas > 0 && c.asignaturas.BBB.horasHechas > 0, 'progreso de dias anteriores');
  assert.ok(c.proximos.some((d) => d.libre), 'un dia libre');
  assert.ok(c.proximos.some((d) => d.fijado && !d.libre), 'un dia con horas fijadas');
  assert.deepEqual(modelo.proximosExamenes(c).map((e) => e.dias), [40, 45, 50, 56]);
  assert.deepEqual(c.orden.map((id) => c.asignaturas[id].color), PALETA.slice(0, 4));
  const semanas = modelo.agruparPorSemanas([c.dia, ...c.proximos], hoy);
  assert.equal(semanas[0].titulo, 'Esta semana');
  assert.equal(semanas.reduce((n, s) => n + s.dias.length, 0), c.proximos.length + 1);
});

test('datos de prueba: pedir mas tiempo o subir las horas a mitad del dia conserva lo hecho hoy', () => {
  const hoy = '2026-12-02';
  const datos = generarDatos({ hoy, ahora: AHORA_DATOS });
  const planes = {};
  for (const id of ['AAA', 'BBB', 'DDD']) {
    const r = validarTextoPlan(datos[`planes/${id}.json`], { idEsperado: id });
    planes[id] = { plan: r.ok ? r.plan : null, errores: r.errores, avisos: r.avisos };
  }
  const almacen = almacenFalso(JSON.parse(datos['app.json']));
  let n = 0;
  const acciones = crearAcciones({ almacen: () => almacen, hoy: () => hoy, ahora: () => new Date(AHORA_DATOS.getTime() + (n += 1) * 1000) });
  const calcular = () => calcularPlan({ planes, estado: almacen.estado(), hoy });
  const clave = (b) => `${b.asignatura}/${b.tarea}`;

  const inicio = calcular();
  const planificadas = inicio.dia.horasPlanificadas;
  assert.ok(inicio.dia.bloques.length >= 3, 'hoy hay al menos tres bloques');
  // Se hacen (y se dan por terminados) los dos primeros bloques de hoy.
  const hechos = inicio.dia.bloques.slice(0, 2);
  for (const b of hechos) acciones.terminar(b);
  let c = calcular();
  const horasHechas = c.dia.horasHechas;
  assert.equal(horasHechas, hechos.reduce((t, b) => t + b.horas, 0));
  const pendienteAntes = c.dia.horasPendientes;

  // «Necesito mas tiempo» (+30 min) para un bloque pendiente de hoy.
  const otro = c.dia.bloques.find((b) => !b.hecho);
  acciones.masTiempo(otro, 0.5);
  c = calcular();
  for (const b of hechos) {
    const sigue = c.dia.bloques.find((x) => clave(x) === clave(b));
    assert.ok(sigue && sigue.hecho, `${clave(b)} sigue en la lista de hoy como hecho`);
  }
  assert.equal(c.dia.extras.length, 0, 'nada de lo hecho pasa a «Extra de hoy»');
  assert.equal(c.dia.horasHechas, horasHechas);
  assert.ok(c.dia.horasPendientes <= pendienteAntes + 0.5, 'como mucho queda la media hora pedida de mas');
  assert.deepEqual(c.dia.bloques.map(clave), inicio.dia.bloques.map(clave), 'la lista de hoy no se recoloca');
  assert.ok(c.dia.bloques.every((b) => !b.anadido));
  assert.equal(almacen.estado().ajustes[clave(otro)].fecha, hoy);
  assert.ok(modelo.progresoDia(c.dia).hechas >= horasHechas, 'el avance conserva lo hecho');

  // Subir el minimo diario una hora con el dia a medias: no entra mas trabajo que esa hora.
  acciones.menosTiempo(otro);
  const antesDeSubir = calcular().dia.horasPendientes;
  acciones.cambiarConfig({ horasMin: almacen.estado().config.horasMin + 1 });
  c = calcular();
  for (const b of hechos) assert.ok(c.dia.bloques.some((x) => clave(x) === clave(b) && x.hecho));
  assert.equal(c.dia.extras.length, 0);
  assert.ok(c.dia.horasPendientes <= antesDeSubir + 1, `quedan ${c.dia.horasPendientes} h (antes ${antesDeSubir})`);
  assert.ok(c.dia.horasPlanificadas <= planificadas + 1);

  // «Necesito mas tiempo» sobre un bloque recien marcado: sigue en su sitio, a medias.
  acciones.cambiarConfig({ horasMin: almacen.estado().config.horasMin - 1 });
  const pendiente = calcular().dia.bloques.find((b) => !b.hecho && b.horas >= b.horasTarea);
  if (pendiente) {
    acciones.marcar(pendiente);
    const avance = modelo.progresoDia(calcular().dia).hechas;
    acciones.masTiempo(pendiente, 0.5);
    c = calcular();
    const sigue = c.dia.bloques.find((x) => clave(x) === clave(pendiente));
    assert.ok(sigue, 'la tarea sigue en la lista de hoy');
    assert.equal(sigue.horasHoy, pendiente.horas, 'con lo hecho apuntado');
    assert.equal(sigue.completa, false, 'y sigue sin terminar');
    assert.equal(sigue.anadido, false);
    assert.deepEqual(c.dia.bloques.map(clave), inicio.dia.bloques.map(clave), 'la lista de hoy no se recoloca');
    assert.ok(c.proximos.some((d) => d.bloques.some((x) => clave(x) === clave(pendiente))), 'el tiempo pedido va a otro dia');
    assert.equal(c.dia.extras.length, 0);
    assert.ok(modelo.progresoDia(c.dia).hechas >= avance, 'el avance no baja');
  }
});

test('datos de prueba: argumentos de la linea de comandos', () => {
  const porDefecto = leerArgumentos([]);
  assert.equal(porDefecto.destino, enRaiz('local', 'datos-prueba'));
  assert.equal(porDefecto.hoy, undefined);
  const dir = path.join(os.tmpdir(), 'no-se-crea');
  assert.deepEqual(leerArgumentos(['--hoy', '2026-12-02', '--destino', dir]), { destino: dir, hoy: '2026-12-02', ayuda: false });
  assert.equal(leerArgumentos(['--ayuda']).ayuda, true);
  assert.throws(() => leerArgumentos(['--hoy', 'mañana']), /no es una fecha/);
  assert.throws(() => leerArgumentos(['--destino']), /Falta el valor/);
  assert.throws(() => leerArgumentos(['--hoy', '--destino']), /Falta el valor/);
  assert.throws(() => leerArgumentos(['--otra']), /No entiendo/);
});

test('datos de prueba: escribe en el destino y retira los planes que sobran', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'plan-estudio-ui-test-'));
  try {
    await mkdir(path.join(dir, 'planes'), { recursive: true });
    await writeFile(path.join(dir, 'planes', 'CCC.json'), '{}');
    await writeFile(path.join(dir, 'planes', 'notas.txt'), 'no se toca');
    const datos = generarDatos({ hoy: '2026-12-02', ahora: AHORA_DATOS });
    const escritos = await escribirDatos(dir, datos);
    assert.deepEqual(escritos.sort(), Object.keys(datos).sort());
    assert.deepEqual((await readdir(path.join(dir, 'planes'))).sort(), ['AAA.json', 'BBB.json', 'DDD.json', 'notas.txt']);
    assert.equal(await readFile(path.join(dir, 'app.json'), 'utf8'), datos['app.json']);
    assert.equal(await readFile(path.join(dir, 'planes', 'AAA.json'), 'utf8'), datos['planes/AAA.json']);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// ---------- comprobaciones estaticas del armazon ----------

const HTML = leer('index.html');
const CSS = leer('css', 'estilos.css');
const VISTAS = readdirSync(enRaiz('js', 'vistas')).filter((n) => n.endsWith('.js')).sort();
const FUENTES_UI = [['js', 'app.js'], ...VISTAS.map((n) => ['js', 'vistas', n])];
const CSP = "default-src 'self'; connect-src 'self' https://api.github.com; img-src 'self' data:; style-src 'self'; script-src 'self'; base-uri 'none'; form-action 'none'";

test('index.html: CSP del contrato y nada en linea', () => {
  const meta = /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/.exec(HTML);
  assert.ok(meta, 'hay meta de CSP');
  assert.equal(meta[1], CSP);
  assert.doesNotMatch(HTML, /\sstyle\s*=/i, 'sin atributos style');
  assert.doesNotMatch(HTML, /<style[\s>]/i, 'sin bloques <style>');
  assert.doesNotMatch(HTML, /\son[a-z]+\s*=/i, 'sin manejadores en linea');
  const scripts = [...HTML.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
  // La app (modulo) y la red de seguridad del arranque (script clasico, ver js/arranque.js).
  assert.equal(scripts.length, 2);
  assert.equal(scripts[0][1], ' src="./js/arranque.js" defer');
  assert.match(scripts[1][1], /type="module"/);
  assert.match(scripts[1][1], /src="\.\/js\/app\.js"/);
  for (const script of scripts) assert.equal(script[2].trim(), '', 'el script no lleva codigo en linea');
});

test('index.html: rutas relativas, manifest, iconos y margenes seguros', () => {
  const rutas = [...HTML.matchAll(/\s(?:href|src)="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(rutas.length >= 5);
  for (const ruta of rutas) assert.match(ruta, /^(\.\/|#)/, `ruta relativa: ${ruta}`);
  assert.match(HTML, /<html lang="es">/);
  assert.match(HTML, /<link rel="manifest" href="\.\/manifest\.webmanifest">/);
  assert.match(HTML, /<link rel="apple-touch-icon" href="\.\/icons\/apple-touch-icon\.png">/);
  assert.match(HTML, /<link rel="stylesheet" href="\.\/css\/estilos\.css">/);
  assert.match(HTML, /<meta name="viewport" content="[^"]*viewport-fit=cover[^"]*">/);
  assert.match(HTML, /<meta name="theme-color" /);
  assert.match(HTML, /<meta name="apple-mobile-web-app-capable" content="yes">/);
  for (const pestana of ['hoy', 'plan', 'asignaturas', 'ajustes']) {
    assert.match(HTML, new RegExp(`<a class="pestana" href="#${pestana}" data-pestana="${pestana}">`), `pestana ${pestana}`);
  }
  for (const id of ['vista', 'pestanas', 'sync', 'sync-icono', 'sync-texto', 'avisos', 'titulo-vista', 'saltar']) {
    assert.match(HTML, new RegExp(`id="${id}"`), `id ${id}`);
  }
});

test('codigo de la interfaz: sin innerHTML ni otras vias de inyeccion, e imports relativos', () => {
  assert.ok(VISTAS.includes('modelo.js') && VISTAS.includes('dom.js'));
  const prohibido = /\b(innerHTML|outerHTML|insertAdjacentHTML|document\.write|createContextualFragment|srcdoc)\b|\beval\s*\(|new Function\b|setAttribute\(\s*['"]style['"]|\.cssText\b|setTimeout\(\s*['"`]/;
  for (const partes of FUENTES_UI) {
    const codigo = leer(...partes).split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
    const nombre = partes.join('/');
    assert.doesNotMatch(codigo, prohibido, nombre);
    for (const m of codigo.matchAll(/^\s*import\s[^;]*?from\s+'([^']+)';/gm)) assert.match(m[1], /^\.\.?\//, `${nombre}: import relativo (${m[1]})`);
    assert.doesNotMatch(codigo, /\bimport\s*\(/, `${nombre}: sin imports dinamicos`);
    const urls = [...codigo.matchAll(/https?:\/\/[^\s'"`)]+/g)].map((m) => m[0]);
    // Solo se admiten el enlace para crear el token y el espacio de nombres de SVG (que no es una peticion).
    const permitidas = ['https://github.com/settings/personal-access-tokens/new', 'http://www.w3.org/2000/svg'];
    for (const url of urls) assert.ok(permitidas.includes(url), `${nombre}: URL externa no permitida (${url})`);
    assert.doesNotMatch(codigo, /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/u, `${nombre}: sin emojis`);
  }
});

test('modulos sin DOM: modelo.js y acciones.js no tocan document, window ni localStorage', () => {
  for (const nombre of ['modelo.js', 'acciones.js']) {
    const codigo = leer('js', 'vistas', nombre).split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
    assert.doesNotMatch(codigo, /\b(document|window|localStorage|navigator|location)\b\s*[.[]/, nombre);
    assert.doesNotMatch(codigo, /from '\.\/dom\.js'/, nombre);
  }
  const modeloLimpio = leer('js', 'vistas', 'modelo.js').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
  assert.doesNotMatch(modeloLimpio, /Date\.now\(\)|new Date\(\s*\)/, 'modelo.js: el reloj se pasa como argumento');
});

test('sw.js: el armazon incluye todos los archivos de la interfaz', () => {
  const contexto = vm.createContext({ self: { location: { href: 'https://ejemplo.invalid/app/sw.js' }, addEventListener() {} }, URL });
  vm.runInContext(leer('sw.js'), contexto);
  const armazon = [...vm.runInContext('ARMAZON', contexto)];
  for (const ruta of ['./index.html', './css/estilos.css', './js/app.js', ...VISTAS.map((n) => `./js/vistas/${n}`)]) {
    assert.ok(armazon.includes(ruta), `ARMAZON incluye ${ruta}`);
  }
  // Y al reves: todo lo que importan los modulos de la interfaz esta en el armazon.
  for (const partes of FUENTES_UI) {
    const carpeta = path.posix.join(...partes.slice(0, -1));
    for (const m of leer(...partes).matchAll(/^\s*import\s[^;]*?from\s+'([^']+)';/gm)) {
      const destino = `./${path.posix.normalize(path.posix.join(carpeta, m[1]))}`;
      assert.ok(armazon.includes(destino), `ARMAZON incluye ${destino} (importado por ${partes.join('/')})`);
    }
  }
});

test('estilos: temas claro y oscuro, margenes seguros, menos movimiento y nada externo', () => {
  assert.doesNotMatch(CSS, /@import/);
  assert.doesNotMatch(CSS, /url\(/, 'sin recursos (ni externos ni incrustados)');
  assert.doesNotMatch(CSS, /https?:/);
  assert.match(CSS, /@media \(prefers-color-scheme: dark\)/);
  assert.match(CSS, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(CSS, /--acento: #4f46e5;/i);
  for (const lado of ['top', 'bottom', 'left', 'right']) assert.match(CSS, new RegExp(`env\\(safe-area-inset-${lado}`), lado);
  assert.match(CSS, /:focus-visible/);
  assert.match(CSS, /\[hidden\]\s*\{\s*display: none !important;/);
  assert.match(CSS, /var\(--color-asig\)/);
  assert.match(CSS, /font-family: system-ui/);
  assert.doesNotMatch(CSS, /gradient\(/, 'sin degradados');
  // llaves equilibradas (un descuido aqui deja media hoja de estilos sin aplicar)
  assert.equal(CSS.split('{').length, CSS.split('}').length);
});

test('estilos: todas las clases que usa el codigo estan definidas', () => {
  const definidas = new Set([...CSS.matchAll(/\.(-?[a-z_][a-z0-9_-]*)/gi)].map((m) => m[1]));
  const usadas = new Set();
  for (const m of HTML.matchAll(/class="([^"]+)"/g)) for (const c of m[1].split(/\s+/)) usadas.add(c);
  for (const partes of FUENTES_UI) {
    const codigo = leer(...partes);
    // Literales completos de clase: clase: '...', variantes con ? '...' : '...' y listas clases.push('...').
    for (const m of codigo.matchAll(/clase: ([^\n]*)/g)) {
      for (const lit of m[1].split(/[,}]/)[0].matchAll(/'([a-z0-9 -]+)'/g)) for (const c of lit[1].split(/\s+/)) if (c) usadas.add(c);
    }
    for (const m of codigo.matchAll(/clases\.push\('([a-z0-9-]+)'\)/g)) usadas.add(m[1]);
  }
  // Clases compuestas en plantillas.
  for (const fija of ['hoja', 'boton', 'boton-icono', 'etiqueta', 'aviso', 'icono', 'anillo-svg', 'anillo-fondo', 'anillo-avance', 'sync', 'dia']) usadas.add(fija);
  for (const variante of ['primario', 'secundario', 'suave', 'peligro', 'peligro-suave', 'texto']) usadas.add(`boton-${variante}`);
  for (const tono of ['bien', 'aviso', 'mal']) usadas.add(`etiqueta-${tono}`);
  for (const tono of ['mal', 'aviso']) usadas.add(`aviso-${tono}`);
  for (const estado of ['hecha', 'en-curso']) usadas.add(`tarea-${estado}`);
  // Clases que solo sirven de gancho (sin estilo propio a proposito).
  const ganchos = new Set([
    'vista-hoy', 'vista-plan', 'vista-asignaturas', 'vista-asignatura', 'vista-ajustes', 'inicio',
    'bloques', 'asignatura-elemento', 'dia-semana', 'sync-texto', 'pestana-texto', 'hoja-detalle', 'hoja-cerrar',
    'ajustes-ultima', 'resumen-plan', 'progreso-texto', 'grupo', 'semana', 'tarea', 'formulario', 'campo', 'avance',
  ]);
  const faltan = [...usadas].filter((c) => !definidas.has(c) && !ganchos.has(c)).sort();
  assert.deepEqual(faltan, [], 'clases usadas sin regla en estilos.css');
});

test('repositorio publico: sin rutas del equipo ni datos personales en los archivos de la interfaz', () => {
  const archivos = [['index.html'], ['css', 'estilos.css'], ['tools', 'datos-prueba.mjs'], ['tests', 'ui.test.mjs'], ...FUENTES_UI];
  for (const partes of archivos) {
    const texto = leer(...partes);
    const nombre = partes.join('/');
    assert.doesNotMatch(texto, /[A-Za-z]:\\\\?Users\\\\?|\/Users\/|\/home\/[a-z]/, `${nombre}: sin rutas de usuario`);
    assert.doesNotMatch(texto, /\bghp_[A-Za-z0-9]{20,}|\bgithub_pat_[A-Za-z0-9_]{20,}/, `${nombre}: sin tokens`);
    assert.doesNotMatch(texto, /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[a-z]{2,}/, `${nombre}: sin direcciones de correo`);
  }
});
