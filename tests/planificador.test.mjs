import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planificar } from '../js/planificador.js';

// ---------------------------------------------------------------------------------------------
// Utilidades independientes del código de producción
// ---------------------------------------------------------------------------------------------

const aDia = (f) => {
  const [a, m, d] = f.split('-').map(Number);
  return Date.UTC(a, m - 1, d) / 86400000;
};
const deDia = (n) => new Date(n * 86400000).toISOString().slice(0, 10);
const mas = (f, n) => deDia(aDia(f) + n);
const esMedia = (h) => Number.isFinite(h) && Math.abs(h * 2 - Math.round(h * 2)) < 1e-9;
const suma = (lista, f = (x) => x) => lista.reduce((s, x) => s + f(x), 0);

// Generador pseudoaleatorio con semilla (mulberry32)
function crearAzar(semilla) {
  let a = semilla >>> 0;
  const sig = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const entero = (min, max) => min + Math.floor(sig() * (max - min + 1));
  return { sig, entero, prob: (p) => sig() < p, elige: (lista) => lista[entero(0, lista.length - 1)] };
}

const PREDETERMINADOS = { horasMin: 5, horasMax: 8, horasDiaExamen: 3, dias: {}, bloqueObjetivo: 2, maxAsignaturasDia: 3, diasColchon: 2 };

// Capacidad máxima de un día según el contrato
function capMaxEsperada(e, fecha) {
  if (Object.hasOwn(e.dias, fecha)) return e.dias[fecha];
  if (e.asignaturas.some((a) => a.examen === fecha)) return Math.min(e.horasMax, e.horasDiaExamen);
  return e.horasMax;
}

const activas = (e) => e.asignaturas.filter((a) => a.examen > e.hoy);
const horasDe = (a) => suma(a.tareas, (t) => t.horas);

// Comprobador EDF independiente: ¿existe algún plan que coloque todo el trabajo de cada
// asignatura antes de su examen usando como mucho capMax(d) cada día?
function factibleEDF(e) {
  const porExamen = [...activas(e)].sort((a, b) => (a.examen < b.examen ? -1 : a.examen > b.examen ? 1 : 0));
  let trabajo = 0;
  for (let k = 0; k < porExamen.length; k++) {
    trabajo += horasDe(porExamen[k]);
    const examen = porExamen[k].examen;
    if (k + 1 < porExamen.length && porExamen[k + 1].examen === examen) continue;
    let capacidad = 0;
    for (let n = aDia(e.hoy); n < aDia(examen); n++) capacidad += capMaxEsperada(e, deDia(n));
    if (trabajo > capacidad + 1e-9) return false;
  }
  return true;
}

// Flujo máximo (Edmonds-Karp) para saber si las tareas de ventana caben todas en sus ventanas.
function flujoMaximo(n, aristas, origen, destino) {
  const ady = Array.from({ length: n }, () => []);
  const cap = [];
  const hacia = [];
  for (const [u, v, c] of aristas) {
    ady[u].push(cap.length); hacia.push(v); cap.push(c);
    ady[v].push(cap.length); hacia.push(u); cap.push(0);
  }
  let flujo = 0;
  for (;;) {
    const previa = new Array(n).fill(-1);
    const cola = [origen];
    const visto = new Array(n).fill(false);
    visto[origen] = true;
    while (cola.length && !visto[destino]) {
      const u = cola.shift();
      for (const id of ady[u]) {
        if (cap[id] > 0 && !visto[hacia[id]]) {
          visto[hacia[id]] = true;
          previa[hacia[id]] = id;
          cola.push(hacia[id]);
        }
      }
    }
    if (!visto[destino]) return flujo;
    let aumento = Infinity;
    for (let v = destino; v !== origen; v = hacia[previa[v] ^ 1]) aumento = Math.min(aumento, cap[previa[v]]);
    for (let v = destino; v !== origen; v = hacia[previa[v] ^ 1]) {
      cap[previa[v]] -= aumento;
      cap[previa[v] ^ 1] += aumento;
    }
    flujo += aumento;
  }
}

// ¿Caben todas las tareas de ventana dentro de su propia ventana?
function ventanasCaben(e) {
  const hoy = aDia(e.hoy);
  const ultimo = Math.max(...activas(e).map((a) => aDia(a.examen)));
  const nDias = ultimo - hoy;
  const tareas = [];
  for (const a of activas(e)) {
    for (const t of a.tareas) {
      if (!t.ventanaFinalDias) continue;
      tareas.push({ desde: Math.max(0, aDia(a.examen) - hoy - t.ventanaFinalDias), hasta: aDia(a.examen) - hoy - 1, u: t.horas * 2 });
    }
  }
  if (tareas.length === 0) return true;
  const origen = 0;
  const destino = 1 + tareas.length + nDias;
  const aristas = [];
  tareas.forEach((t, k) => {
    aristas.push([origen, 1 + k, t.u]);
    for (let d = t.desde; d <= t.hasta; d++) aristas.push([1 + k, 1 + tareas.length + d, Infinity]);
  });
  for (let d = 0; d < nDias; d++) {
    aristas.push([1 + tareas.length + d, destino, Math.round(capMaxEsperada(e, deDia(hoy + d)) * 2)]);
  }
  return flujoMaximo(destino + 1, aristas, origen, destino) === suma(tareas, (t) => t.u);
}

const CLAVES_ASIGNATURA = ['colchonDias', 'finNormal', 'finPrevisto', 'horasPlanificadas', 'horasRestantes', 'horasSinPlanificar'];

// Comprueba los 9 invariantes del contrato y la coherencia general de la salida.
function comprobar(entradaParcial, etiqueta = '') {
  const e = { ...PREDETERMINADOS, ...entradaParcial };
  const copia = structuredClone(entradaParcial);
  const plan = planificar(entradaParcial);
  const m = (texto) => `${etiqueta} ${texto}`;

  // 7. No muta la entrada y es determinista
  assert.deepEqual(entradaParcial, copia, m('la entrada no debe mutar'));
  assert.deepEqual(planificar(structuredClone(copia)), plan, m('determinista'));

  // Días: uno por fecha desde hoy hasta el último examen
  const act = activas(e);
  const ultimoExamen = act.length ? act.map((a) => a.examen).sort().at(-1) : e.hoy;
  assert.equal(plan.dias.length, aDia(ultimoExamen) - aDia(e.hoy) + 1, m('número de días'));
  const idAsig = new Map(e.asignaturas.map((a) => [a.id, a]));
  const porTarea = new Map(); // 'asig/tarea' → { horas, primero, ultimo, bloques }
  const reservado = new Map();
  let cargaObservada = 0; // horas del día más cargado de los que tienen trabajo normal
  plan.dias.forEach((d, i) => {
    assert.equal(d.fecha, mas(e.hoy, i), m('fechas consecutivas'));
    assert.equal(d.capacidad, capMaxEsperada(e, d.fecha), m(`capacidad ${d.fecha}`));
    assert.deepEqual([...d.examenes].sort(), e.asignaturas.filter((a) => a.examen === d.fecha).map((a) => a.id).sort(),
      m(`exámenes ${d.fecha}`));
    assert.ok(Math.abs(d.horas - suma(d.bloques, (b) => b.horas)) < 1e-9, m(`horas del día ${d.fecha}`));
    // 2. Capacidad
    assert.ok(d.horas <= d.capacidad + 1e-9, m(`inv 2: ${d.fecha} supera capMax (${d.horas} > ${d.capacidad})`));
    if (d.capacidad === 0) assert.equal(d.bloques.length, 0, m(`inv 2: día libre ${d.fecha} con bloques`));
    const vistos = new Set();
    let res = 0;
    for (const b of d.bloques) {
      const a = idAsig.get(b.asignatura);
      assert.ok(a, m('bloque de asignatura desconocida'));
      // 1. Antes del examen y no antes de hoy
      assert.ok(d.fecha < a.examen && d.fecha >= e.hoy, m(`inv 1: bloque de ${a.id} el ${d.fecha}, examen ${a.examen}`));
      // 8. Múltiplos de 0,5 y > 0
      assert.ok(esMedia(b.horas) && b.horas >= 0.5, m(`inv 8: horas ${b.horas}`));
      const tarea = a.tareas.find((t) => t.id === b.tarea);
      assert.ok(tarea, m('bloque de tarea desconocida'));
      const clave = `${b.asignatura}/${b.tarea}`;
      assert.ok(!vistos.has(clave), m(`más de un bloque de ${clave} el ${d.fecha}`));
      vistos.add(clave);
      const reg = porTarea.get(clave) ?? { horas: 0, primero: i, ultimo: i, dias: [] };
      assert.equal(b.antes, reg.horas, m(`campo antes de ${clave}`));
      assert.equal(b.total, tarea.horas, m(`campo total de ${clave}`));
      assert.equal(b.final, Boolean(tarea.ventanaFinalDias), m(`campo final de ${clave}`));
      reg.horas += b.horas;
      reg.ultimo = i;
      reg.dias.push(i);
      porTarea.set(clave, reg);
      if (b.final) res += b.horas;
    }
    reservado.set(d.fecha, res);
    if (d.bloques.some((b) => !b.final)) cargaObservada = Math.max(cargaObservada, d.horas);
  });

  // 3. Planificado + sin planificar = restante
  const sinPorTarea = new Map();
  for (const s of plan.sinPlanificar) {
    assert.ok(esMedia(s.horas) && s.horas >= 0.5, m('inv 8: sin planificar'));
    const clave = `${s.asignatura}/${s.tarea}`;
    assert.ok(!sinPorTarea.has(clave), m('sinPlanificar repetido'));
    sinPorTarea.set(clave, s.horas);
  }
  let totalSin = 0;
  for (const a of e.asignaturas) {
    const pa = plan.porAsignatura[a.id];
    assert.ok(pa, m(`porAsignatura sin ${a.id}`));
    assert.deepEqual(Object.keys(pa).sort(), CLAVES_ASIGNATURA, m('campos de porAsignatura'));
    if (!(a.examen > e.hoy)) {
      assert.deepEqual(pa, { horasRestantes: 0, horasPlanificadas: 0, horasSinPlanificar: 0, finPrevisto: null, finNormal: null, colchonDias: 0 },
        m('asignatura ya examinada'));
      for (const t of a.tareas) {
        assert.ok(!porTarea.has(`${a.id}/${t.id}`) && !sinPorTarea.has(`${a.id}/${t.id}`), m('trabajo de asignatura examinada'));
      }
      continue;
    }
    let planificadas = 0;
    let sin = 0;
    let ultimo = -1;
    let ultimoNormal = -1;
    let primerFinal = Infinity;
    for (const t of a.tareas) {
      const clave = `${a.id}/${t.id}`;
      const p = porTarea.get(clave)?.horas ?? 0;
      const s = sinPorTarea.get(clave) ?? 0;
      assert.ok(Math.abs(p + s - t.horas) < 1e-9, m(`inv 3: ${clave} planificado ${p} + sin ${s} ≠ ${t.horas}`));
      planificadas += p;
      sin += s;
      const reg = porTarea.get(clave);
      if (!reg) continue;
      ultimo = Math.max(ultimo, reg.ultimo);
      if (t.ventanaFinalDias) primerFinal = Math.min(primerFinal, reg.primero);
      else ultimoNormal = Math.max(ultimoNormal, reg.ultimo);
    }
    totalSin += sin;
    assert.equal(pa.horasRestantes, horasDe(a), m('horasRestantes'));
    assert.equal(pa.horasPlanificadas, planificadas, m('horasPlanificadas'));
    assert.equal(pa.horasSinPlanificar, sin, m('horasSinPlanificar'));
    assert.equal(pa.finPrevisto, ultimo >= 0 ? plan.dias[ultimo].fecha : null, m('finPrevisto'));
    assert.equal(pa.finNormal, ultimoNormal >= 0 ? plan.dias[ultimoNormal].fecha : null, m('finNormal'));
    // El trabajo normal de una asignatura no sigue después del día de su primera tarea final
    assert.ok(ultimoNormal <= primerFinal, m(`trabajo normal de ${a.id} después de empezar sus tareas finales`));
    // colchón: jornadas de cargaDiaria horas (como mucho una por día) que quedan libres entre el
    // último bloque normal y el examen; no están libres las horas de tareas finales ni el trabajo
    // normal de las asignaturas que se examinan antes o el mismo día (0 si algo no cabe)
    const jornada = Math.max(0.5, plan.cargaDiaria);
    let libres = 0;
    for (let i = ultimoNormal + 1; plan.dias[i].fecha < a.examen; i++) {
      const d = plan.dias[i];
      const ocupadas = suma(d.bloques.filter((b) => b.final || idAsig.get(b.asignatura).examen <= a.examen), (b) => b.horas);
      libres += Math.min(jornada, Math.max(0, d.capacidad - ocupadas));
    }
    assert.equal(pa.colchonDias, sin > 0 ? 0 : Math.floor(libres / jornada + 1e-9), m(`colchonDias de ${a.id}`));
    const avisoNoCabe = plan.avisos.find((x) => x.tipo === 'no-cabe' && x.asignatura === a.id);
    assert.equal(Boolean(avisoNoCabe), sin > 0, m('aviso no-cabe'));
    if (avisoNoCabe) {
      const esperado = `${sin <= 1 ? 'No cabe' : 'No caben'} ${String(sin).replace('.', ',')} h de ${a.id} antes de su examen.`;
      assert.equal(avisoNoCabe.texto, esperado, m('texto del aviso no-cabe'));
    }

    // 4. Orden de las tareas normales
    let finAnterior = -1;
    let anteriorIncompleta = false;
    for (const t of a.tareas.filter((x) => !x.ventanaFinalDias)) {
      const reg = porTarea.get(`${a.id}/${t.id}`);
      if (reg) {
        assert.ok(!anteriorIncompleta, m(`inv 4: ${a.id}/${t.id} empieza con una anterior sin terminar`));
        assert.ok(reg.primero >= finAnterior, m(`inv 4: ${a.id}/${t.id} empieza antes de que termine la anterior`));
        finAnterior = reg.ultimo;
      }
      if (sinPorTarea.has(`${a.id}/${t.id}`)) anteriorIncompleta = true;
    }

    // Orden entre tareas de ventana de la misma asignatura: una posterior en la lista cuya
    // ventana no es más ancha nunca empieza antes de que termine la anterior
    const finales = a.tareas.filter((x) => x.ventanaFinalDias);
    for (let j = 1; j < finales.length; j++) {
      const regB = porTarea.get(`${a.id}/${finales[j].id}`);
      if (!regB) continue;
      for (let k = 0; k < j; k++) {
        const regA = porTarea.get(`${a.id}/${finales[k].id}`);
        if (!regA || finales[j].ventanaFinalDias > finales[k].ventanaFinalDias) continue;
        assert.ok(regB.primero >= regA.ultimo, m(`orden entre tareas de ventana: ${a.id}/${finales[j].id} antes que ${finales[k].id}`));
      }
    }

    // 9 (parte): aviso de ventana si y solo si algún bloque final queda fuera de su ventana
    let fuera = false;
    for (const t of a.tareas.filter((x) => x.ventanaFinalDias)) {
      const reg = porTarea.get(`${a.id}/${t.id}`);
      if (reg && plan.dias[reg.primero].fecha < mas(a.examen, -t.ventanaFinalDias)) fuera = true;
    }
    assert.equal(plan.avisos.some((x) => x.tipo === 'ventana' && x.asignatura === a.id), fuera, m(`aviso de ventana de ${a.id}`));
  }
  assert.equal(plan.horasSinPlanificar, totalSin, m('horasSinPlanificar total'));
  assert.equal(plan.sinPlanificar.length, sinPorTarea.size);
  assert.equal(plan.factible, totalSin === 0, m('factible ⇔ nada sin planificar'));
  for (const x of plan.avisos) {
    assert.ok(['no-cabe', 'ventana'].includes(x.tipo), m(`tipo de aviso ${x.tipo}`));
    assert.ok(typeof x.texto === 'string' && x.texto.length > 0 && idAsig.has(x.asignatura));
  }

  // 5. Si existe un plan factible a capacidad máxima, el plan es factible
  const esperadoFactible = factibleEDF(e);
  assert.equal(plan.factible, esperadoFactible, m(`inv 5: factible debería ser ${esperadoFactible}`));

  // 6. Nivel de carga
  assert.ok(esMedia(plan.cargaDiaria), m('cargaDiaria múltiplo de 0,5'));
  const capMaxima = Math.max(...plan.dias.map((d) => d.capacidad));
  assert.ok(plan.cargaDiaria >= Math.min(e.horasMin, e.horasMax) && plan.cargaDiaria <= Math.max(e.horasMin, capMaxima),
    m(`cargaDiaria ${plan.cargaDiaria} fuera de rango`));
  for (const d of plan.dias) {
    assert.ok(d.horas <= Math.max(plan.cargaDiaria, reservado.get(d.fecha)) + 1e-9,
      m(`inv 6: ${d.fecha} tiene ${d.horas} h con carga ${plan.cargaDiaria} y reservado ${reservado.get(d.fecha)}`));
  }
  // cargaDiaria es la jornada más larga con trabajo normal (como mínimo horasMin) …
  assert.equal(plan.cargaDiaria, Math.max(Math.min(e.horasMin, e.horasMax), cargaObservada), m('cargaDiaria'));
  // … y no pasa del nivel mínimo con el que cabe el trabajo normal salvo para dejar colchón, y
  // entonces no pasa del tope fijo (dos tercios del margen entre horasMin y horasMax). Sin
  // colchón (diasColchon 0) es el nivel mínimo, como en el algoritmo de referencia. Fecha
  // límite del trabajo normal de cada asignatura: su examen o, si tiene tareas finales, el día
  // siguiente al primer bloque final.
  if (plan.factible) {
    const limite = new Map();
    for (const a of act) {
      let primero = Infinity;
      for (const t of a.tareas.filter((x) => x.ventanaFinalDias)) primero = Math.min(primero, porTarea.get(`${a.id}/${t.id}`)?.primero ?? Infinity);
      limite.set(a.id, Math.min(aDia(a.examen) - aDia(e.hoy), primero + 1));
    }
    const normales = (a) => suma(a.tareas.filter((t) => !t.ventanaFinalDias), (t) => t.horas);
    const cabeCon = (nivel) => act.every((a) => {
      const trabajo = suma(act.filter((b) => limite.get(b.id) <= limite.get(a.id)), normales);
      const capacidad = suma(plan.dias.slice(0, limite.get(a.id)), (d) => Math.max(0, Math.min(d.capacidad, nivel) - reservado.get(d.fecha)));
      return trabajo <= capacidad + 1e-9;
    });
    let minimo = Math.min(e.horasMin, e.horasMax);
    while (minimo < capMaxima && !cabeCon(minimo)) minimo += 0.5;
    assert.ok(plan.cargaDiaria >= minimo - 1e-9, m(`cargaDiaria ${plan.cargaDiaria} por debajo del nivel mínimo ${minimo}`));
    const hMin = Math.min(e.horasMin, e.horasMax);
    const topeColchon = e.diasColchon > 0 ? hMin + Math.ceil((2 * (e.horasMax - hMin) * 2) / 3 - 1e-9) / 2 : 0;
    assert.ok(plan.cargaDiaria <= Math.max(minimo, topeColchon) + 1e-9,
      m(`cargaDiaria ${plan.cargaDiaria} supera el nivel mínimo ${minimo} y el tope para dejar colchón ${topeColchon}`));
  }

  // 9. Si todas las tareas de ventana caben en sus ventanas, ninguna queda fuera
  if (act.length && ventanasCaben(e)) {
    assert.ok(!plan.avisos.some((x) => x.tipo === 'ventana'), m('inv 9: había sitio en las ventanas'));
    assert.ok(!plan.sinPlanificar.some((s) => idAsig.get(s.asignatura).tareas.find((t) => t.id === s.tarea).ventanaFinalDias),
      m('inv 9: tarea de ventana sin planificar habiendo sitio'));
  }
  return plan;
}

const tarea = (id, horas, ventanaFinalDias) => (ventanaFinalDias ? { id, horas, ventanaFinalDias } : { id, horas });
const bloquesDe = (plan, asig, t) => plan.dias.flatMap((d) => d.bloques.filter((b) => b.asignatura === asig && (!t || b.tarea === t)).map((b) => ({ ...b, fecha: d.fecha })));
const diaDe = (plan, fecha) => plan.dias.find((d) => d.fecha === fecha);

// ---------------------------------------------------------------------------------------------
// Casos unitarios
// ---------------------------------------------------------------------------------------------

test('sin asignaturas devuelve solo el día de hoy, vacío y factible', () => {
  const plan = comprobar({ hoy: '2026-12-01', asignaturas: [] });
  assert.equal(plan.dias.length, 1);
  assert.deepEqual(plan.dias[0], { fecha: '2026-12-01', capacidad: 8, examenes: [], horas: 0, bloques: [] });
  assert.equal(plan.factible, true);
  assert.equal(plan.horasSinPlanificar, 0);
  assert.deepEqual(plan.sinPlanificar, []);
  assert.deepEqual(plan.avisos, []);
  assert.deepEqual(plan.porAsignatura, {});
});

test('valores por defecto y forma de la salida', () => {
  const plan = comprobar({
    hoy: '2026-12-01',
    asignaturas: [{ id: 'AAA', examen: '2026-12-05', tareas: [tarea('t1', 2), tarea('t2', 1.5)] }],
  });
  assert.equal(plan.dias.length, 5);
  assert.equal(plan.cargaDiaria, 5);
  assert.deepEqual(plan.dias[0].bloques, [
    { asignatura: 'AAA', tarea: 't1', horas: 2, antes: 0, total: 2, final: false },
    { asignatura: 'AAA', tarea: 't2', horas: 1.5, antes: 0, total: 1.5, final: false },
  ]);
  assert.equal(plan.dias[4].capacidad, 3); // día de examen
  assert.deepEqual(plan.dias[4].examenes, ['AAA']);
  assert.deepEqual(plan.porAsignatura.AAA, {
    horasRestantes: 3.5, horasPlanificadas: 3.5, horasSinPlanificar: 0,
    finPrevisto: '2026-12-01', finNormal: '2026-12-01', colchonDias: 3,
  });
});

test('hoy no válido lanza un error', () => {
  assert.throws(() => planificar({ hoy: '2026-13-01', asignaturas: [] }), TypeError);
  assert.throws(() => planificar({}), TypeError);
});

test('inv 1: nada en el día del examen ni después; asignaturas con examen ≤ hoy se ignoran', () => {
  const plan = comprobar({
    hoy: '2026-12-10',
    asignaturas: [
      { id: 'AAA', examen: '2026-12-10', tareas: [tarea('a1', 4)] }, // examen hoy
      { id: 'BBB', examen: '2026-12-01', tareas: [tarea('b1', 4)] }, // ya pasó
      { id: 'CCC', examen: '2026-12-12', tareas: [tarea('c1', 30)] },
    ],
  });
  assert.equal(bloquesDe(plan, 'AAA').length, 0);
  assert.equal(bloquesDe(plan, 'BBB').length, 0);
  assert.equal(plan.porAsignatura.AAA.horasRestantes, 0);
  assert.deepEqual(plan.dias[0].examenes, ['AAA']);
  assert.equal(plan.dias[0].capacidad, 3); // hoy hay examen de AAA
  assert.equal(diaDe(plan, '2026-12-12').bloques.length, 0);
  // CCC: 3 h hoy (día de examen de AAA) + 8 h mañana; el resto no cabe
  assert.equal(plan.porAsignatura.CCC.horasPlanificadas, 11);
  assert.equal(plan.porAsignatura.CCC.horasSinPlanificar, 19);
  assert.equal(plan.factible, false);
  assert.deepEqual(plan.sinPlanificar, [{ asignatura: 'CCC', tarea: 'c1', horas: 19 }]);
  assert.deepEqual(plan.avisos.map((a) => [a.tipo, a.asignatura]), [['no-cabe', 'CCC']]);
  assert.match(plan.avisos[0].texto, /19 h/);
});

test('inv 2: capacidades fijadas a mano mandan (día libre, menos horas y más que horasMax)', () => {
  const plan = comprobar({
    hoy: '2026-12-01',
    asignaturas: [{ id: 'AAA', examen: '2026-12-06', tareas: [tarea('t1', 40), tarea('t2', 10)] }],
    dias: { '2026-12-02': 0, '2026-12-03': 2.5, '2026-12-04': 12, '2026-12-06': 6 },
  });
  assert.equal(diaDe(plan, '2026-12-02').capacidad, 0);
  assert.equal(diaDe(plan, '2026-12-02').bloques.length, 0);
  assert.equal(diaDe(plan, '2026-12-03').horas, 2.5);
  assert.equal(diaDe(plan, '2026-12-04').horas, 12); // lo fijado a mano puede superar horasMax
  assert.equal(diaDe(plan, '2026-12-06').capacidad, 6); // fijado a mano en día de examen
  assert.equal(plan.porAsignatura.AAA.horasPlanificadas, 8 + 0 + 2.5 + 12 + 8);
  assert.equal(plan.cargaDiaria, 12);
});

test('«hoy no puedo estudiar»: marcar un día libre desplaza el trabajo a los días siguientes', () => {
  const base = {
    hoy: '2026-12-01',
    asignaturas: [
      { id: 'AAA', examen: '2026-12-21', tareas: Array.from({ length: 20 }, (_, k) => tarea(`a${k}`, 2)) },
      { id: 'BBB', examen: '2026-12-23', tareas: Array.from({ length: 20 }, (_, k) => tarea(`b${k}`, 2)) },
    ],
  };
  const antes = comprobar(base);
  const despues = comprobar({ ...base, dias: { '2026-12-01': 0 } });
  assert.equal(antes.dias[0].horas, 5);
  assert.equal(despues.dias[0].horas, 0);
  assert.equal(despues.factible, true);
  assert.equal(despues.horasSinPlanificar, 0);
  // lo que estaba previsto para hoy pasa a ser lo primero de mañana
  assert.deepEqual(despues.dias[1].bloques.map((b) => b.tarea), antes.dias[0].bloques.map((b) => b.tarea));
});

test('inv 3 y 8: las horas de entrada se redondean hacia arriba a medias horas y se conservan', () => {
  const plan = planificar({
    hoy: '2026-12-01',
    asignaturas: [{ id: 'AAA', examen: '2026-12-10', tareas: [tarea('t1', 1.2), tarea('t2', 0.5), tarea('t3', 2.75)] }],
  });
  assert.equal(plan.porAsignatura.AAA.horasRestantes, 1.5 + 0.5 + 3);
  assert.equal(suma(bloquesDe(plan, 'AAA', 't1'), (b) => b.horas), 1.5);
  assert.equal(suma(bloquesDe(plan, 'AAA', 't3'), (b) => b.horas), 3);
  for (const d of plan.dias) for (const b of d.bloques) assert.ok(esMedia(b.horas) && b.horas > 0);
});

test('inv 4: las tareas normales siguen el orden dado y «antes» acumula lo ya planificado', () => {
  const plan = comprobar({
    hoy: '2026-12-01',
    horasMin: 3,
    asignaturas: [{ id: 'AAA', examen: '2026-12-20', tareas: [tarea('t1', 7), tarea('t2', 0.5), tarea('t3', 4), tarea('t4', 1)] }],
  });
  const orden = plan.dias.flatMap((d) => d.bloques.map((b) => b.tarea));
  assert.deepEqual([...new Set(orden)], ['t1', 't2', 't3', 't4']);
  const t1 = bloquesDe(plan, 'AAA', 't1');
  assert.deepEqual(t1.map((b) => b.horas), [3, 3, 1]);
  assert.deepEqual(t1.map((b) => b.antes), [0, 3, 6]);
  assert.ok(t1.every((b) => b.total === 7));
});

test('paso 2: el nivel de carga es el menor que hace que todo quepa dejando el colchón pedido', () => {
  // 30 h en 10 días. Sin colchón (algoritmo de referencia): 3 h/día hasta la víspera.
  const base = {
    hoy: '2026-12-01', horasMin: 2, horasMax: 8,
    asignaturas: [{ id: 'AAA', examen: '2026-12-11', tareas: Array.from({ length: 10 }, (_, k) => tarea(`t${k}`, 3)) }],
  };
  const sinColchon = comprobar({ ...base, diasColchon: 0 });
  assert.equal(sinColchon.cargaDiaria, 3);
  assert.ok(sinColchon.dias.slice(0, 10).every((d) => d.horas === 3));
  assert.equal(sinColchon.porAsignatura.AAA.colchonDias, 0);
  // Por defecto se dejan 2 jornadas libres antes del examen: 30 h en 8 días → 4 h/día como mucho
  const plan = comprobar(base);
  assert.equal(plan.cargaDiaria, 4);
  assert.deepEqual(plan.dias.map((d) => d.horas), [4, 4, 4, 4, 3.5, 3.5, 3.5, 3.5, 0, 0, 0]);
  assert.equal(plan.porAsignatura.AAA.finPrevisto, '2026-12-08');
  assert.equal(plan.porAsignatura.AAA.colchonDias, 2);
  // con una sola jornada de colchón, 30 h en 9 días → 3,5 h/día como mucho
  const uno = comprobar({ ...base, diasColchon: 1 });
  assert.equal(uno.cargaDiaria, 3.5);
  assert.equal(uno.porAsignatura.AAA.colchonDias, 1);
  // con holgura se queda en horasMin y se trabaja cuanto antes
  const holgado = comprobar({
    hoy: '2026-12-01', horasMin: 5, horasMax: 8,
    asignaturas: [{ id: 'AAA', examen: '2026-12-21', tareas: Array.from({ length: 10 }, (_, k) => tarea(`t${k}`, 3)) }],
  });
  assert.equal(holgado.cargaDiaria, 5);
  assert.deepEqual(holgado.dias.slice(0, 7).map((d) => d.horas), [5, 5, 5, 5, 5, 5, 0]);
  assert.equal(holgado.porAsignatura.AAA.finPrevisto, '2026-12-06');
  assert.equal(holgado.porAsignatura.AAA.colchonDias, 14);
});

test('paso 2: un examen cercano muy cargado sube el nivel aunque el total sea holgado', () => {
  const plan = comprobar({
    hoy: '2026-12-01', horasMin: 4, horasMax: 8,
    asignaturas: [
      { id: 'AAA', examen: '2026-12-04', tareas: [tarea('a1', 10), tarea('a2', 10)] }, // 20 h en 3 días → 7 h/día
      { id: 'BBB', examen: '2027-01-27', tareas: [tarea('b1', 10)] },
    ],
  });
  assert.equal(plan.cargaDiaria, 7);
  assert.equal(plan.factible, true);
});

test('inv 5: lo obligatorio pasa por delante de lo más urgente', () => {
  // BBB tiene mucha más carga relativa, pero AAA tiene el examen pasado mañana y va justa.
  const plan = comprobar({
    hoy: '2026-12-01', horasMin: 5, horasMax: 8,
    asignaturas: [
      { id: 'BBB', examen: '2026-12-11', tareas: Array.from({ length: 29 }, (_, k) => tarea(`b${k}`, 2)) },
      { id: 'AAA', examen: '2026-12-03', tareas: Array.from({ length: 8 }, (_, k) => tarea(`a${k}`, 2)) },
    ],
  });
  assert.equal(plan.factible, true);
  assert.equal(plan.cargaDiaria, 8);
  assert.ok(plan.dias[0].bloques.every((b) => b.asignatura === 'AAA'));
  assert.ok(plan.dias[1].bloques.every((b) => b.asignatura === 'AAA'));
});

test('exámenes el mismo día: ambas asignaturas terminan antes y comparten los días', () => {
  const plan = comprobar({
    hoy: '2026-12-01',
    asignaturas: [
      { id: 'AAA', examen: '2026-12-15', tareas: Array.from({ length: 15 }, (_, k) => tarea(`a${k}`, 2)) },
      { id: 'BBB', examen: '2026-12-15', tareas: Array.from({ length: 15 }, (_, k) => tarea(`b${k}`, 2)) },
    ],
  });
  assert.equal(plan.factible, true);
  assert.deepEqual(diaDe(plan, '2026-12-15').examenes, ['AAA', 'BBB']);
  const conLasDos = plan.dias.filter((d) => new Set(d.bloques.map((b) => b.asignatura)).size === 2).length;
  assert.ok(conLasDos >= 10, `solo ${conLasDos} días con las dos asignaturas`);
});

test('no cabe: lo que sobra va a sinPlanificar respetando el orden, con aviso', () => {
  const plan = comprobar({
    hoy: '2026-12-01', horasMax: 6,
    asignaturas: [{ id: 'AAA', examen: '2026-12-03', tareas: [tarea('t1', 5), tarea('t2', 5), tarea('t3', 5), tarea('t4', 1, 1)] }],
  });
  assert.equal(plan.factible, false);
  assert.equal(plan.cargaDiaria, 6);
  assert.equal(plan.horasSinPlanificar, 4);
  assert.deepEqual(plan.sinPlanificar, [{ asignatura: 'AAA', tarea: 't3', horas: 4 }]);
  assert.equal(plan.porAsignatura.AAA.horasPlanificadas, 12);
  assert.equal(plan.porAsignatura.AAA.colchonDias, 0);
});

test('ventana final: la tarea va a la víspera del examen y reserva esas horas', () => {
  const plan = comprobar({
    hoy: '2026-12-01',
    asignaturas: [{
      id: 'AAA', examen: '2026-12-11',
      tareas: [tarea('repaso', 3, 2), ...Array.from({ length: 6 }, (_, k) => tarea(`t${k}`, 2))],
    }],
  });
  const repaso = bloquesDe(plan, 'AAA', 'repaso');
  assert.deepEqual(repaso.map((b) => [b.fecha, b.horas, b.final]), [['2026-12-10', 3, true]]);
  assert.ok(bloquesDe(plan, 'AAA').filter((b) => !b.final).every((b) => b.fecha < '2026-12-10'));
  // finPrevisto cuenta el repaso final; el colchón mide las jornadas libres entre el fin del
  // temario y el examen: los 6 días vacíos y la víspera, que con 3 h de repaso deja libres 5 h
  assert.equal(plan.porAsignatura.AAA.finPrevisto, '2026-12-10');
  assert.equal(plan.porAsignatura.AAA.finNormal, '2026-12-03');
  assert.equal(plan.porAsignatura.AAA.colchonDias, 7);
});

test('ventana final: reparte las tareas finales entre los días de su ventana sin amontonarlas en la víspera', () => {
  const plan = comprobar({
    hoy: '2026-12-01',
    asignaturas: [{
      id: 'AAA', examen: '2026-12-11',
      tareas: [tarea('simulacro', 3, 4), tarea('t0', 2), tarea('repaso', 7, 2)],
    }],
  });
  // 10 h de tareas finales: dos días de 5 h en vez de 2 h + 8 h; el repaso (ventana más corta)
  // queda más cerca del examen que el simulacro
  assert.deepEqual(bloquesDe(plan, 'AAA', 'repaso').map((b) => [b.fecha, b.horas]), [['2026-12-09', 2], ['2026-12-10', 5]]);
  assert.deepEqual(bloquesDe(plan, 'AAA', 'simulacro').map((b) => [b.fecha, b.horas]), [['2026-12-09', 3]]);
  assert.deepEqual(plan.avisos, []);
  assert.equal(plan.cargaDiaria, 5);
});

test('ventana final: si hace falta, llena la víspera hasta capMax y puede superar la carga diaria (inv 6)', () => {
  const plan = comprobar({
    hoy: '2026-12-01',
    asignaturas: [{ id: 'AAA', examen: '2026-12-11', tareas: [tarea('t0', 2), tarea('repaso', 8, 1)] }],
  });
  assert.deepEqual(bloquesDe(plan, 'AAA', 'repaso').map((b) => [b.fecha, b.horas]), [['2026-12-10', 8]]);
  assert.deepEqual(plan.avisos, []);
  assert.equal(plan.cargaDiaria, 5);
  assert.equal(diaDe(plan, '2026-12-10').horas, 8);
});

test('ventana final: si no cabe en la ventana sigue hacia atrás y avisa', () => {
  const plan = comprobar({
    hoy: '2026-12-01',
    asignaturas: [{ id: 'AAA', examen: '2026-12-11', tareas: [tarea('repaso', 11, 1)] }],
  });
  assert.deepEqual(bloquesDe(plan, 'AAA', 'repaso').map((b) => [b.fecha, b.horas, b.antes]),
    [['2026-12-09', 3, 0], ['2026-12-10', 8, 3]]);
  assert.deepEqual(plan.avisos.map((a) => [a.tipo, a.asignatura]), [['ventana', 'AAA']]);
  assert.equal(plan.factible, true);
});

test('inv 9: con exámenes seguidos cada repaso queda en su ventana si hay un reparto que lo permite', () => {
  // Vísperas compartidas y días de examen con tope de 3 h: colocar asignatura por asignatura
  // dejaría el repaso de BBB fuera de su ventana; hay que ceder la víspera a quien más la necesita.
  const plan = comprobar({
    hoy: '2026-12-01',
    asignaturas: [
      { id: 'AAA', examen: '2026-12-10', tareas: [tarea('a-rep', 6, 3)] },
      { id: 'BBB', examen: '2026-12-11', tareas: [tarea('b-rep', 6, 2)] },
      { id: 'CCC', examen: '2026-12-12', tareas: [tarea('c-rep', 6, 2)] },
    ],
  });
  assert.deepEqual(plan.avisos, []);
  assert.deepEqual(bloquesDe(plan, 'CCC').map((b) => [b.fecha, b.horas]), [['2026-12-10', 3], ['2026-12-11', 3]]);
  assert.deepEqual(bloquesDe(plan, 'BBB').map((b) => [b.fecha, b.horas]), [['2026-12-09', 6]]);
  assert.ok(bloquesDe(plan, 'AAA').every((b) => b.fecha >= '2026-12-07' && b.fecha <= '2026-12-09'));
});

test('ventana final recortada por hoy: no se planifica nada antes de hoy', () => {
  const plan = comprobar({
    hoy: '2026-12-01',
    asignaturas: [{ id: 'AAA', examen: '2026-12-03', tareas: [tarea('repaso', 20, 10), tarea('t1', 1)] }],
  });
  assert.equal(plan.factible, false);
  assert.deepEqual(plan.dias.map((d) => d.horas), [8, 8, 0]);
  // la ventana tenía capacidad para 16 h: no hay aviso de ventana, solo de que no cabe
  assert.deepEqual(plan.avisos.map((a) => a.tipo), ['no-cabe']);
});

test('variedad: como mucho maxAsignaturasDia asignaturas distintas por día si no hay obligación', () => {
  const asignaturas = ['AAA', 'BBB', 'CCC', 'DDD', 'EEE'].map((id, k) => ({
    id, examen: mas('2027-01-27', k), tareas: Array.from({ length: 12 }, (_, j) => tarea(`${id.toLowerCase()}${j}`, 2)),
  }));
  for (const max of [1, 2, 3]) {
    const plan = comprobar({ hoy: '2026-12-01', asignaturas, horasMin: 6, maxAsignaturasDia: max });
    assert.equal(plan.factible, true);
    const distintas = [];
    for (const d of plan.dias.filter((x) => x.horas > 0)) {
      const delDia = [...new Set(d.bloques.map((b) => b.asignatura))];
      distintas.push(delDia.length);
      // solo se supera el tope el día en que una asignatura remata su último trabajo
      const terminan = delDia.filter((id) => plan.porAsignatura[id].finNormal === d.fecha).length;
      assert.ok(delDia.length - terminan <= max, `${d.fecha}: ${delDia.length} asignaturas con tope ${max}`);
    }
    if (max > 1) assert.ok(distintas.filter((n) => n === max).length >= distintas.length * 0.8);
  }
});

test('trozos: tareas enteras cuando caben y sin restos de media hora evitables', () => {
  // 5,5 h al día con tareas de 2 h: cada día sobra media hora que hay que colocar con cuidado.
  const asignaturas = ['AAA', 'BBB', 'CCC'].map((id, k) => ({
    id, examen: mas('2026-12-21', k),
    tareas: Array.from({ length: 18 }, (_, j) => tarea(`${id.toLowerCase()}${j}`, j % 3 === 2 ? 3 : 2)),
  }));
  const plan = comprobar({ hoy: '2026-12-01', asignaturas, horasMin: 5, horasMax: 8 });
  assert.equal(plan.factible, true);
  const bloques = plan.dias.flatMap((d) => d.bloques);
  const medias = bloques.filter((b) => b.horas === 0.5).length;
  assert.ok(medias <= bloques.length * 0.05, `${medias} bloques de 0,5 h de ${bloques.length}`);
  assert.ok(bloques.every((b) => b.horas <= 3), 'ningún bloque de más de 3 h');
});

test('bloqueObjetivo cambia el tamaño orientativo de los trozos', () => {
  const asignaturas = ['AAA', 'BBB', 'CCC', 'DDD'].map((id, k) => ({
    id, examen: mas('2027-01-10', k), tareas: Array.from({ length: 6 }, (_, j) => tarea(`${id.toLowerCase()}${j}`, 8)),
  }));
  const medio = (plan) => {
    const b = plan.dias.flatMap((d) => d.bloques);
    return suma(b, (x) => x.horas) / b.length;
  };
  const corto = comprobar({ hoy: '2026-12-01', asignaturas, horasMin: 6, horasMax: 6, bloqueObjetivo: 1, maxAsignaturasDia: 4 });
  const largo = comprobar({ hoy: '2026-12-01', asignaturas, horasMin: 6, horasMax: 6, bloqueObjetivo: 3, maxAsignaturasDia: 4 });
  assert.ok(medio(corto) < medio(largo), `${medio(corto)} vs ${medio(largo)}`);
  assert.ok(medio(largo) >= 2.5);
});

test('inv 7: no muta la entrada (ni congelada) y es determinista', () => {
  const congelar = (o) => {
    if (o && typeof o === 'object') {
      Object.values(o).forEach(congelar);
      Object.freeze(o);
    }
    return o;
  };
  const entrada = congelar({
    hoy: '2026-12-01',
    asignaturas: [
      { id: 'AAA', examen: '2026-12-20', tareas: [tarea('a1', 6), tarea('a2', 2.5), tarea('a3', 3, 2)] },
      { id: 'BBB', examen: '2026-12-22', tareas: [tarea('b1', 12), tarea('b2', 0.5)] },
    ],
    dias: { '2026-12-05': 0 },
  });
  const uno = planificar(entrada);
  const dos = planificar(entrada);
  assert.deepEqual(uno, dos);
  assert.equal(JSON.stringify(uno), JSON.stringify(dos));
});

test('parámetros límite: horasMin mayor que horasMax, horasMax 0 y todos los exámenes pasados', () => {
  const asignaturas = [{ id: 'AAA', examen: '2026-12-06', tareas: [tarea('t1', 10), tarea('t2', 4)] }];
  const invertido = comprobar({ hoy: '2026-12-01', asignaturas, horasMin: 9, horasMax: 4 });
  assert.equal(invertido.cargaDiaria, 4); // horasMin se recorta a horasMax
  assert.ok(invertido.dias.every((d) => d.horas <= 4));
  assert.equal(invertido.factible, true);

  const sinHoras = comprobar({ hoy: '2026-12-01', asignaturas, horasMin: 0, horasMax: 0, dias: { '2026-12-03': 6 } });
  assert.equal(sinHoras.factible, false);
  assert.deepEqual(sinHoras.dias.map((d) => d.horas), [0, 0, 6, 0, 0, 0]);
  assert.equal(sinHoras.horasSinPlanificar, 8);

  const pasado = comprobar({ hoy: '2026-12-10', asignaturas });
  assert.equal(pasado.dias.length, 1);
  assert.equal(pasado.dias[0].fecha, '2026-12-10');
  assert.equal(pasado.factible, true);
  assert.equal(pasado.porAsignatura.AAA.horasRestantes, 0);
});

test('entradas raras: tareas con horas no válidas se ignoran y los días fijados no numéricos también', () => {
  const plan = planificar({
    hoy: '2026-12-01',
    asignaturas: [
      { id: 'AAA', examen: '2026-12-05', tareas: [tarea('t1', 0), tarea('t2', -1), tarea('t3', NaN), tarea('t4', 2)] },
      { id: 'BBB', examen: 'no-es-fecha', tareas: [tarea('b1', 2)] },
      { id: 'CCC', examen: '2026-12-06' },
    ],
    dias: { '2026-12-02': null, '2026-12-03': 'x', 'otra-cosa': 3 },
  });
  assert.equal(plan.porAsignatura.AAA.horasRestantes, 2);
  assert.equal(plan.porAsignatura.BBB.horasRestantes, 0);
  assert.equal(plan.porAsignatura.CCC.horasRestantes, 0);
  assert.equal(plan.dias.length, 6);
  assert.equal(plan.dias[1].capacidad, 8);
  assert.equal(plan.dias[2].capacidad, 8);
  assert.equal(plan.factible, true);
});

// ---------------------------------------------------------------------------------------------
// Tests de propiedades
// ---------------------------------------------------------------------------------------------

function generarInstancia(azar, perfil) {
  const hoy = mas('2026-11-20', azar.entero(0, 80));
  const horasMax = azar.elige([3, 4, 5, 6, 6.5, 8, 8, 8, 10]);
  const horasMin = Math.min(horasMax, azar.elige([0, 1, 2.5, 4, 5, 5, 6]));
  const horasDiaExamen = azar.elige([0, 1.5, 3, 3, 3, 5, 12]);
  const nAsig = azar.entero(1, 6);
  const horizonte = perfil === 'corto' ? azar.entero(2, 12) : azar.entero(8, 45);
  const carga = perfil === 'holgado' ? 0.35 : perfil === 'justo' ? 0.9 : azar.elige([0.3, 0.7, 1, 1.4]);
  const asignaturas = [];
  let fechaComun = null;
  for (let k = 0; k < nAsig; k++) {
    const id = 'ABCDEF'[k].repeat(3);
    let examen = mas(hoy, azar.entero(1, horizonte));
    if (azar.prob(0.07)) examen = mas(hoy, azar.entero(-3, 0)); // ya examinada o examen hoy
    if (fechaComun && azar.prob(0.25)) examen = fechaComun; // exámenes coincidentes
    fechaComun = examen;
    const dias = Math.max(1, aDia(examen) - aDia(hoy));
    const objetivoHoras = (dias * horasMax * carga) / nAsig;
    const tareas = [];
    let acumulado = 0;
    let n = 0;
    while (acumulado < objetivoHoras && n < 40) {
      const horas = azar.prob(0.15) ? azar.entero(1, 16) / 2 : azar.elige([0.5, 1, 1, 1.5, 2, 2, 2, 2.5, 3, 3, 4, 5, 6, 8]);
      const t = { id: `${id.toLowerCase()}-${n}`, horas };
      if (azar.prob(perfil === 'ventanas' ? 0.35 : 0.1)) {
        t.ventanaFinalDias = azar.entero(1, 6);
        t.horas = azar.elige([0.5, 1, 2, 2, 3, 4, 6]);
      }
      tareas.push(t);
      acumulado += t.horas;
      n++;
    }
    asignaturas.push({ id, examen, tareas });
  }
  const dias = {};
  const nFijados = azar.prob(0.6) ? azar.entero(0, 8) : 0;
  for (let k = 0; k < nFijados; k++) {
    const fecha = mas(hoy, azar.entero(-1, horizonte + 1));
    dias[fecha] = azar.elige([0, 0, 0, 0.5, 2, 3.5, 6, 9, 12]);
  }
  const entrada = { hoy, asignaturas, horasMin, horasMax, horasDiaExamen, dias };
  if (azar.prob(0.5)) entrada.bloqueObjetivo = azar.elige([0.5, 1, 1.5, 2, 3]);
  if (azar.prob(0.5)) entrada.maxAsignaturasDia = azar.entero(1, 5);
  if (azar.prob(0.3)) entrada.diasColchon = azar.entero(0, 4);
  return entrada;
}

// PLAN_FACTOR=20 node --test tests/planificador.test.mjs → 20 veces más instancias (prueba de fondo)
const FACTOR = Math.max(1, Number(process.env.PLAN_FACTOR) || 1);
const SEMILLA_BASE = Number(process.env.PLAN_SEMILLA) || 1000;

for (const [perfil, base, semilla] of [['mixto', 300, 1], ['holgado', 150, 2], ['justo', 200, 3], ['corto', 200, 4], ['ventanas', 250, 5]]) {
  const cuantas = base * FACTOR;
  test(`propiedades: ${cuantas} instancias aleatorias (perfil ${perfil}) cumplen los 9 invariantes`, () => {
    const azar = crearAzar(SEMILLA_BASE + semilla);
    let factibles = 0;
    let conAvisoVentana = 0;
    for (let k = 0; k < cuantas; k++) {
      const entrada = generarInstancia(azar, perfil);
      const plan = comprobar(entrada, `[${perfil} #${k}]`);
      if (plan.factible) factibles++;
      if (plan.avisos.some((a) => a.tipo === 'ventana')) conAvisoVentana++;
    }
    // el generador debe ejercitar tanto planes factibles como no factibles
    assert.ok(factibles >= cuantas * 0.15, `solo ${factibles} factibles de ${cuantas}`);
    if (perfil === 'mixto' || perfil === 'corto') assert.ok(factibles <= cuantas * 0.95, `solo ${cuantas - factibles} no factibles`);
    if (perfil === 'ventanas') assert.ok(conAvisoVentana >= 5 && conAvisoVentana <= cuantas * 0.9, `${conAvisoVentana} con aviso de ventana`);
  });
}

// Entrada del día siguiente: `hechos` son los bloques trabajados hoy (por defecto nada: un día perdido).
function diaSiguiente(entrada, hechos = []) {
  const hechas = new Map();
  for (const b of hechos) hechas.set(`${b.asignatura}/${b.tarea}`, b.horas);
  return {
    ...entrada,
    hoy: mas(entrada.hoy, 1),
    asignaturas: entrada.asignaturas.map((a) => ({
      ...a,
      tareas: a.tareas
        .map((t) => ({ ...t, horas: t.horas - (hechas.get(`${a.id}/${t.id}`) ?? 0) }))
        .filter((t) => t.horas > 0),
    })),
  };
}
// Entrada del día siguiente tras cumplir exactamente el plan de hoy
const trasCumplirHoy = (entrada, plan) => diaSiguiente(entrada, plan.dias[0].bloques);
// Lo que se hace cada día, sin los campos que dependen del día en que se planifica
const resumenDias = (dias) => dias.map((d) => `${d.fecha} ${d.bloques.map((b) => `${b.asignatura}/${b.tarea}:${b.horas}`).sort().join(' ')}`);

test('propiedades: replanificar día a día siguiendo el plan nunca lo vuelve no factible ni le quita colchón', () => {
  // Simula al estudiante: cada día hace exactamente lo planificado y al día siguiente se recalcula.
  const azar = crearAzar(SEMILLA_BASE + 77);
  let simulados = 0;
  let pasos = 0;
  let cambios = 0;
  for (let k = 0; k < 60 * FACTOR && simulados < 25 * FACTOR; k++) {
    let entrada = generarInstancia(azar, azar.elige(['justo', 'holgado', 'ventanas']));
    // la mitad, sin tareas de ventana: ahí el plan de los días siguientes no puede cambiar nada
    const sinFinales = azar.prob(0.5);
    if (sinFinales) {
      entrada = { ...entrada, asignaturas: entrada.asignaturas.map((a) => ({ ...a, tareas: a.tareas.map((t) => ({ id: t.id, horas: t.horas })) })) };
    }
    let plan = planificar(entrada);
    if (!plan.factible || plan.dias.length > 30) continue;
    simulados++;
    const inicial = plan.porAsignatura;
    while (plan.dias.length > 1) {
      entrada = trasCumplirHoy(entrada, plan);
      const previsto = resumenDias(plan.dias.slice(1));
      plan = comprobar(entrada, `[replan #${k} ${entrada.hoy}]`);
      assert.equal(plan.factible, true, `replan #${k}: deja de ser factible el ${entrada.hoy}`);
      pasos++;
      if (!sinFinales) {
        if (resumenDias(plan.dias).join('|') !== previsto.join('|')) cambios++;
        continue;
      }
      assert.deepEqual(resumenDias(plan.dias), previsto, `replan #${k}: el plan cambia el ${entrada.hoy}`);
      for (const [id, p] of Object.entries(plan.porAsignatura)) {
        if (p.finNormal === null) continue; // ya no le queda trabajo
        assert.ok(p.colchonDias >= inicial[id].colchonDias,
          `replan #${k} ${entrada.hoy}: el colchón de ${id} baja de ${inicial[id].colchonDias} a ${p.colchonDias}`);
      }
    }
  }
  assert.ok(simulados >= 15, `solo ${simulados} simulaciones`);
  // con tareas de ventana el plan casi nunca cambia (solo al partirlas en semanas muy cargadas)
  assert.ok(cambios <= pasos * 0.02, `el plan cambia en ${cambios} de ${pasos} replanificaciones`);
});

// ---------------------------------------------------------------------------------------------
// Rendimiento
// ---------------------------------------------------------------------------------------------

test('rendimiento: 6 asignaturas × 400 tareas × 120 días en menos de 500 ms', () => {
  const azar = crearAzar(2026);
  const hoy = '2026-12-01';
  const asignaturas = Array.from({ length: 6 }, (_, k) => ({
    id: 'ABCDEF'[k].repeat(3),
    examen: mas(hoy, 120 - k * 3),
    tareas: Array.from({ length: 400 }, (_, j) => {
      const t = { id: `t${j}`, horas: azar.elige([0.5, 0.5, 1]) };
      if (j >= 396) t.ventanaFinalDias = 3;
      return t;
    }),
  }));
  const entrada = { hoy, asignaturas, horasMin: 5, horasMax: 8, dias: { [mas(hoy, 10)]: 0, [mas(hoy, 40)]: 0 } };
  planificar(entrada); // calentamiento
  const t0 = performance.now();
  const plan = planificar(entrada);
  const ms = performance.now() - t0;
  assert.equal(plan.dias.length, 121);
  assert.ok(plan.porAsignatura.AAA.horasRestantes > 200);
  assert.ok(ms < 500, `tardó ${ms.toFixed(1)} ms`);
  comprobar(entrada, '[rendimiento]');
});

// ---------------------------------------------------------------------------------------------
// Escenario realista (diagnóstico)
// ---------------------------------------------------------------------------------------------

function escenarioRealista(semilla = 424242, horasPorAsignatura = [78, 66, 84, 72], extra = {}) {
  const azar = crearAzar(semilla);
  const definiciones = [
    { id: 'AAA', examen: '2027-01-29', horas: horasPorAsignatura[0] },
    { id: 'BBB', examen: '2027-01-30', horas: horasPorAsignatura[1] },
    { id: 'CCC', examen: '2027-01-24', horas: horasPorAsignatura[2] },
    { id: 'DDD', examen: '2027-01-28', horas: horasPorAsignatura[3] },
  ];
  const asignaturas = definiciones.map(({ id, examen, horas }) => {
    const p = id.toLowerCase();
    const finales = [
      { id: `${p}-simulacro`, horas: 3, ventanaFinalDias: 5 },
      { id: `${p}-repaso-final`, horas: 4, ventanaFinalDias: 2 },
    ];
    const tareas = [];
    let quedan = horas - 7;
    let tema = 1;
    while (quedan > 0) {
      for (const [tipo, opciones] of [['teoria', [1.5, 2, 2, 2.5, 3]], ['practica', [2, 2, 3, 3, 4]], ['repaso', [1, 1, 1.5]]]) {
        if (quedan <= 0) break;
        const h = Math.min(quedan, azar.elige(opciones));
        tareas.push({ id: `${p}-t${tema}-${tipo}`, horas: h });
        quedan -= h;
      }
      tema++;
    }
    return { id, examen, tareas: [...tareas, ...finales] };
  });
  return { hoy: '2026-12-01', asignaturas, horasMin: 5, horasMax: 8, horasDiaExamen: 3, ...extra };
}

function metricas(plan) {
  const conTrabajo = plan.dias.filter((d) => d.horas > 0);
  const normales = conTrabajo.filter((d) => d.bloques.every((b) => !b.final));
  const bloques = plan.dias.flatMap((d) => d.bloques);
  const distintas = (d) => new Set(d.bloques.map((b) => b.asignatura)).size;
  return {
    dias: conTrabajo.length,
    diasNormales: normales.length,
    con2o3: normales.filter((d) => distintas(d) >= 2 && distintas(d) <= 3).length,
    // sin contar a las asignaturas que ese día rematan su último trabajo normal
    maxDistintas: Math.max(...conTrabajo.map((d) =>
      new Set(d.bloques.map((b) => b.asignatura).filter((id) => plan.porAsignatura[id].finNormal !== d.fecha)).size)),
    bloques: bloques.length,
    mediasPartidas: bloques.filter((b) => b.horas === 0.5 && b.total > 0.5).length,
    largos: bloques.filter((b) => b.horas > 3 && !b.final).length,
    masLargo: Math.max(0, ...bloques.filter((b) => !b.final).map((b) => b.horas)),
    // días normales flojos: con 1 h o más de diferencia respecto a algún día normal posterior
    // (la carga diaria puede ir bajando a lo largo del plan, pero no bajar y volver a subir),
    // sin contar los días con tope propio (examen o fijados a mano)
    diasFlojos: normales.filter((d, k) => d.horas < d.capacidad
      && normales.slice(k + 1).some((x) => x.horas >= d.horas + 1)).length,
    colchonMinimo: Math.min(...Object.values(plan.porAsignatura).map((p) => p.colchonDias)),
    // días seguidos (con capacidad) sin tocar una asignatura que aún tiene trabajo normal
    maxAbandono: Math.max(...Object.entries(plan.porAsignatura).map(([id, p]) => {
      let racha = 0;
      let peor = 0;
      for (const d of plan.dias) {
        if (p.finNormal === null || d.fecha > p.finNormal) break;
        if (d.bloques.some((b) => b.asignatura === id)) racha = 0;
        else if (d.capacidad > 0) peor = Math.max(peor, ++racha);
      }
      return peor;
    })),
  };
}

// Criterios de «plan sensato para una persona»
function comprobarCalidad(plan, etiqueta) {
  const m = metricas(plan);
  assert.ok(m.con2o3 >= m.diasNormales * 0.9, `${etiqueta}: solo ${m.con2o3} de ${m.diasNormales} días con 2-3 asignaturas`);
  assert.ok(m.maxDistintas <= 3, `${etiqueta}: ${m.maxDistintas} asignaturas en un día`);
  assert.ok(m.mediasPartidas <= m.bloques * 0.04, `${etiqueta}: ${m.mediasPartidas} bloques de 0,5 h de tareas más largas`);
  // bloques de más de 3 h: solo alguna tarea de 3,5-4 h hecha entera de una sentada
  assert.ok(m.largos <= 2 && m.masLargo <= 4, `${etiqueta}: ${m.largos} bloques normales de más de 3 h (el mayor, de ${m.masLargo} h)`);
  assert.ok(m.diasFlojos <= 2, `${etiqueta}: ${m.diasFlojos} días flojos seguidos de días más cargados`);
  // con cargas de hasta 6 h diarias se dejan las 2 jornadas de colchón; con más, al menos 1
  assert.ok(m.colchonMinimo >= (plan.cargaDiaria <= 6 ? 2 : 1), `${etiqueta}: alguna asignatura con colchón ${m.colchonMinimo}`);
  assert.ok(m.maxAbandono <= 6, `${etiqueta}: una asignatura pasa ${m.maxAbandono} días sin tocarse`);
  return m;
}

const pintarDia = (d) => {
  const bloques = d.bloques.map((b) => `${b.tarea}${b.final ? '*' : ''} ${b.horas}${b.horas < b.total ? `/${b.total}` : ''}`).join(' | ');
  const examen = d.examenes.length ? `  [EXAMEN ${d.examenes.join(', ')}]` : '';
  return `${d.fecha}  ${String(d.horas).padStart(4)} h (máx ${d.capacidad})  ${bloques}${examen}`;
};

test('diagnóstico: escenario realista con cuatro exámenes a finales de enero', () => {
  const entrada = escenarioRealista();
  const plan = comprobar(entrada, '[realista]');
  const m = comprobarCalidad(plan, 'realista');
  const lineas = [
    '',
    `Escenario realista: carga diaria ${plan.cargaDiaria} h, factible ${plan.factible}, sin planificar ${plan.horasSinPlanificar} h`,
    ...Object.entries(plan.porAsignatura).map(([id, p]) =>
      `  ${id}: ${p.horasRestantes} h, examen ${entrada.asignaturas.find((a) => a.id === id).examen}, fin previsto ${p.finPrevisto}, colchón ${p.colchonDias} d`),
    'Primeros 10 días:',
    ...plan.dias.slice(0, 10).map((d) => `  ${pintarDia(d)}`),
    'Última semana:',
    ...plan.dias.slice(-8).map((d) => `  ${pintarDia(d)}`),
    `Métricas: ${JSON.stringify(m)}`,
    `Horas por asignatura en los primeros 14 días: ${JSON.stringify(Object.fromEntries(entrada.asignaturas.map((a) =>
      [a.id, suma(plan.dias.slice(0, 14).flatMap((d) => d.bloques.filter((b) => b.asignatura === a.id)), (b) => b.horas)])))}`,
    '',
  ];
  console.log(lineas.join('\n'));

  assert.equal(plan.factible, true);
  assert.ok(plan.cargaDiaria >= 5 && plan.cargaDiaria <= 6.5, `carga ${plan.cargaDiaria}`);
  assert.equal(plan.avisos.length, 0);
});

test('calidad: variantes del escenario realista (más carga, días libres, horas dispares)', () => {
  const festivos = { '2026-12-24': 0, '2026-12-25': 0, '2026-12-31': 0, '2027-01-01': 0, '2027-01-06': 0, '2026-12-12': 3 };
  const variantes = [
    [7, [90, 60, 75, 70], {}],
    [8, [88, 80, 85, 82], {}],
    [9, [90, 90, 90, 90], {}],
    [10, [60, 60, 60, 60], {}],
    [11, [80, 75, 85, 70], { dias: festivos }],
    [12, [90, 30, 85, 60], { dias: festivos }],
    [13, [75, 75, 75, 75], { horasMin: 6 }],
  ];
  for (const [semilla, horas, extra] of variantes) {
    const plan = comprobar(escenarioRealista(semilla, horas, extra), `[variante ${semilla}]`);
    assert.equal(plan.factible, true, `variante ${semilla}`);
    assert.ok(plan.cargaDiaria <= 8);
    comprobarCalidad(plan, `variante ${semilla}`);
  }
});

// ---------------------------------------------------------------------------------------------
// Regresiones de la revisión del planificador
// ---------------------------------------------------------------------------------------------

const lista = (n, horas, prefijo = 't') => Array.from({ length: n }, (_, k) => tarea(`${prefijo}${k + 1}`, horas));
const horasPorDia = (plan) => plan.dias.map((d) => d.horas);
const enVentana = (plan, e) => e.asignaturas.every((a) => a.tareas.filter((t) => t.ventanaFinalDias)
  .every((t) => bloquesDe(plan, a.id, t.id).every((b) => b.fecha >= mas(a.examen, -t.ventanaFinalDias) && b.fecha < a.examen)));

// Sigue el plan al pie de la letra hasta el último examen: devuelve la entrada y el plan de cada mañana.
function simular(entrada, etiqueta) {
  const pasos = [{ entrada, plan: comprobar(entrada, `[${etiqueta} ${entrada.hoy}]`) }];
  while (pasos.at(-1).plan.dias.length > 1) {
    const e = trasCumplirHoy(pasos.at(-1).entrada, pasos.at(-1).plan);
    pasos.push({ entrada: e, plan: comprobar(e, `[${etiqueta} ${e.hoy}]`) });
  }
  return pasos;
}

test('regresión inv 9: el orden en la lista de las tareas finales no saca a ninguna de su ventana', () => {
  // Una final de ventana corta escrita antes que otra de ventana larga
  const minimo = {
    hoy: '2026-12-01', horasMax: 1,
    asignaturas: [{ id: 'AAA', examen: '2026-12-03', tareas: [tarea('t1', 0.5, 1), tarea('t2', 1, 2)] }],
  };
  const p1 = comprobar(minimo);
  assert.deepEqual(p1.avisos, []);
  assert.deepEqual(bloquesDe(p1, 'AAA', 't1').map((b) => [b.fecha, b.horas]), [['2026-12-02', 0.5]]);
  assert.ok(enVentana(p1, minimo));

  for (const finales of [[tarea('simulacro', 3, 1), tarea('repaso', 8, 3)], [tarea('repaso', 8, 3), tarea('simulacro', 3, 1)]]) {
    const e = { hoy: '2026-12-01', asignaturas: [{ id: 'AAA', examen: '2026-12-08', tareas: [tarea('teoria', 6), ...finales] }] };
    const plan = comprobar(e);
    assert.deepEqual(plan.avisos, [], `orden ${finales.map((t) => t.id)}`);
    assert.ok(enVentana(plan, e));
    // el simulacro, de ventana más corta, va la víspera sea cual sea el orden de la lista
    assert.deepEqual(bloquesDe(plan, 'AAA', 'simulacro').map((b) => [b.fecha, b.horas]), [['2026-12-07', 3]]);
  }
});

test('regresión inv 9: una final de ventana ancha no echa de su ventana a la de otra asignatura', () => {
  const e = {
    hoy: '2026-12-01',
    asignaturas: [
      { id: 'AAA', examen: '2026-12-11', tareas: [tarea('f1', 0.5, 1), tarea('f2', 16, 10)] },
      { id: 'BBB', examen: '2026-12-11', tareas: [tarea('g', 8, 2)] },
    ],
  };
  const plan = comprobar(e);
  assert.deepEqual(plan.avisos, []);
  assert.ok(enVentana(plan, e));
});

test('regresión: si las tareas finales no caben, lo que se planifica respeta su orden', () => {
  // Muy por encima de la capacidad (3 h diarias): lo que no cabe se queda sin planificar, pero
  // t3 (después de t2 en la lista, misma ventana) no empieza antes de que t2 termine.
  const e = {
    hoy: '2026-12-01', horasMin: 1, horasMax: 3, horasDiaExamen: 0, bloqueObjetivo: 3,
    dias: { '2026-12-03': 0, '2026-12-06': 1 },
    asignaturas: [
      { id: 'AAA', examen: '2026-12-09', tareas: [tarea('t1', 4), tarea('t2', 6.5)] },
      { id: 'BBB', examen: '2026-12-08', tareas: [tarea('t1', 5), tarea('t2', 6.5, 1), tarea('t3', 2, 1), tarea('t4', 8, 3)] },
      { id: 'CCC', examen: '2026-12-10', tareas: [tarea('t1', 1.5, 3), tarea('t2', 6.5, 2)] },
    ],
  };
  const plan = comprobar(e);
  assert.equal(plan.factible, false);
  const t2 = bloquesDe(plan, 'BBB', 't2');
  const t3 = bloquesDe(plan, 'BBB', 't3');
  assert.ok(t2.length > 0 && t3.length > 0);
  assert.ok(t3[0].fecha >= t2.at(-1).fecha, `t3 empieza el ${t3[0].fecha} y t2 acaba el ${t2.at(-1).fecha}`);
});

test('regresión colchonDias: solo cuentan las jornadas libres de verdad', () => {
  // Los dos días anteriores al examen de AAA están llenos con sus tareas finales: para BBB,
  // que se examina al día siguiente, no son colchón aunque tengan capacidad.
  const plan = comprobar({
    hoy: '2026-12-01',
    asignaturas: [
      { id: 'AAA', examen: '2026-12-05', tareas: [tarea('a-rep', 8, 1), tarea('a-sim', 8, 2)] },
      { id: 'BBB', examen: '2026-12-06', tareas: [tarea('b1', 5)] },
    ],
  });
  assert.deepEqual(horasPorDia(plan), [5, 0, 8, 8, 0, 0]);
  // libres de verdad: el 2-dic (8 h) y las 3 h del día del examen de AAA → una jornada de 5 h
  assert.equal(plan.porAsignatura.BBB.colchonDias, 1);
  assert.equal(plan.porAsignatura.BBB.finNormal, '2026-12-01');

  // Con una tarea final la víspera, el colchón se mide desde el fin del trabajo normal
  const conRepaso = comprobar({
    hoy: '2026-12-01',
    asignaturas: [{ id: 'AAA', examen: '2026-12-08', tareas: [tarea('teoria', 5), tarea('repaso', 2, 1)] }],
  });
  assert.deepEqual(conRepaso.porAsignatura.AAA, {
    horasRestantes: 7, horasPlanificadas: 7, horasSinPlanificar: 0,
    finPrevisto: '2026-12-07', finNormal: '2026-12-01', colchonDias: 6,
  });

  // Si algo de la asignatura no cabe, su colchón es 0
  const noCabe = comprobar({
    hoy: '2026-12-01', horasMax: 1,
    asignaturas: [
      { id: 'AAA', examen: '2026-12-03', tareas: [tarea('t1', 1.5)] },
      { id: 'BBB', examen: '2026-12-03', tareas: [tarea('t1', 1)] },
    ],
  });
  assert.equal(noCabe.porAsignatura.AAA.colchonDias, 0);
  assert.equal(noCabe.porAsignatura.AAA.horasSinPlanificar, 0.5);
});

test('regresión maxAsignaturasDia: no se supera sin obligación aunque sobre presupuesto', () => {
  const cinco = comprobar({
    hoy: '2026-12-01',
    asignaturas: ['AAA', 'BBB', 'CCC', 'DDD', 'EEE'].map((id) => ({ id, examen: '2026-12-11', tareas: [tarea('t1', 1)] })),
  });
  assert.deepEqual(cinco.dias.slice(0, 3).map((d) => d.bloques.length), [3, 2, 0]);

  const uno = comprobar({
    hoy: '2026-12-01', maxAsignaturasDia: 1,
    asignaturas: [
      { id: 'AAA', examen: '2026-12-11', tareas: [tarea('t1', 1)] },
      { id: 'BBB', examen: '2026-12-11', tareas: [tarea('t1', 6)] },
    ],
  });
  for (const d of uno.dias) assert.ok(new Set(d.bloques.map((b) => b.asignatura)).size <= 1, d.fecha);

  // Al acabarse el trabajo normal no se rellena el día con migajas de una cuarta asignatura
  for (const semilla of [3, 9, 21]) {
    const plan = comprobar(escenarioRealista(semilla, [70, 80, 75, 85]), `[migajas ${semilla}]`);
    for (const d of plan.dias) {
      const normales = new Set(d.bloques.filter((b) => !b.final).map((b) => b.asignatura));
      assert.ok(normales.size <= 3, `${d.fecha}: ${normales.size} asignaturas`);
    }
  }
});

test('regresión no-cabe: lo que no cabe se le quita a la asignatura con el plan desmesurado', () => {
  // AAA es imposible por sí sola; BBB, que sola cabe de sobra, se planifica entera
  const plan = comprobar({
    hoy: '2026-12-01',
    asignaturas: [
      { id: 'AAA', examen: '2026-12-04', tareas: [tarea('t1', 40)] },
      { id: 'BBB', examen: '2026-12-05', tareas: [tarea('t1', 4)] },
    ],
  });
  assert.equal(plan.porAsignatura.BBB.horasSinPlanificar, 0);
  assert.equal(plan.porAsignatura.AAA.horasPlanificadas, 23); // 27 h de capacidad en total
  assert.deepEqual(plan.avisos.map((a) => [a.tipo, a.asignatura]), [['no-cabe', 'AAA']]);

  // Cuatro exámenes seguidos: la del plan enorme se queda sin planificar, sea la primera o la última
  const cuatro = (horas) => ({
    hoy: '2026-12-01',
    asignaturas: ['AAA', 'BBB', 'CCC', 'DDD'].map((id, k) => ({
      id, examen: ['2027-01-24', '2027-01-28', '2027-01-29', '2027-01-30'][k], tareas: lista(horas[k] / 2, 2),
    })),
  });
  for (const [horas, enorme] of [[[300, 66, 66, 66], 'AAA'], [[66, 66, 66, 400], 'DDD']]) {
    const p = comprobar(cuatro(horas));
    assert.equal(p.factible, false);
    assert.deepEqual(p.avisos.map((a) => [a.tipo, a.asignatura]), [['no-cabe', enorme]]);
  }
});

test('regresión nivel: una asignatura imposible no sube la carga de las demás', () => {
  const bbb = { id: 'BBB', examen: '2026-12-21', tareas: [tarea('t1', 40)] };
  const sola = comprobar({ hoy: '2026-12-01', asignaturas: [bbb] });
  const plan = comprobar({
    hoy: '2026-12-01',
    asignaturas: [{ id: 'AAA', examen: '2026-12-02', tareas: [tarea('t1', 9)] }, bbb],
  });
  assert.equal(sola.cargaDiaria, 5);
  assert.equal(plan.horasSinPlanificar, 1);
  // tras el examen de AAA, BBB sigue a 5 h diarias (antes pasaba a 8 h)
  assert.ok(plan.dias.slice(1).every((d) => d.horas <= 5), horasPorDia(plan).join(' '));
});

test('regresión colchón: con margen hasta horasMax se termina antes y un día perdido no rompe el plan', () => {
  // 50 h en 10 días con 5-8 h: antes 5 h diarias hasta la víspera (colchón 0)
  const entrada = { hoy: '2026-12-01', asignaturas: [{ id: 'AAA', examen: '2026-12-11', tareas: lista(25, 2) }] };
  const pasos = simular(entrada, 'colchon');
  const plan = pasos[0].plan;
  assert.equal(plan.porAsignatura.AAA.colchonDias, 2);
  assert.equal(plan.porAsignatura.AAA.finPrevisto, '2026-12-08');
  assert.ok(plan.cargaDiaria <= 6.5);
  // cumple todo y pierde un día cualquiera: sigue cabiendo, sin pasar de 7 h diarias
  for (const paso of pasos) {
    if (paso.plan.porAsignatura.AAA.horasRestantes === 0) break;
    const trasFallar = comprobar(diaSiguiente(paso.entrada), `[falla el ${paso.entrada.hoy}]`);
    assert.equal(trasFallar.factible, true, `falla el ${paso.entrada.hoy}`);
    assert.ok(trasFallar.cargaDiaria <= 7, `falla el ${paso.entrada.hoy}: carga ${trasFallar.cargaDiaria}`);
  }
});

test('regresión colchón: cumpliendo el plan no se pierde el colchón ni se retrasa el fin previsto', () => {
  // Cargas por encima de horasMin + 1 h: antes el plan empezaba fuerte, aflojaba y acababa la víspera
  for (const [horas, dias, colchon] of [[50, 10, 2], [56, 10, 1], [60, 10, 1], [100, 20, 2], [120, 20, 1], [130, 20, 1]]) {
    const entrada = { hoy: '2026-12-01', asignaturas: [{ id: 'AAA', examen: mas('2026-12-01', dias), tareas: lista(horas / 2, 2) }] };
    const pasos = simular(entrada, `${horas}h/${dias}d`);
    const inicial = pasos[0].plan.porAsignatura.AAA;
    assert.equal(inicial.colchonDias, colchon, `${horas} h en ${dias} días`);
    // no se trabaja de más al principio para aflojar después: la carga varía como mucho media hora
    const horasDia = horasPorDia(pasos[0].plan).filter((h) => h > 0);
    assert.ok(Math.max(...horasDia) - Math.min(...horasDia.slice(0, -1)) <= 0.5, `${horas} h en ${dias} días: ${horasDia.join(' ')}`);
    for (const { plan } of pasos) {
      if (plan.porAsignatura.AAA.horasRestantes === 0) break;
      assert.ok(plan.porAsignatura.AAA.finNormal <= inicial.finNormal, `fin previsto el ${plan.dias[0].fecha}`);
      assert.ok(plan.porAsignatura.AAA.colchonDias >= colchon, `colchón el ${plan.dias[0].fecha}`);
    }
  }
});

test('regresión estabilidad: cumplir el plan de hoy no cambia el plan de los días siguientes', () => {
  const festivos = { '2026-12-24': 0, '2026-12-25': 0, '2027-01-01': 0, '2027-01-06': 0 };
  for (const [semilla, horas, extra] of [[1, [78, 66, 84, 72], {}], [6, [70, 85, 60, 90], {}], [17, [80, 75, 85, 70], { dias: festivos }]]) {
    const planes = simular(escenarioRealista(semilla, horas, extra), `estable ${semilla}`).map((p) => p.plan);
    for (let k = 1; k < planes.length; k++) {
      assert.deepEqual(resumenDias(planes[k].dias), resumenDias(planes[k - 1].dias.slice(1)), `semilla ${semilla}: el plan cambia el ${planes[k].dias[0].fecha}`);
    }
    // … y por tanto el fin previsto el primer día se cumple
    const ultimoBloque = (id) => planes.findLast((p) => p.dias[0].bloques.some((b) => b.asignatura === id)).dias[0].fecha;
    for (const [id, p] of Object.entries(planes[0].porAsignatura)) assert.equal(ultimoBloque(id), p.finPrevisto, id);
  }
});

test('regresión abandono: ninguna asignatura con trabajo pendiente pasa muchos días sin aparecer', () => {
  const examenes = ['2027-01-24', '2027-01-28', '2027-01-29', '2027-01-30'];
  for (const horas of [[60, 90, 90, 90], [90, 90, 90, 60], [40, 90, 90, 90], [20, 60, 60, 60]]) {
    for (const maxAsignaturasDia of [3, 4]) {
      const plan = comprobar({
        hoy: '2026-12-01', maxAsignaturasDia,
        asignaturas: ['AAA', 'BBB', 'CCC', 'DDD'].map((id, k) => ({ id, examen: examenes[k], tareas: lista(horas[k] / 2, 2) })),
      });
      const m = metricas(plan);
      assert.ok(m.maxAbandono <= 5, `${horas.join('/')}: ${m.maxAbandono} días sin tocar una asignatura`);
      for (const id of ['AAA', 'BBB', 'CCC', 'DDD']) {
        assert.ok(bloquesDe(plan, id)[0].fecha <= '2026-12-05', `${horas.join('/')}: ${id} empieza el ${bloquesDe(plan, id)[0].fecha}`);
      }
    }
  }
});

test('regresión tareas finales: no se amontonan en la víspera si hay sitio en su ventana', () => {
  // Una asignatura: repaso de 6 h (5 últimos días) y simulacro de 3 h (2 últimos días)
  const una = comprobar({
    hoy: '2026-12-01',
    asignaturas: [{ id: 'AAA', examen: '2026-12-11', tareas: [tarea('t0', 10), tarea('repaso', 6, 5), tarea('simulacro', 3, 2)] }],
  });
  assert.deepEqual(bloquesDe(una, 'AAA', 'repaso').map((b) => [b.fecha, b.horas]), [['2026-12-09', 6]]);
  assert.deepEqual(bloquesDe(una, 'AAA', 'simulacro').map((b) => [b.fecha, b.horas]), [['2026-12-10', 3]]);

  // Tres exámenes seguidos con repaso de 3 h (7 días) y simulacro de 2 h (3 días): antes un día
  // de 8 h tras uno de 1 h y un repaso en tres trozos de 1 h
  const e = {
    hoy: '2026-12-01',
    asignaturas: ['AAA', 'BBB', 'CCC'].map((id, k) => ({
      id, examen: mas('2026-12-11', k), tareas: [tarea('t0', 10), tarea('repaso', 3, 7), tarea('simulacro', 2, 3)],
    })),
  };
  const tres = comprobar(e);
  assert.deepEqual(tres.avisos, []);
  assert.ok(enVentana(tres, e));
  for (const d of tres.dias) {
    const finales = d.bloques.filter((b) => b.final);
    assert.ok(suma(finales, (b) => b.horas) <= 5, `${d.fecha}: ${suma(finales, (b) => b.horas)} h de tareas finales`);
    assert.ok(finales.every((b) => b.horas === b.total), `${d.fecha}: tarea final partida`);
  }
});

test('regresión medias horas: con una sola asignatura no quedan restos ni bloques de 0,5 h evitables', () => {
  for (const tareas of [[tarea('t1', 5.5)], [tarea('t1', 3), tarea('t2', 2.5)], [tarea('t1', 4.5), tarea('t2', 3)], [tarea('t1', 10.5)]]) {
    const plan = comprobar({ hoy: '2026-12-01', asignaturas: [{ id: 'AAA', examen: '2026-12-11', tareas }] });
    const bloques = bloquesDe(plan, 'AAA');
    assert.ok(bloques.every((b) => b.horas >= 1), `${tareas.map((t) => t.horas).join(' + ')} → ${bloques.map((b) => `${b.tarea}=${b.horas}`).join(' ')}`);
  }
});

test('regresión horasMin 0 o 0,5: el trabajo empieza hoy y no se aplaza hasta la víspera', () => {
  for (const horasMin of [0, 0.5]) {
    const plan = comprobar({
      hoy: '2026-12-01', horasMin,
      asignaturas: [{ id: 'AAA', examen: '2026-12-31', tareas: [tarea('t1', 10)] }],
    });
    assert.ok(plan.dias[0].horas > 0, horasPorDia(plan).join(' '));
    assert.ok(plan.porAsignatura.AAA.colchonDias >= 2, `colchón ${plan.porAsignatura.AAA.colchonDias}`);
    // sin días vacíos antes de terminar
    const ultimo = plan.dias.findLastIndex((d) => d.horas > 0);
    assert.ok(plan.dias.slice(0, ultimo).every((d) => d.horas > 0), horasPorDia(plan).join(' '));
  }
  // un día suelto fijado a 0,5 h también se aprovecha
  const fijado = comprobar({
    hoy: '2026-12-01', dias: { '2026-12-01': 0.5 },
    asignaturas: [{ id: 'AAA', examen: '2026-12-11', tareas: [tarea('t1', 3), tarea('t2', 3)] }],
  });
  assert.equal(fijado.dias[0].horas, 0.5);
});

test('regresión avisos: concordancia de «No cabe» / «No caben»', () => {
  const texto = (horas) => planificar({
    hoy: '2026-12-01',
    asignaturas: [{ id: 'AAA', examen: '2026-12-02', tareas: [tarea('t1', horas)] }],
  }).avisos[0].texto;
  assert.equal(texto(9), 'No cabe 1 h de AAA antes de su examen.');
  assert.equal(texto(8.5), 'No cabe 0,5 h de AAA antes de su examen.');
  assert.equal(texto(9.5), 'No caben 1,5 h de AAA antes de su examen.');
  assert.equal(texto(10), 'No caben 2 h de AAA antes de su examen.');
});

test('regresión aviso de ventana: el texto no dice que «no caben» y solo sale si de verdad falta sitio', () => {
  const plan = comprobar({
    hoy: '2026-12-01',
    asignaturas: [{ id: 'AAA', examen: '2026-12-11', tareas: [tarea('repaso', 11, 1)] }],
  });
  assert.deepEqual(plan.avisos, [{
    tipo: 'ventana', asignatura: 'AAA',
    texto: 'No hay horas suficientes en los últimos días antes del examen de AAA para todas sus tareas finales: parte se ha adelantado.',
  }]);
});

test('regresión rendimiento: capacidades u horas enormes no cuelgan el cálculo (un día tiene 24 h)', () => {
  const casos = [
    { dias: { '2026-12-06': 1e9 } },
    { dias: { '2026-12-06': Number.MAX_VALUE } },
    { dias: { '2026-12-06': Infinity } },
    { horasMax: 1e9 },
    { horasMax: Infinity, horasMin: 1e9 },
  ];
  for (const extra of casos) {
    const t0 = performance.now();
    const plan = planificar({
      hoy: '2026-12-01', ...extra,
      asignaturas: [
        { id: 'AAA', examen: '2026-12-02', tareas: [tarea('t1', 4e9)] },
        { id: 'BBB', examen: '2026-12-31', tareas: [tarea('t1', 5)] },
      ],
    });
    assert.ok(performance.now() - t0 < 1000, `${JSON.stringify(extra)} tardó ${(performance.now() - t0).toFixed(0)} ms`);
    assert.equal(plan.factible, false);
    assert.ok(plan.dias.every((d) => d.capacidad <= 24 && d.horas <= 24));
    assert.ok(plan.cargaDiaria <= 24);
  }
  assert.equal(planificar({ hoy: '2026-12-01', dias: { '2026-12-01': 1e9 }, asignaturas: [] }).dias[0].capacidad, 24);
});

test('regresión parámetros: los valores no válidos usan el valor por defecto y las cadenas numéricas valen', () => {
  const asignaturas = [{ id: 'AAA', examen: '2026-12-06', tareas: [tarea('t1', 20)] }];
  const referencia = planificar({ hoy: '2026-12-01', asignaturas });
  assert.deepEqual(referencia.dias.map((d) => d.capacidad), [8, 8, 8, 8, 8, 3]);
  for (const malo of [null, NaN, 'ocho', '', {}, -1]) {
    const plan = planificar({
      hoy: '2026-12-01', asignaturas, horasMin: malo, horasMax: malo, horasDiaExamen: malo,
      bloqueObjetivo: malo, maxAsignaturasDia: malo, diasColchon: malo,
    });
    assert.deepEqual(plan, referencia, `parámetros ${String(malo)}`);
  }
  assert.deepEqual(planificar({ hoy: '2026-12-01', asignaturas, horasMin: '5', horasMax: '8', horasDiaExamen: '3' }), referencia);
  assert.equal(planificar({ hoy: '2026-12-01', asignaturas, horasMax: '6,5' }).dias[0].capacidad, 6.5);

  // días fijados: '0' deja el día libre y '4' fija 4 h; lo que no es un número ≥ 0 no fija nada
  const fijados = planificar({
    hoy: '2026-12-01', asignaturas,
    dias: { '2026-12-01': '0', '2026-12-02': '4', '2026-12-03': null, '2026-12-04': -2, '2026-12-05': 'x' },
  });
  assert.deepEqual(fijados.dias.map((d) => d.capacidad), [0, 4, 8, 8, 8, 3]);
  assert.equal(fijados.dias[0].bloques.length, 0);

  // horas de tarea y ventana como cadena numérica
  const cadenas = planificar({
    hoy: '2026-12-01',
    asignaturas: [{ id: 'AAA', examen: '2026-12-06', tareas: [{ id: 't1', horas: '2' }, { id: 't2', horas: '1,5', ventanaFinalDias: '1' }] }],
  });
  assert.equal(cadenas.porAsignatura.AAA.horasRestantes, 3.5);
  assert.deepEqual(bloquesDe(cadenas, 'AAA', 't2').map((b) => [b.fecha, b.final]), [['2026-12-05', true]]);
});

test('regresión examen no válido: la asignatura no se planifica y se avisa', () => {
  const plan = planificar({
    hoy: '2026-12-01',
    asignaturas: [
      { id: 'AAA', examen: '2027-02-30', tareas: [tarea('t1', 9)] },
      { id: 'BBB', examen: '2026-12-04', tareas: [tarea('t1', 4)] },
    ],
  });
  assert.deepEqual(plan.avisos, [{
    tipo: 'examen-no-valido', asignatura: 'AAA',
    texto: 'La fecha de examen de AAA no es válida: no se ha planificado.',
  }]);
  assert.deepEqual(plan.porAsignatura.AAA, {
    horasRestantes: 0, horasPlanificadas: 0, horasSinPlanificar: 0, finPrevisto: null, finNormal: null, colchonDias: 0,
  });
  assert.equal(plan.dias.length, 4);
  assert.equal(plan.factible, true);
});

test('regresión ids: «__proto__» es una asignatura más; ids ausentes o repetidos lanzan un error', () => {
  const plan = planificar({
    hoy: '2026-12-01',
    asignaturas: [
      { id: '__proto__', examen: '2026-12-04', tareas: [tarea('t1', 2)] },
      { id: 'constructor', examen: '2026-12-04', tareas: [tarea('toString', 2)] },
    ],
  });
  assert.deepEqual(Object.keys(plan.porAsignatura), ['__proto__', 'constructor']);
  assert.equal(Object.getOwnPropertyDescriptor(plan.porAsignatura, '__proto__').value.horasPlanificadas, 2);
  assert.equal(Object.getPrototypeOf(plan.porAsignatura), Object.prototype);
  assert.match(JSON.stringify(plan.porAsignatura), /"__proto__":\{"horasRestantes":2/);

  const a = (id, tareas = [tarea('t1', 2)]) => ({ id, examen: '2026-12-04', tareas });
  assert.throws(() => planificar({ hoy: '2026-12-01', asignaturas: [a('AAA'), a('AAA')] }), /AAA.*repetido/);
  assert.throws(() => planificar({ hoy: '2026-12-01', asignaturas: [a(undefined)] }), TypeError);
  assert.throws(() => planificar({ hoy: '2026-12-01', asignaturas: [a('')] }), TypeError);
  assert.throws(() => planificar({ hoy: '2026-12-01', asignaturas: [null] }), TypeError);
  assert.throws(() => planificar({ hoy: '2026-12-01', asignaturas: 'AAA' }), TypeError);
  assert.throws(() => planificar({ hoy: '2026-12-01', asignaturas: [a('AAA', [tarea('t1', 2), tarea('t1', 1)])] }), /t1.*repetida/);
  assert.throws(() => planificar({ hoy: '2026-12-01', asignaturas: [a('AAA', [{ horas: 2 }])] }), TypeError);
  // los ids de tarea sí pueden repetirse entre asignaturas distintas
  const repetidos = comprobar({ hoy: '2026-12-01', asignaturas: [a('AAA'), a('BBB')] });
  assert.equal(repetidos.horasSinPlanificar, 0);
});

// E2 (revisión del escenario real): con los exámenes escalonados (a 38, 47, 48 y 53 días), la
// asignatura que se examina la última pasaba una semana o más sin tocarse mientras las demás
// apuraban: lo obligatorio de las primeras se llevaba el día entero y, cuando le tocaba, el
// reparto se la saltaba. Ahora toda asignatura con trabajo tiene un turno mínimo, saltársela
// cuesta más, la de turno escaso tiene un día de visita fijo cada 4 días (según la fecha, para
// que replanificar no lo mueva) y, si lo obligatorio no deja ni 1 h libre, el día lleva media
// hora más. Fechas inventadas (no son las de ningún calendario real) y desplazadas día a día:
// el turno depende de la fecha, así que una sola fecha de inicio no basta para comprobarlo.
function escenarioEscalonado(semilla, desplazamiento = 0) {
  const azar = crearAzar(semilla);
  const examenes = { AAA: '2027-01-18', BBB: '2027-01-27', CCC: '2027-01-28', DDD: '2027-02-02' };
  const asignaturas = Object.entries(examenes).map(([id, examen]) => {
    const p = id.toLowerCase();
    const tareas = [];
    let quedan = azar.entero(110, 150) / 2 - 10;
    for (let k = 1; quedan > 0; k++) {
      const h = Math.min(quedan, azar.elige([1, 1.5, 2, 2, 2.5, 3]));
      tareas.push({ id: `${p}-t${k}`, horas: h });
      quedan -= h;
    }
    tareas.push({ id: `${p}-simulacro`, horas: 3, ventanaFinalDias: 5 }, { id: `${p}-correccion`, horas: 1, ventanaFinalDias: 4 },
      { id: `${p}-repaso-general`, horas: 3, ventanaFinalDias: 3 }, { id: `${p}-repaso-final`, horas: 3, ventanaFinalDias: 2 });
    return { id, examen: mas(examen, desplazamiento), tareas };
  });
  return { hoy: mas('2026-12-11', desplazamiento), asignaturas, horasMin: 5, horasMax: 8, horasDiaExamen: 3 };
}

test('E2: con exámenes escalonados, ninguna asignatura pasa una semana sin tocarse (salvo casos raros)', () => {
  const rachas = [];
  for (let desplazamiento = -7; desplazamiento <= 6; desplazamiento++) {
    for (let semilla = 1; semilla <= 12; semilla++) {
      const donde = `[escalonado ${semilla}, ${desplazamiento} días]`;
      const plan = comprobar(escenarioEscalonado(semilla, desplazamiento), donde);
      assert.equal(plan.factible, true, donde);
      assert.ok(plan.cargaDiaria <= 6.5, `${donde}: carga ${plan.cargaDiaria}`);
      rachas.push(metricas(plan).maxAbandono);
    }
  }
  // Antes del arreglo (168 planes): máximo 11 días, 29 planes con más de 7 y 92 con más de 5.
  const resumen = `rachas: ${[...rachas].sort((a, b) => a - b).join(' ')}`;
  assert.ok(Math.max(...rachas) <= 10, resumen);
  assert.ok(rachas.filter((x) => x > 7).length <= 5, resumen);
  assert.ok(rachas.filter((x) => x > 5).length <= 35, resumen);
  assert.ok(rachas.filter((x) => x <= 4).length >= rachas.length * 0.6, resumen);
});

test('E2: el día de visita fijo no cambia al replanificar al día siguiente', () => {
  const entrada = escenarioEscalonado(2);
  const plan = planificar(entrada);
  const manana = planificar({
    ...entrada,
    hoy: mas(entrada.hoy, 1),
    asignaturas: entrada.asignaturas.map((a) => {
      const hecho = new Map();
      for (const b of plan.dias[0].bloques) if (b.asignatura === a.id) hecho.set(b.tarea, (hecho.get(b.tarea) ?? 0) + b.horas);
      return { ...a, tareas: a.tareas.map((t) => ({ ...t, horas: t.horas - (hecho.get(t.id) ?? 0) })).filter((t) => t.horas > 0) };
    }),
  });
  const firmaDia = (d) => d.bloques.map((b) => `${b.asignatura}/${b.tarea}:${b.horas}`).join(' ');
  assert.deepEqual(manana.dias.slice(0, 20).map(firmaDia), plan.dias.slice(1, 21).map(firmaDia));
});

// E1: los examenes de practica (tareas que deben hacerse de una vez) no se parten si se puede evitar.
function conEnteras(entrada, entera) {
  return {
    ...entrada,
    asignaturas: entrada.asignaturas.map((a) => ({
      ...a,
      tareas: a.tareas.flatMap((t, k) => (t.ventanaFinalDias || k % 7 !== 6 ? [t]
        : [t, { id: `${t.id}-practica`, horas: 3, ...(entera ? { entera: true } : {}) }])),
    })),
  };
}

test('E1: una tarea «entera» (examen de práctica) no se parte en varios días salvo que no haya otra', () => {
  const partidas = { con: 0, sin: 0 };
  let total = 0;
  for (let semilla = 1; semilla <= 12; semilla++) {
    for (const modo of ['con', 'sin']) {
      const donde = `[escalonado ${semilla}, ${modo} entera]`;
      const plan = comprobar(conEnteras(escenarioEscalonado(semilla), modo === 'con'), donde);
      assert.equal(plan.factible, true, donde);
      for (const a of plan.porAsignatura ? Object.keys(plan.porAsignatura) : []) {
        const ids = new Set(plan.dias.flatMap((d) => d.bloques.filter((b) => b.asignatura === a && b.tarea.endsWith('-practica')).map((b) => b.tarea)));
        for (const id of ids) {
          if (modo === 'con') total++;
          if (bloquesDe(plan, a, id).length > 1) partidas[modo]++;
        }
      }
    }
  }
  const resumen = `partidas con la marca ${partidas.con} de ${total}; sin ella ${partidas.sin}`;
  assert.ok(total > 50, resumen);
  assert.ok(partidas.con <= total * 0.15, resumen);
  assert.ok(partidas.con * 2 < partidas.sin, resumen);
});
