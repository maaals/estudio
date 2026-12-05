// Dialogos compartidos por las vistas: marcar un bloque, detalle de una tarea (terminarla,
// reabrirla, pedir o quitar tiempo extra) y fijar las horas de un dia.

import { formatear } from '../fechas.js';
import { abrirDialogo, boton, el, etiqueta, icono, selectorHoras } from './dom.js';
import {
  agotaTarea, capitalizar, detalleBloque, horasPropuestas, situacionDia, textoHoras, textoHorasDe, textoMasTiempo,
  textoParte, TOPE_HORAS_DIA,
} from './modelo.js';

const AMPLIACIONES = Object.freeze([0.5, 1, 2]);

function chipAsignatura(ctx, id) {
  const a = ctx.calculo?.asignaturas?.[id];
  return el('span', { clase: 'chip-asignatura', vars: a?.color ? { '--color-asig': a.color } : null },
    el('span', { clase: 'punto', 'aria-hidden': 'true' }),
    el('span', { texto: a?.nombre || id }));
}

function nombreAsignatura(ctx, id) {
  return ctx.calculo?.asignaturas?.[id]?.nombre || id;
}

// Botones «+30 min», «+1 h», «+2 h». `antes` se ejecuta justo antes de pedir el tiempo.
function botonesMasTiempo(ctx, bloque, cerrar, { antes = null, aviso = null } = {}) {
  return el('div', { clase: 'ampliaciones', role: 'group', 'aria-label': 'Cuánto tiempo más necesitas' },
    AMPLIACIONES.map((horas) => boton(`+${textoHoras(horas)}`, {
      variante: 'secundario',
      alPulsar: () => {
        if (antes) antes();
        ctx.acciones.masTiempo(bloque, horas);
        // El mensaje se decide con el plan ya recalculado: dice donde ha ido a parar ese tiempo.
        ctx.avisar(aviso ? aviso(horas) : textoMasTiempo(ctx.calculo, bloque, horas));
        cerrar('mas-tiempo');
      },
    })));
}

/** Pregunta que se hace al marcar el bloque que agota las horas de una tarea. */
export function preguntarTerminada(ctx, bloque) {
  return abrirDialogo({
    titulo: '¿Has terminado esta tarea?',
    construir: (cerrar) => {
      const zona = el('div', { clase: 'hoja-zona' });
      zona.replaceChildren(
        el('p', { clase: 'hoja-texto', texto: `Con este bloque se acaba el tiempo previsto para «${bloque.titulo}».` }),
        el('div', { clase: 'hoja-acciones hoja-acciones-columna' },
          boton('Sí, terminada', {
            variante: 'primario',
            icono: 'visto',
            alPulsar: () => {
              ctx.acciones.terminar(bloque, { conHoras: false });
              cerrar('terminada');
            },
          }),
          boton('Necesito más tiempo', {
            variante: 'secundario',
            icono: 'reloj',
            alPulsar: () => {
              zona.replaceChildren(
                el('p', { clase: 'hoja-texto', texto: '¿Cuánto más te hace falta? Lo de hoy queda apuntado y ese tiempo va a los próximos días (o a hoy, si ya no quedan días antes del examen): la tarea sigue pendiente hasta que la termines.' }),
                botonesMasTiempo(ctx, bloque, cerrar));
              zona.querySelector('button')?.focus();
            },
          })));
      return zona;
    },
  });
}

/** Marca un bloque como hecho hoy y, si agota la tarea, pregunta si esta terminada. */
export async function marcarBloque(ctx, bloque) {
  const ultimo = agotaTarea(bloque);
  ctx.acciones.marcar(bloque);
  if (ultimo) await preguntarTerminada(ctx, bloque);
}

/**
 * Detalle de una tarea: notas del profesor, horas dedicadas y acciones.
 * `bloque` es un bloque de calcularPlan o un objeto equivalente hecho a partir de una tarea
 * ({ asignatura, tarea, titulo, tema, tipo, notas, horasTarea, extraHoras, horasDedicadas,
 * completa, terminada, hechaPorProfesor }); sin `horas` no se muestra la linea «Este bloque».
 * `terminada`: ya tiene todas sus horas hechas, aunque nadie la haya dado por terminada.
 */
export function abrirDetalle(ctx, bloque) {
  const deshacible = ctx.acciones.hayRegistrosHoy(bloque);
  const detalle = detalleBloque(bloque);
  const parte = textoParte(bloque);
  const conBloque = typeof bloque.horas === 'number' && bloque.horas > 0;
  const extra = typeof bloque.extraHoras === 'number' ? bloque.extraHoras : 0;
  // Lo que le quedaria a la tarea si se reabre ahora.
  const quedaria = Math.max(0, (bloque.horasTarea ?? 0) - (bloque.horasDedicadas ?? 0));

  return abrirDialogo({
    titulo: bloque.titulo,
    clase: 'hoja-detalle',
    construir: (cerrar) => {
      const zona = el('div', { clase: 'hoja-zona' });
      const mostrar = (...contenido) => {
        zona.replaceChildren(...contenido.filter(Boolean));
        zona.querySelector('button')?.focus();
      };

      const acciones = [];
      if (bloque.hechaPorProfesor) {
        acciones.push(el('p', { clase: 'hoja-texto', texto: 'Tu profesor la ha dado por hecha en el plan.' }));
      } else if (bloque.completa) {
        acciones.push(boton('Reabrir la tarea', {
          variante: 'secundario',
          icono: 'deshacer',
          alPulsar: () => {
            if (quedaria > 0) {
              ctx.acciones.reabrir(bloque);
              ctx.avisar(`Tarea reabierta: vuelve al plan con ${textoHoras(quedaria)} por hacer.`);
              cerrar('reabierta');
              return;
            }
            mostrar(
              el('p', { clase: 'hoja-texto', texto: 'Ya has gastado todo su tiempo previsto. ¿Cuánto más necesitas para terminarla?' }),
              botonesMasTiempo(ctx, bloque, cerrar, {
                antes: () => ctx.acciones.reabrir(bloque),
                aviso: (horas) => `Tarea reabierta con ${textoHoras(horas)} más: la tienes en los próximos días del plan.`,
              }));
          },
        }));
      } else {
        acciones.push(
          // Sin horas por gastar pero sin darla por terminada: cuenta como hecha; pedir tiempo la reabre.
          bloque.terminada
            ? el('p', { clase: 'hoja-nota', texto: 'Ya has gastado todo su tiempo previsto, así que cuenta como terminada. Si aún no la has acabado, pide más tiempo y volverá al plan.' })
            : null,
          bloque.terminada ? null : boton('Terminada del todo', {
            variante: 'primario',
            icono: 'visto',
            alPulsar: () => {
              ctx.acciones.terminar(bloque, { conHoras: conBloque });
              cerrar('terminada');
            },
          }),
          boton('Necesito más tiempo', {
            variante: 'secundario',
            icono: 'reloj',
            alPulsar: () => mostrar(
              el('p', { clase: 'hoja-texto', texto: '¿Cuánto más te hace falta? Ese tiempo va a los próximos días (o a hoy, si ya no quedan días antes del examen).' }),
              botonesMasTiempo(ctx, bloque, cerrar)),
          }));
        if (extra > 0) {
          acciones.push(boton('Quitar tiempo extra', {
            variante: 'texto',
            icono: 'menos',
            alPulsar: () => mostrar(
              el('p', { clase: 'hoja-texto', texto: `Pediste ${textoHoras(extra)} extra para esta tarea. ¿Cuánto quitas?` }),
              el('div', { clase: 'ampliaciones ampliaciones-dos', role: 'group', 'aria-label': 'Cuánto tiempo extra quitas' },
                extra > 0.5
                  ? boton(`−${textoHoras(0.5)}`, {
                    variante: 'secundario',
                    alPulsar: () => {
                      ctx.acciones.menosTiempo(bloque, 0.5);
                      ctx.avisar('Hecho: 30 min menos para esta tarea. He recalculado el plan.');
                      cerrar('menos-tiempo');
                    },
                  })
                  : null,
                boton(extra > 0.5 ? `Quitar las ${textoHoras(extra)}` : `Quitar los ${textoHoras(extra)}`, {
                  variante: 'secundario',
                  alPulsar: () => {
                    ctx.acciones.menosTiempo(bloque);
                    ctx.avisar('Hecho: he quitado el tiempo extra de esta tarea y he recalculado el plan.');
                    cerrar('menos-tiempo');
                  },
                }))),
          }));
        }
      }
      acciones.push(zona);
      if (deshacible) {
        acciones.push(boton('Deshacer lo de hoy', {
          variante: 'texto',
          icono: 'deshacer',
          alPulsar: () => {
            ctx.acciones.deshacerHoy(bloque);
            cerrar('deshecho');
          },
        }));
      }

      return [
        el('div', { clase: 'detalle-meta' },
          chipAsignatura(ctx, bloque.asignatura),
          detalle === '' ? null : el('span', { clase: 'detalle-tema', texto: detalle }),
          bloque.completa || bloque.hechaPorProfesor || bloque.terminada ? etiqueta('Terminada', 'bien') : null),
        el('dl', { clase: 'datos' },
          conBloque
            ? el('div', { clase: 'dato' }, el('dt', { texto: 'Este bloque' }), el('dd', { texto: parte ? `${textoHoras(bloque.horas)} (${parte.toLocaleLowerCase('es')})` : textoHoras(bloque.horas) }))
            : null,
          el('div', { clase: 'dato' }, el('dt', { texto: 'Llevas dedicadas' }), el('dd', { texto: textoHorasDe(bloque.horasDedicadas, bloque.horasTarea) })),
          extra > 0
            ? el('div', { clase: 'dato' }, el('dt', { texto: 'Tiempo extra pedido' }), el('dd', { texto: textoHoras(extra) }))
            : null),
        bloque.notas
          ? el('section', { clase: 'nota-profesor' },
            el('h3', { clase: 'nota-titulo' }, icono('nota'), el('span', { texto: 'Notas de tu profesor' })),
            el('p', { clase: 'nota-texto', texto: bloque.notas }))
          : null,
        el('div', { clase: 'hoja-acciones hoja-acciones-columna' }, acciones),
      ];
    },
  });
}

/**
 * Dialogo para fijar un dia: libre, un tope de horas o normal.
 * `dia`: { fecha, capacidad, libre, fijado, examenes, bloques }.
 */
export function dialogoDia(ctx, dia, { soloHoras = false, propuesta = null } = {}) {
  const esHoy = dia.fecha === ctx.hoy;
  const inicial = horasPropuestas(dia, { propuesta, horasMin: ctx.estado?.config?.horasMin });
  const nombreSelector = soloHoras ? 'Horas de hoy' : 'Como mucho';
  return abrirDialogo({
    titulo: soloHoras ? 'Hoy solo puedo…' : capitalizar(formatear(dia.fecha, 'largo')),
    construir: (cerrar) => {
      const selector = selectorHoras({ valor: inicial, min: 0.5, max: TOPE_HORAS_DIA, etiqueta: soloHoras ? 'Horas de hoy' : (esHoy ? 'Tope de horas de hoy' : 'Tope de horas de ese día'), clave: 'dia-horas' });
      const fijar = (horas) => {
        ctx.acciones.fijarDia(dia.fecha, horas);
        cerrar('fijado');
      };
      const nombres = (dia.examenes ?? []).map((id) => nombreAsignatura(ctx, id));
      const examenes = nombres.length > 0
        ? el('p', { clase: 'hoja-texto hoja-examen' }, icono('examen'), el('span', { texto: `${esHoy ? 'Hoy' : 'Ese día'} tienes examen de ${nombres.join(' y ')}.` }))
        : null;
      const bloques = Array.isArray(dia.bloques) ? dia.bloques : [];
      const tareas = soloHoras || bloques.length === 0 ? null : el('section', { clase: 'dia-tareas', 'aria-label': 'Tareas de ese día' },
        el('h3', { clase: 'dia-tareas-titulo', texto: bloques.length === 1 ? 'La tarea de ese día' : `Las ${bloques.length} tareas de ese día` }),
        el('ul', { clase: 'dia-tareas-lista' }, bloques.map((b) => el('li', { clase: b.hecho ? 'dia-tarea dia-tarea-hecha' : 'dia-tarea', vars: ctx.calculo?.asignaturas?.[b.asignatura]?.color ? { '--color-asig': ctx.calculo.asignaturas[b.asignatura].color } : null },
          el('span', { clase: 'punto', 'aria-hidden': 'true' }),
          el('span', { clase: 'dia-tarea-texto' },
            el('span', { clase: 'dia-tarea-titulo', texto: b.titulo }),
            el('span', { clase: 'dia-tarea-asignatura', texto: `${nombreAsignatura(ctx, b.asignatura)}${b.hecho ? ' · hecha' : ''}` })),
          el('span', { clase: 'dia-tarea-horas', texto: textoHoras(b.horas) })))));
      return [
        soloHoras
          ? el('p', { clase: 'hoja-texto', texto: 'Dime cuántas horas puedes estudiar hoy y reparto el resto entre los demás días.' })
          : el('p', { clase: 'hoja-texto', texto: situacionDia(dia) }),
        soloHoras ? null : examenes,
        tareas,
        el('div', { clase: 'fijar-horas' },
          el('span', { clase: 'fijar-etiqueta', texto: nombreSelector }),
          selector.nodo),
        soloHoras ? null : el('p', { clase: 'hoja-texto hoja-nota', texto: 'Es un tope: ese día no te pondré más horas que esas. Si hay menos trabajo pendiente, verás menos.' }),
        el('div', { clase: 'hoja-acciones hoja-acciones-columna' },
          boton(soloHoras ? 'Fijar las horas de hoy' : 'Fijar ese tope', { variante: 'primario', alPulsar: () => fijar(selector.valor()) }),
          soloHoras ? null : boton('Día libre', { variante: 'secundario', icono: 'luna', alPulsar: () => fijar(0), disabled: dia.libre }),
          soloHoras ? null : boton('Normal', { variante: 'secundario', icono: 'deshacer', alPulsar: () => fijar(null), disabled: !dia.fijado })),
      ];
    },
  });
}
