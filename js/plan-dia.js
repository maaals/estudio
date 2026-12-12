// Plan del dia: une los planes de los profesores, el estado de la app y el planificador.
// Modulo puro: sin DOM, sin red y sin reloj implicito («hoy» y «ahora» se pasan como argumentos).
//
// Ideas clave:
//  - El plan de HOY se calcula con lo que quedaba al empezar el dia (registros con fecha < hoy),
//    asi que la lista de hoy no cambia mientras se va marcando lo hecho.
//  - Los dias SIGUIENTES se calculan desde manana con lo que quedaria tras completar lo que aun
//    falta del plan de hoy: adelantar trabajo o hacer algo fuera del plan se refleja al momento.
//  - Las cifras por asignatura (lo que no cabe, colchon, fin previsto) salen de ese segundo plan.
//  - Lo ya trabajado hoy cuenta siempre para hoy. Si el plan de hoy se recalcula a mitad del dia
//    (mas tiempo para una tarea, otras horas, un plan nuevo) y deja fuera algo ya hecho, eso
//    sigue en la lista como hecho y ocupa el sitio de lo que aun estaba pendiente. Solo es
//    «extra» lo que se hace cuando ya no queda nada pendiente del plan de hoy.

import { esFecha, hoyLocal, sumarDias, diasEntre } from './fechas.js';
import { planificar } from './planificador.js';
import { PALETA, normalizarEstado, registrosVivos, restantesDe, extraDe, diasFijados } from './estado.js';

/** Dias sin actualizar a partir de los cuales un plan se considera antiguo. */
export const DIAS_PLAN_ANTIGUO = 7;
/** Jornadas de colchon por debajo de las cuales una asignatura va «justa». */
export const COLCHON_HOLGADO = 2;
/** Dias de actividad que se cuentan al profesor. */
export const DIAS_ACTIVIDAD = 14;

const ORDEN_AVISOS = ['sin-plan', 'plan-con-errores', 'no-cabe', 'ventana', 'ritmo', 'plan-antiguo'];
/** Ritmo (horas dedicadas / horas previstas de las tareas terminadas) a partir del cual se avisa. */
export const RITMO_LENTO = 1.15;
/** Tareas terminadas (o, si son menos, horas previstas de las terminadas) para medir el ritmo. */
export const RITMO_MIN_TAREAS = 5;
export const RITMO_MIN_HORAS = 10;
const SIN_REGISTROS = Object.freeze({ dedicadas: 0, hoy: 0, completa: false, completaHoy: false });

// ---------- utilidades ----------

function esObjeto(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function esNumero(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

function texto(v) {
  return typeof v === 'string' ? v : '';
}

// Quita el ruido de coma flotante: todas las horas son multiplos de 0,5.
function medias(n) {
  return Math.round(n * 2) / 2;
}

function textoHoras(h) {
  return `${String(h).replace('.', ',')} h`;
}

// Date a partir del reloj inyectado (Date, cadena ISO, milisegundos o funcion); null si no vale.
function instante(ahora) {
  const v = typeof ahora === 'function' ? ahora() : ahora;
  let d = null;
  if (v instanceof Date) d = v;
  else if (typeof v === 'number' || (typeof v === 'string' && v !== '')) d = new Date(v);
  return d !== null && !Number.isNaN(d.getTime()) ? d : null;
}

function resolverHoy(hoy, ahora) {
  if (esFecha(hoy)) return hoy;
  const d = hoy === undefined || hoy === null ? instante(ahora) : null;
  if (d === null) throw new TypeError('calcularPlan: «hoy» debe ser una fecha AAAA-MM-DD (o pasa «ahora» para deducirla).');
  return hoyLocal(d);
}

// Carga diaria a partir de la cual el plan se considera apretado: el punto medio entre horasMin
// y horasMax, que es hasta donde sube el planificador para dejar las jornadas de colchon.
function cargaHolgada(horasMin, horasMax) {
  const uMin = Math.round(horasMin * 2);
  const uMax = Math.max(uMin, Math.round(horasMax * 2));
  return (uMin + Math.ceil((uMax - uMin) / 2)) / 2;
}

// ---------- planes ----------

// Acepta un plan normalizado o la entrada de datos.js { plan, errores, avisos, anterior }.
function leerEntrada(v) {
  if (!esObjeto(v)) return { plan: null, errores: [], anterior: false };
  if (Array.isArray(v.tareas)) return { plan: v, errores: [], anterior: false };
  const plan = esObjeto(v.plan) && Array.isArray(v.plan.tareas) ? v.plan : null;
  const errores = Array.isArray(v.errores) ? v.errores.filter((e) => typeof e === 'string') : [];
  return { plan, errores, anterior: plan !== null && v.anterior === true };
}

// Tareas del plan saneadas (el plan ya viene validado; esto solo evita que un dato raro rompa
// el planificador, que no admite ids repetidos).
function tareasDe(plan) {
  const vistas = new Set();
  const salida = [];
  for (const t of plan.tareas) {
    if (!esObjeto(t) || typeof t.id !== 'string' || t.id === '' || vistas.has(t.id)) continue;
    if (!esNumero(t.horas) || !(t.horas > 0)) continue;
    vistas.add(t.id);
    salida.push({
      id: t.id,
      titulo: texto(t.titulo) || t.id,
      tema: texto(t.tema),
      tipo: texto(t.tipo) || 'otro',
      horas: Math.ceil(t.horas * 2 - 1e-9) / 2,
      // Hecha por el profesor con fecha conocida: cuenta como pendiente mas un registro de ese dia
      // (ver conRegistrosDelProfesor), para que salga como estudiada el dia en que se hizo.
      estado: t.estado === 'hecha' && !esFecha(t.hechaEl) ? 'hecha' : 'pendiente',
      hechaEl: t.estado === 'hecha' && esFecha(t.hechaEl) ? t.hechaEl : null,
      ventanaFinalDias: Number.isInteger(t.ventanaFinalDias) && t.ventanaFinalDias >= 1 ? t.ventanaFinalDias : null,
      notas: texto(t.notas),
    });
  }
  return salida;
}

// Fecha local 'AAAA-MM-DD' del campo «actualizado» del plan, o null.
function fechaDe(actualizado) {
  if (typeof actualizado !== 'string') return null;
  const f = actualizado.slice(0, 10);
  return esFecha(f) ? f : null;
}

// ---------- registros ----------

// Map asignatura → Map tarea → { dedicadas, hoy, completa, completaHoy }
function indexarRegistros(estado, hoy) {
  const indice = new Map();
  for (const r of registrosVivos(estado)) {
    if (typeof r.asignatura !== 'string' || typeof r.tarea !== 'string') continue;
    let porTarea = indice.get(r.asignatura);
    if (!porTarea) {
      porTarea = new Map();
      indice.set(r.asignatura, porTarea);
    }
    let dato = porTarea.get(r.tarea);
    if (!dato) {
      dato = { dedicadas: 0, hoy: 0, completa: false, completaHoy: false };
      porTarea.set(r.tarea, dato);
    }
    dato.dedicadas += r.horas;
    if (r.completa) dato.completa = true;
    if (r.fecha === hoy) {
      dato.hoy += r.horas;
      if (r.completa) dato.completaHoy = true;
    }
  }
  return indice;
}

// Lo que el profesor da por hecho con fecha (hechaEl) no deja rastro en app.json. Para que cuente
// como tiempo estudiado ese dia, y no como una tarea que desaparece sin mas, se añade a una copia
// del estado un registro «completa» con las horas que le quedaban a la tarea. No se guarda nunca.
// listas: [[idAsignatura, tareas de tareasDe()]].
function conRegistrosDelProfesor(estado, listas, hoy) {
  const hechas = listas.filter(([, tareas]) => tareas.some((t) => t.hechaEl !== null));
  if (hechas.length === 0) return estado;
  const previos = new Map(); // 'asignatura\ntarea' → { horas, completa }
  for (const r of registrosVivos(estado)) {
    const clave = `${r.asignatura}\n${r.tarea}`;
    const dato = previos.get(clave) ?? { horas: 0, completa: false };
    dato.horas += r.horas;
    if (r.completa) dato.completa = true;
    previos.set(clave, dato);
  }
  const registros = { ...(esObjeto(estado.registros) ? estado.registros : {}) };
  for (const [id, tareas] of hechas) {
    for (const t of tareas) {
      if (t.hechaEl === null) continue;
      const previo = previos.get(`${id}\n${t.id}`);
      if (previo?.completa) continue; // ya la habia terminado el alumno: vale lo suyo
      const fecha = t.hechaEl > hoy ? hoy : t.hechaEl;
      const horas = medias(Math.max(0, t.horas + extraDe(estado, id, t.id) - (previo?.horas ?? 0)));
      registros[`p:${fecha}:${id}:${t.id}`] = { asignatura: id, tarea: t.id, fecha, horas, completa: true, borrado: false, ts: '', gen: 1, delProfesor: true };
    }
  }
  return { ...estado, registros };
}

// Registro de lo estudiado: un elemento por dia con horas o con alguna tarea terminada, del mas
// reciente al mas antiguo. Incluye lo que el profesor dio por hecho con fecha (delProfesor).
//   [{ fecha, horas, tareas: [{ asignatura, tarea, titulo, horas, completa, delProfesor }] }]
function historialDe(estado, porId, hoy) {
  const dias = new Map(); // fecha → Map 'asignatura\ntarea' → entrada
  const registros = esObjeto(estado.registros) ? estado.registros : {};
  for (const clave of Object.keys(registros)) {
    const r = registros[clave];
    if (!esObjeto(r) || r.borrado === true || !esFecha(r.fecha) || r.fecha > hoy) continue;
    if (typeof r.asignatura !== 'string' || typeof r.tarea !== 'string') continue;
    const horas = esNumero(r.horas) && r.horas > 0 ? r.horas : 0;
    if (horas === 0 && r.completa !== true) continue;
    let dia = dias.get(r.fecha);
    if (!dia) {
      dia = new Map();
      dias.set(r.fecha, dia);
    }
    const id = `${r.asignatura}\n${r.tarea}`;
    let entrada = dia.get(id);
    if (!entrada) {
      const info = porId.get(r.asignatura)?.porId.get(r.tarea);
      entrada = { asignatura: r.asignatura, tarea: r.tarea, titulo: info ? info.titulo : r.tarea, horas: 0, completa: false, delProfesor: false };
      dia.set(id, entrada);
    }
    entrada.horas += horas;
    if (r.completa === true) entrada.completa = true;
    if (r.delProfesor === true) entrada.delProfesor = true;
  }
  return [...dias.keys()].sort().reverse().map((fecha) => {
    const tareas = [...dias.get(fecha).values()].map((t) => ({ ...t, horas: medias(t.horas) }));
    return { fecha, horas: medias(tareas.reduce((n, t) => n + t.horas, 0)), tareas };
  });
}

// ---------- calculo ----------

// Reune lo que se sabe de una asignatura de la config: plan, tareas y horas de cada una.
function prepararAsignatura(a, indice, planes, estado, hoy, registros) {
  const bruto = esObjeto(planes) && Object.hasOwn(planes, a.id) ? planes[a.id] : undefined;
  const entrada = leerEntrada(bruto);
  const tareas = entrada.plan ? tareasDe(entrada.plan) : [];
  const saneado = { asignatura: a.id, tareas };
  const alEmpezar = entrada.plan ? restantesDe(saneado, estado, { antesDe: hoy }) : [];
  const ahora = new Map(entrada.plan ? restantesDe(saneado, estado).map((t) => [t.id, t.horas]) : []);
  const delDia = registros.get(a.id) ?? new Map();

  const porId = new Map();
  const infos = tareas.map((t, posicion) => {
    const reg = delDia.get(t.id) ?? SIN_REGISTROS;
    const extra = extraDe(estado, a.id, t.id);
    const info = {
      ...t,
      posicion,
      extra,
      extraHoy: medias(Math.max(0, extra - extraDe(estado, a.id, t.id, { antesDe: hoy }))), // tiempo extra pedido hoy
      estimadas: medias(t.horas + extra),
      dedicadas: medias(reg.dedicadas),
      horasHoy: medias(reg.hoy),
      completa: reg.completa,
      restante: ahora.get(t.id) ?? 0, // lo que queda ahora mismo
      bloqueHoy: 0,                   // horas del bloque de hoy (0 si hoy no toca)
      pendienteHoy: 0,                // lo que falta del bloque de hoy
      despues: 0,                     // lo que queda para los dias siguientes
      planificadoDespues: 0,
      sinPlanificar: 0,
    };
    porId.set(t.id, info);
    return info;
  });

  return {
    id: a.id,
    examen: a.examen,
    indice,
    entrada,
    plan: entrada.plan,
    tareas: infos,
    porId,
    alEmpezar,
    registros: delDia,
    diasHastaExamen: diasEntre(hoy, a.examen),
    examinada: a.examen <= hoy,
    cargaDiaria: 0, // jornada mas larga de los dias siguientes en los que tiene trabajo normal
  };
}

function datosBloque(b, info, extra) {
  return {
    asignatura: b.asignatura,
    tarea: b.tarea,
    titulo: info.titulo,
    tema: info.tema,
    tipo: info.tipo,
    notas: info.notas,
    horas: b.horas,
    antes: b.antes,
    total: b.total,
    final: b.final,
    ...extra,
    horasTarea: info.estimadas,
    extraHoras: info.extra,
    horasDedicadas: info.dedicadas,
    completa: info.completa,
  };
}

// Cuadra el plan de hoy (recien calculado, sin mirar lo de hoy) con lo que ya se ha trabajado hoy.
// Trabajo «de fuera» = horas de hoy en tareas sin bloque hoy, mas lo que pase de su bloque.
//  - Si aun queda algo pendiente en el plan de hoy, ese trabajo ocupa su sitio: las tareas de
//    fuera entran en la lista como bloques hechos (anadido: true) y lo pendiente se recorta por
//    el final en esas mismas horas (lo recortado pasa a los dias siguientes).
//  - Si no queda nada pendiente, es trabajo adelantado: va a «extras» (o a `exceso` del bloque).
// Marcar o desmarcar bloques del plan de hoy no cambia el resultado: solo depende de lo de fuera.
function anclarTrabajoDeHoy(bloques, materias, porId) {
  const infoDe = (b) => porId.get(b.asignatura).porId.get(b.tarea);
  const fuera = [];
  let horasFuera = 0;
  let pendiente = 0;
  for (const b of bloques) {
    pendiente += b.pendiente;
    if (b.horasHoy > b.horas) horasFuera += b.horasHoy - b.horas;
  }
  for (const m of materias) {
    for (const [tarea, reg] of m.registros) {
      if (!(reg.hoy > 0)) continue;
      const info = m.porId.get(tarea);
      if (info && info.bloqueHoy > 0) continue;
      horasFuera += reg.hoy;
      if (info) fuera.push({ m, info });
    }
  }
  horasFuera = medias(horasFuera);

  if (!(horasFuera > 0) || !(pendiente > 0)) {
    for (const b of bloques) b.exceso = medias(Math.max(0, b.horasHoy - b.horas));
    return;
  }

  // Lo pendiente cede su sitio, empezando por el final de la lista.
  let sobra = horasFuera;
  for (let i = bloques.length - 1; i >= 0 && sobra > 0; i--) {
    const b = bloques[i];
    if (!(b.pendiente > 0)) continue;
    const info = infoDe(b);
    const recorte = Math.min(b.pendiente, sobra);
    sobra = medias(sobra - recorte);
    b.pendiente = medias(b.pendiente - recorte);
    b.horas = medias(b.horas - recorte);
    info.pendienteHoy = b.pendiente;
    if (b.horas > 0) {
      b.hecho = b.pendiente === 0;
      info.bloqueHoy = b.horas;
    } else {
      bloques.splice(i, 1);
      info.bloqueHoy = 0;
    }
  }
  // Lo que pasa de su bloque cuenta entero en el plan de hoy.
  for (const b of bloques) {
    if (b.horasHoy > b.horas) {
      b.horas = b.horasHoy;
      infoDe(b).bloqueHoy = b.horas;
    }
  }
  // Las tareas de fuera entran como bloques hechos, cada una en el sitio que le toca en su asignatura.
  for (const { m, info } of fuera) {
    const alEmpezar = m.alEmpezar.find((t) => t.id === info.id);
    const nuevo = datosBloque(
      { asignatura: m.id, tarea: info.id, horas: info.horasHoy, antes: 0, total: alEmpezar ? alEmpezar.horas : info.horasHoy, final: info.ventanaFinalDias !== null },
      info,
      { horasHoy: info.horasHoy, hecho: true, pendiente: 0, exceso: 0, anadido: true },
    );
    info.bloqueHoy = info.horasHoy;
    info.pendienteHoy = 0;
    let sitio = -1;
    for (let i = 0; i < bloques.length; i++) {
      if (bloques[i].asignatura !== m.id) continue;
      if (infoDe(bloques[i]).posicion > info.posicion) {
        sitio = i;
        break;
      }
      sitio = i + 1;
    }
    if (sitio < 0) bloques.push(nuevo);
    else bloques.splice(sitio, 0, nuevo);
  }
}

// → [estado, motivo de «justa» ('ventana' | 'colchon' | 'carga' | 'ritmo') o null]
function estadoDe(m, resumen, umbralCarga, avisosVentana, horasMin) {
  if (m.examinada) return ['examinada', null];
  if (m.plan === null || m.tareas.length === 0) return ['sin-plan', null];
  if (resumen.horasRestantes === 0) return ['completada', null];
  if (resumen.horasSinPlanificar > 0) return ['no-cabe', null];
  if (avisosVentana.some((a) => a.asignatura === m.id)) return ['justa', 'ventana'];
  // Si solo queda la recta final (tareas con ventana), el colchon no dice nada: esas tareas se
  // hacen a proposito en los ultimos dias.
  if (!resumen.soloFinales) {
    if (resumen.colchonDias < COLCHON_HOLGADO) return ['justa', 'colchon'];
    if (resumen.cargaDiaria > umbralCarga) return ['justa', 'carga'];
    // Si las tareas vienen llevando mas de lo previsto y el colchon no daria para absorberlo
    if (resumen.horasDeMas > resumen.colchonDias * horasMin) return ['justa', 'ritmo'];
  }
  return ['bien', null];
}

function avisosDe(m, resumen, avisosVentana) {
  const avisos = [];
  if (m.examinada) return avisos;
  const { id } = m;
  if (m.plan === null) {
    if (m.entrada.errores.length > 0) {
      avisos.push({ tipo: 'plan-con-errores', asignatura: id, texto: `El plan de ${id} tiene errores y no se puede usar: su profesor tiene que corregirlo.` });
    } else {
      avisos.push({ tipo: 'sin-plan', asignatura: id, texto: `${id} todavía no tiene plan: pídele a su profesor que lo escriba.` });
    }
    return avisos;
  }
  if (m.tareas.length === 0) {
    avisos.push({ tipo: 'sin-plan', asignatura: id, texto: `El plan de ${id} no tiene ninguna tarea.` });
  }
  if (m.entrada.errores.length > 0) {
    avisos.push({ tipo: 'plan-con-errores', asignatura: id, texto: `El plan nuevo de ${id} tiene errores: se sigue usando el anterior hasta que su profesor lo corrija.` });
  }
  if (resumen.horasSinPlanificar > 0) {
    const h = resumen.horasSinPlanificar;
    avisos.push({
      tipo: 'no-cabe', asignatura: id, horas: h,
      texto: `${h <= 1 ? 'No cabe' : 'No caben'} ${textoHoras(h)} de ${id} antes de su examen.`,
    });
  }
  for (const a of avisosVentana) if (a.asignatura === id) avisos.push({ tipo: 'ventana', asignatura: id, texto: a.texto });
  if (resumen.horasDeMas > 0) {
    avisos.push({
      tipo: 'ritmo', asignatura: id, ritmo: resumen.ritmo, horas: resumen.horasDeMas,
      texto: `Las tareas de ${id} están llevando un ${Math.round((resumen.ritmo - 1) * 100)} % más de lo previsto: a este ritmo, lo que queda serían unas ${textoHoras(resumen.horasDeMas)} más.`,
    });
  }
  if (resumen.diasSinActualizar !== null && resumen.diasSinActualizar >= DIAS_PLAN_ANTIGUO) {
    avisos.push({
      tipo: 'plan-antiguo', asignatura: id, dias: resumen.diasSinActualizar,
      texto: `El plan de ${id} lleva ${resumen.diasSinActualizar} días sin actualizarse.`,
    });
  }
  return avisos;
}

/**
 * Calcula el plan de hoy, el de los dias siguientes y el resumen por asignatura.
 * @param {object} entrada
 * @param {Object<string, object>} entrada.planes por id de asignatura: el plan normalizado de
 *   validarPlan, o la entrada de datos.js { plan, errores, avisos, anterior }
 * @param {object|null} entrada.estado estado de la app (app.json); null = estado vacio
 * @param {string} entrada.hoy fecha local 'AAAA-MM-DD' (si falta se deduce de «ahora»)
 * @param {Date|string|number|Function} [entrada.ahora] solo se usa si falta «hoy»
 * @throws {TypeError} si no hay forma de saber que dia es hoy
 */
export function calcularPlan({ planes, estado, hoy, ahora } = {}) {
  const fechaHoy = resolverHoy(hoy, ahora);
  const manana = sumarDias(fechaHoy, 1);
  const base = normalizarEstado(estado);
  const est = conRegistrosDelProfesor(base, base.config.asignaturas.map((a) => {
    const entrada = leerEntrada(esObjeto(planes) && Object.hasOwn(planes, a.id) ? planes[a.id] : undefined);
    return [a.id, entrada.plan ? tareasDe(entrada.plan) : []];
  }), fechaHoy);
  const { horasMin, horasMax, horasDiaExamen } = est.config;
  const fijados = diasFijados(est);
  const registros = indexarRegistros(est, fechaHoy);
  const materias = est.config.asignaturas.map((a, i) => prepararAsignatura(a, i, planes, est, fechaHoy, registros));
  const porId = new Map(materias.map((m) => [m.id, m]));
  const parametros = { horasMin, horasMax, horasDiaExamen, dias: fijados };
  const esFijado = (fecha) => Object.hasOwn(fijados, fecha);

  // --- Plan de hoy: con lo que quedaba al empezar el dia ---
  const planHoy = planificar({
    ...parametros,
    hoy: fechaHoy,
    asignaturas: materias.map((m) => ({ id: m.id, examen: m.examen, tareas: m.alEmpezar.map((t) => ({ ...t, entera: m.porId.get(t.id)?.tipo === 'simulacro' })) })),
  });
  const diaHoy = planHoy.dias[0];
  const bloquesHoy = [];
  for (const b of diaHoy.bloques) {
    const info = porId.get(b.asignatura).porId.get(b.tarea);
    const hecho = info.completa || info.horasHoy >= b.horas || info.restante === 0;
    const pendiente = hecho ? 0 : medias(Math.min(b.horas - info.horasHoy, info.restante));
    info.bloqueHoy = b.horas;
    info.pendienteHoy = pendiente;
    bloquesHoy.push(datosBloque(b, info, { horasHoy: info.horasHoy, hecho, pendiente, exceso: 0, anadido: false }));
  }
  anclarTrabajoDeHoy(bloquesHoy, materias, porId);

  // --- Dias siguientes: lo que queda ahora menos lo que falta del plan de hoy ---
  const ultimoExamen = materias.reduce((max, m) => (m.examen > max ? m.examen : max), '');
  let planSig;
  let proximos;
  const planificarSiguientes = () => {
    for (const m of materias) {
      m.cargaDiaria = 0;
      for (const t of m.tareas) {
        t.despues = medias(Math.max(0, t.restante - t.pendienteHoy));
        t.planificadoDespues = 0;
      }
    }
    planSig = planificar({
      ...parametros,
      hoy: manana,
      asignaturas: materias.map((m) => ({
        id: m.id,
        examen: m.examen,
        tareas: m.tareas.filter((t) => t.despues > 0).map((t) => ({ id: t.id, horas: t.despues, ventanaFinalDias: t.ventanaFinalDias, entera: t.tipo === 'simulacro' })),
      })),
    });
    proximos = [];
    for (const d of planSig.dias) {
      if (d.fecha > ultimoExamen) break;
      const bloques = d.bloques.map((b) => {
        const m = porId.get(b.asignatura);
        const info = m.porId.get(b.tarea);
        info.planificadoDespues += b.horas;
        if (!b.final && d.horas > m.cargaDiaria) m.cargaDiaria = d.horas;
        // antes/total cuentan tambien lo que falta del bloque de hoy
        const ajustado = { ...b, antes: medias(b.antes + info.pendienteHoy), total: medias(b.total + info.pendienteHoy) };
        return datosBloque(ajustado, info, { horasHoy: info.horasHoy, hecho: false, pendiente: b.horas });
      });
      proximos.push({
        fecha: d.fecha,
        capacidad: d.capacidad,
        libre: esFijado(d.fecha) && d.capacidad === 0,
        fijado: esFijado(d.fecha),
        examenes: [...d.examenes],
        horas: d.horas,
        bloques,
      });
    }
  };
  planificarSiguientes();

  // --- Tiempo extra pedido hoy que ya no cabe en los dias siguientes: a hoy, mientras quede sitio ---
  // El plan de hoy se calcula con lo que habia al empezar el dia, asi que el tiempo extra pedido
  // hoy va a los dias siguientes. Si ahi no cabe (la vispera del examen no hay «dias siguientes»)
  // y hoy aun queda sitio, se hace hoy: el bloque de hoy crece (o aparece uno nuevo).
  let libreHoy = diaHoy.capacidad;
  for (const b of bloquesHoy) libreHoy -= b.horas + b.exceso;
  for (const m of materias) {
    for (const [tarea, reg] of m.registros) {
      const info = m.porId.get(tarea);
      if (reg.hoy > 0 && !(info && info.bloqueHoy > 0)) libreHoy -= reg.hoy;
    }
  }
  libreHoy = Math.floor(libreHoy * 2 + 1e-9) / 2;
  let movido = false;
  for (const m of materias) {
    if (m.examinada) continue;
    for (const t of m.tareas) {
      const u = medias(Math.min(t.extraHoy, t.despues - t.planificadoDespues, libreHoy));
      if (!(u > 0)) continue;
      const b = bloquesHoy.find((x) => x.asignatura === m.id && x.tarea === t.id);
      if (b) {
        b.horas = medias(Math.max(b.horas, b.horasHoy) + u);
        b.pendiente = medias(b.pendiente + u);
        b.total = medias(b.total + u);
        b.hecho = false;
        b.exceso = 0;
        b.extraHoy = u;
        t.bloqueHoy = b.horas;
      } else {
        t.bloqueHoy = medias(t.horasHoy + u);
        bloquesHoy.push(datosBloque(
          { asignatura: m.id, tarea: t.id, horas: t.bloqueHoy, antes: 0, total: t.bloqueHoy, final: t.ventanaFinalDias !== null },
          t,
          { horasHoy: t.horasHoy, hecho: false, pendiente: u, exceso: 0, anadido: false, extraHoy: u },
        ));
      }
      t.pendienteHoy = medias(t.pendienteHoy + u);
      libreHoy = medias(libreHoy - u);
      movido = true;
    }
  }
  if (movido) planificarSiguientes();

  // --- Trabajo de hoy fuera del plan de hoy ---
  const extras = [];
  let horasHechasHoy = 0;
  for (const m of materias) {
    const delDia = [];
    for (const [tarea, reg] of m.registros) {
      horasHechasHoy += reg.hoy;
      const info = m.porId.get(tarea);
      if ((reg.hoy <= 0 && !reg.completaHoy) || (info && info.bloqueHoy > 0)) continue;
      delDia.push({
        asignatura: m.id,
        tarea,
        titulo: info ? info.titulo : tarea,
        horas: medias(reg.hoy),
        completa: reg.completaHoy,
        enPlan: info !== undefined,
        posicion: info ? info.posicion : Infinity,
      });
    }
    delDia.sort((x, y) => x.posicion - y.posicion || (x.tarea < y.tarea ? -1 : 1));
    for (const { posicion, ...extra } of delDia) extras.push(extra);
  }

  // --- Resumen por asignatura ---
  const umbralCarga = cargaHolgada(horasMin, horasMax);
  const avisosVentana = planSig.avisos.filter((a) => a.tipo === 'ventana');
  const asignaturas = {};
  const sinPlanificar = [];
  const bloquesSinSitio = [];
  const avisos = [];
  let totalSin = 0;
  for (const m of materias) {
    let horasTotales = 0;
    let horasRestantes = 0;
    let horasDedicadas = 0;
    let horasSin = 0;
    let pendienteHoy = 0;
    let normalHoy = 0;      // lo que falta hoy de tareas que no son de la recta final
    let normalRestante = 0; // lo que queda de esas tareas
    let previstas = 0;      // de las tareas terminadas con horas apuntadas: horas del plan…
    let reales = 0;         // … y horas dedicadas
    let terminadas = 0;
    for (const t of m.tareas) {
      horasTotales += t.estimadas;
      horasRestantes += t.restante;
      pendienteHoy += t.pendienteHoy;
      if (t.ventanaFinalDias === null) {
        normalHoy += t.pendienteHoy;
        normalRestante += t.restante;
      }
      if (t.restante === 0 && t.dedicadas > 0) {
        previstas += t.horas;
        reales += t.dedicadas;
        terminadas++;
      }
      t.sinPlanificar = m.examinada ? 0 : medias(Math.max(0, t.despues - t.planificadoDespues));
      if (t.sinPlanificar > 0) {
        horasSin += t.sinPlanificar;
        sinPlanificar.push({ asignatura: m.id, tarea: t.id, titulo: t.titulo, horas: t.sinPlanificar });
        bloquesSinSitio.push(datosBloque(
          { asignatura: m.id, tarea: t.id, horas: t.sinPlanificar, antes: medias(t.restante - t.sinPlanificar), total: t.restante, final: t.ventanaFinalDias !== null },
          t,
          { horasHoy: t.horasHoy, hecho: false, pendiente: t.sinPlanificar, sinSitio: true },
        ));
      }
    }
    const medido = terminadas >= RITMO_MIN_TAREAS || previstas >= RITMO_MIN_HORAS;
    const ritmo = medido && previstas > 0 ? Math.round((reales / previstas) * 100) / 100 : null;
    for (const reg of m.registros.values()) horasDedicadas += reg.dedicadas;
    const previsto = Object.hasOwn(planSig.porAsignatura, m.id) ? planSig.porAsignatura[m.id] : null;
    const actualizado = m.plan ? fechaDe(m.plan.actualizado) : null;
    const resumen = {
      id: m.id,
      nombre: (m.plan && texto(m.plan.nombre)) || m.id,
      color: PALETA[m.indice % PALETA.length],
      examen: m.examen,
      diasHastaExamen: m.diasHastaExamen,
      tienePlan: m.plan !== null,
      erroresPlan: [...m.entrada.errores],
      horasTotales: medias(horasTotales),
      horasHechas: medias(horasTotales - horasRestantes),
      horasRestantes: medias(horasRestantes),
      horasSinPlanificar: medias(horasSin),
      finPrevisto: m.examinada ? null : (previsto?.finPrevisto ?? (pendienteHoy > 0 ? fechaHoy : null)),
      // dia en que se termina lo que no es recta final («temario terminado»)
      finNormal: m.examinada ? null : (previsto?.finNormal ?? (normalHoy > 0 ? fechaHoy : null)),
      soloFinales: !m.examinada && horasRestantes > 0 && normalRestante === 0,
      colchonDias: m.examinada || !previsto ? 0 : previsto.colchonDias,
      estado: '',
      motivoJusta: null,
      // horas dedicadas / horas previstas de las tareas terminadas (null si aun hay pocas)
      ritmo,
      horasDeMas: 0, // lo que quedaria de mas si lo que falta sigue llevando ese ritmo
      actualizado: m.plan && typeof m.plan.actualizado === 'string' ? m.plan.actualizado : null,
      diasSinActualizar: actualizado === null ? null : Math.max(0, diasEntre(actualizado, fechaHoy)),
      notas: m.plan ? texto(m.plan.notas) : '',
      horasDedicadas: medias(horasDedicadas),
      cargaDiaria: m.examinada ? 0 : m.cargaDiaria,
    };
    if (!m.examinada && ritmo !== null && ritmo >= RITMO_LENTO && resumen.horasRestantes > 0) {
      resumen.horasDeMas = Math.ceil(resumen.horasRestantes * (ritmo - 1) * 2 - 1e-9) / 2;
    }
    [resumen.estado, resumen.motivoJusta] = estadoDe(m, resumen, umbralCarga, avisosVentana, horasMin);
    totalSin += resumen.horasSinPlanificar;
    avisos.push(...avisosDe(m, resumen, avisosVentana));
    Object.defineProperty(asignaturas, m.id, { value: resumen, enumerable: true, writable: true, configurable: true });
  }
  avisos.sort((x, y) => porId.get(x.asignatura).indice - porId.get(y.asignatura).indice
    || ORDEN_AVISOS.indexOf(x.tipo) - ORDEN_AVISOS.indexOf(y.tipo));

  let horasPlanificadas = 0;
  let horasPendientes = 0;
  for (const b of bloquesHoy) {
    horasPlanificadas += b.horas;
    horasPendientes += b.pendiente;
  }
  // Dia mas cargado de los que vienen (cuenta tambien los dias de recta final, que la carga
  // diaria no mira) y dia del calculo en cada bloque: un bloque que se queda en pantalla (un
  // dialogo abierto) al cambiar de dia no debe apuntar las horas de ayer como si fueran de hoy.
  let cargaMaxima = planSig.cargaDiaria;
  for (const d of proximos) {
    if (d.horas > cargaMaxima) cargaMaxima = d.horas;
    for (const b of d.bloques) b.fechaCalculo = fechaHoy;
  }
  for (const b of bloquesHoy) b.fechaCalculo = fechaHoy;
  for (const b of bloquesSinSitio) b.fechaCalculo = fechaHoy;

  return {
    hoy: fechaHoy,
    historial: historialDe(est, porId, fechaHoy),
    dia: {
      fecha: fechaHoy,
      capacidad: diaHoy.capacidad,
      libre: esFijado(fechaHoy) && diaHoy.capacidad === 0,
      fijado: esFijado(fechaHoy),
      examenes: [...diaHoy.examenes],
      horasPlanificadas: medias(horasPlanificadas),
      horasHechas: medias(horasHechasHoy),
      horasPendientes: medias(horasPendientes),
      bloques: bloquesHoy,
      extras,
    },
    proximos,
    asignaturas,
    orden: materias.map((m) => m.id),
    cargaDiaria: planSig.cargaDiaria,
    cargaMaxima,
    umbralCarga,
    factible: totalSin === 0,
    horasSinPlanificar: medias(totalSin),
    sinPlanificar,
    bloquesSinSitio,
    avisos,
  };
}

// ---------- progreso para el profesor ----------

function sumarPorFecha(mapa, fecha, horas) {
  mapa.set(fecha, (mapa.get(fecha) ?? 0) + horas);
}

// Fecha en la que las horas acumuladas de la tarea alcanzaron `objetivo`, o null.
function fechaDeAlcance(porFecha, objetivo) {
  let acumulado = 0;
  for (const fecha of [...porFecha.keys()].sort()) {
    acumulado += porFecha.get(fecha);
    if (acumulado >= objetivo) return fecha;
  }
  return null;
}

/**
 * Resumen de una asignatura para su profesor (contenido de progreso.json). Solo lleva datos de
 * esa asignatura; lo unico global es la carga diaria y los dias libres.
 * @param {object} entrada
 * @param {string} entrada.id id de la asignatura
 * @param {object|null} entrada.plan plan normalizado (o la entrada de datos.js); null si no hay
 * @param {object|null} entrada.estado estado de la app
 * @param {object} entrada.calculo resultado de calcularPlan con todas las asignaturas
 * @param {Date|string|number|Function} entrada.ahora instante en que se genera
 * @throws {TypeError} si falta el id, el calculo o «ahora»
 */
export function progresoParaProfesor({ id, plan, estado, calculo, ahora } = {}) {
  if (typeof id !== 'string' || id === '') throw new TypeError('progresoParaProfesor: falta el id de la asignatura.');
  if (!esObjeto(calculo) || !esFecha(calculo.hoy) || !esObjeto(calculo.asignaturas)) {
    throw new TypeError('progresoParaProfesor: «calculo» debe ser el resultado de calcularPlan.');
  }
  const momento = instante(ahora);
  if (momento === null) throw new TypeError('progresoParaProfesor: falta «ahora» o no es un instante válido.');

  const { hoy } = calculo;
  estado = normalizarEstado(estado);
  const resumen = Object.hasOwn(calculo.asignaturas, id) ? calculo.asignaturas[id] : null;
  const examen = resumen ? resumen.examen : null;
  const { plan: planLeido } = leerEntrada(plan);
  const tareas = planLeido ? tareasDe(planLeido) : [];
  estado = conRegistrosDelProfesor(estado, [[id, tareas]], hoy);
  const restantes = new Map(planLeido ? restantesDe({ asignatura: id, tareas }, estado).map((t) => [t.id, t.horas]) : []);

  // Registros de esta asignatura: horas por tarea y fecha, marcas de «completa» y actividad diaria
  const porTarea = new Map(); // tarea → { horas, porFecha: Map, completaEl }
  const porDia = new Map();
  for (const r of registrosVivos(estado)) {
    if (r.asignatura !== id || typeof r.tarea !== 'string' || !esFecha(r.fecha)) continue;
    let dato = porTarea.get(r.tarea);
    if (!dato) {
      dato = { horas: 0, porFecha: new Map(), completaEl: null };
      porTarea.set(r.tarea, dato);
    }
    dato.horas += r.horas;
    if (r.horas > 0) {
      sumarPorFecha(dato.porFecha, r.fecha, r.horas);
      sumarPorFecha(porDia, r.fecha, r.horas);
    }
    if (r.completa && (dato.completaEl === null || r.fecha < dato.completaEl)) dato.completaEl = r.fecha;
  }

  // Dias en los que cada tarea tiene un bloque pendiente
  const planificada = new Map();
  const anotar = (fecha, bloques) => {
    for (const b of Array.isArray(bloques) ? bloques : []) {
      if (b.asignatura !== id || b.hecho === true) continue;
      if (!planificada.has(b.tarea)) planificada.set(b.tarea, []);
      planificada.get(b.tarea).push(fecha);
    }
  };
  anotar(hoy, calculo.dia?.bloques);
  for (const d of Array.isArray(calculo.proximos) ? calculo.proximos : []) anotar(d.fecha, d.bloques);

  const listaTareas = tareas.map((t) => {
    const dato = porTarea.get(t.id);
    const extra = extraDe(estado, id, t.id);
    const dedicadas = medias(dato ? dato.horas : 0);
    const restante = restantes.get(t.id) ?? 0;
    let terminadaEl = null;
    if (restante === 0 && dato) terminadaEl = dato.completaEl ?? fechaDeAlcance(dato.porFecha, t.horas + extra);
    return {
      id: t.id,
      titulo: t.titulo,
      horasEstimadas: t.horas,
      horasExtraPedidas: extra,
      horasDedicadas: dedicadas,
      horasRestantes: restante,
      estado: restante === 0 ? 'hecha' : (dedicadas > 0 ? 'en-curso' : 'pendiente'),
      terminadaEl,
      planificadaPara: planificada.get(t.id) ?? [],
    };
  });

  const actividad = [];
  for (let n = DIAS_ACTIVIDAD - 1; n >= 0; n--) {
    const fecha = sumarDias(hoy, -n);
    actividad.push({ fecha, horas: medias(porDia.get(fecha) ?? 0) });
  }

  const diasLibres = Object.entries(diasFijados(estado))
    .filter(([fecha, horas]) => horas === 0 && fecha >= hoy && (examen === null || fecha < examen))
    .map(([fecha]) => fecha)
    .sort();

  const frases = (Array.isArray(calculo.avisos) ? calculo.avisos : [])
    .filter((a) => a.asignatura === id)
    .map((a) => a.texto);
  // «examinada» incluye el mismo dia del examen: se dice para que no se lea como «ya pasado».
  if (examen !== null && examen === hoy) frases.unshift('El examen es hoy: ya no se planifica nada más para esta asignatura.');
  // Horas apuntadas a tareas que el profesor ha quitado del plan: no aparecen en «tareas».
  const ids = new Set(tareas.map((t) => t.id));
  const fuera = [...porTarea].filter(([tarea, dato]) => !ids.has(tarea) && dato.horas > 0);
  if (planLeido && fuera.length > 0) {
    const horas = medias(fuera.reduce((total, [, dato]) => total + dato.horas, 0));
    frases.push(`Hay ${textoHoras(horas)} dedicadas a tareas que ya no están en el plan (${fuera.map(([tarea]) => tarea).join(', ')}).`);
  }
  const notas = frases.join(' ');

  return {
    generado: momento.toISOString(),
    asignatura: id,
    examen,
    diasHastaExamen: examen === null ? null : diasEntre(hoy, examen),
    resumen: {
      horasTotales: resumen ? resumen.horasTotales : 0,
      horasHechas: resumen ? resumen.horasHechas : 0,
      horasRestantes: resumen ? resumen.horasRestantes : 0,
      horasSinPlanificar: resumen ? resumen.horasSinPlanificar : 0,
      estado: resumen ? resumen.estado : 'sin-plan',
      finPrevisto: resumen ? resumen.finPrevisto : null,
      colchonDias: resumen ? resumen.colchonDias : 0,
      ritmo: resumen ? (resumen.ritmo ?? null) : null,
      cargaDiariaGlobal: esNumero(calculo.cargaDiaria) ? calculo.cargaDiaria : null,
    },
    tareas: listaTareas,
    actividad,
    diasLibres,
    notas,
  };
}
