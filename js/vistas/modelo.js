// Logica pura de presentacion: textos, formatos y agrupaciones que usan las vistas.
// Sin DOM, sin red y sin reloj implicito: se puede probar con node --test.

import { diasEntre, diaSemana, esFecha, formatear, sumarDias } from '../fechas.js';
import { esIdAsignatura } from '../validar.js';

const DIRECCION_TOKEN = 'https://github.com/settings/personal-access-tokens/new';

/** Pagina de GitHub para crear un token de acceso detallado. */
export const ENLACE_TOKEN = DIRECCION_TOKEN;

/** Horas por defecto del alta inicial. */
export const HORAS_POR_DEFECTO = Object.freeze({ horasMin: 5, horasMax: 8, horasDiaExamen: 3 });

/** Tope de horas que se pueden fijar a mano en un dia. */
export const TOPE_HORAS_DIA = 16;

/** Un examen a mas de estos dias casi seguro es un ano mal tecleado. */
export const MAX_DIAS_EXAMEN = 730;

/** Dias que pinta la agenda como mucho (el resto se resume en una linea). */
export const MAX_DIAS_AGENDA = 180;

// ---------- utilidades ----------

function esNumero(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

function medias(n) {
  return Math.round(n * 2) / 2;
}

export function capitalizar(texto) {
  const t = typeof texto === 'string' ? texto : '';
  return t === '' ? '' : t[0].toLocaleUpperCase('es') + t.slice(1);
}

// ---------- horas ----------

/** «2 h», «1,5 h», «30 min». Todo lo que no sea una cantidad positiva es «0 h». */
export function textoHoras(horas) {
  const h = esNumero(horas) ? medias(horas) : 0;
  if (h <= 0) return '0 h';
  if (h === 0.5) return '30 min';
  return `${String(h).replace('.', ',')} h`;
}

/** «2 h de 5 h». */
export function textoHorasDe(hechas, total) {
  return `${textoHoras(hechas)} de ${textoHoras(total)}`;
}

/** Suma un paso a un valor de horas y lo deja dentro de [min, max], en multiplos de 0,5. */
export function ajustarPaso(valor, delta, min = 0, max = TOPE_HORAS_DIA) {
  const base = esNumero(valor) ? valor : min;
  const paso = esNumero(delta) ? delta : 0;
  return Math.min(max, Math.max(min, medias(base + paso)));
}

// ---------- fechas ----------

/** Partes del titular de un dia: { diaSemana: 'Miércoles', resto: '2 de diciembre' }. */
export function fechaTitulo(fecha) {
  const largo = formatear(fecha, 'largo');
  if (largo === '') return { diaSemana: '', resto: '' };
  const corte = largo.indexOf(', ');
  return { diaSemana: capitalizar(largo.slice(0, corte)), resto: largo.slice(corte + 2) };
}

/** Cuanto falta para una fecha, en dias: «hoy», «mañana», «en 12 días», «ayer», «hace 3 días». */
export function cuentaAtras(dias) {
  if (!Number.isInteger(dias)) return '';
  if (dias === 0) return 'hoy';
  if (dias === 1) return 'mañana';
  if (dias === -1) return 'ayer';
  return dias > 0 ? `en ${dias} días` : `hace ${-dias} días`;
}

/** Frase completa para la ficha de una asignatura: «Faltan 12 días», «Es mañana»… */
export function textoFaltan(dias) {
  if (!Number.isInteger(dias)) return '';
  if (dias === 0) return 'Es hoy';
  if (dias === 1) return 'Es mañana';
  if (dias < 0) return dias === -1 ? 'Fue ayer' : `Fue hace ${-dias} días`;
  return `Faltan ${dias} días`;
}

/** Fecha relativa a hoy para listas: «hoy», «mañana» o «mié 3 dic». */
export function fechaCercana(fecha, hoy) {
  if (!esFecha(fecha)) return '';
  if (esFecha(hoy)) {
    const d = diasEntre(hoy, fecha);
    if (d === 0) return 'hoy';
    if (d === 1) return 'mañana';
    if (d === -1) return 'ayer';
  }
  return formatear(fecha, 'corto');
}

/**
 * Proximos examenes, del mas cercano al mas lejano (los ya pasados no salen).
 * → [{ id, nombre, color, examen, dias, texto }]
 */
export function proximosExamenes(calculo, maximo = Infinity) {
  const lista = [];
  const orden = Array.isArray(calculo?.orden) ? calculo.orden : [];
  orden.forEach((id, posicion) => {
    const a = calculo.asignaturas?.[id];
    if (!a || !Number.isInteger(a.diasHastaExamen) || a.diasHastaExamen < 0) return;
    lista.push({
      id,
      nombre: a.nombre || id,
      color: a.color,
      examen: a.examen,
      dias: a.diasHastaExamen,
      texto: cuentaAtras(a.diasHastaExamen),
      posicion,
    });
  });
  lista.sort((x, y) => x.dias - y.dias || x.posicion - y.posicion);
  return lista.slice(0, maximo).map(({ posicion, ...resto }) => resto);
}

// ---------- semanas ----------

function lunesDe(fecha) {
  return sumarDias(fecha, -((diaSemana(fecha) + 6) % 7));
}

function partesCortas(fecha) {
  const [, dia, mes] = formatear(fecha, 'corto').split(' ');
  return { dia, mes };
}

/** Titulo de la semana que empieza en `lunes`: «Esta semana», «La semana que viene», «Del 14 al 20 de dic». */
export function tituloSemana(lunes, hoy) {
  if (!esFecha(lunes)) return '';
  if (esFecha(hoy)) {
    const semanas = diasEntre(lunesDe(hoy), lunes) / 7;
    if (semanas === 0) return 'Esta semana';
    if (semanas === 1) return 'La semana que viene';
  }
  const ini = partesCortas(lunes);
  const fin = partesCortas(sumarDias(lunes, 6));
  if (ini.mes === fin.mes) return `Del ${ini.dia} al ${fin.dia} de ${fin.mes}`;
  return `Del ${ini.dia} de ${ini.mes} al ${fin.dia} de ${fin.mes}`;
}

/**
 * Agrupa dias (objetos con `fecha`) por semanas de lunes a domingo, en el orden de entrada.
 * → [{ lunes, titulo, horas, dias: [...] }]
 */
export function agruparPorSemanas(dias, hoy) {
  const semanas = [];
  let actual = null;
  for (const dia of Array.isArray(dias) ? dias : []) {
    if (!dia || !esFecha(dia.fecha)) continue;
    const lunes = lunesDe(dia.fecha);
    if (actual === null || actual.lunes !== lunes) {
      actual = { lunes, titulo: tituloSemana(lunes, hoy), horas: 0, dias: [] };
      semanas.push(actual);
    }
    actual.dias.push(dia);
    const horas = esNumero(dia.horas) ? dia.horas : (esNumero(dia.horasPlanificadas) ? dia.horasPlanificadas : 0);
    actual.horas = medias(actual.horas + horas);
  }
  return semanas;
}

// ---------- registro de lo estudiado ----------

/**
 * Lo ya estudiado, para la seccion «Lo que llevas estudiado» de Plan.
 *   { semana, total, dias: [{ fecha, horas, asignaturas: [{ id, color, horas }], tareas }] }
 * «semana» son las horas desde el lunes de esta semana; null si aun no hay nada apuntado.
 */
export function resumenHistorial(calculo) {
  const historial = Array.isArray(calculo?.historial) ? calculo.historial : [];
  const dias = historial.filter((d) => d && esFecha(d.fecha) && Array.isArray(d.tareas));
  if (dias.length === 0) return null;
  const lunes = esFecha(calculo.hoy) ? lunesDe(calculo.hoy) : '';
  let semana = 0;
  let total = 0;
  const salida = dias.map((d) => {
    const horas = esNumero(d.horas) ? d.horas : 0;
    total += horas;
    if (lunes !== '' && d.fecha >= lunes) semana += horas;
    const porAsignatura = new Map();
    for (const t of d.tareas) porAsignatura.set(t.asignatura, (porAsignatura.get(t.asignatura) ?? 0) + (esNumero(t.horas) ? t.horas : 0));
    const asignaturas = [...porAsignatura].map(([id, h]) => ({ id, color: calculo.asignaturas?.[id]?.color ?? null, horas: medias(h) }));
    return { fecha: d.fecha, horas, asignaturas, tareas: d.tareas };
  });
  return { semana: medias(semana), total: medias(total), dias: salida };
}

// ---------- bloques ----------

/** El bloque agota las horas previstas de su tarea (es su ultima parte). */
export function agotaTarea(bloque) {
  if (!bloque) return false;
  return medias((bloque.antes ?? 0) + (bloque.horas ?? 0)) >= (bloque.total ?? Infinity);
}

/** «Parte: 2 h de 5 h» si la tarea esta partida en varios bloques; null si el bloque es la tarea entera. */
export function textoParte(bloque) {
  if (!bloque || !esNumero(bloque.horas) || !esNumero(bloque.horasTarea)) return null;
  if (bloque.horas >= bloque.horasTarea) return null;
  return `Parte: ${textoHorasDe(bloque.horas, bloque.horasTarea)}`;
}

const TIPOS = Object.freeze({
  teoria: 'Teoría', practica: 'Práctica', repaso: 'Repaso', simulacro: 'Simulacro', entrega: 'Entrega',
});

/** Etiqueta del tipo de tarea ('' para «otro» o desconocido). */
export function textoTipo(tipo) {
  return Object.hasOwn(TIPOS, tipo) ? TIPOS[tipo] : '';
}

/** Linea secundaria de un bloque: tema, tipo y parte, separados por « · ». */
export function detalleBloque(bloque) {
  const partes = [];
  if (bloque?.tema) partes.push(bloque.tema);
  const tipo = textoTipo(bloque?.tipo);
  if (tipo !== '' && !partes.some((p) => p.toLocaleLowerCase('es').includes(tipo.toLocaleLowerCase('es')))) partes.push(tipo);
  // El tema de las tareas finales suele ser ya «Recta final»: no se repite.
  if (bloque?.final && !partes.some((p) => p.toLocaleLowerCase('es').includes('recta final'))) partes.push('Recta final');
  return partes.join(' · ');
}

/**
 * Agrupa bloques por asignatura siguiendo el orden de la config.
 * → [{ asignatura, horas, pendientes, bloques: [...] }]
 */
export function agruparBloques(bloques, orden = []) {
  const grupos = new Map();
  for (const b of Array.isArray(bloques) ? bloques : []) {
    if (!b || typeof b.asignatura !== 'string') continue;
    if (!grupos.has(b.asignatura)) grupos.set(b.asignatura, { asignatura: b.asignatura, horas: 0, pendientes: 0, bloques: [] });
    const g = grupos.get(b.asignatura);
    g.bloques.push(b);
    g.horas = medias(g.horas + (esNumero(b.horas) ? b.horas : 0));
    if (b.hecho !== true) g.pendientes += 1;
  }
  const posicion = (id) => {
    const i = orden.indexOf(id);
    return i < 0 ? Infinity : i;
  };
  return [...grupos.values()].sort((x, y) => posicion(x.asignatura) - posicion(y.asignatura));
}

/**
 * Avance del plan de hoy (en horas previstas, no en horas reales).
 * → { hechas, planificadas, fraccion, completo, pendientes, extra }
 */
export function progresoDia(dia) {
  const bloques = Array.isArray(dia?.bloques) ? dia.bloques : [];
  let hechas = 0;
  let planificadas = 0;
  let pendientes = 0;
  for (const b of bloques) {
    const horas = esNumero(b.horas) ? b.horas : 0;
    planificadas += horas;
    if (b.hecho === true) hechas += horas;
    else {
      pendientes += 1;
      hechas += Math.min(horas, esNumero(b.horasHoy) ? Math.max(0, b.horasHoy) : 0);
    }
  }
  let extra = 0;
  for (const e of extrasDelDia(dia)) extra += e.horas;
  planificadas = medias(planificadas);
  hechas = medias(hechas);
  return {
    hechas,
    planificadas,
    fraccion: planificadas > 0 ? Math.min(1, hechas / planificadas) : 0,
    completo: bloques.length > 0 && pendientes === 0,
    pendientes,
    extra: medias(extra),
  };
}

/**
 * Trabajo de hoy que va aparte del plan de hoy: tareas adelantadas de otros dias y horas de mas en
 * un bloque de hoy (la continuacion de su tarea, adelantada).
 * → [{ asignatura, tarea, titulo, horas, completa, continuacion }]
 */
export function extrasDelDia(dia) {
  const lista = [];
  for (const b of Array.isArray(dia?.bloques) ? dia.bloques : []) {
    if (esNumero(b?.exceso) && b.exceso > 0) {
      lista.push({ asignatura: b.asignatura, tarea: b.tarea, titulo: b.titulo, horas: medias(b.exceso), completa: false, continuacion: true });
    }
  }
  for (const e of Array.isArray(dia?.extras) ? dia.extras : []) {
    if (!e || typeof e !== 'object') continue;
    lista.push({
      asignatura: e.asignatura, tarea: e.tarea, titulo: e.titulo, horas: esNumero(e.horas) ? medias(e.horas) : 0,
      completa: e.completa === true, continuacion: false, fueraDelPlan: e.enPlan === false,
    });
  }
  return lista;
}

/** Texto bajo el anillo de progreso. */
export function textoProgreso(progreso) {
  if (progreso.planificadas === 0) return 'Hoy no hay nada planificado';
  if (progreso.completo) return '¡Todo lo de hoy está hecho!';
  const queda = medias(progreso.planificadas - progreso.hechas);
  const bloques = progreso.pendientes === 1 ? '1 bloque' : `${progreso.pendientes} bloques`;
  return `Te quedan ${textoHoras(queda)} en ${bloques}`;
}

/** Primer dia de la lista con bloques (para «Adelantar trabajo»), o null. */
export function siguienteDiaConTrabajo(proximos) {
  for (const d of Array.isArray(proximos) ? proximos : []) {
    if (Array.isArray(d?.bloques) && d.bloques.length > 0) return d;
  }
  return null;
}

/** Hay al menos una asignatura con un plan utilizable. */
export function hayAlgunPlan(calculo) {
  const asignaturas = calculo?.asignaturas ?? {};
  return Object.values(asignaturas).some((a) => a.tienePlan && a.horasTotales > 0);
}

// ---------- estados y avisos ----------

const ESTADOS = Object.freeze({
  bien: { etiqueta: 'Vas bien', tono: 'bien', explicacion: 'Cabe todo con margen antes del examen.' },
  justa: { etiqueta: 'Vas justo', tono: 'aviso', explicacion: 'Cabe todo, pero con poco margen o con días muy cargados.' },
  'no-cabe': { etiqueta: 'No cabe', tono: 'mal', explicacion: 'Con las horas actuales no da tiempo a todo antes del examen.' },
  completada: { etiqueta: 'Completada', tono: 'bien', explicacion: 'Has terminado todas las tareas del plan.' },
  examinada: { etiqueta: 'Examinada', tono: 'neutro', explicacion: 'El examen ya ha pasado.' },
  'sin-plan': { etiqueta: 'Sin plan', tono: 'neutro', explicacion: 'Tu profesor todavía no ha escrito el plan.' },
});

/** → { etiqueta, tono: 'bien' | 'aviso' | 'mal' | 'neutro', explicacion } */
export function textoEstado(estado) {
  return Object.hasOwn(ESTADOS, estado) ? ESTADOS[estado] : { etiqueta: 'Sin datos', tono: 'neutro', explicacion: '' };
}

/**
 * Estado de una asignatura de calcularPlan listo para mostrar. Igual que textoEstado, salvo que una
 * asignatura «sin plan» cuyo plan existe pero tiene errores se presenta como «Plan con errores».
 */
export function estadoAsignatura(asignatura) {
  // El dia del examen la asignatura aun no esta «examinada»: el examen es hoy.
  if (asignatura?.estado === 'examinada' && asignatura?.diasHastaExamen === 0) {
    return { etiqueta: 'Examen hoy', tono: 'aviso', explicacion: 'El examen es hoy. ¡Mucha suerte!' };
  }
  const conErrores = Array.isArray(asignatura?.erroresPlan) && asignatura.erroresPlan.length > 0;
  if (asignatura?.estado === 'sin-plan' && conErrores) {
    return { etiqueta: 'Plan con errores', tono: 'aviso', explicacion: 'Tu profesor ha escrito un plan, pero tiene errores y no se puede usar hasta que los corrija.' };
  }
  if (asignatura?.estado === 'sin-plan' && asignatura?.tienePlan === true) {
    return { etiqueta: 'Sin plan', tono: 'neutro', explicacion: 'El plan de tu profesor todavía no tiene tareas.' };
  }
  if (asignatura?.estado === 'bien' && asignatura?.soloFinales === true) {
    return { ...ESTADOS.bien, explicacion: 'Solo queda el repaso final, colocado en los últimos días antes del examen.' };
  }
  if (asignatura?.estado === 'justa') return { ...ESTADOS.justa, explicacion: explicacionJusta(asignatura) };
  return textoEstado(asignatura?.estado);
}

// Por que una asignatura «va justa» (motivoJusta de calcularPlan), con algo que hacer al respecto.
function explicacionJusta(a) {
  const dias = Number.isInteger(a?.colchonDias) ? a.colchonDias : null;
  switch (a?.motivoJusta) {
    case 'colchon':
      return dias === 0
        ? 'Cabe todo, pero sin ningún día de margen: un día perdido dejaría trabajo fuera. Si puedes, sube tus horas al día en Ajustes o pide a tu profesor que recorte el plan.'
        : `Cabe todo, pero solo con ${dias === 1 ? '1 día' : `${dias} días`} de margen antes del repaso final. Un día perdido te lo come.`;
    case 'carga':
      return 'Cabe todo, pero algunos días van muy cargados. Subir tus horas mínimas en Ajustes repartiría mejor el trabajo.';
    case 'ventana':
      return 'El repaso final no cabe entero en sus últimos días: una parte se hará antes.';
    case 'ritmo':
      return 'Con lo previsto cabe, pero las tareas te están llevando más de lo que dice el plan: a este ritmo te quedarías sin margen.';
    default:
      return ESTADOS.justa.explicacion;
  }
}

/** Como esta ahora un dia de la agenda, para el dialogo de fijarlo. */
export function situacionDia(dia) {
  if (dia?.libre) return 'Ahora mismo: día libre.';
  const horas = esNumero(dia?.horas) ? dia.horas : (esNumero(dia?.horasPlanificadas) ? dia.horasPlanificadas : 0);
  const estudio = horas > 0 ? `con ${textoHoras(horas)} de estudio` : 'sin nada planificado';
  if (dia?.fijado) return `Ahora mismo: tope fijado en ${textoHoras(dia.capacidad)}, ${estudio}.`;
  if (Array.isArray(dia?.examenes) && dia.examenes.length > 0) {
    return `Ahora mismo: día de examen (como mucho ${textoHoras(dia.capacidad)} de estudio), ${estudio}.`;
  }
  return `Ahora mismo: día normal, ${estudio}.`;
}

/**
 * Horas que propone el selector al fijar un dia: las que ya tiene fijadas; si no, la propuesta de
 * quien abre el dialogo; si no, las planificadas ese dia; si no, el minimo diario (en un dia de
 * examen, nunca mas que el tope de ese dia).
 */
export function horasPropuestas(dia, { propuesta = null, horasMin = HORAS_POR_DEFECTO.horasMin } = {}) {
  let horas = horasMin;
  const planificadas = esNumero(dia?.horas) ? dia.horas : (esNumero(dia?.horasPlanificadas) ? dia.horasPlanificadas : 0);
  const conExamen = Array.isArray(dia?.examenes) && dia.examenes.length > 0;
  if (dia?.fijado && dia.capacidad > 0) horas = dia.capacidad;
  else if (esNumero(propuesta)) horas = propuesta;
  else if (planificadas > 0) horas = planificadas;
  else if (conExamen && esNumero(dia.capacidad)) horas = Math.min(horas, dia.capacidad);
  return ajustarPaso(horas, 0, 0.5, TOPE_HORAS_DIA);
}

/**
 * Texto de un aviso de calcularPlan pensado para el estudiante.
 * → { titulo, texto, tono: 'mal' | 'aviso' | 'neutro' }
 */
export function textoAviso(aviso, calculo) {
  const id = typeof aviso?.asignatura === 'string' ? aviso.asignatura : '';
  const tienePlan = calculo?.asignaturas?.[id]?.tienePlan === true;
  switch (aviso?.tipo) {
    case 'no-cabe': {
      const h = esNumero(aviso.horas) ? aviso.horas : calculo?.asignaturas?.[id]?.horasSinPlanificar;
      const verbo = esNumero(h) && h === 1 ? 'No cabe' : 'No caben';
      const cuanto = esNumero(h) ? `${verbo} ${textoHoras(h)}` : 'No cabe todo';
      const faltan = calculo?.asignaturas?.[id]?.diasHastaExamen;
      // A un dia del examen ya no sirve hablar con el profesor ni subir las horas de los proximos dias.
      if (Number.isInteger(faltan) && faltan <= 1) {
        return {
          titulo: `${cuanto} de ${id} antes del examen`,
          texto: `Tu examen es ${faltan === 0 ? 'hoy' : 'mañana'}. Si hoy te queda tiempo, hazlo desde «Adelantar trabajo»; si no, céntrate en lo más importante.`,
          tono: 'mal',
        };
      }
      return {
        titulo: `${cuanto} de ${id} antes del examen`,
        texto: `Habla con tu profesor de ${id} para recortar el plan, o sube tus horas al día en Ajustes.`,
        tono: 'mal',
      };
    }
    case 'ritmo': {
      const ritmo = esNumero(aviso.ritmo) ? aviso.ritmo : calculo?.asignaturas?.[id]?.ritmo;
      const cuanto = esNumero(ritmo) ? `un ${Math.round((ritmo - 1) * 100)} %` : 'algo';
      const h = esNumero(aviso.horas) ? aviso.horas : calculo?.asignaturas?.[id]?.horasDeMas;
      return {
        titulo: `Las tareas de ${id} te llevan ${cuanto} más de lo previsto`,
        texto: `A este ritmo, lo que queda serían unas ${textoHoras(esNumero(h) ? h : 0)} más. Si sigue así, sube tus horas al día en Ajustes o cuéntaselo a tu profesor para que ajuste el plan.`,
        tono: 'aviso',
      };
    }
    case 'sin-plan':
      return tienePlan
        ? { titulo: `El plan de ${id} está vacío`, texto: 'Pídele a tu profesor que añada las tareas.', tono: 'neutro' }
        : { titulo: `Aún no hay plan de ${id}`, texto: 'Pídeselo a tu profesor.', tono: 'neutro' };
    case 'plan-con-errores':
      return tienePlan
        ? { titulo: `El plan nuevo de ${id} tiene errores`, texto: 'Sigo usando el anterior hasta que tu profesor lo corrija.', tono: 'aviso' }
        : { titulo: `El plan de ${id} tiene errores`, texto: 'No se puede usar: pídele a tu profesor que lo corrija.', tono: 'aviso' };
    case 'plan-antiguo': {
      const dias = Number.isInteger(aviso.dias) ? aviso.dias : calculo?.asignaturas?.[id]?.diasSinActualizar;
      const cuanto = Number.isInteger(dias) ? `${dias} días` : 'varios días';
      return {
        titulo: `El plan de ${id} lleva ${cuanto} sin actualizarse`,
        texto: 'Cuéntale a tu profesor cómo vas para que lo revise.',
        tono: 'neutro',
      };
    }
    case 'ventana':
      return {
        titulo: `El repaso final de ${id} no cabe en sus últimos días`,
        texto: typeof aviso.texto === 'string' ? aviso.texto : '',
        tono: 'aviso',
      };
    default:
      return { titulo: id === '' ? 'Aviso' : `Aviso de ${id}`, texto: typeof aviso?.texto === 'string' ? aviso.texto : '', tono: 'neutro' };
  }
}

/**
 * Mensaje tras pedir tiempo extra para una tarea, segun donde ha ido a parar ese tiempo en el
 * calculo ya hecho con el: a los proximos dias, a hoy (si despues no quedaba sitio) o a ninguna parte.
 */
export function textoMasTiempo(calculo, bloque, horas) {
  const base = `Hecho: ${textoHoras(horas)} más para esta tarea.`;
  const igual = (b) => b?.asignatura === bloque?.asignatura && b?.tarea === bloque?.tarea;
  const deHoy = (Array.isArray(calculo?.dia?.bloques) ? calculo.dia.bloques : []).find((b) => igual(b) && esNumero(b.extraHoy) && b.extraHoy > 0);
  const id = bloque?.asignatura ?? '';
  if (deHoy) return `${base} No queda sitio para él en los días que faltan hasta el examen de ${id}, así que lo tienes hoy.`;
  if ((Array.isArray(calculo?.sinPlanificar) ? calculo.sinPlanificar : []).some(igual)) {
    return `${base} No cabe en ningún día antes del examen de ${id}: si te da tiempo, hazlo hoy desde «Adelantar trabajo».`;
  }
  return `${base} Lo de hoy no cambia: ese tiempo va a los próximos días.`;
}

// ---------- cambios de plan del profesor ----------

/**
 * Huella del plan de cada asignatura: { [id]: { actualizado, tareas, horas } }. `planes` son las
 * entradas de datos.js ({ plan, ... }) o planes normalizados. Las asignaturas sin plan no salen.
 */
export function huellasPlanes(planes) {
  const huellas = {};
  for (const [id, entrada] of Object.entries(planes && typeof planes === 'object' ? planes : {})) {
    const plan = entrada && typeof entrada === 'object' && 'plan' in entrada ? entrada.plan : entrada;
    if (!plan || typeof plan !== 'object' || !Array.isArray(plan.tareas)) continue;
    let horas = 0;
    for (const t of plan.tareas) if (esNumero(t?.horas)) horas += t.horas;
    Object.defineProperty(huellas, id, {
      value: { actualizado: typeof plan.actualizado === 'string' ? plan.actualizado : '', tareas: plan.tareas.length, horas: medias(horas) },
      enumerable: true, writable: true, configurable: true,
    });
  }
  return huellas;
}

/**
 * Planes que han cambiado desde la ultima vez que se vieron (misma asignatura, otro «actualizado»).
 * Las asignaturas que no estaban en `vistas` no cuentan (son nuevas en este dispositivo).
 * → [{ asignatura, tareas: diferencia, horas: diferencia }]
 */
export function cambiosDePlan(vistas, actuales) {
  const cambios = [];
  if (!vistas || typeof vistas !== 'object') return cambios;
  for (const [id, ahora] of Object.entries(actuales ?? {})) {
    const antes = Object.hasOwn(vistas, id) ? vistas[id] : null;
    if (!antes || typeof antes !== 'object' || antes.actualizado === ahora.actualizado) continue;
    const tareas = Number.isInteger(antes.tareas) ? ahora.tareas - antes.tareas : 0;
    const horas = esNumero(antes.horas) ? medias(ahora.horas - antes.horas) : 0;
    cambios.push({ asignatura: id, tareas, horas });
  }
  return cambios;
}

/** «Tu profesor de AAA ha cambiado el plan: 4 tareas más (+10 h).» */
export function textoCambioPlan(cambio, calculo) {
  const id = cambio?.asignatura ?? '';
  const nombre = calculo?.asignaturas?.[id]?.nombre || id;
  const partes = [];
  if (cambio?.tareas > 0) partes.push(cambio.tareas === 1 ? '1 tarea más' : `${cambio.tareas} tareas más`);
  if (cambio?.tareas < 0) partes.push(cambio.tareas === -1 ? '1 tarea menos' : `${-cambio.tareas} tareas menos`);
  if (cambio?.horas > 0) partes.push(`+${textoHoras(cambio.horas)}`);
  if (cambio?.horas < 0) partes.push(`−${textoHoras(-cambio.horas)}`);
  const detalle = partes.length === 0 ? '' : `: ${partes.join(', ')}`;
  return `Tu profesor de ${nombre} ha cambiado el plan${detalle}.`;
}

const PESO_TONO = Object.freeze({ mal: 0, aviso: 1, neutro: 2 });

/**
 * Avisos de calcularPlan listos para mostrar, los graves primero (y, a igual gravedad, en el orden
 * en que llegan). → [{ tipo, asignatura, titulo, texto, tono }]
 */
export function avisosOrdenados(avisos, calculo) {
  const lista = (Array.isArray(avisos) ? avisos : []).map((aviso, posicion) => ({
    tipo: aviso?.tipo, asignatura: aviso?.asignatura, posicion, ...textoAviso(aviso, calculo),
  }));
  lista.sort((x, y) => (PESO_TONO[x.tono] ?? 2) - (PESO_TONO[y.tono] ?? 2) || x.posicion - y.posicion);
  return lista.map(({ posicion, ...resto }) => resto);
}

const SYNC = Object.freeze({
  ok: { etiqueta: 'Sincronizado', descripcion: 'Todo está guardado en tu repositorio.', tono: 'ok' },
  pendiente: { etiqueta: 'Sin enviar', descripcion: 'Hay cambios guardados en este dispositivo que aún no se han enviado.', tono: 'pendiente' },
  sincronizando: { etiqueta: 'Sincronizando', descripcion: 'Enviando y recibiendo datos…', tono: 'sincronizando' },
  'sin-conexion': { etiqueta: 'Sin conexión', descripcion: 'No hay conexión: los cambios se guardan aquí y se enviarán cuando vuelva.', tono: 'sin-conexion' },
  error: { etiqueta: 'Error', descripcion: 'No se ha podido sincronizar. Revisa la conexión en Ajustes.', tono: 'error' },
});

/** → { etiqueta, descripcion, tono } para el indicador de sincronizacion. */
export function textoSync(sync) {
  return Object.hasOwn(SYNC, sync) ? SYNC[sync] : SYNC.ok;
}

/** Resumen de la cabecera del plan. → { carga, cabe, titulo, texto } | null si no hay ningun plan. */
export function resumenPlan(calculo) {
  if (!calculo || !hayAlgunPlan(calculo)) return null;
  // El dia mas cargado de los que se ven (hoy incluido), no solo la carga de los dias normales.
  let maximo = esNumero(calculo.cargaMaxima) ? calculo.cargaMaxima : (esNumero(calculo.cargaDiaria) ? calculo.cargaDiaria : 0);
  if (esNumero(calculo.dia?.horasPlanificadas) && calculo.dia.horasPlanificadas > maximo) maximo = calculo.dia.horasPlanificadas;
  const carga = textoHoras(maximo);
  if (calculo.factible) {
    const justas = Object.values(calculo.asignaturas ?? {}).filter((a) => a?.estado === 'justa');
    if (justas.some((a) => a.motivoJusta === 'colchon' && a.colchonDias === 0)) {
      return { carga, cabe: true, justo: true, titulo: 'Cabe, sin margen', texto: 'Cabe todo, pero sin ningún día de margen: un día perdido dejaría trabajo fuera. Mira Asignaturas.' };
    }
    if (justas.length > 0) {
      return { carga, cabe: true, justo: true, titulo: 'Cabe, con poco margen', texto: `Llegas a todos los exámenes, pero ${justas.map((a) => a.id).join(', ')} ${justas.length === 1 ? 'va' : 'van'} justo. Mira Asignaturas.` };
    }
    return { carga, cabe: true, titulo: 'Todo cabe', texto: 'Con este ritmo llegas a todos los exámenes.' };
  }
  return {
    carga,
    cabe: false,
    titulo: `${calculo.horasSinPlanificar === 1 ? 'No cabe' : 'No caben'} ${textoHoras(calculo.horasSinPlanificar)}`,
    texto: 'Hay trabajo que no entra antes de su examen. Mira los avisos en Hoy.',
  };
}

// ---------- tareas de una asignatura ----------

/** Dias para los que esta planificada una tarea: «hoy y mañana», «mié 3 dic, jue 4 dic y 2 días más». */
export function textoPlanificada(fechas, hoy, maximo = 2) {
  const lista = (Array.isArray(fechas) ? fechas : []).filter(esFecha);
  if (lista.length === 0) return '';
  const visibles = lista.slice(0, maximo).map((f) => fechaCercana(f, hoy));
  const resto = lista.length - visibles.length;
  if (resto > 0) return `${visibles.join(', ')} y ${resto === 1 ? '1 día más' : `${resto} días más`}`;
  if (visibles.length === 1) return visibles[0];
  return `${visibles.slice(0, -1).join(', ')} y ${visibles.at(-1)}`;
}

/** Linea de horas de una tarea en la ficha de la asignatura. */
export function textoHorasTarea(tarea) {
  const total = medias((tarea?.horasEstimadas ?? 0) + (tarea?.horasExtraPedidas ?? 0));
  if (tarea?.estado === 'hecha') return textoHoras(total);
  if (tarea?.estado === 'en-curso') return `${textoHorasDe(tarea.horasDedicadas, total)}`;
  return textoHoras(total);
}

/** Cuando actualizo el profesor el plan: «hoy», «ayer», «hace 5 días»; '' si no se sabe. */
export function textoActualizado(diasSinActualizar) {
  if (!Number.isInteger(diasSinActualizar) || diasSinActualizar < 0) return '';
  if (diasSinActualizar === 0) return 'hoy';
  if (diasSinActualizar === 1) return 'ayer';
  return `hace ${diasSinActualizar} días`;
}

// ---------- reloj ----------

function dos(n) {
  return n < 10 ? `0${n}` : String(n);
}

/**
 * Momento pasado respecto a ahora: «hace un momento», «hace 5 min», «hoy a las 12:34»,
 * «ayer a las 9:05», «el 2 dic a las 18:00». Devuelve '' si no hay momento.
 */
export function textoMomento(momento, ahora) {
  const m = momento instanceof Date ? momento : new Date(momento ?? NaN);
  const a = ahora instanceof Date ? ahora : new Date(ahora ?? NaN);
  if (Number.isNaN(m.getTime()) || Number.isNaN(a.getTime())) return '';
  const segundos = Math.round((a.getTime() - m.getTime()) / 1000);
  if (segundos >= 0 && segundos < 60) return 'hace un momento';
  if (segundos >= 60 && segundos < 3600) return `hace ${Math.floor(segundos / 60)} min`;
  const hora = `${m.getHours()}:${dos(m.getMinutes())}`;
  const fecha = `${m.getFullYear()}-${dos(m.getMonth() + 1)}-${dos(m.getDate())}`;
  const hoy = `${a.getFullYear()}-${dos(a.getMonth() + 1)}-${dos(a.getDate())}`;
  const dias = esFecha(fecha) && esFecha(hoy) ? diasEntre(fecha, hoy) : NaN;
  if (dias === 0) return `hoy a las ${hora}`;
  if (dias === 1) return `ayer a las ${hora}`;
  const { dia, mes } = partesCortas(fecha);
  return `el ${dia} ${mes} a las ${hora}`;
}

// ---------- conexion ----------

/** En localhost la app habla con la API falsa del servidor de desarrollo. */
export function esModoPruebas(anfitrion) {
  return anfitrion === 'localhost' || anfitrion === '127.0.0.1';
}

/** Si la app esta en <usuario>.github.io propone «<usuario>/estudio-datos»; si no, ''. */
export function repoPropuesto(anfitrion) {
  if (typeof anfitrion !== 'string') return '';
  if (esModoPruebas(anfitrion)) return 'pruebas/estudio-datos';
  const m = /^([a-z0-9](?:[a-z0-9-]{0,38}))\.github\.io$/i.exec(anfitrion);
  return m ? `${m[1]}/estudio-datos` : '';
}

/** Mensaje claro para un fallo al conectar o sincronizar, segun el tipo de ErrorGitHub. */
export function mensajeError(error) {
  switch (error?.tipo) {
    case 'auth': {
      if (error.status === 403) {
        return 'El token no tiene permiso sobre ese repositorio. Revisa que tenga «Contents: Read and write» y que el repositorio de datos esté seleccionado.';
      }
      // Sin codigo de respuesta no ha llegado a preguntarse a GitHub: el token esta mal escrito
      // (espacios, saltos de linea...) y el mensaje del propio error dice que le pasa.
      const propio = typeof error.message === 'string' ? error.message.trim() : '';
      if (!(error.status > 0) && propio !== '') return propio;
      return 'GitHub ha rechazado el token. Comprueba que lo has copiado entero y que no ha caducado.';
    }
    case 'no-encontrado':
      return 'No encuentro ese repositorio. Revisa el nombre («usuario/repositorio») y que el token tenga acceso a él.';
    case 'red':
      return 'No he podido conectar con GitHub. Comprueba tu conexión a internet y vuelve a intentarlo.';
    case 'limite':
      return 'GitHub ha limitado las peticiones por ahora. Espera unos minutos y vuelve a intentarlo.';
    case 'solo-lectura':
      return 'Ese token solo puede leer. Crea otro con el permiso «Contents: Read and write» para que la app pueda guardar tu progreso.';
    default: {
      const detalle = typeof error?.message === 'string' && error.message.trim() !== '' ? error.message.trim() : '';
      return detalle === '' ? 'Algo ha fallado. Vuelve a intentarlo dentro de un momento.' : detalle;
    }
  }
}

/**
 * Aviso visible cuando la sincronizacion falla por algo que no se arregla solo (no por falta de
 * red). → { titulo, texto, accion: 'token' | 'reintentar' } | null
 */
export function avisoDeSync(error) {
  if (!error || typeof error.tipo !== 'string' || error.tipo === 'red' || error.tipo === 'cerrado') return null;
  if (error.tipo === 'auth') {
    return {
      titulo: error.status === 403 ? 'El token no tiene permiso' : 'El token ya no vale',
      texto: `${mensajeError(error)} Mientras tanto, lo que marques se queda guardado solo en este dispositivo.`,
      accion: 'token',
    };
  }
  return {
    titulo: 'No se ha podido sincronizar',
    texto: `${mensajeError(error)} Mientras tanto, lo que marques se queda guardado solo en este dispositivo.`,
    accion: error.tipo === 'no-encontrado' ? 'token' : 'reintentar',
  };
}

// ---------- validacion de formularios ----------

/** Error de las horas al dia (null si estan bien). */
export function validarHoras({ horasMin, horasMax, horasDiaExamen } = {}) {
  const valores = [horasMin, horasMax, horasDiaExamen];
  if (!valores.every((v) => esNumero(v) && v >= 0 && medias(v) === v)) return 'Las horas tienen que ser números en pasos de media hora.';
  if (horasMax < 0.5) return 'El máximo de horas al día tiene que ser al menos 30 min.';
  if (horasMax > 24 || horasDiaExamen > 24) return 'Un día no tiene más de 24 horas.';
  if (horasMin > horasMax) return 'El mínimo de horas al día no puede ser mayor que el máximo.';
  return null;
}

/** Limpia el identificador que escribe el usuario (sin espacios alrededor). */
export function limpiarId(texto) {
  return typeof texto === 'string' ? texto.trim() : '';
}

const igualSinMayusculas = (a, b) => a.toLocaleLowerCase('en') === b.toLocaleLowerCase('en');

/**
 * Error de la fecha de un examen (null si vale). `hoy`: si se pasa, tiene que ser posterior a hoy
 * y no estar a mas de MAX_DIAS_EXAMEN dias (un ano mal tecleado).
 */
export function validarExamen(examen, hoy = null) {
  if (!esFecha(examen)) return 'Elige la fecha del examen.';
  if (!esFecha(hoy)) return null;
  if (examen <= hoy) return 'La fecha del examen tiene que ser posterior a hoy.';
  if (examen > sumarDias(hoy, MAX_DIAS_EXAMEN)) return 'Esa fecha queda a más de dos años. Revisa el año del examen.';
  return null;
}

/**
 * Error de una asignatura nueva, con el campo al que se refiere (null si se puede anadir).
 * `existentes`: ids ya usados (no se admite uno que solo cambie en mayusculas). `hoy`: si se pasa,
 * el examen tiene que ser posterior. `planes`: ids de los planes que ya hay en el repositorio; si
 * el identificador coincide con uno salvo por las mayusculas, se pide escribirlo igual.
 * → { campo: 'id' | 'examen', mensaje } | null
 */
export function errorAsignatura({ id, examen } = {}, existentes = [], hoy = null, planes = []) {
  const limpio = limpiarId(id);
  const enId = (mensaje) => ({ campo: 'id', mensaje });
  if (limpio === '') return enId('Escribe el identificador de la asignatura.');
  if (!esIdAsignatura(limpio)) return enId('El identificador solo puede llevar letras sin tilde, números, guiones y guiones bajos (sin espacios).');
  const repetida = existentes.find((otro) => typeof otro === 'string' && igualSinMayusculas(otro, limpio));
  if (repetida !== undefined) return enId(`Ya tienes una asignatura «${repetida}».`);
  const plan = (Array.isArray(planes) ? planes : []).find((otro) => typeof otro === 'string' && otro !== limpio && igualSinMayusculas(otro, limpio));
  if (plan !== undefined && !planes.includes(limpio)) {
    return enId(`En tu repositorio el plan se llama «${plan}». Escribe el identificador igual, con las mismas mayúsculas.`);
  }
  const fecha = validarExamen(examen, hoy);
  return fecha === null ? null : { campo: 'examen', mensaje: fecha };
}

/** Como errorAsignatura, pero solo el mensaje (null si se puede anadir). */
export function validarAsignatura(asignatura, existentes = [], hoy = null, planes = []) {
  return errorAsignatura(asignatura, existentes, hoy, planes)?.mensaje ?? null;
}

/** Ruta de la app a partir del hash: { pestana: 'hoy' | 'plan' | 'asignaturas' | 'ajustes', detalle }. */
export function leerRuta(hash) {
  const limpio = typeof hash === 'string' ? hash.replace(/^#\/?/, '') : '';
  const [pestana, ...resto] = limpio.split('/');
  let detalle = '';
  try {
    detalle = decodeURIComponent(resto.join('/'));
  } catch {
    detalle = '';
  }
  if (['hoy', 'plan', 'asignaturas', 'ajustes'].includes(pestana)) return { pestana, detalle };
  return { pestana: 'hoy', detalle: '' };
}
