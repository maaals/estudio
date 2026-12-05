// Planificador: reparte por dias las tareas pendientes de todas las asignaturas. Modulo puro.
// Internamente trabaja con unidades de media hora (enteros) e indices de dia (0 = hoy).
//
// Resumen del algoritmo:
//  1. Tareas de ventana final: se colocan hacia atras desde la vispera de cada examen, cada una
//     dentro de su ventana (la de ventana mas corta, mas cerca del examen), enteras cuando se
//     puede y sin cargar un dia mas de lo necesario. Esas horas quedan reservadas. El trabajo
//     normal de una asignatura termina, como muy tarde, el dia de su primera tarea final.
//  2. Lo que no cabe ni a capacidad maxima se aparta (sinPlanificar), quitandoselo a las
//     asignaturas con mas horas pendientes.
//  3. Dia a dia: se calcula el nivel de carga (horas diarias) mas bajo con el que el trabajo
//     normal que queda cabe dejando unas jornadas de colchon antes de cada fecha limite (para
//     dejarlas la carga no pasa de un tope fijo, a media altura entre horasMin y horasMax; si
//     no basta, se deja menos colchon), y se reparte el dia entre pocas asignaturas, en
//     proporcion a su urgencia y cortando las tareas por donde menos molesta. Una tarea con
//     `entera: true` (p. ej. un examen de practica) solo se parte si no hay mejor opcion.
// Las decisiones del paso 3 dependen solo de lo que queda por hacer y de la fecha, de modo que
// cumplir el plan de hoy y replanificar manana da el mismo plan para los dias siguientes (el
// paso 1 tambien, salvo cuando hay que partir tareas finales en semanas muy cargadas).
//
// Desviaciones deliberadas respecto al algoritmo de referencia del contrato (los 9 invariantes
// se mantienen):
//  - cargaDiaria no es el nivel minimo: es la jornada mas larga del plan con trabajo normal
//    (como minimo horasMin), que puede superar el minimo para dejar colchon (con diasColchon
//    = 0 el nivel es el minimo, como en el algoritmo de referencia).
//  - colchonDias: jornadas libres de verdad entre el fin del trabajo normal y el examen (ver
//    colchonDe); con la definicion literal una asignatura con repaso la vispera tendria siempre 0.
//  - Entre tareas finales de una asignatura manda la ventana; el orden de la lista solo decide
//    entre ventanas iguales o cuando cabe todo el mismo dia.
import { esFecha, sumarDias, diasEntre } from './fechas.js';

const EPS = 1e-9;
const TOPE_DIA = 48;       // un dia no tiene mas de 24 h
const MAX_VUELTAS = 400;   // limite de intentos al repartir las tareas finales
const MAX_TRABAJO = 60000; // … y de intentos × tareas finales (acota el tiempo con planes enormes)
const HOLGURA_ENTERA = 2;  // una tarea final entera puede pasar del tope orientativo del dia en 1 h
const HOLGURA_VISPERA = 4; // … y en 2 h el dia al que se lleva una tarea de la asignatura que se examina al dia siguiente
const MAX_FINALES_EQUILIBRAR = 80; // con mas tareas finales no se intenta equilibrarlas
const MAX_FINALES_TANDAS = 40;     // … ni se decide su reparto dia a dia
const MAX_TANDAS = 150;            // dias que como mucho se deciden uno a uno
const PHI = 0.6180339887498949; // fase del turno de asignaturas (reparto uniforme entre dias)
const TURNO_MINIMO = 1 / 3;     // turno minimo de una asignatura con trabajo: de media, un dia de cada tres
const TURNO_ESCASO = 0.5;       // por debajo de este turno, saltarse a la asignatura el dia que le toca cuesta mas
const VISITA = 2;               // unidades (1 h): lo menos que lo obligatorio debe dejar libre a las que se examinan despues
const MARGEN_VISITA = 1;        // … y, si no lo deja, unidades (0,5 h) que se añaden al dia

// Costes para repartir un dia (ver costesDe y repartirDia). Unidad: 0,5 h de desvio.
const COSTE_DESVIO = 1;        // cada 0,5 h que una asignatura se aparta de lo que le toca
const COSTE_QUITAR = 3;        // dejar sin horas a una asignatura a la que hoy le tocaba
const COSTE_SALTAR_TURNO = 12; // … si ademas su turno es escaso (le toca menos de un dia de cada dos)
const CICLO_VISITA = 4;        // una asignatura de turno escaso tiene dia de visita fijo cada tantos dias…
const COSTE_SIN_VISITA = 30;   // … y dejarla fuera ese dia cuesta esto (y entra en el turno del dia)
const COSTE_ENTRAR = 3;        // dar horas a una asignatura a la que hoy no le tocaba
const COSTE_PARTIR = 5;        // dejar una tarea a medias (frente a cortar entre dos tareas)
const COSTE_TROZO_HORA = 2;    // … y ademas el bloque o el resto es de solo 1 h
const COSTE_RESTO_MEDIA = 12;  // dejar 0,5 h sueltas de una tarea
const COSTE_INICIO_MEDIA = 16; // bloque de 0,5 h de una tarea mas larga
const COSTE_VISITA_MEDIA = 8;  // dedicar solo 0,5 h a una asignatura que tiene mas trabajo
const COSTE_HUECO = 80;        // dejar el dia vacio habiendo trabajo (proporcional a lo que falta)
const COSTE_PARTIR_ENTERA = 40; // cortar una tarea que debe hacerse de una vez (p. ej. un examen de practica)
const COSTE_DESEMPATE = 1e-4;  // por unidad; muy por debajo de cualquier diferencia real de coste

// Numero a partir de un numero o de una cadena numerica ('8', '2,5'); NaN en otro caso.
function numero(v) {
  if (typeof v === 'number') return v;
  if (typeof v === 'string' && v.trim() !== '') return Number(v.trim().replace(',', '.'));
  return NaN;
}

// Horas de capacidad → unidades (redondeo hacia abajo, tope 24 h); `defecto` si no es valido.
function unidadesCapacidad(v, defecto) {
  const n = numero(v);
  return n >= 0 ? Math.min(TOPE_DIA, Math.floor(n * 2 + EPS)) : defecto;
}

// Horas de una tarea → unidades (redondeo hacia arriba); 0 si no hay nada que hacer.
function unidadesTarea(v) {
  const n = numero(v);
  return Number.isFinite(n) && n > 0 ? Math.max(0, Math.ceil(n * 2 - EPS)) : 0;
}

const textoHoras = (u) => `${String(u / 2).replace('.', ',')} h`;

/**
 * @param {object} entrada
 * @param {string} entrada.hoy primer dia planificable ('YYYY-MM-DD')
 * @param {{id: string, examen: string, tareas: {id: string, horas: number, ventanaFinalDias?: number}[]}[]} entrada.asignaturas
 *   tareas en orden de estudio; horas = restantes (> 0; se redondean hacia arriba a medias horas)
 * @param {number} [entrada.horasMin] horas diarias minimas (5)
 * @param {number} [entrada.horasMax] horas diarias maximas (8)
 * @param {number} [entrada.horasDiaExamen] tope de horas en un dia con examen (3)
 * @param {Object<string, number>} [entrada.dias] capacidades fijadas a mano (0 = dia libre)
 * @param {number} [entrada.bloqueObjetivo] tamano orientativo de bloque en horas (2)
 * @param {number} [entrada.maxAsignaturasDia] asignaturas distintas por dia (3)
 * @param {number} [entrada.diasColchon] jornadas de margen que se intenta dejar antes de cada examen (2)
 * @returns {{dias: object[], porAsignatura: object, cargaDiaria: number, factible: boolean,
 *   horasSinPlanificar: number, sinPlanificar: object[], avisos: object[]}}
 *   porAsignatura[id] = { horasRestantes, horasPlanificadas, horasSinPlanificar, finPrevisto,
 *   finNormal (fecha del ultimo bloque no final), colchonDias }.
 *   avisos[].tipo: 'no-cabe' | 'ventana' | 'examen-no-valido'.
 * @throws {TypeError} si «hoy» no es una fecha, o hay ids de asignatura o de tarea ausentes o repetidos
 */
export function planificar({
  hoy,
  asignaturas = [],
  horasMin = 5,
  horasMax = 8,
  horasDiaExamen = 3,
  dias = {},
  bloqueObjetivo = 2,
  maxAsignaturasDia = 3,
  diasColchon = 2,
} = {}) {
  if (!esFecha(hoy)) throw new TypeError('planificar: «hoy» debe ser una fecha YYYY-MM-DD');
  if (!Array.isArray(asignaturas)) throw new TypeError('planificar: «asignaturas» debe ser una lista');

  // Parametros no validos (null, NaN, texto no numerico) → valor por defecto
  const uMax = unidadesCapacidad(horasMax, 16);
  const uMin = Math.min(unidadesCapacidad(horasMin, 10), uMax);
  const uExamen = Math.min(uMax, unidadesCapacidad(horasDiaExamen, 6));
  const nObjetivo = numero(bloqueObjetivo);
  const objetivo = nObjetivo > 0 ? Math.min(TOPE_DIA, Math.max(1, Math.round(nObjetivo * 2))) : 4;
  const nMaxAsig = numero(maxAsignaturasDia);
  const maxAsig = nMaxAsig >= 1 ? Math.floor(Math.min(nMaxAsig, 1000)) : 3;
  const nColchon = numero(diasColchon);
  const colchonObjetivo = nColchon >= 0 ? Math.floor(Math.min(nColchon, 60)) : 2;

  // --- Asignaturas y tareas en unidades -------------------------------------------------------
  const idsVistos = new Set();
  const materias = asignaturas.map((a, orden) => {
    if (!a || typeof a !== 'object' || typeof a.id !== 'string' || a.id === '') {
      throw new TypeError(`planificar: asignaturas[${orden}] no tiene un id válido`);
    }
    if (idsVistos.has(a.id)) throw new TypeError(`planificar: el id de asignatura «${a.id}» está repetido`);
    idsVistos.add(a.id);
    const fechaValida = esFecha(a.examen);
    const idx = fechaValida ? diasEntre(hoy, a.examen) : -1;
    const m = {
      id: a.id, orden, idx, activa: idx > 0, fechaValida,
      normales: [], finales: [],
      total: 0,          // unidades restantes de entrada
      R: 0,              // unidades normales planificables aun sin colocar
      p: 0,              // indice de la siguiente tarea normal pendiente
      limite: idx,       // el trabajo normal va en dias < limite
      primerFinal: -1,   // dia del primer bloque de tareas finales
      fueraVentana: false,
      planificado: 0,
      ultimoDia: -1,     // dia del ultimo bloque (normal o final)
      ultimoNormal: -1,  // dia del ultimo bloque normal
    };
    if (!m.activa || !Array.isArray(a.tareas)) return m;
    const idsTarea = new Set();
    a.tareas.forEach((t, pos) => {
      const u = unidadesTarea(t?.horas);
      if (!u) return;
      if (typeof t.id !== 'string' || t.id === '') {
        throw new TypeError(`planificar: la tarea ${pos} de ${a.id} no tiene un id válido`);
      }
      if (idsTarea.has(t.id)) throw new TypeError(`planificar: la tarea «${t.id}» de ${a.id} está repetida`);
      idsTarea.add(t.id);
      const ventana = numero(t.ventanaFinalDias);
      const n = ventana >= 1 ? Math.floor(Math.min(ventana, 1e6)) : 0;
      // cupo: unidades que se van a planificar; puesto: ya colocadas; hecho: ya emitidas
      const tarea = { id: t.id, pos, total: u, n, cupo: u, puesto: 0, hecho: 0, entera: t.entera === true };
      (n ? m.finales : m.normales).push(tarea);
      m.total += u;
      if (!n) m.R += u;
    });
    return m;
  });

  // --- Dias del horizonte: de hoy al ultimo examen (al menos hoy) -----------------------------
  let nDias = 1;
  for (const m of materias) if (m.idx + 1 > nDias) nDias = m.idx + 1;

  const examenesDia = new Map();
  for (const m of materias) {
    if (m.idx < 0) continue;
    if (!examenesDia.has(m.idx)) examenesDia.set(m.idx, []);
    examenesDia.get(m.idx).push(m.id);
  }
  const capMax = new Int32Array(nDias).fill(uMax);
  for (const i of examenesDia.keys()) capMax[i] = uExamen;
  if (dias && typeof dias === 'object') {
    for (const f of Object.keys(dias)) {
      if (!esFecha(f)) continue;
      const i = diasEntre(hoy, f);
      if (i < 0 || i >= nDias) continue;
      const u = unidadesCapacidad(dias[f], -1); // lo que no es un numero >= 0 no fija nada
      if (u >= 0) capMax[i] = u;
    }
  }
  let maxCap = 0;
  const acumCap = new Int32Array(nDias + 1); // acumCap[i] = suma de capMax[0..i-1]
  for (let i = 0; i < nDias; i++) {
    if (capMax[i] > maxCap) maxCap = capMax[i];
    acumCap[i + 1] = acumCap[i] + capMax[i];
  }

  const activas = materias.filter((m) => m.activa);

  // --- Paso 1: tareas de ventana final --------------------------------------------------------
  // De atras adelante, cada dia se sirve primero la tarea cuya ventana empieza mas tarde (EDF
  // en tiempo invertido): asi cada tarea queda en su ventana siempre que exista un reparto que
  // lo permita. Con ventanas iguales, la que va despues en la lista queda mas cerca del examen.
  // f.queda = unidades de la tarea que aun no tienen dia asignado. f.vetada = lo que le queda ya
  // no se coloca, porque iria despues de una tarea posterior de su asignatura (solo pasa cuando
  // las tareas finales no caben).
  const finales = [];
  for (const m of activas) for (const t of m.finales) finales.push({ m, t, inicio: m.idx - t.n, queda: t.total, resto: 0, vetada: false });
  finales.sort((a, b) => b.inicio - a.inicio || a.m.idx - b.m.idx || a.m.orden - b.m.orden || b.t.pos - a.t.pos);
  const ultimo = finales.reduce((x, f) => Math.max(x, f.m.idx), 0); // las finales van en dias < ultimo

  // ¿Puede la tarea ir entera en un dia anterior de su ventana?
  const aplazable = (f, i, tope, desde) => {
    const minimo = Math.max(desde, f.inicio, i - 31);
    for (let d = i - 1; d >= minimo; d--) if (Math.min(capMax[d], tope[d] + HOLGURA_ENTERA) >= f.resto) return true;
    return false;
  };

  // Coloca lo que queda de las tareas finales en los dias >= `desde`, con `tope[d]` unidades por
  // dia. Con `enteras`, intenta no partir las tareas (las pasa enteras a un dia anterior de su
  // ventana) y el tope es orientativo para una tarea que ocupa ella sola el dia.
  const colocar = (tope, enteras, desde) => {
    let pendiente = 0;
    let i = -1;
    let vivas = []; // las que aun tienen algo por colocar, en orden de prioridad
    for (const f of finales) {
      f.resto = f.vetada ? 0 : f.queda;
      if (f.resto === 0) continue;
      vivas.push(f);
      pendiente += f.resto;
      if (f.m.idx - 1 > i) i = f.m.idx - 1;
    }
    const piezas = [];
    const fallidas = new Set();
    let fuera = 0;
    while (i >= desde && pendiente > 0) {
      let libre = tope[i];
      let puesto = 0;
      let siguiente = -1;  // dia mas tardio util para las que hoy ya no pueden colocarse
      let quedan = false;
      let terminadas = 0;
      const bloqueadas = enteras ? new Set() : null;
      for (const f of vivas) {
        if (f.resto === 0) continue;
        if (libre <= 0 && puesto > 0) {
          // dia completo: ninguna de las que faltan puede recibir nada hoy
          quedan = true;
          break;
        }
        if (f.m.idx <= i) {
          if (f.m.idx - 1 > siguiente) siguiente = f.m.idx - 1;
          continue;
        }
        const entera = f.resto === f.queda; // aun no se ha empezado a colocar
        let u;
        if (!enteras) {
          u = Math.min(libre, f.resto);
        } else if (bloqueadas.has(f.m)) {
          u = 0;
        } else if (f.resto <= libre
            || (puesto === 0 && entera && f.resto <= Math.min(capMax[i], tope[i] + HOLGURA_ENTERA))) {
          u = f.resto;
        } else if (entera && aplazable(f, i, tope, desde)) {
          u = 0;
        } else {
          u = Math.min(libre, f.resto);
          if (u === 1 && f.resto > 1) u = 0; // sin trozos de media hora
        }
        if (u <= 0) {
          // para no alterar el orden, hoy no se sirven mas tareas de esta asignatura
          if (enteras) bloqueadas.add(f.m);
          quedan = true;
          continue;
        }
        piezas.push({ i, f, u });
        f.resto -= u;
        libre -= u;
        puesto += u;
        pendiente -= u;
        if (i < f.inicio) {
          fuera += u;
          fallidas.add(f);
        }
        if (f.resto > 0) quedan = true;
        else terminadas++;
      }
      if (terminadas > 0) vivas = vivas.filter((f) => f.resto > 0);
      i = quedan ? i - 1 : Math.min(i - 1, siguiente);
    }
    for (const f of vivas) if (f.resto > 0) fallidas.add(f);
    return { piezas, fuera, sinColocar: pendiente, fallidas };
  };

  // Trabajo normal que no cabria a capacidad maxima con las tareas finales en esos dias (las ya
  // fijadas mas las candidatas). El trabajo normal de una asignatura termina, como muy tarde, el
  // dia de su primer bloque final.
  const fijas = [];
  const deficitDe = (candidatas) => {
    const primero = new Map();
    for (const lista of [fijas, candidatas]) {
      for (const { i, f } of lista) {
        const previo = primero.get(f.m);
        if (previo === undefined || i < previo) primero.set(f.m, i);
      }
    }
    const grupos = [];
    for (const m of activas) {
      if (m.R === 0) continue;
      const p = primero.get(m);
      grupos.push({ limite: p === undefined ? m.idx : Math.min(m.idx, p + 1), R: m.R });
    }
    grupos.sort((a, b) => a.limite - b.limite);
    let pendiente = 0;
    let deficit = 0;
    for (const g of grupos) {
      pendiente += g.R;
      let capacidad = acumCap[g.limite];
      for (const lista of [fijas, candidatas]) for (const { i, u } of lista) if (i < g.limite) capacidad -= u;
      if (pendiente - capacidad > deficit) deficit = pendiente - capacidad;
    }
    return deficit;
  };

  // Mejor reparto de lo que queda de las tareas finales en los dias >= `desde`.
  const suave = Math.max(uMin, Math.min(uMax, 2 * objetivo));
  const tope = new Int32Array(nDias);
  const repartirFinales = (desde) => {
    // Referencia: todo lo cerca del examen que permite la capacidad maxima. Fija lo que es
    // inevitable (horas fuera de ventana, horas que no caben, trabajo normal desplazado).
    const base = colocar(capMax, false, desde);
    const deficitBase = deficitDe(base.piezas);
    // Despues se busca un reparto mas llevadero: dias de como mucho `suave` horas de tareas
    // finales y tareas enteras, subiendo el tope solo en los dias en que hace falta.
    for (let i = desde; i < ultimo; i++) tope[i] = Math.min(capMax[i], suave);
    const subir = (primero, hasta) => {
      let cambios = 0;
      for (let d = Math.max(desde, primero); d <= hasta; d++) {
        if (tope[d] < capMax[d]) {
          tope[d]++;
          cambios++;
        }
      }
      return cambios > 0;
    };
    let enteras = true;
    let elegido = null;
    const vueltas = Math.min(MAX_VUELTAS, Math.max(30, Math.floor(MAX_TRABAJO / finales.length)));
    for (let vuelta = 0; vuelta < vueltas && !elegido; vuelta++) {
      const r = colocar(tope, enteras, desde);
      let cambio = false;
      if (r.fuera > base.fuera || r.sinColocar > base.sinColocar) {
        for (const f of r.fallidas) {
          if (subir(f.inicio, f.m.idx - 1)) {
            cambio = true;
            break;
          }
        }
      } else if (deficitDe(r.piezas) > deficitBase) {
        cambio = subir(desde, ultimo - 1);
      } else {
        elegido = r;
        break;
      }
      if (!cambio) {
        if (enteras) enteras = false;
        else if (!subir(desde, ultimo - 1)) break;
      }
    }
    if (!elegido) return base.piezas;
    if (finales.length <= MAX_FINALES_EQUILIBRAR) {
      const antes = elegido.piezas.map((p) => p.i);
      equilibrar(elegido.piezas, capMax, desde, suave + HOLGURA_VISPERA);
      // si al mover tareas el trabajo normal sale perjudicado, se deja como estaba
      if (deficitDe(elegido.piezas) > deficitBase) elegido.piezas.forEach((p, k) => { p.i = antes[k]; });
    }
    return elegido.piezas;
  };

  // El reparto se decide dia a dia: se calcula el mejor reparto de lo que queda, se fijan solo
  // las tareas del primer dia y se repite con el resto. Asi el plan de las tareas finales es
  // justo el que saldria al replanificar cada manana tras cumplir el dia anterior. (Con muchas
  // tareas finales, o al agotar las tandas, se fija de una vez el ultimo reparto calculado.)
  if (finales.length > 0) {
    let desde = 0;
    let tandas = finales.length <= MAX_FINALES_TANDAS ? MAX_TANDAS : 1;
    for (;;) {
      const piezas = repartirFinales(desde);
      tandas--;
      let primerDia = ultimo; // primer dia con alguna pieza
      for (const p of piezas) if (p.i < primerDia) primerDia = p.i;
      if (tandas <= 0 || primerDia >= ultimo) {
        for (const p of piezas) fijas.push(p);
        break;
      }
      let primeraVentana = ultimo; // comienzo de ventana mas temprano entre las pendientes
      for (const f of finales) if (f.queda > 0 && !f.vetada && f.inicio < primeraVentana) primeraVentana = f.inicio;
      if (primerDia > desde && desde < primeraVentana) {
        // hasta que empiece alguna ventana (o el primer dia con piezas) el reparto no cambia
        desde = Math.min(primerDia, primeraVentana);
        continue;
      }
      let quedan = false;
      const empiezan = [];
      for (const p of piezas) {
        if (p.i === desde) {
          fijas.push(p);
          p.f.queda -= p.u;
          empiezan.push(p.f);
        } else {
          quedan = true;
        }
      }
      if (!quedan) break;
      // Lo que quede de una tarea anterior de la misma asignatura (con ventana igual o mas ancha)
      // tendria que ir despues de este dia, por delante de la que acaba de empezar: no se coloca.
      for (const g of empiezan) {
        for (const f of finales) {
          if (f.m === g.m && f.queda > 0 && f.t.pos < g.t.pos && f.t.n >= g.t.n) f.vetada = true;
        }
      }
      desde++;
    }
  }

  const reservado = new Int32Array(nDias);
  const bloquesFinales = new Map();  // dia → [{ m, t, u }]
  const bloquesNormales = new Map();
  for (const { i, f, u } of fijas) {
    reservado[i] += u;
    if (!bloquesFinales.has(i)) bloquesFinales.set(i, []);
    bloquesFinales.get(i).push({ m: f.m, t: f.t, u });
    f.t.puesto += u;
    if (f.m.primerFinal < 0 || i < f.m.primerFinal) f.m.primerFinal = i;
    if (i < f.inicio) f.m.fueraVentana = true;
  }

  // --- Paso 2: lo que no cabe ni a capacidad maxima -------------------------------------------
  for (const m of activas) m.limite = m.primerFinal >= 0 ? Math.min(m.idx, m.primerFinal + 1) : m.idx;
  let conNormales = activas.filter((m) => m.R > 0).sort((a, b) => a.limite - b.limite || a.orden - b.orden);
  const maxLimite = conNormales.reduce((x, m) => Math.max(x, m.limite), 0);
  const nivelMaximo = Math.max(uMin, maxCap);

  // acumulado(L)[i] = capacidad para trabajo normal de los dias 0..i-1 con nivel de carga L
  const acumulados = new Map();
  const acumulado = (nivel) => {
    let a = acumulados.get(nivel);
    if (!a) {
      a = new Int32Array(maxLimite + 1);
      for (let d = 0; d < maxLimite; d++) {
        const r = Math.min(capMax[d], nivel) - reservado[d];
        a[d + 1] = a[d] + (r > 0 ? r : 0);
      }
      acumulados.set(nivel, a);
    }
    return a;
  };

  // Quita `c` unidades del final de la lista de tareas normales de la asignatura.
  const recortar = (m, c) => {
    m.R -= c;
    for (let k = m.normales.length - 1; k >= 0 && c > 0; k--) {
      const t = m.normales[k];
      const x = Math.min(c, t.cupo - t.puesto);
      t.cupo -= x;
      c -= x;
    }
  };

  if (conNormales.length > 0) {
    // Para cada fecha limite, lo que excede la capacidad se quita a las asignaturas con mas
    // horas pendientes de entre las que vencen hasta esa fecha, igualandolas por arriba: el
    // total planificado es el maximo posible y se queda sin planificar quien tiene el plan
    // mas grande (a partes iguales si hay varias), no quien se examina el ultimo.
    const aMax = acumulado(nivelMaximo);
    let pendiente = 0;
    for (let k = 0; k < conNormales.length; k++) {
      pendiente += conNormales[k].R;
      if (k + 1 < conNormales.length && conNormales[k + 1].limite === conNormales[k].limite) continue;
      let exceso = pendiente - aMax[conNormales[k].limite];
      if (exceso <= 0) continue;
      pendiente -= exceso;
      while (exceso > 0) {
        let mayor = 0;
        let segundo = 0;
        for (let j = 0; j <= k; j++) {
          const r = conNormales[j].R;
          if (r > mayor) {
            segundo = mayor;
            mayor = r;
          } else if (r < mayor && r > segundo) {
            segundo = r;
          }
        }
        const altas = [];
        for (let j = k; j >= 0; j--) if (conNormales[j].R === mayor) altas.push(conNormales[j]);
        // se bajan todas las mas cargadas hasta la siguiente; si no llega, a partes iguales
        // (las medias horas sueltas, a las que se examinan mas tarde)
        const todo = (mayor - segundo) * altas.length;
        if (todo <= exceso) {
          for (const m of altas) recortar(m, mayor - segundo);
          exceso -= todo;
        } else {
          const parte = Math.floor(exceso / altas.length);
          const sueltas = exceso % altas.length;
          altas.forEach((m, pos) => recortar(m, parte + (pos < sueltas ? 1 : 0)));
          exceso = 0;
        }
      }
    }
    conNormales = conNormales.filter((m) => m.R > 0);
  }

  // --- Paso 3: nivel de carga y reparto, dia a dia --------------------------------------------
  let pendienteTotal = 0;
  for (const m of conNormales) pendienteTotal += m.R;
  const numHoy = diasEntre('1970-01-01', hoy);
  let cargaPlan = uMin;       // horas del dia mas cargado de los que llevan trabajo normal
  // Carga diaria hasta la que se sube para dejar colchon: para conservar la ultima jornada de
  // colchon, dos tercios del margen entre horasMin y horasMax (7 h con 5-8 h); para las demas,
  // la mitad (6,5 h). Asi un dia perdido cerca del examen se lleva antes colchon que horas de mas.
  const techoUltima = uMin + Math.ceil((2 * (uMax - uMin)) / 3);
  const techoResto = uMin + Math.ceil((uMax - uMin) / 2);

  for (let i = 0; i < maxLimite && pendienteTotal > 0; i++) {
    const elegibles = [];
    for (const m of conNormales) {
      if (m.R === 0) continue;
      if (m.limite <= i) {
        // no deberia ocurrir (lo obligatorio de cada dia lo impide); por seguridad, no se planifica
        pendienteTotal -= m.R;
        recortar(m, m.R);
        continue;
      }
      elegibles.push(m);
    }
    const n = elegibles.length;
    if (n === 0) break;

    // Grupos por fecha limite: { hasta: n.º de asignaturas hasta ese limite, limite, pendiente }
    const grupos = [];
    let pendiente = 0;
    for (let k = 0; k < n; k++) {
      pendiente += elegibles[k].R;
      if (k + 1 === n || elegibles[k + 1].limite !== elegibles[k].limite) {
        grupos.push({ hasta: k + 1, limite: elegibles[k].limite, pendiente, falta: 0 });
      }
    }
    // ¿Cabe todo desde hoy con nivel L dejando k jornadas de colchon antes de cada limite?
    const cabe = (nivel, k) => {
      const a = acumulado(nivel);
      for (const g of grupos) if (g.pendiente > a[g.limite] - a[i] - k * nivel) return false;
      return true;
    };
    // Nivel minimo sin colchon y nivel del dia: el mas bajo que deja el colchon deseado sin
    // pasar de su tope (techoUltima para la ultima jornada de colchon, techoResto para las
    // demas); si no lo hay, se renuncia a parte del colchon. Los topes son fijos (no dependen
    // de lo que queda) para que el colchon no se pierda al ir cumpliendo el plan: el nivel que
    // hoy basta para dejarlo sigue bastando manana.
    let minimo = nivelMaximo;
    for (let L = uMin; L < nivelMaximo; L++) {
      if (cabe(L, 0)) {
        minimo = L;
        break;
      }
    }
    let nivel = minimo;
    let colchon = 0;
    for (let k = colchonObjetivo; k >= 1 && colchon === 0; k--) {
      const techo = Math.min(nivelMaximo, k === 1 ? techoUltima : techoResto);
      for (let L = minimo; L <= techo; L++) {
        if (cabe(L, k)) {
          nivel = L;
          colchon = k;
          break;
        }
      }
    }

    const aNivel = acumulado(nivel);
    const aMinimo = acumulado(minimo);
    let presupuesto = aNivel[i + 1] - aNivel[i];
    if (presupuesto <= 0) continue;

    // Obligatorio: lo que hoy hay que dedicar como minimo a cada grupo para que manana siga
    // cabiendo todo con el mismo nivel y colchon (y tambien con el nivel minimo sin colchon).
    let aprieta = false;
    for (const g of grupos) {
      const conColchon = aNivel[g.limite] - aNivel[i + 1] - colchon * nivel;
      const f1 = conColchon < 0 ? g.pendiente : g.pendiente - conColchon;
      const f2 = g.pendiente - (aMinimo[g.limite] - aMinimo[i + 1]);
      g.falta = Math.min(g.pendiente, presupuesto, Math.max(0, f1, f2));
      if (g.hasta < n && presupuesto - g.falta < VISITA) aprieta = true;
    }
    // Si lo obligatorio de las que se examinan antes no deja ni una visita (1 h) a las que se
    // examinan despues, el dia lleva media hora mas (sin pasar del tope con el que se deja el
    // colchon): con ella lo obligatorio se va adelantando y deja sitio al turno de las demas. Sin
    // esto, mientras las primeras apuran, la del ultimo examen pasa semanas sin tocarse.
    if (aprieta && colchon > 0 && nivel + MARGEN_VISITA <= Math.min(nivelMaximo, colchon === 1 ? techoUltima : techoResto)) {
      const aMas = acumulado(nivel + MARGEN_VISITA);
      presupuesto = Math.max(presupuesto, aMas[i + 1] - aMas[i]);
    }

    // Urgencia: horas pendientes / horas disponibles hasta su limite (descontado el colchon)
    const urgencias = elegibles.map((m) => m.R / Math.max(1, aNivel[m.limite] - aNivel[i] - colchon * nivel));
    const fase = ((numHoy + i) * PHI) % 1;
    // Las asignaturas con tareas finales hoy ya cuentan para el maximo de asignaturas del dia
    const conFinal = new Set();
    for (const b of bloquesFinales.get(i) ?? []) conFinal.add(b.m);
    const yaEsta = elegibles.map((m) => conFinal.has(m));
    const nuevas = Math.max(0, maxAsig - conFinal.size);
    const cuotas = repartirDia(elegibles, presupuesto, grupos, urgencias, fase, objetivo, nuevas, yaEsta, numHoy + i);

    const ordenDia = [];
    for (let k = 0; k < n; k++) if (cuotas[k] > 0) ordenDia.push(k);
    ordenDia.sort((a, b) => urgencias[b] - urgencias[a] || a - b);
    const lista = [];
    let delDia = reservado[i];
    for (const k of ordenDia) {
      const m = elegibles[k];
      let queda = cuotas[k];
      delDia += queda;
      while (queda > 0) {
        const t = m.normales[m.p];
        const u = Math.min(queda, t.cupo - t.puesto);
        lista.push({ m, t, u });
        t.puesto += u;
        m.R -= u;
        pendienteTotal -= u;
        queda -= u;
        if (t.puesto === t.cupo) m.p++;
      }
    }
    if (lista.length > 0) {
      bloquesNormales.set(i, lista);
      if (delDia > cargaPlan) cargaPlan = delDia;
    }
  }

  // --- Resultado ------------------------------------------------------------------------------
  const diasSalida = new Array(nDias);
  for (let i = 0; i < nDias; i++) {
    const delDia = bloquesFinales.get(i);
    if (delDia) delDia.sort((a, b) => a.m.idx - b.m.idx || a.m.orden - b.m.orden || a.t.pos - b.t.pos);
    const bloques = [];
    let unidadesDia = 0;
    for (const lista of [bloquesNormales.get(i), delDia]) {
      if (!lista) continue;
      for (const { m, t, u } of lista) {
        bloques.push({
          asignatura: m.id, tarea: t.id, horas: u / 2,
          antes: t.hecho / 2, total: t.total / 2, final: t.n > 0,
        });
        t.hecho += u;
        m.planificado += u;
        m.ultimoDia = i;
        if (t.n === 0) m.ultimoNormal = i;
        unidadesDia += u;
      }
    }
    diasSalida[i] = {
      fecha: i === 0 ? hoy : sumarDias(hoy, i), capacidad: capMax[i] / 2,
      examenes: examenesDia.get(i) ?? [],
      horas: unidadesDia / 2, bloques,
    };
  }

  // Colchon de una asignatura: jornadas (de `cargaDiaria` horas; cada dia cuenta como mucho una)
  // que siguen libres entre el fin de su trabajo normal y su examen. No estan libres las horas
  // de tareas finales ni el trabajo normal de las asignaturas que se examinan antes o el mismo dia.
  const jornada = Math.max(1, cargaPlan);
  const colchonDe = (m) => {
    let libres = 0;
    for (let d = m.ultimoNormal + 1; d < m.idx; d++) {
      let libre = capMax[d] - reservado[d];
      const normales = libre > 0 ? bloquesNormales.get(d) : undefined;
      if (normales) for (const b of normales) if (b.m.idx <= m.idx) libre -= b.u;
      if (libre > 0) libres += Math.min(jornada, libre);
    }
    return Math.floor(libres / jornada);
  };

  const porAsignatura = {};
  const sinPlanificar = [];
  const avisos = [];
  let totalSin = 0;
  for (const m of materias) {
    const sin = m.total - m.planificado;
    // defineProperty: un id como '__proto__' tambien debe ser una clave propia
    Object.defineProperty(porAsignatura, m.id, {
      value: {
        horasRestantes: m.total / 2,
        horasPlanificadas: m.planificado / 2,
        horasSinPlanificar: sin / 2,
        finPrevisto: m.ultimoDia >= 0 ? diasSalida[m.ultimoDia].fecha : null,
        finNormal: m.ultimoNormal >= 0 ? diasSalida[m.ultimoNormal].fecha : null,
        colchonDias: m.activa && sin === 0 ? colchonDe(m) : 0,
      },
      enumerable: true, writable: true, configurable: true,
    });
    if (!m.fechaValida) {
      avisos.push({
        tipo: 'examen-no-valido', asignatura: m.id,
        texto: `La fecha de examen de ${m.id} no es válida: no se ha planificado.`,
      });
    }
    if (m.fueraVentana) {
      avisos.push({
        tipo: 'ventana', asignatura: m.id,
        texto: `No hay horas suficientes en los últimos días antes del examen de ${m.id} para todas sus tareas finales: parte se ha adelantado.`,
      });
    }
    if (sin > 0) {
      totalSin += sin;
      const pendientes = [...m.normales, ...m.finales].filter((t) => t.hecho < t.total).sort((a, b) => a.pos - b.pos);
      for (const t of pendientes) sinPlanificar.push({ asignatura: m.id, tarea: t.id, horas: (t.total - t.hecho) / 2 });
      avisos.push({
        tipo: 'no-cabe', asignatura: m.id,
        texto: `${sin <= 2 ? 'No cabe' : 'No caben'} ${textoHoras(sin)} de ${m.id} antes de su examen.`,
      });
    }
  }

  return {
    dias: diasSalida,
    porAsignatura,
    cargaDiaria: cargaPlan / 2,
    factible: totalSin === 0,
    horasSinPlanificar: totalSin / 2,
    sinPlanificar,
    avisos,
  };
}

// Reparte mejor las tareas finales ya colocadas: mueve tareas enteras de un dia cargado a otro
// de su ventana con menos horas de tareas finales (se minimiza la suma de cuadrados de las
// horas finales de cada dia). Una tarea no se mueve si con ello:
//  - sale de su ventana o el dia pasa de su capacidad;
//  - la asignatura empezaria antes sus tareas finales (quitaria sitio a su trabajo normal);
//  - la vispera de un examen se queda sin ninguna tarea de esa asignatura (y antes de nada se
//    lleva a la vispera una tarea de la asignatura que se examina, si cabe sin cargarla mucho);
//  - se altera el orden entre tareas finales de la misma asignatura.
// Solo usa dias >= `desde`. Modifica `piezas` (cambia el dia de las que mueve).
function equilibrar(piezas, capMax, desde, topeVispera) {
  const carga = new Map();      // dia → unidades de tareas finales
  const porTarea = new Map();   // tarea → { primero, ultimo, n: numero de piezas }
  const porMateria = new Map(); // asignatura → piezas
  const anotar = () => {
    carga.clear();
    porTarea.clear();
    for (const p of piezas) {
      carga.set(p.i, (carga.get(p.i) ?? 0) + p.u);
      const r = porTarea.get(p.f);
      if (!r) porTarea.set(p.f, { primero: p.i, ultimo: p.i, n: 1 });
      else {
        if (p.i < r.primero) r.primero = p.i;
        if (p.i > r.ultimo) r.ultimo = p.i;
        r.n++;
      }
    }
  };
  for (const p of piezas) {
    if (!porMateria.has(p.f.m)) porMateria.set(p.f.m, []);
    porMateria.get(p.f.m).push(p);
  }
  anotar();
  // Dias a los que puede ir la pieza p (tarea entera): [minimo, hasta], o null si no se mueve
  const margen = (p) => {
    const { f } = p;
    if (porTarea.get(f).n > 1) return null; // solo tareas enteras
    let primerDia = p.i;      // primer dia con tareas finales de la asignatura
    let enSuDia = 0;          // piezas de la asignatura el mismo dia que esta
    let minimo = Math.max(desde, f.inicio);
    let hasta = f.m.idx - 1;
    for (const q of porMateria.get(f.m)) {
      if (q.i < primerDia) primerDia = q.i;
      if (q.i === p.i) enSuDia++;
      if (q.f === f) continue;
      const r = porTarea.get(q.f);
      if (q.f.t.pos < f.t.pos && f.t.n <= q.f.t.n && r.ultimo > minimo) minimo = r.ultimo;
      if (q.f.t.pos > f.t.pos && q.f.t.n <= f.t.n && r.primero < hasta) hasta = r.primero;
    }
    if (primerDia > minimo) minimo = primerDia;
    if (p.i === f.m.idx - 1 && enSuDia === 1) return null; // unica tarea suya en la vispera
    return { minimo, hasta };
  };

  // 1. Si una asignatura no tiene nada la vispera de su examen, se lleva alli su tarea mas
  //    tardia, siempre que el dia no pase de `topeVispera`.
  const materias = [...porMateria.keys()].sort((a, b) => a.idx - b.idx || a.orden - b.orden);
  for (const m of materias) {
    const vispera = m.idx - 1;
    if (vispera < desde) continue;
    let ultima = null;
    for (const p of porMateria.get(m)) if (ultima === null || p.i > ultima.i || (p.i === ultima.i && p.f.t.pos > ultima.f.t.pos)) ultima = p;
    if (ultima.i === vispera) continue;
    const dias = margen(ultima);
    const alli = carga.get(vispera) ?? 0;
    if (dias === null || dias.hasta < vispera || alli + ultima.u > Math.min(capMax[vispera], topeVispera)) continue;
    ultima.i = vispera;
    anotar();
  }

  // 2. Mientras mejore: mover la tarea que mas reduce la suma de cuadrados; a igualdad de
  //    reparto, una tarea se lleva a un dia posterior (lo mas cerca posible de su examen).
  const orden = [...piezas].sort((a, b) => b.i - a.i || a.f.m.orden - b.f.m.orden || a.f.t.pos - b.f.t.pos);
  for (let vuelta = 0; vuelta < 8 * piezas.length; vuelta++) {
    let mejor = null;
    let ganancia = -1;
    let destino = -1;
    for (const p of orden) {
      const dias = margen(p);
      if (dias === null) continue;
      const { u } = p;
      const origen = carga.get(p.i);
      for (let d = dias.hasta; d >= dias.minimo; d--) {
        if (d === p.i) continue;
        const alli = carga.get(d) ?? 0;
        if (alli + u > capMax[d]) continue;
        const g = origen * origen + alli * alli - (origen - u) * (origen - u) - (alli + u) * (alli + u);
        if (g > ganancia && (g > 0 || d > p.i)) {
          ganancia = g;
          mejor = p;
          destino = d;
        }
      }
    }
    if (!mejor) break;
    mejor.i = destino;
    anotar();
  }
}

// Coste de dar hoy x unidades (x = 0 … maxX) a la asignatura m, a la que le tocaban `nominal`.
function costesDe(m, maxX, nominal) {
  const costes = new Array(maxX + 1);
  costes[0] = nominal > 0 ? COSTE_DESVIO * nominal + COSTE_QUITAR : 0;
  let p = m.p;
  let resto = m.normales[p].cupo - m.normales[p].puesto; // lo que queda de la tarea en curso
  let dentro = 0;                                        // lo que hoy se haria de esa tarea
  for (let x = 1; x <= maxX; x++) {
    let c = COSTE_DESVIO * Math.abs(x - nominal);
    if (nominal === 0) c += COSTE_ENTRAR;
    if (x === 1 && m.R > 1) c += COSTE_VISITA_MEDIA;
    dentro++;
    if (dentro === resto) {
      // corte limpio entre dos tareas
      p++;
      dentro = 0;
      if (x < maxX) resto = m.normales[p].cupo - m.normales[p].puesto;
    } else {
      c += COSTE_PARTIR;
      if (m.normales[p].entera) c += COSTE_PARTIR_ENTERA;
      if (dentro === 1) c += COSTE_INICIO_MEDIA;
      else if (dentro === 2) c += COSTE_TROZO_HORA;
      if (resto - dentro === 1) c += COSTE_RESTO_MEDIA;
      else if (resto - dentro === 2) c += COSTE_TROZO_HORA;
    }
    costes[x] = c;
  }
  return costes;
}

// Decide cuantas unidades dedica el dia a cada asignatura elegible (ordenadas por fecha limite).
//  - A que asignaturas «les toca» hoy: reparto proporcional a la urgencia con turno rotatorio
//    (muestreo sistematico con una fase que depende solo de la fecha), para que todas avancen y
//    ninguna pase muchos dias sin aparecer.
//  - Cuanto a cada una: el reparto de menor coste (programacion dinamica) que cumple lo
//    obligatorio, no añade mas de `nuevas` asignaturas a las que ya estan en el dia (yaEsta:
//    tienen hoy una tarea final) salvo que lo obligatorio lo exija, y evita trozos y restos de
//    media hora, aunque para ello el dia quede media hora por debajo.
function repartirDia(elegibles, presupuesto, grupos, urgencias, fase, objetivo, nuevas, yaEsta, diaAbsoluto = 0) {
  const n = elegibles.length;
  let admitidas = nuevas;
  for (let k = 0; k < n; k++) if (yaEsta[k]) admitidas++;
  const variedad = Math.min(admitidas, n, Math.max(1, Math.floor(presupuesto / objetivo + 0.49)));
  const trozo = Math.max(objetivo, Math.ceil(presupuesto / Math.max(1, variedad)));

  // Turnos esperados de cada asignatura (entre 0 y 1; suman `variedad`), en proporcion a su
  // urgencia pero con un suelo: a ninguna le toca, de media, menos de un dia de cada
  // 1 / TURNO_MINIMO. Sin el, la que se examina la ultima (la menos urgente mientras las demas
  // apuran) pasaria semanas sin aparecer.
  const suelo = Math.min(TURNO_MINIMO, variedad / n);
  const turnos = new Array(n).fill(Math.min(1, variedad / n));
  if (variedad < n && urgencias.some((u) => u > 0)) {
    // turnos[k] = urgencia * factor, acotado entre el suelo y 1; el factor (por biseccion) es el
    // que hace que sumen `variedad`
    const sumaCon = (factor) => {
      let total = 0;
      for (let k = 0; k < n; k++) total += Math.min(1, Math.max(suelo, urgencias[k] * factor));
      return total;
    };
    let bajo = 0;
    let alto = 1;
    for (let v = 0; v < 200 && sumaCon(alto) < variedad - EPS; v++) alto *= 2;
    for (let v = 0; v < 60; v++) {
      const medio = (bajo + alto) / 2;
      if (sumaCon(medio) < variedad) bajo = medio;
      else alto = medio;
    }
    for (let k = 0; k < n; k++) turnos[k] = Math.min(1, Math.max(suelo, urgencias[k] * alto));
  }
  const porOrden = elegibles.map((_, k) => k).sort((a, b) => elegibles[a].orden - elegibles[b].orden);
  const toca = [];
  let acumulado = 0;
  for (const k of porOrden) {
    const antes = acumulado;
    acumulado += turnos[k];
    if (Math.floor(acumulado - fase + EPS) > Math.floor(antes - fase + EPS)) toca.push(k);
  }
  // Visita fija: una asignatura a la que le toca poco (la del ultimo examen mientras las demas
  // apuran) tiene un dia de cada CICLO_VISITA en que entra si o si. El dia depende solo de la
  // fecha y de su sitio en la lista (no de cuando se planifica): replanificar no lo mueve.
  const deVisita = (k) => turnos[k] < TURNO_ESCASO && elegibles[k].R > 0
    && (diaAbsoluto + elegibles[k].orden) % CICLO_VISITA === 0;
  for (let k = 0; k < n; k++) if (deVisita(k) && !toca.includes(k)) toca.push(k);
  toca.sort((a, b) => urgencias[b] - urgencias[a] || a - b);
  const nominal = new Array(n).fill(0);
  let resto = presupuesto;
  toca.forEach((k, pos) => {
    const x = Math.min(elegibles[k].R, pos === toca.length - 1 ? resto : Math.min(trozo, resto));
    nominal[k] = x;
    resto -= x;
  });

  // A igualdad de coste, las horas van a la asignatura mas urgente (si no, el desempate seria
  // siempre el mismo y una asignatura avanzaria todos los dias mas que otra igual de cargada)
  const porUrgencia = elegibles.map((_, k) => k).sort((a, b) => urgencias[b] - urgencias[a] || a - b);
  const preferencia = new Array(n);
  porUrgencia.forEach((k, pos) => { preferencia[k] = (COSTE_DESEMPATE * (n - pos)) / n; });

  let trabajo = 0;
  const maxX = new Array(n);
  const costes = new Array(n);
  for (let k = 0; k < n; k++) {
    trabajo += elegibles[k].R;
    maxX[k] = Math.min(elegibles[k].R, presupuesto);
    costes[k] = costesDe(elegibles[k], maxX[k], nominal[k]);
    if (nominal[k] > 0 && turnos[k] < TURNO_ESCASO) costes[k][0] += deVisita(k) ? COSTE_SIN_VISITA : COSTE_SALTAR_TURNO;
    for (let x = 1; x <= maxX[k]; x++) costes[k][x] -= preferencia[k] * x;
  }
  const llenable = Math.min(presupuesto, trabajo);
  const ancho = presupuesto + 1;

  // dp[c * ancho + s] = coste minimo usando c asignaturas nuevas y s unidades
  const resolver = (cMax) => {
    const tam = (cMax + 1) * ancho;
    let dp = new Float64Array(tam).fill(Infinity);
    dp[0] = 0;
    const elecciones = [];
    let g = 0;
    for (let k = 0; k < n; k++) {
      const nuevo = new Float64Array(tam).fill(Infinity);
      const eleccion = new Int16Array(tam);
      for (let c = 0; c <= cMax; c++) {
        for (let s = 0; s <= presupuesto; s++) {
          const v0 = dp[c * ancho + s];
          if (v0 === Infinity) continue;
          const tope = Math.min(maxX[k], presupuesto - s);
          for (let x = 0; x <= tope; x++) {
            const c2 = x > 0 && !yaEsta[k] ? c + 1 : c;
            if (c2 > cMax) break;
            const v = v0 + costes[k][x];
            const destino = c2 * ancho + s + x;
            if (v < nuevo[destino]) {
              nuevo[destino] = v;
              eleccion[destino] = x;
            }
          }
        }
      }
      if (grupos[g].hasta === k + 1) {
        for (let c = 0; c <= cMax; c++) for (let s = 0; s < grupos[g].falta; s++) nuevo[c * ancho + s] = Infinity;
        g++;
      }
      elecciones.push(eleccion);
      dp = nuevo;
    }
    return { dp, elecciones };
  };
  const mejorDe = (dp, c) => {
    let mejor = -1;
    let coste = Infinity;
    for (let s = 0; s <= llenable; s++) {
      const v = dp[c * ancho + s];
      if (v === Infinity) continue;
      const total = v + (COSTE_HUECO * (llenable - s)) / llenable;
      if (total < coste) {
        coste = total;
        mejor = s;
      }
    }
    return { s: mejor, coste };
  };

  let cMax = Math.min(n, presupuesto, nuevas);
  let { dp, elecciones } = resolver(cMax);
  let c = -1;
  let s = -1;
  let coste = Infinity;
  for (let cc = 0; cc <= cMax; cc++) {
    const r = mejorDe(dp, cc);
    if (r.coste < coste) ({ s, coste } = r, c = cc);
  }
  if (c < 0) {
    // lo obligatorio exige mas asignaturas de las deseadas: las menos posibles
    cMax = Math.min(n, presupuesto);
    ({ dp, elecciones } = resolver(cMax));
    for (let cc = nuevas + 1; cc <= cMax && c < 0; cc++) {
      const r = mejorDe(dp, cc);
      if (r.s >= 0) ({ s } = r, c = cc);
    }
  }
  const cuotas = new Array(n).fill(0);
  if (c < 0) return cuotas; // no deberia ocurrir
  for (let k = n - 1; k >= 0; k--) {
    const x = elecciones[k][c * ancho + s];
    cuotas[k] = x;
    s -= x;
    if (x > 0 && !yaEsta[k]) c--;
  }
  return cuotas;
}
