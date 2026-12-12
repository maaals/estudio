// Vista «Plan»: agenda de los proximos dias agrupada por semanas.

import { formatear } from '../fechas.js';
import { el, etiqueta, icono } from './dom.js';
import { agruparPorSemanas, MAX_DIAS_AGENDA, resumenHistorial, resumenPlan, textoHoras, textoParte } from './modelo.js';
import { dialogoDia } from './tarea.js';

function resumen(ctx) {
  const datos = resumenPlan(ctx.calculo);
  if (datos === null) return null;
  return el('section', { clase: 'tarjeta resumen-plan', 'aria-label': 'Resumen del plan' },
    el('div', { clase: 'resumen-cifra' },
      el('span', { clase: 'resumen-numero', texto: datos.carga }),
      el('span', { clase: 'resumen-etiqueta', texto: 'al día, como mucho' })),
    el('div', { clase: 'resumen-estado' },
      etiqueta(datos.titulo, datos.cabe ? (datos.justo ? 'aviso' : 'bien') : 'mal'),
      el('p', { clase: 'resumen-texto', texto: datos.texto })));
}

// Registro de lo estudiado cada dia: plegado por defecto, con el total de la semana a la vista.
function estudiado(ctx) {
  const datos = resumenHistorial(ctx.calculo);
  if (datos === null) return null;
  return el('details', { clase: 'tarjeta estudiado' },
    el('summary', { clase: 'estudiado-cabecera', clave: 'estudiado' },
      el('span', { clase: 'estudiado-titulo', texto: 'Lo que llevas estudiado' }),
      el('span', { clase: 'estudiado-cifra', texto: `${textoHoras(datos.semana)} esta semana` })),
    el('p', { clase: 'estudiado-nota', texto: `En total, ${textoHoras(datos.total)}. Las tareas que da por hechas tu profesor cuentan con sus horas previstas.` }),
    el('ul', { clase: 'estudiado-dias' }, datos.dias.map((d) => el('li', { clase: 'estudiado-dia' },
      el('div', { clase: 'estudiado-dia-cabecera' },
        el('span', { clase: 'estudiado-fecha', texto: d.fecha === ctx.hoy ? 'Hoy' : formatear(d.fecha, 'largo') }),
        el('span', { clase: 'estudiado-horas', texto: textoHoras(d.horas) })),
      el('ul', { clase: 'estudiado-tareas' }, d.tareas.map((t) => el('li', { clase: 'estudiado-tarea', vars: { '--color-asig': ctx.calculo.asignaturas[t.asignatura]?.color ?? '' } },
        el('span', { clase: 'estudiado-tarea-titulo', texto: `${t.asignatura} · ${t.titulo}` }),
        el('span', { clase: 'estudiado-tarea-horas', texto: t.horas > 0 ? textoHoras(t.horas) : 'terminada' }))))))));
}

function pastilla(ctx, bloque) {
  const color = ctx.calculo.asignaturas[bloque.asignatura]?.color;
  return el('span', { clase: bloque.hecho ? 'pastilla pastilla-hecha' : 'pastilla', vars: color ? { '--color-asig': color } : null },
    // Con planes de varios profesores hay titulos repetidos: la asignatura va delante.
    el('span', { clase: 'pastilla-titulo', texto: `${bloque.asignatura} · ${bloque.titulo}` }),
    el('span', { clase: 'pastilla-horas', texto: textoParte(bloque) === null ? textoHoras(bloque.horas) : `${textoHoras(bloque.horas)} (parte)` }));
}

function filaDia(ctx, dia) {
  const esHoy = dia.fecha === ctx.hoy;
  const [diaSemana, numero] = formatear(dia.fecha, 'corto').split(' ');
  const horas = esHoy ? dia.horasPlanificadas : dia.horas;
  const examenes = dia.examenes.map((id) => ctx.calculo.asignaturas[id]?.nombre || id);
  const clases = ['dia'];
  if (esHoy) clases.push('dia-hoy');
  if (dia.libre) clases.push('dia-libre');
  if (examenes.length > 0) clases.push('dia-examen');

  // Texto accesible completo: el boton abre el dialogo para fijar ese dia.
  const partes = [formatear(dia.fecha, 'largo')];
  if (examenes.length > 0) partes.push(`examen de ${examenes.join(' y ')}`);
  if (dia.libre) partes.push('día libre');
  else if (dia.bloques.length > 0) partes.push(`${textoHoras(horas)} en ${dia.bloques.length === 1 ? '1 tarea' : `${dia.bloques.length} tareas`}`);
  else partes.push('sin tareas');
  if (dia.fijado && !dia.libre) partes.push(`con un tope de ${textoHoras(dia.capacidad)}`);

  let contenido;
  if (dia.libre) contenido = el('span', { clase: 'dia-vacio' }, icono('luna'), el('span', { texto: 'Día libre' }));
  else if (dia.bloques.length === 0) contenido = examenes.length > 0 ? null : el('span', { clase: 'dia-vacio', texto: 'Sin tareas' });
  else contenido = el('span', { clase: 'pastillas' }, dia.bloques.map((b) => pastilla(ctx, b)));

  return el('li', { clase: 'dia-elemento' },
    el('button', {
      type: 'button',
      clase: clases.join(' '),
      clave: `dia:${dia.fecha}`,
      'aria-haspopup': 'dialog',
      'aria-label': `${partes.join(', ')}. Cambiar este día.`,
      al: { click: () => dialogoDia(ctx, dia) },
    },
    el('span', { clase: 'dia-fecha', 'aria-hidden': 'true' },
      el('span', { clase: 'dia-semana', texto: esHoy ? 'hoy' : diaSemana }),
      el('span', { clase: 'dia-numero', texto: numero })),
    el('span', { clase: 'dia-contenido' },
      examenes.map((nombre, i) => el('span', { clase: 'dia-examen-nombre', vars: { '--color-asig': ctx.calculo.asignaturas[dia.examenes[i]]?.color ?? '' } },
        icono('examen'), el('span', { texto: `Examen de ${nombre}` }))),
      contenido),
    el('span', { clase: 'dia-horas' },
      dia.libre || horas === 0 ? null : el('span', { clase: 'dia-horas-total', texto: textoHoras(horas) }),
      dia.fijado && !dia.libre ? el('span', { clase: 'dia-fijado', texto: `tope ${textoHoras(dia.capacidad)}` }) : null)));
}

export function pintarPlan(ctx) {
  const calculo = ctx.calculo;
  if (!calculo) {
    return el('div', { clase: 'vacio' },
      el('h3', { clase: 'vacio-titulo', texto: 'No he podido calcular el plan' }),
      el('p', { clase: 'vacio-texto', texto: 'Prueba a sincronizar de nuevo desde Ajustes.' }));
  }
  if (calculo.orden.length === 0) {
    return el('div', { clase: 'vacio' },
      el('span', { clase: 'vacio-icono' }, icono('plan')),
      el('h3', { clase: 'vacio-titulo', texto: 'Aún no hay nada que planificar' }),
      el('p', { clase: 'vacio-texto', texto: 'Añade tus asignaturas y sus exámenes en Ajustes.' }));
  }
  if (calculo.proximos.length === 0) {
    // Sin dias por delante: o el ultimo examen es hoy mismo, o ya han pasado todos.
    const deHoy = calculo.dia.examenes.map((id) => calculo.asignaturas[id]?.nombre || id);
    if (deHoy.length > 0) {
      return el('div', { clase: 'vacio' },
        el('span', { clase: 'vacio-icono' }, icono('examen')),
        el('h3', { clase: 'vacio-titulo', texto: deHoy.length === 1 ? 'Hoy tienes examen' : 'Hoy tienes exámenes' }),
        el('p', { clase: 'vacio-texto', texto: `${deHoy.join(' y ')}. ¡Mucha suerte! Después no queda nada por planificar; si tienes más exámenes, añádelos en Ajustes.` }));
    }
    return el('div', { clase: 'vacio' },
      el('span', { clase: 'vacio-icono' }, icono('plan')),
      el('h3', { clase: 'vacio-titulo', texto: 'No quedan días por planificar' }),
      el('p', { clase: 'vacio-texto', texto: 'Ya han pasado todos los exámenes. Si tienes más, añádelos en Ajustes.' }));
  }
  // La agenda se pinta hasta un tope de dias: mas alla no ayuda y la pantalla se haria eterna.
  const todos = [calculo.dia, ...calculo.proximos];
  const dias = todos.slice(0, MAX_DIAS_AGENDA);
  const ocultos = todos.length - dias.length;
  const semanas = agruparPorSemanas(dias, ctx.hoy);
  return el('div', { clase: 'vista-plan' },
    resumen(ctx),
    estudiado(ctx),
    el('p', { clase: 'seccion-ayuda', texto: 'Toca un día para ver sus tareas enteras, dejarlo libre o ponerle un tope de horas.' }),
    semanas.map((semana) => el('section', { clase: 'semana', 'aria-labelledby': `semana-${semana.lunes}` },
      el('header', { clase: 'semana-cabecera' },
        el('h3', { id: `semana-${semana.lunes}`, clase: 'semana-titulo', texto: semana.titulo }),
        el('span', { clase: 'semana-horas', texto: textoHoras(semana.horas) })),
      el('ul', { clase: 'dias' }, semana.dias.map((d) => filaDia(ctx, d))))),
    ocultos > 0
      ? el('p', { clase: 'seccion-ayuda agenda-resto', texto: `Y ${ocultos} días más hasta el último examen (el ${formatear(todos.at(-1).fecha, 'largo')} de ${todos.at(-1).fecha.slice(0, 4)}). Aquí se ven los próximos ${MAX_DIAS_AGENDA}.` })
      : null);
}
