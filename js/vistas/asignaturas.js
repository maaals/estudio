// Vista «Asignaturas»: una tarjeta por asignatura y, al tocarla, su lista completa de tareas.
// Cada tarea de la lista abre su detalle (notas, terminarla, reabrirla, pedir o quitar tiempo).

import { tareaCompleta } from '../estado.js';
import { formatear } from '../fechas.js';
import { progresoParaProfesor } from '../plan-dia.js';
import { barra, el, etiqueta, icono } from './dom.js';
import {
  estadoAsignatura, fechaCercana, textoActualizado, textoFaltan, textoHoras, textoHorasDe, textoHorasTarea, textoPlanificada,
} from './modelo.js';
import { abrirDetalle } from './tarea.js';

function porcentaje(a) {
  return a.horasTotales > 0 ? Math.round((a.horasHechas / a.horasTotales) * 100) : 0;
}

function lineaExamen(a) {
  return `Examen el ${formatear(a.examen, 'largo')} · ${textoFaltan(a.diasHastaExamen).toLocaleLowerCase('es')}`;
}

function datosPrevision(ctx, a) {
  const datos = [];
  if (a.estado === 'examinada' || !a.tienePlan || a.horasTotales === 0) return null;
  // El repaso final acaba siempre la vispera del examen: lo que informa es cuando se acaba el
  // temario y cuantos dias de margen quedan entre eso y el repaso final.
  if (a.soloFinales) datos.push(['Temario', 'Terminado: queda el repaso final']);
  else if (a.finNormal) datos.push(['Temario terminado', fechaCercana(a.finNormal, ctx.hoy)]);
  else if (a.finPrevisto) datos.push(['Fin previsto', fechaCercana(a.finPrevisto, ctx.hoy)]);
  if (a.horasRestantes > 0 && !a.soloFinales && a.horasSinPlanificar === 0) {
    datos.push(['Días de margen', a.colchonDias === 1 ? '1 día' : `${a.colchonDias} días`]);
  }
  if (a.horasSinPlanificar > 0) datos.push(['No cabe', textoHoras(a.horasSinPlanificar)]);
  if (datos.length === 0) return null;
  return el('dl', { clase: 'datos datos-fila' }, datos.map(([nombre, valor]) => el('div', { clase: 'dato' }, el('dt', { texto: nombre }), el('dd', { texto: valor }))));
}

function bloqueProgreso(a) {
  if (!a.tienePlan || a.horasTotales === 0) return null;
  return el('div', { clase: 'avance' },
    barra(a.horasHechas, a.horasTotales, `Avance de ${a.id}: ${porcentaje(a)} por ciento`),
    el('p', { clase: 'avance-texto' },
      el('span', { texto: textoHorasDe(a.horasHechas, a.horasTotales) }),
      el('span', { clase: 'avance-porcentaje', texto: `${porcentaje(a)} %` })));
}

function pieActualizado(a) {
  const cuando = textoActualizado(a.diasSinActualizar);
  if (cuando === '') return null;
  return el('p', { clase: 'asignatura-pie', texto: `Plan actualizado ${cuando}` });
}

function cabeceraAsignatura(a, nivel) {
  const estado = estadoAsignatura(a);
  return el('header', { clase: 'asignatura-cabecera' },
    el('div', { clase: 'asignatura-titulos' },
      el(nivel, { clase: 'asignatura-nombre', texto: a.nombre }),
      a.nombre === a.id ? null : el('span', { clase: 'asignatura-id', texto: a.id })),
    etiqueta(estado.etiqueta, estado.tono));
}

function tarjeta(ctx, a) {
  // Nombre accesible corto y que empieza por la asignatura (toda la tarjeta es el enlace).
  const quien = a.nombre === a.id ? a.id : `${a.nombre} (${a.id})`;
  const nombreAccesible = `${quien}, ${estadoAsignatura(a).etiqueta.toLocaleLowerCase('es')}. ${lineaExamen(a)}. Ver tareas`;
  return el('li', { clase: 'asignatura-elemento' },
    el('a', { clase: 'tarjeta asignatura', href: `#asignaturas/${encodeURIComponent(a.id)}`, clave: `asignatura:${a.id}`, 'aria-label': nombreAccesible, vars: { '--color-asig': a.color } },
      cabeceraAsignatura(a, 'h3'),
      el('p', { clase: 'asignatura-examen' }, icono('examen'), el('span', { texto: lineaExamen(a) })),
      bloqueProgreso(a),
      datosPrevision(ctx, a),
      a.tienePlan && a.erroresPlan.length > 0
        ? el('p', { clase: 'asignatura-error' }, icono('aviso'), el('span', { texto: 'El plan nuevo tiene errores: se sigue usando el anterior.' }))
        : null,
      a.notas ? el('p', { clase: 'asignatura-nota' }, icono('nota'), el('span', { clase: 'asignatura-nota-texto', texto: a.notas })) : null,
      el('div', { clase: 'asignatura-final' },
        pieActualizado(a) ?? el('span'),
        el('span', { clase: 'asignatura-ver' }, el('span', { texto: 'Ver tareas' }), icono('derecha')))));
}

// ---------- detalle ----------

const GRUPOS = Object.freeze([
  ['en-curso', 'En curso'],
  ['pendiente', 'Pendientes'],
  ['hecha', 'Hechas'],
]);

// Tareas del plan tal como las escribio el profesor, por id (para el tema, el tipo y las notas).
function tareasDelPlan(entrada) {
  const plan = entrada && typeof entrada === 'object' && 'plan' in entrada ? entrada.plan : entrada;
  const mapa = new Map();
  for (const t of Array.isArray(plan?.tareas) ? plan.tareas : []) {
    if (t && typeof t.id === 'string' && !mapa.has(t.id)) mapa.set(t.id, t);
  }
  return mapa;
}

const textoDe = (valor) => (typeof valor === 'string' ? valor.trim() : '');

function filaTarea(ctx, a, t, cruda) {
  let detalle = '';
  if (t.estado === 'hecha') detalle = t.terminadaEl ? `Terminada ${prefijoFecha(fechaCercana(t.terminadaEl, ctx.hoy))}` : 'Hecha';
  else if (t.planificadaPara.length > 0) detalle = `Para ${textoPlanificada(t.planificadaPara, ctx.hoy)}`;
  else if (a.estado === 'examinada') detalle = 'Sin terminar';
  else detalle = 'Sin día asignado: no cabe antes del examen';
  const abrir = () => abrirDetalle(ctx, {
    asignatura: a.id,
    tarea: t.id,
    titulo: t.titulo,
    tema: textoDe(cruda?.tema),
    tipo: textoDe(cruda?.tipo),
    notas: textoDe(cruda?.notas),
    horasTarea: Math.round((t.horasEstimadas + t.horasExtraPedidas) * 2) / 2,
    extraHoras: t.horasExtraPedidas,
    horasDedicadas: t.horasDedicadas,
    completa: tareaCompleta(ctx.estado, a.id, t.id),
    terminada: t.estado === 'hecha',
    hechaPorProfesor: cruda?.estado === 'hecha',
  });
  return el('li', { clase: 'tarea-elemento' },
    el('button', { type: 'button', clase: `tarea tarea-${t.estado}`, clave: `tarea:${t.id}`, 'aria-haspopup': 'dialog', al: { click: abrir } },
      el('span', { clase: 'tarea-marca', 'aria-hidden': 'true' }, t.estado === 'hecha' ? icono('visto') : null),
      el('span', { clase: 'tarea-cuerpo' },
        el('span', { clase: 'tarea-titulo', texto: t.titulo }),
        el('span', { clase: 'tarea-detalle', texto: detalle }),
        t.horasExtraPedidas > 0 ? el('span', { clase: 'tarea-detalle', texto: `Incluye ${textoHoras(t.horasExtraPedidas)} extra que pediste` }) : null),
      el('span', { clase: 'tarea-horas', texto: textoHorasTarea(t) }),
      icono('derecha', 'tarea-abrir')));
}

function prefijoFecha(texto) {
  return texto === 'hoy' || texto === 'ayer' || texto === 'mañana' ? texto : `el ${texto}`;
}

function detalle(ctx, a) {
  const entrada = ctx.planes[a.id];
  let tareas = [];
  try {
    tareas = progresoParaProfesor({ id: a.id, plan: entrada, estado: ctx.estado, calculo: ctx.calculo, ahora: new Date() }).tareas;
  } catch {
    tareas = [];
  }
  const crudas = tareasDelPlan(entrada);
  const secciones = GRUPOS.map(([estado, titulo]) => {
    const lista = tareas.filter((t) => t.estado === estado);
    if (lista.length === 0) return null;
    const idTitulo = `tareas-${estado}`;
    return el('section', { clase: 'grupo-tareas', 'aria-labelledby': idTitulo },
      el('header', { clase: 'seccion-cabecera' },
        el('h3', { id: idTitulo, clase: 'seccion-titulo', texto: titulo }),
        el('span', { clase: 'seccion-cuenta', texto: lista.length === 1 ? '1 tarea' : `${lista.length} tareas` })),
      el('ul', { clase: 'tareas' }, lista.map((t) => filaTarea(ctx, a, t, crudas.get(t.id)))));
  });
  return el('div', { clase: 'vista-asignatura', vars: { '--color-asig': a.color } },
    el('a', { clase: 'volver', href: '#asignaturas', clave: 'volver' }, icono('izquierda'), el('span', { texto: 'Asignaturas' })),
    el('section', { clase: 'tarjeta asignatura asignatura-detalle' },
      cabeceraAsignatura(a, 'h2'),
      el('p', { clase: 'asignatura-examen' }, icono('examen'), el('span', { texto: lineaExamen(a) })),
      bloqueProgreso(a),
      datosPrevision(ctx, a),
      el('p', { clase: 'asignatura-estado-texto', texto: estadoAsignatura(a).explicacion }),
      pieActualizado(a)),
    a.notas
      ? el('section', { clase: 'nota-profesor' },
        el('h3', { clase: 'nota-titulo' }, icono('nota'), el('span', { texto: 'Nota de tu profesor' })),
        el('p', { clase: 'nota-texto', texto: a.notas }))
      : null,
    a.erroresPlan.length > 0
      ? el('section', { clase: 'aviso aviso-aviso aviso-bloque' },
        icono('aviso'),
        el('div', { clase: 'aviso-cuerpo' },
          el('p', { clase: 'aviso-titulo', texto: a.tienePlan ? 'El plan nuevo tiene errores (se usa el anterior)' : 'El plan tiene errores y no se puede usar' }),
          el('p', { clase: 'aviso-texto', texto: 'Enséñale esto a tu profesor para que lo corrija:' }),
          el('ul', { clase: 'errores-plan' }, a.erroresPlan.slice(0, 8).map((e) => el('li', { texto: e }))),
          a.erroresPlan.length > 8 ? el('p', { clase: 'aviso-texto', texto: `… y ${a.erroresPlan.length - 8} más.` }) : null))
      : null,
    secciones,
    tareas.length === 0 && a.erroresPlan.length === 0
      ? el('div', { clase: 'vacio vacio-pequeno' },
        el('h3', { clase: 'vacio-titulo', texto: 'Aún no hay plan' }),
        el('p', { clase: 'vacio-texto', texto: 'Cuando tu profesor escriba el plan de esta asignatura, verás aquí todas sus tareas.' }))
      : null);
}

// ---------- vista ----------

export function pintarAsignaturas(ctx) {
  const calculo = ctx.calculo;
  if (!calculo) {
    return el('div', { clase: 'vacio' },
      el('h3', { clase: 'vacio-titulo', texto: 'No he podido calcular el plan' }),
      el('p', { clase: 'vacio-texto', texto: 'Prueba a sincronizar de nuevo desde Ajustes.' }));
  }
  const elegida = ctx.ruta.detalle !== '' && Object.hasOwn(calculo.asignaturas, ctx.ruta.detalle) ? calculo.asignaturas[ctx.ruta.detalle] : null;
  if (elegida) return detalle(ctx, elegida);
  if (calculo.orden.length === 0) {
    return el('div', { clase: 'vacio' },
      el('span', { clase: 'vacio-icono' }, icono('asignaturas')),
      el('h3', { clase: 'vacio-titulo', texto: 'Aún no tienes asignaturas' }),
      el('p', { clase: 'vacio-texto', texto: 'Añádelas en Ajustes, con la fecha de cada examen.' }));
  }
  return el('div', { clase: 'vista-asignaturas' },
    el('ul', { clase: 'asignaturas' }, calculo.orden.map((id) => tarjeta(ctx, calculo.asignaturas[id]))));
}
