// Tests de js/plan-dia.js: plan de hoy estable, dias siguientes, resumen por asignatura,
// progreso para el profesor y una simulacion de 40 dias. Asignaturas inventadas (AAA, BBB…).

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { calcularPlan, progresoParaProfesor, DIAS_PLAN_ANTIGUO, DIAS_ACTIVIDAD } from '../js/plan-dia.js';
import { estadoInicial, registrar, anularRegistros, ponerDia, ajustarTarea, cambiarConfig, PALETA } from '../js/estado.js';
import { validarPlan } from '../js/validar.js';
import { sumarDias, diasEntre } from '../js/fechas.js';

const HOY = '2026-03-02';
const MANANA = '2026-03-03';

// ---------- utilidades de los tests ----------

// Reloj e ids de registro deterministas: cada llamada da un instante y un id nuevos.
function crearContexto() {
  let n = 0;
  const base = Date.UTC(2026, 1, 20, 8, 0, 0);
  return () => {
    n += 1;
    return { id: `r${n}`, ahora: new Date(base + n * 1000) };
  };
}

// Plan normalizado a partir de [id, horas, camposExtra]; pasa por el validador real.
function plan(id, tareas, extra = {}) {
  const r = validarPlan({
    version: 1,
    asignatura: id,
    nombre: `Asignatura ${id}`,
    actualizado: '2026-03-01T10:00:00',
    tareas: tareas.map(([tid, horas, mas]) => ({ id: tid, titulo: `Tarea ${tid} de ${id}`, horas, ...mas })),
    ...extra,
  }, { idEsperado: id });
  assert.ok(r.ok, r.errores.join('\n'));
  return r.plan;
}

function serie(prefijo, n, horas) {
  return Array.from({ length: n }, (_, i) => [`${prefijo}${i + 1}`, Array.isArray(horas) ? horas[i % horas.length] : horas]);
}

function estadoCon(asignaturas, extra = {}) {
  return estadoInicial({ asignaturas, ahora: '2026-02-20T07:00:00.000Z', ...extra });
}

// Escenario base: dos asignaturas con trabajo de sobra para varias semanas.
function escenario() {
  const planes = {
    AAA: plan('AAA', serie('a', 10, 2)),
    BBB: plan('BBB', serie('b', 8, 3)),
  };
  const estado = estadoCon([{ id: 'AAA', examen: '2026-03-22' }, { id: 'BBB', examen: '2026-03-27' }]);
  return { planes, estado, ctx: crearContexto() };
}

const firma = (bloques) => bloques.map((b) => `${b.asignatura}/${b.tarea}:${b.horas}`);
const suma = (lista, campo = 'horas') => lista.reduce((s, x) => s + x[campo], 0);

function horasProximas(calculo, asignatura, tarea) {
  let total = 0;
  for (const d of calculo.proximos) {
    for (const b of d.bloques) {
      if (b.asignatura === asignatura && (tarea === undefined || b.tarea === tarea)) total += b.horas;
    }
  }
  return total;
}

function tipos(calculo, asignatura) {
  return calculo.avisos.filter((a) => a.asignatura === asignatura).map((a) => a.tipo);
}

// ---------- forma del resultado ----------

test('calcularPlan devuelve la forma del contrato', () => {
  const { planes, estado } = escenario();
  const c = calcularPlan({ planes, estado, hoy: HOY });

  for (const clave of ['hoy', 'dia', 'proximos', 'asignaturas', 'orden', 'cargaDiaria', 'factible', 'horasSinPlanificar', 'avisos']) {
    assert.ok(Object.hasOwn(c, clave), `falta ${clave}`);
  }
  assert.equal(c.hoy, HOY);
  assert.deepEqual(c.orden, ['AAA', 'BBB']);
  assert.equal(c.factible, true);
  assert.equal(c.horasSinPlanificar, 0);
  assert.deepEqual(c.sinPlanificar, []);

  for (const clave of ['fecha', 'capacidad', 'libre', 'fijado', 'examenes', 'horasPlanificadas', 'horasHechas', 'bloques', 'extras']) {
    assert.ok(Object.hasOwn(c.dia, clave), `falta dia.${clave}`);
  }
  assert.equal(c.dia.fecha, HOY);
  assert.equal(c.dia.capacidad, 8);
  assert.equal(c.dia.libre, false);
  assert.equal(c.dia.fijado, false);
  assert.ok(c.dia.bloques.length > 0);
  assert.equal(c.dia.horasPlanificadas, suma(c.dia.bloques));
  assert.equal(c.dia.horasHechas, 0);
  assert.deepEqual(c.dia.extras, []);
  for (const b of c.dia.bloques) {
    for (const clave of ['asignatura', 'tarea', 'titulo', 'tema', 'tipo', 'notas', 'horas', 'antes', 'total', 'final', 'horasHoy', 'hecho']) {
      assert.ok(Object.hasOwn(b, clave), `falta bloque.${clave}`);
    }
    assert.equal(b.titulo, `Tarea ${b.tarea} de ${b.asignatura}`);
    assert.equal(b.hecho, false);
    assert.equal(b.horasHoy, 0);
    assert.equal(b.pendiente, b.horas);
  }

  // Dias siguientes: de manana al ultimo examen, sin saltos
  assert.equal(c.proximos[0].fecha, MANANA);
  assert.equal(c.proximos.at(-1).fecha, '2026-03-27');
  c.proximos.forEach((d, i) => {
    assert.equal(d.fecha, sumarDias(MANANA, i));
    for (const clave of ['fecha', 'capacidad', 'libre', 'fijado', 'examenes', 'horas', 'bloques']) {
      assert.ok(Object.hasOwn(d, clave), `falta proximos.${clave}`);
    }
    assert.equal(d.horas, suma(d.bloques));
  });
  assert.deepEqual(c.proximos.find((d) => d.fecha === '2026-03-22').examenes, ['AAA']);

  const a = c.asignaturas.AAA;
  for (const clave of ['id', 'nombre', 'color', 'examen', 'diasHastaExamen', 'tienePlan', 'erroresPlan', 'horasTotales', 'horasHechas',
    'horasRestantes', 'horasSinPlanificar', 'finPrevisto', 'colchonDias', 'estado', 'actualizado', 'diasSinActualizar', 'notas']) {
    assert.ok(Object.hasOwn(a, clave), `falta asignaturas.AAA.${clave}`);
  }
  assert.equal(a.id, 'AAA');
  assert.equal(a.nombre, 'Asignatura AAA');
  assert.equal(a.color, PALETA[0]);
  assert.equal(c.asignaturas.BBB.color, PALETA[1]);
  assert.equal(a.examen, '2026-03-22');
  assert.equal(a.diasHastaExamen, 20);
  assert.equal(a.tienePlan, true);
  assert.deepEqual(a.erroresPlan, []);
  assert.equal(a.horasTotales, 20);
  assert.equal(a.horasHechas, 0);
  assert.equal(a.horasRestantes, 20);
  assert.equal(a.actualizado, '2026-03-01T10:00:00');
  assert.equal(a.diasSinActualizar, 1);
  assert.ok(a.finPrevisto > HOY && a.finPrevisto < a.examen);

  // Todo el trabajo esta repartido entre hoy y los dias siguientes
  assert.equal(suma(c.dia.bloques) + suma(c.proximos), 20 + 24);
});

test('calcularPlan es determinista y no modifica sus argumentos', () => {
  const { planes, estado, ctx } = escenario();
  const e = registrar(estado, { asignatura: 'AAA', tarea: 'a1', fecha: HOY, horas: 1 }, ctx());
  const copiaPlanes = structuredClone(planes);
  const copiaEstado = structuredClone(e);
  const uno = calcularPlan({ planes, estado: e, hoy: HOY });
  const dos = calcularPlan({ planes, estado: e, hoy: HOY });
  assert.deepEqual(uno, dos);
  assert.deepEqual(planes, copiaPlanes);
  assert.deepEqual(e, copiaEstado);
});

test('«hoy» se puede deducir de «ahora»; sin ninguno de los dos, lanza', () => {
  const { planes, estado } = escenario();
  const c = calcularPlan({ planes, estado, ahora: new Date(2026, 2, 2, 23, 30) });
  assert.equal(c.hoy, HOY);
  assert.deepEqual(c, calcularPlan({ planes, estado, hoy: HOY }));
  assert.throws(() => calcularPlan({ planes, estado }), TypeError);
  assert.throws(() => calcularPlan({ planes, estado, hoy: '2026-02-30' }), TypeError);
});

test('sin estado o sin asignaturas devuelve un plan vacio', () => {
  for (const estado of [null, undefined, {}, estadoCon([])]) {
    const c = calcularPlan({ planes: {}, estado, hoy: HOY });
    assert.deepEqual(c.orden, []);
    assert.deepEqual(c.asignaturas, {});
    assert.deepEqual(c.dia.bloques, []);
    assert.deepEqual(c.proximos, []);
    assert.deepEqual(c.avisos, []);
    assert.equal(c.factible, true);
  }
});

// ---------- plan de hoy estable ----------

test('la lista de hoy no cambia al ir registrando horas a lo largo del dia', () => {
  let { planes, estado, ctx } = escenario();
  const inicial = calcularPlan({ planes, estado, hoy: HOY });
  const lista = firma(inicial.dia.bloques);
  assert.ok(lista.length >= 2);
  const comprobar = (texto) => {
    const c = calcularPlan({ planes, estado, hoy: HOY });
    assert.deepEqual(firma(c.dia.bloques), lista, texto);
    assert.equal(c.dia.horasPlanificadas, inicial.dia.horasPlanificadas, texto);
    return c;
  };

  const [primero, segundo] = inicial.dia.bloques;
  estado = registrar(estado, { asignatura: primero.asignatura, tarea: primero.tarea, fecha: HOY, horas: 0.5 }, ctx());
  comprobar('tras media hora del primer bloque');
  estado = registrar(estado, { asignatura: primero.asignatura, tarea: primero.tarea, fecha: HOY, horas: primero.horas - 0.5 }, ctx());
  comprobar('tras terminar el primer bloque');
  estado = registrar(estado, { asignatura: segundo.asignatura, tarea: segundo.tarea, fecha: HOY, horas: segundo.horas + 1 }, ctx());
  comprobar('tras pasarse de horas en el segundo');
  estado = registrar(estado, { asignatura: 'AAA', tarea: 'a9', fecha: HOY, horas: 2 }, ctx());
  comprobar('tras trabajar en una tarea que hoy no tocaba');
  estado = registrar(estado, { asignatura: 'BBB', tarea: 'b7', fecha: HOY, horas: 0, completa: true }, ctx());
  const fin = comprobar('tras marcar completa otra tarea');
  assert.ok(fin.dia.bloques.every((b) => b.hecho || b.tarea !== primero.tarea));
});

test('un bloque pasa a hecho al registrar sus horas o al marcar la tarea completa', () => {
  let { planes, estado, ctx } = escenario();
  const inicial = calcularPlan({ planes, estado, hoy: HOY });
  const [uno, dos] = inicial.dia.bloques;
  assert.ok(uno.horas >= 1);
  const bloque = (c, b) => c.dia.bloques.find((x) => x.asignatura === b.asignatura && x.tarea === b.tarea);

  // Parte de las horas: sigue pendiente
  estado = registrar(estado, { asignatura: uno.asignatura, tarea: uno.tarea, fecha: HOY, horas: 0.5 }, ctx());
  let c = calcularPlan({ planes, estado, hoy: HOY });
  assert.equal(bloque(c, uno).hecho, false);
  assert.equal(bloque(c, uno).horasHoy, 0.5);
  assert.equal(bloque(c, uno).pendiente, uno.horas - 0.5);
  assert.equal(c.dia.horasHechas, 0.5);

  // El resto: hecho
  estado = registrar(estado, { asignatura: uno.asignatura, tarea: uno.tarea, fecha: HOY, horas: uno.horas - 0.5 }, ctx());
  c = calcularPlan({ planes, estado, hoy: HOY });
  assert.equal(bloque(c, uno).hecho, true);
  assert.equal(bloque(c, uno).horasHoy, uno.horas);
  assert.equal(bloque(c, uno).pendiente, 0);
  assert.equal(bloque(c, dos).hecho, false);

  // Marcar la tarea completa con menos horas de las del bloque: hecho tambien
  estado = registrar(estado, { asignatura: dos.asignatura, tarea: dos.tarea, fecha: HOY, horas: 0.5, completa: true }, ctx());
  c = calcularPlan({ planes, estado, hoy: HOY });
  assert.equal(bloque(c, dos).hecho, true);
  assert.equal(bloque(c, dos).horasHoy, 0.5);
  assert.equal(c.dia.horasHechas, uno.horas + 0.5);
  assert.equal(c.dia.horasPendientes, suma(c.dia.bloques.filter((b) => !b.hecho), 'pendiente'));

  // Anular los registros de hoy lo devuelve a pendiente
  estado = anularRegistros(estado, { asignatura: dos.asignatura, tarea: dos.tarea, fecha: HOY }, ctx());
  c = calcularPlan({ planes, estado, hoy: HOY });
  assert.equal(bloque(c, dos).hecho, false);
  assert.equal(bloque(c, dos).horasHoy, 0);
  assert.equal(bloque(c, uno).hecho, true);
});

test('las horas registradas otro dia no dan por hecho el bloque de hoy', () => {
  let { planes, estado, ctx } = escenario();
  estado = registrar(estado, { asignatura: 'AAA', tarea: 'a1', fecha: '2026-03-01', horas: 1 }, ctx());
  const c = calcularPlan({ planes, estado, hoy: HOY });
  const b = c.dia.bloques.find((x) => x.asignatura === 'AAA' && x.tarea === 'a1');
  assert.ok(b, 'a1 sigue en el plan de hoy con la hora que le queda');
  assert.equal(b.total, 1);
  assert.equal(b.horas, 1);
  assert.equal(b.hecho, false);
  assert.equal(b.horasHoy, 0);
  assert.equal(b.horasDedicadas, 1);
  assert.equal(b.horasTarea, 2);
  assert.equal(c.asignaturas.AAA.horasHechas, 1);
  assert.equal(c.asignaturas.AAA.horasRestantes, 19);
});

// ---------- trabajo fuera del plan y dias siguientes ----------

test('con el plan de hoy cumplido, el trabajo de fuera del plan aparece en extras y reduce los dias siguientes', () => {
  let { planes, estado, ctx } = escenario();
  const inicio = calcularPlan({ planes, estado, hoy: HOY });
  for (const b of inicio.dia.bloques) estado = registrar(estado, { asignatura: b.asignatura, tarea: b.tarea, fecha: HOY, horas: b.horas }, ctx());
  const antes = calcularPlan({ planes, estado, hoy: HOY });
  const hechasHoy = suma(inicio.dia.bloques);
  assert.ok(antes.dia.bloques.every((b) => b.hecho));
  assert.ok(!antes.dia.bloques.some((b) => b.tarea === 'a8'), 'a8 no toca hoy');
  assert.equal(horasProximas(antes, 'AAA', 'a8'), 2);
  const totalAntes = suma(antes.proximos);
  const restantesAntes = antes.asignaturas.AAA.horasRestantes;

  estado = registrar(estado, { asignatura: 'AAA', tarea: 'a8', fecha: HOY, horas: 1.5 }, ctx());
  const c = calcularPlan({ planes, estado, hoy: HOY });
  assert.deepEqual(firma(c.dia.bloques), firma(antes.dia.bloques));
  assert.ok(c.dia.bloques.every((b) => b.anadido === false && b.exceso === 0));
  assert.equal(c.dia.extras.length, 1);
  const extra = c.dia.extras[0];
  assert.equal(extra.asignatura, 'AAA');
  assert.equal(extra.tarea, 'a8');
  assert.equal(extra.titulo, 'Tarea a8 de AAA');
  assert.equal(extra.horas, 1.5);
  assert.equal(c.dia.horasHechas, hechasHoy + 1.5);

  // Los dias siguientes llevan justo esas horas de menos, y son de esa tarea
  assert.equal(horasProximas(c, 'AAA', 'a8'), 0.5);
  assert.equal(suma(c.proximos), totalAntes - 1.5);
  assert.equal(horasProximas(c, 'BBB'), horasProximas(antes, 'BBB'));
  assert.equal(c.asignaturas.AAA.horasRestantes, restantesAntes - 1.5);

  // Marcar completa una tarea que no tocaba: tambien en extras, y desaparece de los dias siguientes
  estado = registrar(estado, { asignatura: 'BBB', tarea: 'b8', fecha: HOY, horas: 0, completa: true }, ctx());
  const d = calcularPlan({ planes, estado, hoy: HOY });
  assert.deepEqual(d.dia.extras.map((x) => `${x.asignatura}/${x.tarea}:${x.horas}:${x.completa}`), ['AAA/a8:1.5:false', 'BBB/b8:0:true']);
  assert.equal(horasProximas(d, 'BBB', 'b8'), 0);
  assert.equal(horasProximas(d, 'BBB'), horasProximas(antes, 'BBB') - 3);
});

// Regresion (revision de la interfaz): recalcular a mitad del dia no puede ignorar lo ya hecho hoy.
test('lo trabajado hoy fuera del plan, con bloques aun pendientes, ocupa su sitio: entra en la lista como hecho y lo pendiente se recorta', () => {
  let { planes, estado, ctx } = escenario();
  const antes = calcularPlan({ planes, estado, hoy: HOY });
  const planHoy = suma(antes.dia.bloques);
  assert.ok(!antes.dia.bloques.some((b) => b.tarea === 'a8'));
  const totalAntes = planHoy + suma(antes.proximos);

  estado = registrar(estado, { asignatura: 'AAA', tarea: 'a8', fecha: HOY, horas: 1.5 }, ctx());
  const c = calcularPlan({ planes, estado, hoy: HOY });
  // a8 esta en la lista de hoy, como bloque hecho, y nada va a extras
  const a8 = c.dia.bloques.find((b) => b.tarea === 'a8');
  assert.ok(a8, 'a8 entra en la lista de hoy');
  assert.equal(a8.hecho, true);
  assert.equal(a8.anadido, true);
  assert.equal(a8.horas, 1.5);
  assert.equal(a8.pendiente, 0);
  assert.deepEqual(c.dia.extras, []);
  // Hoy no hay mas horas que antes: lo pendiente ha cedido 1,5 h
  assert.equal(suma(c.dia.bloques), planHoy);
  assert.equal(c.dia.horasPendientes, planHoy - 1.5);
  assert.equal(c.dia.horasHechas, 1.5);
  for (const b of c.dia.bloques) assert.equal(b.hecho, b.pendiente === 0);
  // Nada se pierde: lo recortado pasa a los dias siguientes
  assert.equal(c.dia.horasPendientes + suma(c.proximos), totalAntes - 1.5);
  assert.equal(c.horasSinPlanificar, 0);

  // Marcar los bloques que quedan no cambia la lista
  const lista = firma(c.dia.bloques);
  for (const b of c.dia.bloques.filter((x) => !x.hecho)) {
    estado = registrar(estado, { asignatura: b.asignatura, tarea: b.tarea, fecha: HOY, horas: b.pendiente }, ctx());
    assert.deepEqual(firma(calcularPlan({ planes, estado, hoy: HOY }).dia.bloques), lista);
  }
  const fin = calcularPlan({ planes, estado, hoy: HOY });
  assert.ok(fin.dia.bloques.every((b) => b.hecho));
  assert.equal(fin.dia.horasPendientes, 0);
  assert.equal(fin.dia.horasHechas, planHoy);
});

test('pedir mas tiempo o cambiar las horas a mitad del dia conserva lo hecho hoy y no anade trabajo de mas', () => {
  let { planes, estado, ctx } = escenario();
  const inicio = calcularPlan({ planes, estado, hoy: HOY });
  const planHoy = suma(inicio.dia.bloques);
  // Se hacen todos los bloques de hoy menos el ultimo
  const hechos = inicio.dia.bloques.slice(0, -1);
  for (const b of hechos) estado = registrar(estado, { asignatura: b.asignatura, tarea: b.tarea, fecha: HOY, horas: b.horas }, ctx());
  const horasHechas = suma(hechos);
  const comprobar = (c, donde, aMedias = null) => {
    for (const b of hechos) {
      const hoy = c.dia.bloques.find((x) => x.asignatura === b.asignatura && x.tarea === b.tarea);
      assert.ok(hoy, `${donde}: ${b.tarea} sigue en la lista de hoy`);
      assert.equal(hoy.horasHoy, b.horas, `${donde}: ${b.tarea} conserva sus horas de hoy`);
      if (b.tarea !== aMedias) assert.equal(hoy.hecho, true, `${donde}: ${b.tarea} sigue hecho`);
    }
    assert.deepEqual(c.dia.extras, [], `${donde}: nada pasa a extras`);
    assert.equal(c.dia.horasHechas, horasHechas, donde);
    const delPlan = calcularPlan({ planes, estado: sinRegistrosDeHoy(c.estado), hoy: HOY });
    assert.ok(suma(c.dia.bloques) <= Math.max(suma(delPlan.dia.bloques), horasHechas), `${donde}: hoy no crece por encima del plan`);
    for (const b of c.dia.bloques) assert.equal(b.hecho, b.pendiente === 0, donde);
  };
  const sinRegistrosDeHoy = (e) => {
    let limpio = e;
    for (const b of hechos) limpio = anularRegistros(limpio, { asignatura: b.asignatura, tarea: b.tarea, fecha: HOY }, { ahora: '2026-03-02T23:00:00.000Z' });
    return limpio;
  };

  // (a) mas tiempo para una tarea que hoy no se ha tocado
  const conExtra = ajustarTarea(estado, { asignatura: 'AAA', tarea: 'a9', extraHoras: 3 }, ctx());
  comprobar({ ...calcularPlan({ planes, estado: conExtra, hoy: HOY }), estado: conExtra }, 'mas tiempo');
  // (b) mas tiempo para una de las tareas hechas hoy (deja de estar agotada)
  const primero = hechos[0];
  const conExtraHecha = ajustarTarea(estado, { asignatura: primero.asignatura, tarea: primero.tarea, extraHoras: 1 }, ctx());
  // (su bloque de hoy puede quedar «a medias», pero sigue en la lista con lo que lleva hecho)
  comprobar({ ...calcularPlan({ planes, estado: conExtraHecha, hoy: HOY }), estado: conExtraHecha }, 'mas tiempo a una hecha', primero.tarea);
  // (c) subir y bajar las horas al dia
  for (const horasMin of [6, 7, 3]) {
    const conHoras = cambiarConfig(estado, { horasMin }, ctx());
    const c = calcularPlan({ planes, estado: conHoras, hoy: HOY });
    comprobar({ ...c, estado: conHoras }, `horasMin ${horasMin}`);
    assert.ok(c.dia.horasPendientes <= Math.max(0, horasMin - horasHechas), `horasMin ${horasMin}: lo pendiente cabe en lo que queda del día`);
  }
  // (d) fijar hoy menos horas de las ya hechas: no queda nada pendiente
  const corto = ponerDia(estado, HOY, 1, ctx());
  const c = calcularPlan({ planes, estado: corto, hoy: HOY });
  assert.equal(c.dia.horasPendientes, 0);
  assert.equal(c.dia.horasHechas, horasHechas);
  assert.ok(planHoy > 1);
});

test('adelantar la continuacion de una tarea con bloque hoy queda como exceso de ese bloque', () => {
  let planes = { AAA: plan('AAA', [['larga', 12], ['corta', 2]]) };
  let estado = estadoCon([{ id: 'AAA', examen: '2026-03-20' }]);
  const ctx = crearContexto();
  const antes = calcularPlan({ planes, estado, hoy: HOY });
  const bloque = antes.dia.bloques.find((b) => b.tarea === 'larga');
  assert.ok(bloque && bloque.horas < 12);
  // Se hace el bloque de hoy y, ademas, una hora mas de la misma tarea
  for (const b of antes.dia.bloques) estado = registrar(estado, { asignatura: 'AAA', tarea: b.tarea, fecha: HOY, horas: b.horas }, ctx());
  estado = registrar(estado, { asignatura: 'AAA', tarea: 'larga', fecha: HOY, horas: 1 }, ctx());
  const c = calcularPlan({ planes, estado, hoy: HOY });
  assert.deepEqual(firma(c.dia.bloques), firma(antes.dia.bloques));
  const hoy = c.dia.bloques.find((b) => b.tarea === 'larga');
  assert.equal(hoy.hecho, true);
  assert.equal(hoy.exceso, 1);
  assert.equal(hoy.horasHoy, bloque.horas + 1);
  assert.deepEqual(c.dia.extras, []);
});

test('pasarse de horas en un bloque de hoy descuenta el resto de la tarea de los dias siguientes', () => {
  let planes = { AAA: plan('AAA', [['largo', 12], ['corto', 2]]) };
  let estado = estadoCon([{ id: 'AAA', examen: '2026-03-20' }]);
  const ctx = crearContexto();
  const antes = calcularPlan({ planes, estado, hoy: HOY });
  const b = antes.dia.bloques[0];
  assert.equal(b.tarea, 'largo');
  assert.ok(b.horas < 12);
  assert.equal(horasProximas(antes, 'AAA', 'largo'), 12 - b.horas);

  estado = registrar(estado, { asignatura: 'AAA', tarea: 'largo', fecha: HOY, horas: b.horas + 2 }, ctx());
  const c = calcularPlan({ planes, estado, hoy: HOY });
  assert.equal(c.dia.bloques[0].hecho, true);
  assert.equal(c.dia.bloques[0].horasHoy, b.horas + 2);
  assert.deepEqual(c.dia.extras, []);
  assert.equal(horasProximas(c, 'AAA', 'largo'), 12 - b.horas - 2);
  // antes/total de los bloques siguientes siguen la cuenta de lo que queda
  const siguiente = c.proximos.flatMap((d) => d.bloques).find((x) => x.tarea === 'largo');
  assert.equal(siguiente.antes, 0);
  assert.equal(siguiente.total, 12 - b.horas - 2);
});

test('cumplir el plan de hoy deja los dias siguientes como estaban', () => {
  let { planes, estado, ctx } = escenario();
  const antes = calcularPlan({ planes, estado, hoy: HOY });
  for (const b of antes.dia.bloques) {
    estado = registrar(estado, { asignatura: b.asignatura, tarea: b.tarea, fecha: HOY, horas: b.horas }, ctx());
  }
  const despues = calcularPlan({ planes, estado, hoy: HOY });
  assert.ok(despues.dia.bloques.every((b) => b.hecho));
  assert.equal(despues.dia.horasPendientes, 0);
  assert.deepEqual(despues.proximos.map((d) => firma(d.bloques)), antes.proximos.map((d) => firma(d.bloques)));
  // … y al dia siguiente toca lo que estaba previsto
  const manana = calcularPlan({ planes, estado, hoy: MANANA });
  assert.deepEqual(firma(manana.dia.bloques), firma(antes.proximos[0].bloques));
});

// ---------- dia libre ----------

test('marcar hoy como dia libre vacia el plan de hoy y recoloca lo demas', () => {
  let { planes, estado, ctx } = escenario();
  const antes = calcularPlan({ planes, estado, hoy: HOY });
  const pendiente = suma(antes.dia.bloques) + suma(antes.proximos);

  const libre = ponerDia(estado, HOY, 0, ctx());
  const c = calcularPlan({ planes, estado: libre, hoy: HOY });
  assert.deepEqual(c.dia.bloques, []);
  assert.equal(c.dia.libre, true);
  assert.equal(c.dia.fijado, true);
  assert.equal(c.dia.capacidad, 0);
  assert.equal(c.dia.horasPlanificadas, 0);
  // Nada se pierde: todo pasa a los dias siguientes, empezando manana por lo que tocaba hoy
  assert.equal(suma(c.proximos), pendiente);
  assert.equal(c.factible, true);
  assert.ok(c.proximos[0].bloques.length > 0);
  const tareasHoy = new Set(antes.dia.bloques.map((b) => `${b.asignatura}/${b.tarea}`));
  assert.ok(c.proximos[0].bloques.some((b) => tareasHoy.has(`${b.asignatura}/${b.tarea}`)));
  for (const id of ['AAA', 'BBB']) {
    assert.equal(c.asignaturas[id].horasRestantes, antes.asignaturas[id].horasRestantes);
    assert.equal(c.asignaturas[id].horasSinPlanificar, 0);
  }

  // Lo trabajado antes de marcar el dia libre queda como extra y se descuenta
  const conTrabajo = registrar(libre, { asignatura: 'AAA', tarea: 'a1', fecha: HOY, horas: 1 }, ctx());
  const d = calcularPlan({ planes, estado: conTrabajo, hoy: HOY });
  assert.deepEqual(d.dia.bloques, []);
  assert.deepEqual(d.dia.extras.map((x) => `${x.tarea}:${x.horas}`), ['a1:1']);
  assert.equal(suma(d.proximos), pendiente - 1);

  // Volver al valor normal recupera el plan de antes
  const normal = ponerDia(libre, HOY, null, ctx());
  const e = calcularPlan({ planes, estado: normal, hoy: HOY });
  assert.equal(e.dia.libre, false);
  assert.equal(e.dia.fijado, false);
  assert.deepEqual(firma(e.dia.bloques), firma(antes.dia.bloques));
});

test('un dia libre futuro queda vacio y el trabajo se reparte en los demas', () => {
  const { planes, estado, ctx } = escenario();
  const antes = calcularPlan({ planes, estado, hoy: HOY });
  const fecha = '2026-03-05';
  assert.ok(antes.proximos.find((d) => d.fecha === fecha).bloques.length > 0);
  const c = calcularPlan({ planes, estado: ponerDia(estado, fecha, 0, ctx()), hoy: HOY });
  const dia = c.proximos.find((d) => d.fecha === fecha);
  assert.deepEqual(dia.bloques, []);
  assert.equal(dia.libre, true);
  assert.equal(dia.fijado, true);
  assert.equal(dia.capacidad, 0);
  assert.equal(suma(c.dia.bloques) + suma(c.proximos), 44);
  assert.equal(c.factible, true);
});

test('fijar las horas de hoy cambia la capacidad sin marcar el dia como libre', () => {
  const { planes, estado, ctx } = escenario();
  const c = calcularPlan({ planes, estado: ponerDia(estado, HOY, 2, ctx()), hoy: HOY });
  assert.equal(c.dia.capacidad, 2);
  assert.equal(c.dia.fijado, true);
  assert.equal(c.dia.libre, false);
  assert.ok(c.dia.horasPlanificadas <= 2);
  assert.equal(suma(c.dia.bloques) + suma(c.proximos), 44);
});

test('un dia libre la vispera del examen deja sin sitio lo que quedaba, y se avisa', () => {
  const estado = estadoCon([{ id: 'AAA', examen: MANANA }, { id: 'BBB', examen: '2026-03-20' }]);
  const planes = { AAA: plan('AAA', [['repaso', 3, { ventana_final_dias: 1 }]]), BBB: plan('BBB', serie('b', 4, 2)) };
  const normal = calcularPlan({ planes, estado, hoy: HOY });
  assert.ok(normal.dia.bloques.some((b) => b.asignatura === 'AAA' && b.final));
  assert.equal(normal.asignaturas.AAA.horasSinPlanificar, 0);

  const c = calcularPlan({ planes, estado: ponerDia(estado, HOY, 0, crearContexto()()), hoy: HOY });
  assert.deepEqual(c.dia.bloques, []);
  assert.equal(c.asignaturas.AAA.estado, 'no-cabe');
  assert.equal(c.asignaturas.AAA.horasSinPlanificar, 3);
  assert.deepEqual(c.sinPlanificar, [{ asignatura: 'AAA', tarea: 'repaso', titulo: 'Tarea repaso de AAA', horas: 3 }]);
  assert.deepEqual(tipos(c, 'AAA'), ['no-cabe']);
  // la otra asignatura se recoloca sin problema
  assert.equal(horasProximas(c, 'BBB'), 8);
  assert.equal(c.asignaturas.BBB.horasSinPlanificar, 0);
});

test('un registro con fecha posterior a hoy no descuadra el plan', () => {
  let { planes, estado, ctx } = escenario();
  const antes = calcularPlan({ planes, estado, hoy: HOY });
  const b = antes.dia.bloques[0];
  // toda la tarea consta como hecha manana (reloj de otro dispositivo adelantado)
  estado = registrar(estado, { asignatura: b.asignatura, tarea: b.tarea, fecha: MANANA, horas: b.total }, ctx());
  const c = calcularPlan({ planes, estado, hoy: HOY });
  assert.deepEqual(firma(c.dia.bloques), firma(antes.dia.bloques));
  const hoy = c.dia.bloques[0];
  assert.equal(hoy.hecho, true);
  assert.equal(hoy.pendiente, 0);
  assert.equal(hoy.horasHoy, 0);
  assert.equal(c.dia.horasHechas, 0);
  assert.equal(horasProximas(c, b.asignatura, b.tarea), 0);
  const a = c.asignaturas[b.asignatura];
  assert.equal(a.horasHechas + a.horasRestantes, a.horasTotales);
  const planificadas = suma(c.dia.bloques.filter((x) => x.asignatura === b.asignatura), 'pendiente') + horasProximas(c, b.asignatura);
  assert.equal(planificadas, a.horasRestantes);
});

// ---------- cambio de dia ----------

test('al cambiar de dia sin haber cumplido, lo pendiente reaparece', () => {
  let { planes, estado, ctx } = escenario();
  const ayer = calcularPlan({ planes, estado, hoy: HOY });
  const [hecho, ...sinHacer] = ayer.dia.bloques;
  assert.ok(sinHacer.length > 0);
  estado = registrar(estado, { asignatura: hecho.asignatura, tarea: hecho.tarea, fecha: HOY, horas: hecho.horas }, ctx());
  // de otro bloque solo se hace media hora
  const medio = sinHacer[0];
  estado = registrar(estado, { asignatura: medio.asignatura, tarea: medio.tarea, fecha: HOY, horas: 0.5 }, ctx());

  const hoy = calcularPlan({ planes, estado, hoy: MANANA });
  assert.equal(hoy.hoy, MANANA);
  assert.equal(hoy.dia.horasHechas, 0);
  assert.deepEqual(hoy.dia.extras, []);
  // Lo que no se hizo vuelve a estar planificado, entero
  const total = (a, t) => suma(hoy.dia.bloques.filter((b) => b.asignatura === a && b.tarea === t)) + horasProximas(hoy, a, t);
  assert.equal(total(medio.asignatura, medio.tarea), medio.total - 0.5);
  for (const b of sinHacer.slice(1)) assert.equal(total(b.asignatura, b.tarea), b.total);
  assert.equal(total(hecho.asignatura, hecho.tarea), hecho.total - hecho.horas);
  // … y lo primero que toca de esa asignatura es lo que quedo a medias
  const primero = hoy.dia.bloques.find((b) => b.asignatura === medio.asignatura)
    ?? hoy.proximos.flatMap((d) => d.bloques).find((b) => b.asignatura === medio.asignatura);
  assert.equal(primero.tarea, medio.tarea);
  assert.equal(primero.hecho, false);
  assert.equal(primero.horasHoy, 0);
  assert.equal(suma(hoy.dia.bloques) + suma(hoy.proximos), 44 - hecho.horas - 0.5);
  assert.equal(hoy.factible, true);
});

// ---------- planes ausentes o con errores ----------

test('una asignatura sin plan o con plan invalido no rompe nada y genera aviso', () => {
  const estado = estadoCon([
    { id: 'AAA', examen: '2026-03-22' },
    { id: 'BBB', examen: '2026-03-24' },
    { id: 'CCC', examen: '2026-03-25' },
    { id: 'DDD', examen: '2026-03-26' },
    { id: 'EEE', examen: '2026-03-27' },
  ]);
  const malo = validarPlan({ version: 1, asignatura: 'CCC', tareas: [{ id: 'Mal Id', titulo: 'x', horas: -1 }] }, { idEsperado: 'CCC' });
  assert.equal(malo.ok, false);
  const bueno = plan('AAA', serie('a', 5, 2));
  const planes = {
    AAA: bueno,                                                            // plan normalizado, tal cual
    // BBB: no hay archivo
    CCC: { plan: malo.plan, errores: malo.errores, avisos: malo.avisos, anterior: false },   // entrada de datos.js sin plan
    DDD: { plan: plan('DDD', serie('d', 3, 2)), errores: ['Tarea 2: falta el campo "horas".'], avisos: [], anterior: true },
    EEE: 42,                                                               // basura
  };
  const c = calcularPlan({ planes, estado, hoy: HOY });

  assert.equal(c.asignaturas.AAA.estado, 'bien');
  assert.deepEqual(tipos(c, 'AAA'), []);

  for (const id of ['BBB', 'EEE']) {
    assert.equal(c.asignaturas[id].tienePlan, false);
    assert.equal(c.asignaturas[id].estado, 'sin-plan');
    assert.equal(c.asignaturas[id].nombre, id);
    assert.equal(c.asignaturas[id].horasTotales, 0);
    assert.equal(c.asignaturas[id].actualizado, null);
    assert.equal(c.asignaturas[id].diasSinActualizar, null);
    assert.deepEqual(tipos(c, id), ['sin-plan']);
  }

  assert.equal(c.asignaturas.CCC.tienePlan, false);
  assert.equal(c.asignaturas.CCC.estado, 'sin-plan');
  assert.deepEqual(c.asignaturas.CCC.erroresPlan, malo.errores);
  assert.deepEqual(tipos(c, 'CCC'), ['plan-con-errores']);

  // Plan nuevo con errores: se sigue usando el anterior, avisando
  assert.equal(c.asignaturas.DDD.tienePlan, true);
  assert.equal(c.asignaturas.DDD.horasTotales, 6);
  assert.equal(c.asignaturas.DDD.erroresPlan.length, 1);
  assert.deepEqual(tipos(c, 'DDD'), ['plan-con-errores']);
  assert.match(c.avisos.find((a) => a.asignatura === 'DDD').texto, /anterior/);

  // Solo se planifican las que tienen plan, y los examenes de todas cuentan en el calendario
  const bloques = [...c.dia.bloques, ...c.proximos.flatMap((d) => d.bloques)];
  assert.deepEqual([...new Set(bloques.map((b) => b.asignatura))].sort(), ['AAA', 'DDD']);
  assert.equal(suma(bloques), 16);
  assert.deepEqual(c.proximos.find((d) => d.fecha === '2026-03-24').examenes, ['BBB']);
  assert.equal(c.proximos.find((d) => d.fecha === '2026-03-24').capacidad, 3);
  assert.equal(c.proximos.at(-1).fecha, '2026-03-27');
  assert.equal(c.factible, true);
  // Los avisos van en el orden de la config
  assert.deepEqual(c.avisos.map((a) => a.asignatura), ['BBB', 'CCC', 'DDD', 'EEE']);
  for (const a of c.avisos) assert.ok(typeof a.texto === 'string' && a.texto.includes(a.asignatura));
});

test('entradas raras en «planes» no hacen lanzar', () => {
  const estado = estadoCon([{ id: 'AAA', examen: '2026-03-22' }, { id: 'BBB', examen: '2026-03-23' }]);
  const raros = [
    undefined, null, [], 'x',
    { AAA: null, BBB: [] },
    { AAA: { tareas: 'no es una lista' }, BBB: { plan: { tareas: null }, errores: 'x' } },
    { AAA: { asignatura: 'AAA', tareas: [null, 7, { id: 'a1' }, { id: 'a1', horas: 2 }, { id: 'a1', horas: 3 }, { horas: 2 }, { id: 'a2', horas: Infinity }] } },
  ];
  for (const planes of raros) {
    const c = calcularPlan({ planes, estado, hoy: HOY });
    assert.deepEqual(c.orden, ['AAA', 'BBB']);
    assert.equal(c.asignaturas.BBB.estado, 'sin-plan');
  }
  // En el ultimo caso solo vale la primera tarea a1 con horas
  const c = calcularPlan({ planes: raros.at(-1), estado, hoy: HOY });
  assert.equal(c.asignaturas.AAA.horasTotales, 2);
  assert.equal(suma(c.dia.bloques) + suma(c.proximos), 2);
});

test('un plan sin tareas cuenta como sin plan', () => {
  const estado = estadoCon([{ id: 'AAA', examen: '2026-03-22' }]);
  const c = calcularPlan({ planes: { AAA: plan('AAA', []) }, estado, hoy: HOY });
  assert.equal(c.asignaturas.AAA.tienePlan, true);
  assert.equal(c.asignaturas.AAA.estado, 'sin-plan');
  assert.deepEqual(tipos(c, 'AAA'), ['sin-plan']);
});

test('los planes de asignaturas que no estan en la config se ignoran', () => {
  const estado = estadoCon([{ id: 'AAA', examen: '2026-03-22' }]);
  const c = calcularPlan({ planes: { AAA: plan('AAA', serie('a', 2, 2)), ZZZ: plan('ZZZ', serie('z', 9, 4)) }, estado, hoy: HOY });
  assert.deepEqual(Object.keys(c.asignaturas), ['AAA']);
  assert.equal(suma(c.dia.bloques) + suma(c.proximos), 4);
});

// ---------- tareas hechas por el profesor y horas extra ----------

test('las tareas marcadas como hechas por el profesor desaparecen', () => {
  const estado = estadoCon([{ id: 'AAA', examen: '2026-03-22' }]);
  const pendientes = { AAA: plan('AAA', [['a1', 2], ['a2', 3], ['a3', 2], ['a4', 1.5]]) };
  const conHechas = { AAA: plan('AAA', [['a1', 2, { estado: 'hecha' }], ['a2', 3], ['a3', 2, { estado: 'hecha' }], ['a4', 1.5]]) };

  const antes = calcularPlan({ planes: pendientes, estado, hoy: HOY });
  assert.equal(antes.dia.bloques[0].tarea, 'a1');
  assert.equal(antes.asignaturas.AAA.horasRestantes, 8.5);

  const c = calcularPlan({ planes: conHechas, estado, hoy: HOY });
  const tareas = [...c.dia.bloques, ...c.proximos.flatMap((d) => d.bloques)].map((b) => b.tarea);
  assert.deepEqual([...new Set(tareas)], ['a2', 'a4']);
  assert.equal(c.dia.bloques[0].tarea, 'a2');
  assert.equal(c.asignaturas.AAA.horasTotales, 8.5);
  assert.equal(c.asignaturas.AAA.horasHechas, 4);
  assert.equal(c.asignaturas.AAA.horasRestantes, 4.5);

  // Todas hechas por el profesor: completada
  const todas = { AAA: plan('AAA', [['a1', 2, { estado: 'hecha' }], ['a2', 3, { estado: 'hecha' }]]) };
  const fin = calcularPlan({ planes: todas, estado, hoy: HOY });
  assert.equal(fin.asignaturas.AAA.estado, 'completada');
  assert.deepEqual(fin.dia.bloques, []);
});

test('extraHoras alarga la tarea', () => {
  let estado = estadoCon([{ id: 'AAA', examen: '2026-03-22' }]);
  const planes = { AAA: plan('AAA', [['a1', 2], ['a2', 3]]) };
  const ctx = crearContexto();
  const horasDe = (c, t) => suma(c.dia.bloques.filter((b) => b.tarea === t)) + horasProximas(c, 'AAA', t);

  const antes = calcularPlan({ planes, estado, hoy: HOY });
  assert.equal(horasDe(antes, 'a1'), 2);
  assert.equal(antes.asignaturas.AAA.horasTotales, 5);

  estado = ajustarTarea(estado, { asignatura: 'AAA', tarea: 'a1', extraHoras: 1.5 }, ctx());
  let c = calcularPlan({ planes, estado, hoy: HOY });
  assert.equal(horasDe(c, 'a1'), 3.5);
  assert.equal(horasDe(c, 'a2'), 3);
  assert.equal(c.asignaturas.AAA.horasTotales, 6.5);
  assert.equal(c.asignaturas.AAA.horasRestantes, 6.5);
  const b = c.dia.bloques.find((x) => x.tarea === 'a1');
  assert.equal(b.extraHoras, 1.5);
  assert.equal(b.horasTarea, 3.5);

  // Una tarea con todas sus horas gastadas reaparece si se le piden mas
  estado = registrar(estado, { asignatura: 'AAA', tarea: 'a2', fecha: '2026-03-01', horas: 3 }, ctx());
  c = calcularPlan({ planes, estado, hoy: HOY });
  assert.equal(horasDe(c, 'a2'), 0);
  estado = ajustarTarea(estado, { asignatura: 'AAA', tarea: 'a2', extraHoras: 1 }, ctx());
  c = calcularPlan({ planes, estado, hoy: HOY });
  assert.equal(horasDe(c, 'a2'), 1);
  assert.equal(c.asignaturas.AAA.horasTotales, 7.5);
  assert.equal(c.asignaturas.AAA.horasHechas, 3);
  assert.equal(c.asignaturas.AAA.horasRestantes, 4.5);

  // … salvo que este marcada como completa
  estado = registrar(estado, { asignatura: 'AAA', tarea: 'a2', fecha: '2026-03-01', horas: 0, completa: true }, ctx());
  c = calcularPlan({ planes, estado, hoy: HOY });
  assert.equal(horasDe(c, 'a2'), 0);
  assert.equal(c.asignaturas.AAA.horasRestantes, 3.5);
});

test('el tiempo extra pedido hoy no recoloca la lista de hoy: va a los dias siguientes', () => {
  const { planes, estado: inicial, ctx } = escenario();
  const antes = calcularPlan({ planes, estado: inicial, hoy: HOY });
  assert.ok(antes.dia.bloques.length >= 2);
  const totalAntes = suma(antes.dia.bloques) + antes.proximos.reduce((s, d) => s + suma(d.bloques), 0);

  // Con un bloque de hoy ya hecho, se pide 1 h mas para cada tarea de hoy (hecha o pendiente).
  const hecho = antes.dia.bloques[0];
  let estado = registrar(inicial, { asignatura: hecho.asignatura, tarea: hecho.tarea, fecha: HOY, horas: hecho.horas }, ctx());
  const conHecho = calcularPlan({ planes, estado, hoy: HOY });
  for (const b of antes.dia.bloques) {
    estado = ajustarTarea(estado, { asignatura: b.asignatura, tarea: b.tarea, extraHoras: 1, fecha: HOY }, ctx());
  }
  const c = calcularPlan({ planes, estado, hoy: HOY });
  assert.deepEqual(firma(c.dia.bloques), firma(antes.dia.bloques), 'los mismos bloques, con las mismas horas');
  assert.deepEqual(c.dia.bloques.map((b) => b.hecho), conHecho.dia.bloques.map((b) => b.hecho));
  assert.deepEqual(c.dia.extras, []);
  assert.equal(c.dia.horasHechas, hecho.horas);
  assert.equal(c.dia.horasPendientes, conHecho.dia.horasPendientes);
  for (const b of c.dia.bloques) {
    assert.equal(b.anadido, false);
    assert.equal(b.extraHoras, 1);
  }
  // Las horas pedidas no se pierden: estan en los dias siguientes.
  const tareasHoy = new Set(antes.dia.bloques.map((b) => `${b.asignatura}/${b.tarea}`));
  const totalDespues = suma(c.dia.bloques) + c.proximos.reduce((s, d) => s + suma(d.bloques), 0);
  assert.equal(totalDespues + c.horasSinPlanificar, totalAntes + tareasHoy.size);
  // La tarea hecha hoy sigue pendiente (le queda la hora pedida) y continua otro dia.
  assert.equal(c.dia.bloques[0].completa, false);
  assert.ok(horasProximas(c, hecho.asignatura, hecho.tarea) >= 1);

  // Al dia siguiente el tiempo pedido ya cuenta como cualquier otro.
  const manana = calcularPlan({ planes, estado, hoy: MANANA });
  const totalManana = suma(manana.dia.bloques) + manana.proximos.reduce((s, d) => s + suma(d.bloques), 0);
  assert.equal(totalManana + manana.horasSinPlanificar, totalAntes + tareasHoy.size - hecho.horas);

  // Quitar hoy tiempo extra pedido otro dia tampoco mueve la lista de hoy.
  let previo = ajustarTarea(inicial, { asignatura: 'AAA', tarea: 'a1', extraHoras: 2, fecha: '2026-03-01' }, ctx());
  const conExtra = calcularPlan({ planes, estado: previo, hoy: HOY });
  previo = ajustarTarea(previo, { asignatura: 'AAA', tarea: 'a1', extraHoras: 0, fecha: HOY }, ctx());
  const sinExtra = calcularPlan({ planes, estado: previo, hoy: HOY });
  assert.deepEqual(sinExtra.dia.bloques.map((b) => `${b.asignatura}/${b.tarea}`), conExtra.dia.bloques.map((b) => `${b.asignatura}/${b.tarea}`));
  for (const b of sinExtra.dia.bloques) assert.ok(b.pendiente <= b.horas);
  assert.equal(sinExtra.asignaturas.AAA.horasTotales, conExtra.asignaturas.AAA.horasTotales - 2);
});

// ---------- estado de cada asignatura ----------

test('estados: bien, completada, examinada y sin-plan', () => {
  let estado = estadoCon([
    { id: 'AAA', examen: '2026-03-27' },   // poco trabajo y mucho tiempo
    { id: 'BBB', examen: '2026-03-28' },   // todo hecho
    { id: 'CCC', examen: HOY },            // se examina hoy
    { id: 'DDD', examen: '2026-02-27' },   // ya examinada, y sin plan
    { id: 'EEE', examen: '2026-03-29' },   // sin plan
  ]);
  const ctx = crearContexto();
  const planes = {
    AAA: plan('AAA', serie('a', 5, 2)),
    BBB: plan('BBB', serie('b', 3, 2)),
    CCC: plan('CCC', serie('c', 4, 3)),
  };
  estado = registrar(estado, { asignatura: 'BBB', tarea: 'b1', fecha: '2026-02-27', horas: 2 }, ctx());
  estado = registrar(estado, { asignatura: 'BBB', tarea: 'b2', fecha: '2026-02-28', horas: 1, completa: true }, ctx());
  estado = registrar(estado, { asignatura: 'BBB', tarea: 'b3', fecha: HOY, horas: 0, completa: true }, ctx());

  const c = calcularPlan({ planes, estado, hoy: HOY });
  assert.equal(c.asignaturas.AAA.estado, 'bien');
  assert.ok(c.asignaturas.AAA.colchonDias >= 2);
  assert.equal(c.asignaturas.BBB.estado, 'completada');
  assert.equal(c.asignaturas.BBB.horasHechas, 6);
  assert.equal(c.asignaturas.BBB.horasRestantes, 0);
  assert.equal(c.asignaturas.BBB.horasDedicadas, 3);
  assert.equal(c.asignaturas.CCC.estado, 'examinada');
  assert.equal(c.asignaturas.CCC.diasHastaExamen, 0);
  assert.equal(c.asignaturas.CCC.horasSinPlanificar, 0);
  assert.equal(c.asignaturas.DDD.estado, 'examinada');
  assert.equal(c.asignaturas.DDD.diasHastaExamen, -3);
  assert.equal(c.asignaturas.EEE.estado, 'sin-plan');

  // Las examinadas no se planifican ni generan avisos; el examen de hoy limita las horas del dia
  const bloques = [...c.dia.bloques, ...c.proximos.flatMap((d) => d.bloques)];
  assert.ok(bloques.every((b) => b.asignatura === 'AAA'));
  assert.deepEqual(c.dia.examenes, ['CCC']);
  assert.equal(c.dia.capacidad, 3);
  assert.deepEqual(c.avisos.map((a) => `${a.asignatura}:${a.tipo}`), ['EEE:sin-plan']);
  assert.equal(c.factible, true);
});

test('estado justa: cabe, pero sin colchon o con mucha carga diaria', () => {
  // 30 h en los 5 dias que quedan: cabe a 6 h diarias, sin dias de margen
  const estado = estadoCon([{ id: 'AAA', examen: '2026-03-07' }]);
  const c = calcularPlan({ planes: { AAA: plan('AAA', serie('a', 15, 2)) }, estado, hoy: HOY });
  assert.equal(c.factible, true);
  assert.equal(c.asignaturas.AAA.horasSinPlanificar, 0);
  assert.ok(c.asignaturas.AAA.colchonDias < 2);
  assert.equal(c.asignaturas.AAA.estado, 'justa');
  assert.deepEqual(c.avisos, []);

  // 38 h en 5 dias: cabe solo a casi 8 h diarias
  const d = calcularPlan({ planes: { AAA: plan('AAA', serie('a', 19, 2)) }, estado, hoy: HOY });
  assert.equal(d.factible, true);
  assert.ok(d.cargaDiaria > d.umbralCarga);
  assert.equal(d.umbralCarga, 6.5);
  assert.equal(d.asignaturas.AAA.cargaDiaria, d.cargaDiaria);
  assert.equal(d.asignaturas.AAA.estado, 'justa');
});

test('la carga de una asignatura apurada no deja «justa» a otra que va sobrada', () => {
  // AAA necesita casi 8 h diarias hasta su examen; BBB tiene tres semanas mas y poco trabajo
  const estado = estadoCon([{ id: 'AAA', examen: '2026-03-07' }, { id: 'BBB', examen: '2026-03-27' }]);
  const planes = { AAA: plan('AAA', serie('a', 19, 2)), BBB: plan('BBB', serie('b', 3, 2)) };
  const c = calcularPlan({ planes, estado, hoy: HOY });
  assert.equal(c.factible, true);
  assert.ok(c.cargaDiaria > c.umbralCarga);
  assert.equal(c.asignaturas.AAA.estado, 'justa');
  assert.ok(c.asignaturas.BBB.cargaDiaria <= c.umbralCarga);
  assert.equal(c.asignaturas.BBB.estado, 'bien');
});

test('estado no-cabe: lo que no entra antes del examen se avisa y no se pierde', () => {
  const estado = estadoCon([{ id: 'AAA', examen: '2026-03-07' }, { id: 'BBB', examen: '2026-03-27' }]);
  const planes = { AAA: plan('AAA', serie('a', 25, 2)), BBB: plan('BBB', serie('b', 3, 2)) };
  const c = calcularPlan({ planes, estado, hoy: HOY });
  // 5 dias de 8 h = 40 h para 50 h de trabajo
  assert.equal(c.asignaturas.AAA.estado, 'no-cabe');
  assert.equal(c.asignaturas.AAA.horasSinPlanificar, 10);
  assert.equal(c.asignaturas.BBB.estado, 'bien');
  assert.equal(c.factible, false);
  assert.equal(c.horasSinPlanificar, 10);
  assert.equal(suma(c.sinPlanificar), 10);
  assert.ok(c.sinPlanificar.every((s) => s.asignatura === 'AAA' && typeof s.titulo === 'string'));
  assert.deepEqual(tipos(c, 'AAA'), ['no-cabe']);
  const aviso = c.avisos.find((a) => a.tipo === 'no-cabe');
  assert.equal(aviso.texto, 'No caben 10 h de AAA antes de su examen.');
  // planificado + sin planificar = restante
  const planificadas = suma(c.dia.bloques.filter((b) => b.asignatura === 'AAA')) + horasProximas(c, 'AAA');
  assert.equal(planificadas + 10, 50);

  // Adelantar trabajo hoy reduce lo que no cabe
  const ctx = crearContexto();
  const e = registrar(estado, { asignatura: 'AAA', tarea: 'a25', fecha: HOY, horas: 0, completa: true }, ctx());
  const d = calcularPlan({ planes, estado: e, hoy: HOY });
  assert.equal(d.asignaturas.AAA.horasSinPlanificar, 8);
  assert.equal(d.avisos.find((a) => a.tipo === 'no-cabe').texto, 'No caben 8 h de AAA antes de su examen.');
});

test('lo que queda para despues de hoy de una asignatura que se examina manana no cabe', () => {
  const estado = estadoCon([{ id: 'AAA', examen: MANANA }]);
  const c = calcularPlan({ planes: { AAA: plan('AAA', serie('a', 6, 2)) }, estado, hoy: HOY });
  assert.equal(c.dia.horasPlanificadas, 8);
  assert.equal(c.asignaturas.AAA.horasSinPlanificar, 4);
  assert.equal(c.asignaturas.AAA.estado, 'no-cabe');
  assert.equal(c.asignaturas.AAA.finPrevisto, HOY);
  assert.equal(c.factible, false);
  assert.deepEqual(c.proximos.map((d) => d.fecha), [MANANA]);
  assert.deepEqual(c.proximos[0].examenes, ['AAA']);
  assert.deepEqual(c.proximos[0].bloques, []);
  assert.equal(c.avisos[0].texto, 'No caben 4 h de AAA antes de su examen.');

  // Con solo media hora de mas, el aviso va en singular
  const d = calcularPlan({ planes: { AAA: plan('AAA', [['a1', 8], ['a2', 0.5]]) }, estado, hoy: HOY });
  assert.equal(d.avisos[0].texto, 'No cabe 0,5 h de AAA antes de su examen.');
});

test('las tareas de ventana final llegan marcadas y dentro de su ventana', () => {
  const estado = estadoCon([{ id: 'AAA', examen: '2026-03-12' }]);
  const planes = { AAA: plan('AAA', [['a1', 2], ['a2', 2], ['repaso', 3, { ventana_final_dias: 2, tipo: 'repaso' }]]) };
  const c = calcularPlan({ planes, estado, hoy: HOY });
  const finales = c.proximos.flatMap((d) => d.bloques.map((b) => ({ ...b, fecha: d.fecha }))).filter((b) => b.final);
  assert.ok(finales.length > 0);
  assert.equal(suma(finales), 3);
  for (const b of finales) {
    assert.equal(b.tarea, 'repaso');
    assert.equal(b.tipo, 'repaso');
    assert.ok(b.fecha >= '2026-03-10' && b.fecha < '2026-03-12');
  }
  assert.ok(c.dia.bloques.every((b) => !b.final));
});

// ---------- avisos ----------

test('aviso plan-antiguo a partir de 7 dias sin actualizar', () => {
  assert.equal(DIAS_PLAN_ANTIGUO, 7);
  const estado = estadoCon([
    { id: 'AAA', examen: '2026-03-27' },
    { id: 'BBB', examen: '2026-03-27' },
    { id: 'CCC', examen: '2026-03-27' },
    { id: 'DDD', examen: '2026-03-01' },
    { id: 'EEE', examen: '2026-03-27' },
  ]);
  const planes = {
    AAA: plan('AAA', serie('a', 2, 2), { actualizado: '2026-02-23T23:59:00' }),   // 7 dias
    BBB: plan('BBB', serie('b', 2, 2), { actualizado: '2026-02-24T00:01:00' }),   // 6 dias
    CCC: plan('CCC', serie('c', 2, 2), { actualizado: undefined }),               // sin fecha
    DDD: plan('DDD', serie('d', 2, 2), { actualizado: '2026-01-01' }),            // antiguo, pero ya examinada
    EEE: plan('EEE', serie('e', 2, 2), { actualizado: '2026-02-01' }),            // 29 dias
  };
  const c = calcularPlan({ planes, estado, hoy: HOY });
  assert.equal(c.asignaturas.AAA.diasSinActualizar, 7);
  assert.equal(c.asignaturas.BBB.diasSinActualizar, 6);
  assert.equal(c.asignaturas.CCC.diasSinActualizar, null);
  assert.equal(c.asignaturas.CCC.actualizado, null);
  assert.equal(c.asignaturas.EEE.diasSinActualizar, 29);
  assert.deepEqual(c.avisos.map((a) => `${a.asignatura}:${a.tipo}`), ['AAA:plan-antiguo', 'EEE:plan-antiguo']);
  assert.equal(c.avisos[0].texto, 'El plan de AAA lleva 7 días sin actualizarse.');
  assert.equal(c.avisos[1].dias, 29);
  // Un plan con fecha posterior a hoy no da dias negativos
  const futuro = calcularPlan({ planes: { AAA: plan('AAA', serie('a', 2, 2), { actualizado: '2026-03-09' }) }, estado, hoy: HOY });
  assert.equal(futuro.asignaturas.AAA.diasSinActualizar, 0);
});

test('los cambios de configuracion se reflejan en el plan', () => {
  let { planes, estado, ctx } = escenario();
  estado = cambiarConfig(estado, { horasMin: 2, horasMax: 3, horasDiaExamen: 1 }, ctx());
  const c = calcularPlan({ planes, estado, hoy: HOY });
  assert.equal(c.dia.capacidad, 3);
  assert.ok(c.dia.horasPlanificadas <= 3);
  assert.equal(c.proximos.find((d) => d.fecha === '2026-03-22').capacidad, 1);
  assert.ok(c.proximos.every((d) => d.horas <= d.capacidad));
  assert.equal(c.umbralCarga, 2.5);
});

// ---------- progreso para el profesor ----------

test('progresoParaProfesor devuelve la forma del contrato y solo datos de su asignatura', () => {
  let estado = estadoCon([{ id: 'AAA', examen: '2026-03-22' }, { id: 'BBB', examen: '2026-03-27' }]);
  const ctx = crearContexto();
  const planes = {
    AAA: plan('AAA', [['a1', 2], ['a2', 3], ['a3', 2], ['a4', 2, { estado: 'hecha' }], ['a5', 4], ['a6', 2]],
      { actualizado: '2026-02-20T09:00:00', notas: 'Ánimo con el tema 2' }),
    BBB: plan('BBB', serie('secreta', 8, 3)),
  };
  // a1: terminada por horas en dos dias; a2: marcada completa con menos horas; a3: a medias; a5: horas extra
  estado = registrar(estado, { asignatura: 'AAA', tarea: 'a1', fecha: '2026-02-26', horas: 1.5 }, ctx());
  estado = registrar(estado, { asignatura: 'AAA', tarea: 'a1', fecha: '2026-02-27', horas: 0.5 }, ctx());
  estado = registrar(estado, { asignatura: 'AAA', tarea: 'a2', fecha: '2026-02-28', horas: 2, completa: true }, ctx());
  estado = registrar(estado, { asignatura: 'AAA', tarea: 'a3', fecha: HOY, horas: 1 }, ctx());
  estado = registrar(estado, { asignatura: 'AAA', tarea: 'a1', fecha: '2026-02-10', horas: 0 }, ctx());       // sin horas: no cuenta
  estado = registrar(estado, { asignatura: 'BBB', tarea: 'secreta1', fecha: HOY, horas: 2.5 }, ctx());
  estado = registrar(estado, { asignatura: 'BBB', tarea: 'secreta2', fecha: '2026-02-28', horas: 3 }, ctx());
  estado = ajustarTarea(estado, { asignatura: 'AAA', tarea: 'a5', extraHoras: 1 }, ctx());
  estado = ajustarTarea(estado, { asignatura: 'BBB', tarea: 'secreta3', extraHoras: 2 }, ctx());
  estado = ponerDia(estado, '2026-03-08', 0, ctx());    // libre, antes del examen de AAA
  estado = ponerDia(estado, '2026-03-10', 4, ctx());    // fijado, pero no libre
  estado = ponerDia(estado, '2026-03-01', 0, ctx());    // libre, pero ya pasado
  estado = ponerDia(estado, '2026-03-24', 0, ctx());    // libre, despues del examen de AAA
  estado = ponerDia(estado, '2026-03-09', 0, ctx());
  estado = ponerDia(estado, '2026-03-09', null, ctx()); // se volvio al valor normal

  const calculo = calcularPlan({ planes, estado, hoy: HOY });
  const p = progresoParaProfesor({ id: 'AAA', plan: planes.AAA, estado, calculo, ahora: new Date('2026-03-02T18:00:00.000Z') });

  assert.deepEqual(Object.keys(p), ['generado', 'asignatura', 'examen', 'diasHastaExamen', 'resumen', 'tareas', 'actividad', 'diasLibres', 'notas']);
  assert.equal(p.generado, '2026-03-02T18:00:00.000Z');
  assert.equal(p.asignatura, 'AAA');
  assert.equal(p.examen, '2026-03-22');
  assert.equal(p.diasHastaExamen, 20);

  assert.deepEqual(Object.keys(p.resumen), ['horasTotales', 'horasHechas', 'horasRestantes', 'horasSinPlanificar', 'estado', 'finPrevisto', 'colchonDias', 'ritmo', 'cargaDiariaGlobal']);
  const a = calculo.asignaturas.AAA;
  assert.equal(p.resumen.horasTotales, 16);            // 15 del plan + 1 extra
  assert.equal(p.resumen.horasHechas, 8);              // a1 (2) + a2 (3) + a3 (1) + a4 (2)
  assert.equal(p.resumen.horasRestantes, 8);
  assert.equal(p.resumen.horasSinPlanificar, 0);
  assert.equal(p.resumen.estado, a.estado);
  assert.equal(p.resumen.finPrevisto, a.finPrevisto);
  assert.equal(p.resumen.colchonDias, a.colchonDias);
  assert.equal(p.resumen.cargaDiariaGlobal, calculo.cargaDiaria);

  assert.deepEqual(p.tareas.map((t) => t.id), ['a1', 'a2', 'a3', 'a4', 'a5', 'a6']);
  for (const t of p.tareas) {
    for (const clave of ['id', 'titulo', 'horasEstimadas', 'horasExtraPedidas', 'horasDedicadas', 'estado', 'terminadaEl', 'planificadaPara']) {
      assert.ok(Object.hasOwn(t, clave), `falta tareas.${clave}`);
    }
    assert.ok(['hecha', 'en-curso', 'pendiente'].includes(t.estado));
    assert.ok(Array.isArray(t.planificadaPara));
  }
  const [a1, a2, a3, a4, a5, a6] = p.tareas;
  assert.deepEqual([a1.estado, a1.horasEstimadas, a1.horasDedicadas, a1.terminadaEl], ['hecha', 2, 2, '2026-02-27']);
  assert.deepEqual(a1.planificadaPara, []);
  assert.deepEqual([a2.estado, a2.horasEstimadas, a2.horasDedicadas, a2.terminadaEl], ['hecha', 3, 2, '2026-02-28']);
  assert.deepEqual([a3.estado, a3.horasDedicadas, a3.terminadaEl, a3.horasRestantes], ['en-curso', 1, null, 1]);
  assert.deepEqual([a4.estado, a4.horasDedicadas, a4.terminadaEl], ['hecha', 0, null]);
  assert.deepEqual([a5.estado, a5.horasEstimadas, a5.horasExtraPedidas, a5.horasRestantes], ['pendiente', 4, 1, 5]);
  assert.deepEqual([a6.estado, a6.horasExtraPedidas, a6.terminadaEl], ['pendiente', 0, null]);
  assert.equal(a1.titulo, 'Tarea a1 de AAA');
  // Lo pendiente esta planificado en fechas de hoy en adelante, antes del examen, en orden
  for (const t of [a3, a5, a6]) {
    assert.ok(t.planificadaPara.length > 0, `${t.id} sin planificar`);
    assert.deepEqual(t.planificadaPara, [...t.planificadaPara].sort());
    assert.ok(t.planificadaPara.every((f) => f >= HOY && f < '2026-03-22'));
  }

  // Actividad: 14 dias hasta hoy, solo de esta asignatura
  assert.equal(p.actividad.length, DIAS_ACTIVIDAD);
  assert.equal(p.actividad[0].fecha, '2026-02-17');
  assert.equal(p.actividad.at(-1).fecha, HOY);
  const conHoras = p.actividad.filter((d) => d.horas > 0);
  assert.deepEqual(conHoras, [
    { fecha: '2026-02-26', horas: 1.5 },
    { fecha: '2026-02-27', horas: 0.5 },
    { fecha: '2026-02-28', horas: 2 },
    { fecha: HOY, horas: 1 },
  ]);

  assert.deepEqual(p.diasLibres, ['2026-03-08']);
  assert.equal(typeof p.notas, 'string');
  assert.match(p.notas, /lleva 10 días sin actualizarse/);

  // Nada de la otra asignatura
  const textoJson = JSON.stringify(p);
  assert.ok(!textoJson.includes('BBB'));
  assert.ok(!textoJson.includes('secreta'));
  // Se puede guardar como JSON sin perder nada
  assert.deepEqual(JSON.parse(textoJson), p);

  // El de la otra asignatura, igual
  const q = progresoParaProfesor({ id: 'BBB', plan: { plan: planes.BBB, errores: [], avisos: [], anterior: false }, estado, calculo, ahora: '2026-03-02T18:00:00.000Z' });
  assert.equal(q.asignatura, 'BBB');
  assert.equal(q.tareas.length, 8);
  assert.equal(q.tareas[2].horasExtraPedidas, 2);
  assert.deepEqual(q.actividad.filter((d) => d.horas > 0), [{ fecha: '2026-02-28', horas: 3 }, { fecha: HOY, horas: 2.5 }]);
  assert.deepEqual(q.diasLibres, ['2026-03-08', '2026-03-24']);
  assert.ok(!JSON.stringify(q).includes('AAA'));
  assert.equal(q.notas, '');
});

test('progresoParaProfesor: asignatura sin plan, que no cabe o ya examinada', () => {
  const estado = estadoCon([{ id: 'AAA', examen: '2026-03-07' }, { id: 'BBB', examen: '2026-03-20' }, { id: 'CCC', examen: '2026-02-27' }]);
  const planes = { AAA: plan('AAA', serie('a', 25, 2)), CCC: plan('CCC', serie('c', 2, 2)) };
  const calculo = calcularPlan({ planes, estado, hoy: HOY });
  const ahora = '2026-03-02T18:00:00.000Z';

  const a = progresoParaProfesor({ id: 'AAA', plan: planes.AAA, estado, calculo, ahora });
  assert.equal(a.resumen.estado, 'no-cabe');
  assert.equal(a.resumen.horasSinPlanificar, 10);
  assert.match(a.notas, /No caben 10 h de AAA/);
  assert.deepEqual(a.tareas.at(-1).planificadaPara, []);

  const b = progresoParaProfesor({ id: 'BBB', plan: null, estado, calculo, ahora });
  assert.equal(b.resumen.estado, 'sin-plan');
  assert.deepEqual(b.tareas, []);
  assert.equal(b.examen, '2026-03-20');
  assert.match(b.notas, /todavía no tiene plan/);

  const c = progresoParaProfesor({ id: 'CCC', plan: planes.CCC, estado, calculo, ahora });
  assert.equal(c.resumen.estado, 'examinada');
  assert.equal(c.diasHastaExamen, -3);
  assert.deepEqual(c.diasLibres, []);
  assert.ok(c.tareas.every((t) => t.planificadaPara.length === 0));

  // Una asignatura que no esta en la config no rompe nada
  const z = progresoParaProfesor({ id: 'ZZZ', plan: null, estado, calculo, ahora });
  assert.equal(z.examen, null);
  assert.equal(z.diasHastaExamen, null);
  assert.equal(z.resumen.estado, 'sin-plan');

  assert.throws(() => progresoParaProfesor({ id: 'AAA', plan: planes.AAA, estado, calculo }), TypeError);
  assert.throws(() => progresoParaProfesor({ id: 'AAA', plan: planes.AAA, estado, ahora }), TypeError);
  assert.throws(() => progresoParaProfesor({ plan: planes.AAA, estado, calculo, ahora }), TypeError);
});

// ---------- simulacion ----------

// Generador pseudoaleatorio con semilla (mulberry32).
function generador(semilla) {
  let a = semilla >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const esMedia = (h) => Number.isFinite(h) && Math.abs(h * 2 - Math.round(h * 2)) < 1e-9;

// Comprueba que el calculo es coherente consigo mismo y con el modelo (lo que el alumno ha
// hecho de verdad, llevado aparte por el test).
function comprobarCoherencia(c, modelo, examenes, hoy, donde) {
  const pendienteHoy = new Map();   // 'AAA/t1' → horas
  const planificado = new Map();
  const anotar = (mapa, clave, horas) => mapa.set(clave, (mapa.get(clave) ?? 0) + horas);

  // Plan de hoy
  assert.equal(c.hoy, hoy, donde);
  assert.equal(c.dia.fecha, hoy, donde);
  assert.ok(suma(c.dia.bloques) <= c.dia.capacidad, `${donde}: hoy supera la capacidad`);
  const vistosHoy = new Set();
  for (const b of c.dia.bloques) {
    const clave = `${b.asignatura}/${b.tarea}`;
    assert.ok(!vistosHoy.has(clave), `${donde}: dos bloques de ${clave} hoy`);
    vistosHoy.add(clave);
    assert.ok(esMedia(b.horas) && b.horas > 0, `${donde}: horas de bloque no válidas`);
    assert.ok(examenes[b.asignatura] > hoy, `${donde}: bloque de ${b.asignatura} el día de su examen o después`);
    assert.ok(esMedia(b.pendiente) && b.pendiente >= 0 && b.pendiente <= b.horas, donde);
    assert.equal(b.hecho, b.pendiente === 0, donde);
    anotar(pendienteHoy, clave, b.pendiente);
    anotar(planificado, clave, b.pendiente);
  }
  if (c.dia.capacidad === 0) assert.equal(c.dia.bloques.length, 0, donde);
  assert.equal(c.dia.horasHechas, suma(c.dia.bloques, 'horasHoy') + suma(c.dia.extras), `${donde}: horas hechas hoy`);

  // Dias siguientes
  let esperada = sumarDias(hoy, 1);
  for (const d of c.proximos) {
    assert.equal(d.fecha, esperada, `${donde}: salto en los días siguientes`);
    esperada = sumarDias(esperada, 1);
    assert.ok(d.horas <= d.capacidad, `${donde}: ${d.fecha} supera la capacidad`);
    assert.equal(d.horas, suma(d.bloques), donde);
    if (d.capacidad === 0) assert.equal(d.bloques.length, 0, donde);
    const vistos = new Set();
    for (const b of d.bloques) {
      const clave = `${b.asignatura}/${b.tarea}`;
      assert.ok(!vistos.has(clave), `${donde}: dos bloques de ${clave} el ${d.fecha}`);
      vistos.add(clave);
      assert.ok(esMedia(b.horas) && b.horas > 0, donde);
      assert.ok(d.fecha < examenes[b.asignatura], `${donde}: bloque de ${b.asignatura} el ${d.fecha}, en su examen o después`);
      anotar(planificado, clave, b.horas);
    }
  }

  const sinPlanificar = new Map();
  for (const s of c.sinPlanificar) anotar(sinPlanificar, `${s.asignatura}/${s.tarea}`, s.horas);

  // Por asignatura y por tarea
  let totalSin = 0;
  for (const id of c.orden) {
    const a = c.asignaturas[id];
    const tareas = [...modelo.values()].filter((t) => t.asignatura === id);
    const restanteDe = (t) => (t.completa ? 0 : Math.max(0, t.estimadas + t.extra - t.hechas));
    assert.equal(a.horasHechas + a.horasRestantes, a.horasTotales, `${donde}: ${id} hechas + restantes ≠ totales`);
    assert.equal(a.horasTotales, tareas.reduce((s, t) => s + t.estimadas + t.extra, 0), `${donde}: totales de ${id}`);
    assert.equal(a.horasRestantes, tareas.reduce((s, t) => s + restanteDe(t), 0), `${donde}: restantes de ${id}`);
    assert.equal(a.horasDedicadas, tareas.reduce((s, t) => s + t.hechas, 0), `${donde}: dedicadas de ${id}`);

    if (examenes[id] <= hoy) {
      assert.equal(a.estado, 'examinada', donde);
      assert.equal(a.horasSinPlanificar, 0, donde);
      for (const t of tareas) assert.equal(planificado.get(`${id}/${t.id}`) ?? 0, 0, `${donde}: ${id} planificada tras su examen`);
      continue;
    }
    assert.notEqual(a.estado, 'examinada', donde);
    let planificadas = 0;
    for (const t of tareas) {
      const clave = `${id}/${t.id}`;
      const p = planificado.get(clave) ?? 0;
      const s = sinPlanificar.get(clave) ?? 0;
      // nada se pierde: lo que queda de cada tarea esta planificado o figura como «no cabe»
      assert.equal(p + s, restanteDe(t), `${donde}: ${clave} planificado ${p} + sin planificar ${s} ≠ restante ${restanteDe(t)}`);
      planificadas += p;
    }
    assert.equal(planificadas + a.horasSinPlanificar, a.horasRestantes, `${donde}: ${id}`);
    assert.equal(a.estado === 'no-cabe', a.horasSinPlanificar > 0, donde);
    assert.equal(a.estado === 'completada', a.horasRestantes === 0, donde);
    assert.equal(c.avisos.some((x) => x.tipo === 'no-cabe' && x.asignatura === id), a.horasSinPlanificar > 0, donde);
    totalSin += a.horasSinPlanificar;
  }
  assert.equal(c.horasSinPlanificar, totalSin, donde);
  assert.equal(c.factible, totalSin === 0, donde);
  return { pendienteHoy };
}

function simular(semilla, { diasHastaPrimerExamen, holgura }) {
  const azar = generador(semilla);
  const entero = (min, max) => min + Math.floor(azar() * (max - min + 1));
  const INICIO = '2026-04-06';
  const ids = ['AAA', 'BBB', 'CCC', 'DDD'];
  const examenes = {};
  ids.forEach((id, i) => { examenes[id] = sumarDias(INICIO, diasHastaPrimerExamen + [0, 4, 5, 6][i]); });

  // Planes: tareas normales de 1 a 4 h, mas un simulacro y un repaso en los ultimos dias
  const modelo = new Map();
  const planes = {};
  for (const id of ids) {
    const tareas = [];
    const objetivo = holgura * diasHastaPrimerExamen;   // horas de trabajo normal por asignatura
    let horas = 0;
    for (let n = 1; horas < objetivo; n++) {
      const h = entero(2, 8) / 2;
      tareas.push([`t${n}`, h]);
      horas += h;
    }
    tareas.push(['simulacro', 2.5, { ventana_final_dias: 4, tipo: 'simulacro' }]);
    tareas.push(['repaso', 3, { ventana_final_dias: 2, tipo: 'repaso' }]);
    planes[id] = plan(id, tareas);
    for (const [tid, h] of tareas) modelo.set(`${id}/${tid}`, { asignatura: id, id: tid, estimadas: h, extra: 0, hechas: 0, completa: false });
  }

  let estado = estadoInicial({ asignaturas: ids.map((id) => ({ id, examen: examenes[id] })), ahora: '2026-04-05T08:00:00.000Z' });
  const ctx = crearContexto();
  const cuenta = { cumple: 0, falla: 0, parcial: 0, adelanta: 0, libre: 0, corto: 0, extra: 0, completa: 0, noCabe: 0, reaparece: 0 };
  let horasHoy = 0;
  const trabajar = (hoy, asignatura, tarea, horas, completa = false) => {
    estado = registrar(estado, { asignatura, tarea, fecha: hoy, horas, completa }, ctx());
    const t = modelo.get(`${asignatura}/${tarea}`);
    t.hechas += horas;
    if (completa) t.completa = true;
    horasHoy += horas;
  };
  const calcular = (hoy) => calcularPlan({ planes, estado, hoy });
  let pendienteAyer = null; // tareas con bloque sin terminar el dia anterior

  for (let n = 0; n < 40; n++) {
    const hoy = sumarDias(INICIO, n);
    const donde = `semilla ${semilla}, día ${n} (${hoy})`;
    horasHoy = 0;

    // Decisiones de primera hora: dia libre, dia corto, pedir mas horas para una tarea
    const r = azar();
    if (r < 0.12) {
      estado = ponerDia(estado, hoy, 0, ctx());
      cuenta.libre++;
    } else if (r < 0.18) {
      estado = ponerDia(estado, hoy, 3, ctx());
      cuenta.corto++;
    }
    if (azar() < 0.15) {
      const abiertas = [...modelo.values()].filter((t) => !t.completa && examenes[t.asignatura] > hoy);
      if (abiertas.length > 0) {
        const t = abiertas[entero(0, abiertas.length - 1)];
        t.extra += 1;
        estado = ajustarTarea(estado, { asignatura: t.asignatura, tarea: t.id, extraHoras: t.extra }, ctx());
        cuenta.extra++;
      }
    }

    const inicio = calcular(hoy);
    comprobarCoherencia(inicio, modelo, examenes, hoy, `${donde}, al empezar`);
    if (!inicio.factible) cuenta.noCabe++;
    assert.equal(inicio.dia.horasHechas, 0, donde);
    assert.ok(inicio.dia.bloques.every((b) => !b.hecho && b.horasHoy === 0), donde);
    // Lo que ayer quedo sin hacer sigue en el plan (o figura como «no cabe»)
    if (pendienteAyer) {
      for (const [clave, horas] of pendienteAyer) {
        const [asignatura, tarea] = clave.split('/');
        if (horas === 0 || examenes[asignatura] <= hoy) continue;
        const planificadas = suma(inicio.dia.bloques.filter((b) => b.asignatura === asignatura && b.tarea === tarea))
          + horasProximas(inicio, asignatura, tarea)
          + suma(inicio.sinPlanificar.filter((s) => s.asignatura === asignatura && s.tarea === tarea));
        assert.ok(planificadas >= horas, `${donde}: se han perdido ${horas} h de ${clave} que ayer no se hicieron`);
        cuenta.reaparece++;
      }
    }
    const lista = firma(inicio.dia.bloques);
    const mismaLista = (texto) => {
      const c = calcular(hoy);
      assert.deepEqual(firma(c.dia.bloques), lista, `${donde}: la lista de hoy ha cambiado ${texto}`);
      return c;
    };

    // Conducta del dia
    const conducta = azar();
    if (conducta < 0.45) {
      cuenta.cumple++;
      inicio.dia.bloques.forEach((b, i) => {
        trabajar(hoy, b.asignatura, b.tarea, b.horas);
        if (i === 0) mismaLista('tras el primer bloque');
      });
      const c = mismaLista('tras cumplir');
      assert.ok(c.dia.bloques.every((b) => b.hecho), donde);
      assert.equal(c.dia.horasPendientes, 0, donde);
    } else if (conducta < 0.62) {
      cuenta.falla++;
    } else if (conducta < 0.8) {
      cuenta.parcial++;
      for (const b of inicio.dia.bloques) {
        const tirada = azar();
        if (tirada < 0.4) trabajar(hoy, b.asignatura, b.tarea, b.horas);
        else if (tirada < 0.75) trabajar(hoy, b.asignatura, b.tarea, Math.max(0.5, Math.floor(b.horas) / 2));
      }
      mismaLista('tras cumplir a medias');
    } else {
      cuenta.adelanta++;
      for (const b of inicio.dia.bloques) trabajar(hoy, b.asignatura, b.tarea, b.horas);
      // adelanta bloques de los dias siguientes y, a veces, da por terminada una tarea antes de tiempo
      const futuros = inicio.proximos.flatMap((d) => d.bloques);
      const cuantos = Math.min(futuros.length, entero(1, 3));
      for (let k = 0; k < cuantos; k++) {
        const b = futuros[k];
        const antes = calcular(hoy);
        trabajar(hoy, b.asignatura, b.tarea, b.horas);
        const despues = mismaLista('tras adelantar trabajo');
        // adelantar nunca aumenta lo que queda para los dias siguientes
        assert.ok(suma(despues.proximos) + despues.horasSinPlanificar <= suma(antes.proximos) + antes.horasSinPlanificar, donde);
      }
      if (azar() < 0.5 && futuros.length > 3) {
        const b = futuros[futuros.length - 1];
        trabajar(hoy, b.asignatura, b.tarea, 0.5, true);
        cuenta.completa++;
        mismaLista('tras dar por terminada una tarea');
      }
    }

    const fin = calcular(hoy);
    const { pendienteHoy } = comprobarCoherencia(fin, modelo, examenes, hoy, `${donde}, al acabar`);
    assert.deepEqual(firma(fin.dia.bloques), lista, `${donde}: la lista de hoy ha cambiado`);
    assert.equal(fin.dia.horasHechas, horasHoy, `${donde}: horas hechas hoy`);
    pendienteAyer = pendienteHoy;

    // El progreso para cada profesor cuadra con el calculo
    if (n % 5 === 0) {
      for (const id of ids) {
        const p = progresoParaProfesor({ id, plan: planes[id], estado, calculo: fin, ahora: '2026-04-05T08:00:00.000Z' });
        assert.equal(suma(p.tareas, 'horasRestantes'), fin.asignaturas[id].horasRestantes, donde);
        assert.equal(suma(p.tareas, 'horasDedicadas'), fin.asignaturas[id].horasDedicadas, donde);
        for (const t of p.tareas) assert.ok(t.planificadaPara.every((f) => f >= hoy && f < examenes[id]), donde);
      }
    }
  }

  // Al final todas estan examinadas y no queda nada planificado
  const ultimo = calcular(sumarDias(INICIO, 40));
  assert.ok(Object.values(ultimo.asignaturas).every((a) => a.estado === 'examinada'));
  assert.deepEqual(ultimo.dia.bloques, []);
  assert.deepEqual(ultimo.proximos, []);
  assert.equal(diasEntre(INICIO, examenes.DDD) < 40, true);
  // Nada se pierde: todas las horas registradas constan
  const registradas = [...modelo.values()].reduce((s, t) => s + t.hechas, 0);
  assert.equal(Object.values(ultimo.asignaturas).reduce((s, a) => s + a.horasDedicadas, 0), registradas);
  return cuenta;
}

test('simulacion de 40 dias: cumplir, fallar y adelantar mantiene el plan coherente', () => {
  const total = { cumple: 0, falla: 0, parcial: 0, adelanta: 0, libre: 0, corto: 0, extra: 0, completa: 0, noCabe: 0, reaparece: 0 };
  const casos = [
    [20260406, { diasHastaPrimerExamen: 30, holgura: 1.1 }],   // holgado
    [7, { diasHastaPrimerExamen: 28, holgura: 1.5 }],          // apretado: acaba sin caber
    [314159, { diasHastaPrimerExamen: 26, holgura: 1.3 }],
  ];
  for (const [semilla, opciones] of casos) {
    const cuenta = simular(semilla, opciones);
    for (const clave of Object.keys(total)) total[clave] += cuenta[clave];
  }
  // La simulacion ha pasado por todos los comportamientos
  for (const clave of Object.keys(total)) assert.ok(total[clave] > 0, `la simulación no ha ejercitado «${clave}»`);
});

// Barrido largo opcional: SEMILLAS_PLAN_DIA=200 node --test tests/plan-dia.test.mjs
test('simulacion con mas semillas (solo si se pide con SEMILLAS_PLAN_DIA)', { skip: !process.env.SEMILLAS_PLAN_DIA }, () => {
  const n = Number(process.env.SEMILLAS_PLAN_DIA) || 0;
  for (let semilla = 1; semilla <= n; semilla++) {
    simular(semilla, { diasHastaPrimerExamen: 20 + (semilla % 14), holgura: 0.8 + (semilla % 9) / 10 });
  }
});

// ---------- regresiones de la revision 3 ----------

// N1 / E4: la vispera del examen no hay «dias siguientes». El tiempo extra pedido hoy que no cabe
// despues se hace hoy, si queda sitio, en vez de convertirse en «No cabe».
test('N1: tiempo extra pedido la vispera del examen: va a hoy (hay sitio) y no deja «No cabe»', () => {
  const ctx = crearContexto();
  const planes = { AAA: plan('AAA', [['repaso', 2]]), BBB: plan('BBB', serie('b', 6, 2)) };
  let estado = estadoCon([{ id: 'AAA', examen: MANANA }, { id: 'BBB', examen: '2026-03-20' }]);
  const antes = calcularPlan({ planes, estado, hoy: HOY });
  const bloque = antes.dia.bloques.find((b) => b.asignatura === 'AAA');
  assert.equal(bloque.horas, 2);
  assert.ok(antes.dia.horasPlanificadas < antes.dia.capacidad, 'hoy sobra sitio');

  estado = registrar(estado, { asignatura: 'AAA', tarea: 'repaso', fecha: HOY, horas: 2 }, ctx());
  estado = ajustarTarea(estado, { asignatura: 'AAA', tarea: 'repaso', extraHoras: 1, fecha: HOY }, ctx());
  const c = calcularPlan({ planes, estado, hoy: HOY });
  const a = c.asignaturas.AAA;
  assert.notEqual(a.estado, 'no-cabe');
  assert.equal(a.horasSinPlanificar, 0);
  assert.equal(c.factible, true);
  assert.deepEqual(tipos(c, 'AAA').filter((t) => t === 'no-cabe'), []);
  const repaso = c.dia.bloques.find((b) => b.asignatura === 'AAA' && b.tarea === 'repaso');
  assert.ok(repaso, 'la tarea sigue en la lista de hoy');
  assert.equal(repaso.pendiente, 1, 'la hora extra se puede marcar hoy');
  assert.equal(repaso.hecho, false);
  assert.equal(repaso.extraHoy, 1);
  // lo demas de hoy no se recoloca
  assert.deepEqual(firma(c.dia.bloques.filter((b) => b.asignatura === 'BBB')), firma(antes.dia.bloques.filter((b) => b.asignatura === 'BBB')));

  // Marcada esa hora, la asignatura queda completada
  estado = registrar(estado, { asignatura: 'AAA', tarea: 'repaso', fecha: HOY, horas: 1 }, ctx());
  const fin = calcularPlan({ planes, estado, hoy: HOY });
  assert.equal(fin.asignaturas.AAA.estado, 'completada');
  assert.equal(fin.asignaturas.AAA.horasRestantes, 0);
});

test('N1: con dias siguientes de sobra, el tiempo extra pedido hoy sigue yendo a los dias siguientes', () => {
  const ctx = crearContexto();
  const { planes } = escenario();
  let { estado } = escenario();
  const antes = calcularPlan({ planes, estado, hoy: HOY });
  const b = antes.dia.bloques[0];
  estado = registrar(estado, { asignatura: b.asignatura, tarea: b.tarea, fecha: HOY, horas: b.horas }, ctx());
  estado = ajustarTarea(estado, { asignatura: b.asignatura, tarea: b.tarea, extraHoras: 1, fecha: HOY }, ctx());
  const c = calcularPlan({ planes, estado, hoy: HOY });
  assert.deepEqual(firma(c.dia.bloques), firma(antes.dia.bloques));
  assert.equal(c.dia.bloques[0].pendiente, 0);
  assert.equal(horasProximas(c, b.asignatura, b.tarea) >= 1, true);
});

// N4: quitar hoy un tiempo extra pedido otro dia se aplica ya (no deja bloques de horas que la
// tarea ya no tiene).
test('N4: quitar hoy el tiempo extra pedido ayer no deja un bloque mayor que lo que le queda a la tarea', () => {
  const ctx = crearContexto();
  const ayer = sumarDias(HOY, -1);
  const planes = { AAA: plan('AAA', [['a1', 2], ['a2', 6]]), BBB: plan('BBB', serie('b', 6, 2)) };
  let estado = estadoCon([{ id: 'AAA', examen: '2026-03-12' }, { id: 'BBB', examen: '2026-03-20' }]);
  // Caso B: tarea sin empezar, ayer se pidieron +2 h y hoy se quitan
  let e = ajustarTarea(estado, { asignatura: 'AAA', tarea: 'a1', extraHoras: 2, fecha: ayer }, ctx());
  e = ajustarTarea(e, { asignatura: 'AAA', tarea: 'a1', extraHoras: 0, fecha: HOY }, ctx());
  let c = calcularPlan({ planes, estado: e, hoy: HOY });
  for (const b of c.dia.bloques.filter((x) => x.tarea === 'a1')) assert.ok(b.horas <= 2 && b.pendiente <= 2, `bloque a1 de ${b.horas} h`);

  // Caso A: la tarea ya tenia hechas sus horas; ayer se pidio +1 h y hoy se quita
  estado = registrar(estado, { asignatura: 'AAA', tarea: 'a1', fecha: ayer, horas: 2 }, ctx());
  e = ajustarTarea(estado, { asignatura: 'AAA', tarea: 'a1', extraHoras: 1, fecha: ayer }, ctx());
  e = ajustarTarea(e, { asignatura: 'AAA', tarea: 'a1', extraHoras: 0, fecha: HOY }, ctx());
  c = calcularPlan({ planes, estado: e, hoy: HOY });
  assert.equal(c.dia.bloques.some((b) => b.tarea === 'a1'), false, 'sin bloque «hecho» que nadie ha estudiado');
  assert.equal(c.dia.horasHechas, 0);
});

// E3: el ritmo real (horas dedicadas / previstas de las tareas terminadas) se mide y se avisa.
test('E3: si las tareas terminadas han llevado un 50 % mas, hay aviso de ritmo y el profesor lo ve', () => {
  const ctx = crearContexto();
  const ayer = sumarDias(HOY, -1);
  const planes = { AAA: plan('AAA', serie('a', 14, 1)), BBB: plan('BBB', serie('b', 6, 2)) };
  let estado = estadoCon([{ id: 'AAA', examen: '2026-03-25' }, { id: 'BBB', examen: '2026-03-27' }]);
  const sinRitmo = calcularPlan({ planes, estado, hoy: HOY });
  assert.equal(sinRitmo.asignaturas.AAA.ritmo, null);
  assert.deepEqual(tipos(sinRitmo, 'AAA'), []);
  for (let i = 1; i <= 6; i++) {
    estado = ajustarTarea(estado, { asignatura: 'AAA', tarea: `a${i}`, extraHoras: 0.5, fecha: ayer }, ctx());
    estado = registrar(estado, { asignatura: 'AAA', tarea: `a${i}`, fecha: ayer, horas: 1.5 }, ctx());
  }
  const c = calcularPlan({ planes, estado, hoy: HOY });
  const a = c.asignaturas.AAA;
  assert.equal(a.ritmo, 1.5);
  assert.equal(a.horasRestantes, 8);
  assert.equal(a.horasDeMas, 4);
  const aviso = c.avisos.find((x) => x.asignatura === 'AAA' && x.tipo === 'ritmo');
  assert.ok(aviso, 'aviso de ritmo');
  assert.match(aviso.texto, /50 % más/);
  assert.equal(progresoParaProfesor({ id: 'AAA', plan: planes.AAA, estado, calculo: c, ahora: '2026-03-02T10:00:00Z' }).resumen.ritmo, 1.5);
  // Con pocas tareas terminadas no se mide
  assert.equal(c.asignaturas.BBB.ritmo, null);
});

// E5: con solo la recta final pendiente, el colchon no dice nada: no es «justa».
test('E5: si solo quedan tareas de recta final que caben, el estado es «bien», no «justa»', () => {
  const ctx = crearContexto();
  const ayer = sumarDias(HOY, -1);
  const examen = sumarDias(HOY, 3);
  const planes = {
    AAA: plan('AAA', [['t1', 4], ['simulacro', 2, { ventanaFinalDias: 3 }], ['repaso', 2, { ventanaFinalDias: 2 }]]),
    BBB: plan('BBB', serie('b', 4, 2)),
  };
  let estado = estadoCon([{ id: 'AAA', examen }, { id: 'BBB', examen: '2026-03-20' }]);
  estado = registrar(estado, { asignatura: 'AAA', tarea: 't1', fecha: ayer, horas: 4, completa: true }, ctx());
  const c = calcularPlan({ planes, estado, hoy: HOY });
  const a = c.asignaturas.AAA;
  assert.equal(a.soloFinales, true);
  assert.equal(a.horasSinPlanificar, 0);
  assert.equal(a.estado, 'bien');
  assert.equal(a.finNormal, null, 'el temario normal ya esta terminado');
  assert.equal(c.asignaturas.BBB.soloFinales, false);
});

// E6 / E7: el calculo expone el dia mas cargado de los que vienen y el fin del temario normal.
test('E6/E7: cargaMaxima cubre todos los dias que vienen y finNormal no pasa de finPrevisto', () => {
  const planes = {
    AAA: plan('AAA', [...serie('a', 8, 2), ['simulacro', 3, { ventanaFinalDias: 3 }], ['repaso', 3, { ventanaFinalDias: 2 }]]),
    BBB: plan('BBB', serie('b', 6, 3)),
  };
  const estado = estadoCon([{ id: 'AAA', examen: '2026-03-14' }, { id: 'BBB', examen: '2026-03-20' }]);
  const c = calcularPlan({ planes, estado, hoy: HOY });
  assert.ok(c.cargaMaxima >= c.cargaDiaria);
  for (const d of c.proximos) assert.ok(d.horas <= c.cargaMaxima, `${d.fecha}: ${d.horas} h > ${c.cargaMaxima} h`);
  const a = c.asignaturas.AAA;
  assert.ok(a.finNormal !== null && a.finNormal < a.finPrevisto, `${a.finNormal} / ${a.finPrevisto}`);
});

// N3: cada bloque sabe de que dia es su calculo (un dialogo que se queda abierto al pasar la
// medianoche no debe apuntar como de hoy las horas de ayer).
test('N3: los bloques llevan la fecha del calculo', () => {
  const { planes, estado } = escenario();
  const c = calcularPlan({ planes, estado, hoy: HOY });
  for (const b of c.dia.bloques) assert.equal(b.fechaCalculo, HOY);
  for (const d of c.proximos) for (const b of d.bloques) assert.equal(b.fechaCalculo, HOY);
});

test('E1: los exámenes de práctica (tipo simulacro) se planifican de una vez siempre que se puede', () => {
  const hoy = '2027-03-01';
  const tiposDe = (tipoPractica) => {
    const planes = {};
    const asignaturas = [];
    ['AAA', 'BBB', 'CCC'].forEach((id, i) => {
      const tareas = [];
      for (let k = 1; k <= 12; k++) {
        tareas.push({ id: `t${k}`, titulo: `Tema ${k}`, tipo: 'teoria', horas: [1.5, 2, 2.5][(k + i) % 3] });
        if (k % 3 === 0) tareas.push({ id: `p${k}`, titulo: `Examen de práctica ${k}`, tipo: tipoPractica, horas: 3 });
      }
      planes[id] = validarPlan({ version: 1, asignatura: id, nombre: id, actualizado: hoy, tareas }, { idEsperado: id }).plan;
      asignaturas.push({ id, examen: sumarDias(hoy, 20 + 4 * i) });
    });
    const estado = estadoInicial({ asignaturas, horasMin: 5, horasMax: 8, horasDiaExamen: 3, ahora: `${hoy}T08:00:00Z` });
    const c = calcularPlan({ planes, estado, hoy });
    const dias = [{ bloques: c.dia.bloques }, ...c.proximos];
    let partidas = 0;
    let total = 0;
    for (const id of ['AAA', 'BBB', 'CCC']) {
      for (const t of planes[id].tareas.filter((x) => x.id.startsWith('p'))) {
        total++;
        if (dias.filter((d) => d.bloques.some((b) => b.asignatura === id && b.tarea === t.id)).length > 1) partidas++;
      }
    }
    return { partidas, total };
  };
  const simulacros = tiposDe('simulacro');
  const practicas = tiposDe('practica');
  assert.equal(simulacros.total, 12);
  assert.ok(simulacros.partidas < practicas.partidas, `simulacro ${simulacros.partidas}, práctica ${practicas.partidas}`);
  assert.ok(simulacros.partidas <= 1, `simulacro ${simulacros.partidas} de 12`);
});

test('E2E-7: progreso.json dice que el examen es hoy y cuenta las horas de tareas quitadas del plan', () => {
  const hoy = '2027-03-10';
  const asignaturas = [{ id: 'AAA', examen: hoy }, { id: 'BBB', examen: '2027-03-20' }];
  let estado = estadoInicial({ asignaturas, horasMin: 5, horasMax: 8, horasDiaExamen: 3, ahora: '2027-03-01T08:00:00Z' });
  estado = registrar(estado, { asignatura: 'BBB', tarea: 'vieja', fecha: '2027-03-09', horas: 1.5 }, { id: 'r1', ahora: '2027-03-09T18:00:00Z' });
  const plan = (id) => validarPlan({ version: 1, asignatura: id, nombre: id, actualizado: hoy, tareas: [{ id: 'b1', titulo: 'B1', horas: 2 }] }, { idEsperado: id }).plan;
  const planes = { AAA: plan('AAA'), BBB: plan('BBB') };
  const calculo = calcularPlan({ planes, estado, hoy });
  const a = progresoParaProfesor({ id: 'AAA', plan: planes.AAA, estado, calculo, ahora: '2027-03-10T09:00:00Z' });
  assert.equal(a.resumen.estado, 'examinada');
  assert.match(a.notas, /^El examen es hoy/);
  const b = progresoParaProfesor({ id: 'BBB', plan: planes.BBB, estado, calculo, ahora: '2027-03-10T09:00:00Z' });
  assert.doesNotMatch(b.notas, /examen es hoy/);
  assert.match(b.notas, /1,5 h dedicadas a tareas que ya no están en el plan \(vieja\)/);
  assert.deepEqual(b.tareas.map((t) => t.id), ['b1']);
});

// ---------- tareas que el profesor da por hechas con fecha (hechaEl) ----------

test('hecha por el profesor hoy: cuenta como estudiada hoy y no descoloca la lista de hoy', () => {
  const { planes, estado } = escenario();
  const antes = calcularPlan({ planes, estado, hoy: HOY });
  const primero = antes.dia.bloques[0];
  assert.equal(primero.asignatura, 'AAA');

  const marcar = (extra) => ({
    ...planes,
    AAA: { ...planes.AAA, tareas: planes.AAA.tareas.map((t) => (t.id === primero.tarea ? { ...t, estado: 'hecha', ...extra } : t)) },
  });

  // Sin fecha (comportamiento de siempre): la tarea desaparece y hoy no hay nada apuntado.
  const sinFecha = calcularPlan({ planes: marcar({}), estado, hoy: HOY });
  assert.equal(sinFecha.dia.horasHechas, 0);
  assert.ok(!sinFecha.dia.bloques.some((b) => b.tarea === primero.tarea));

  // Con fecha de hoy: misma lista de hoy, el bloque sale hecho y sus horas cuentan.
  const conFecha = calcularPlan({ planes: marcar({ hechaEl: HOY }), estado, hoy: HOY });
  assert.deepEqual(firma(conFecha.dia.bloques), firma(antes.dia.bloques));
  const bloque = conFecha.dia.bloques.find((b) => b.tarea === primero.tarea);
  assert.equal(bloque.hecho, true);
  assert.equal(conFecha.dia.horasHechas, 2);
  assert.equal(conFecha.asignaturas.AAA.horasDedicadas, 2);
  assert.equal(conFecha.asignaturas.AAA.horasRestantes, antes.asignaturas.AAA.horasRestantes - 2);
  assert.deepEqual(conFecha.historial, [{
    fecha: HOY,
    horas: 2,
    tareas: [{ asignatura: 'AAA', tarea: primero.tarea, titulo: primero.titulo, horas: 2, completa: true, delProfesor: true }],
  }]);
  // No se guarda nada: el estado de entrada no cambia.
  assert.equal(Object.keys(estado.registros).length, 0);

  // Al dia siguiente ya no esta en el plan y sigue en el historial.
  const manana = calcularPlan({ planes: marcar({ hechaEl: HOY }), estado, hoy: MANANA });
  assert.ok(!manana.dia.bloques.some((b) => b.tarea === primero.tarea));
  assert.equal(manana.dia.horasHechas, 0);
  assert.equal(manana.historial[0].fecha, HOY);

  // El profesor ve esas horas en progreso.json.
  const progreso = progresoParaProfesor({ id: 'AAA', plan: marcar({ hechaEl: HOY }).AAA, estado, calculo: conFecha, ahora: `${HOY}T12:00:00` });
  const tarea = progreso.tareas.find((t) => t.id === primero.tarea);
  assert.equal(tarea.estado, 'hecha');
  assert.equal(tarea.horasDedicadas, 2);
  assert.equal(tarea.terminadaEl, HOY);
});

test('hecha por el profesor: solo se añade lo que faltaba y manda lo que ya termino el alumno', () => {
  const { planes, estado, ctx } = escenario();
  const con = (id) => ({ ...planes, AAA: { ...planes.AAA, tareas: planes.AAA.tareas.map((t) => (t.id === id ? { ...t, estado: 'hecha', hechaEl: HOY } : t)) } });

  // Media hora apuntada por el alumno + el resto por el profesor = las 2 h de la tarea.
  const parcial = registrar(estado, { asignatura: 'AAA', tarea: 'a1', fecha: HOY, horas: 0.5 }, ctx());
  const c1 = calcularPlan({ planes: con('a1'), estado: parcial, hoy: HOY });
  assert.equal(c1.dia.horasHechas, 2);
  assert.equal(c1.historial[0].tareas.find((t) => t.tarea === 'a1').horas, 2);

  // Terminada por el alumno con 1 h: no se inventan horas.
  const terminada = registrar(estado, { asignatura: 'AAA', tarea: 'a1', fecha: HOY, horas: 1, completa: true }, ctx());
  const c2 = calcularPlan({ planes: con('a1'), estado: terminada, hoy: HOY });
  assert.equal(c2.dia.horasHechas, 1);
  assert.equal(c2.historial[0].tareas.find((t) => t.tarea === 'a1').delProfesor, false);

  // Una fecha futura (reloj del PC adelantado) cuenta como hoy.
  const futura = { ...planes, AAA: { ...planes.AAA, tareas: planes.AAA.tareas.map((t) => (t.id === 'a1' ? { ...t, estado: 'hecha', hechaEl: MANANA } : t)) } };
  assert.equal(calcularPlan({ planes: futura, estado, hoy: HOY }).dia.horasHechas, 2);
});
