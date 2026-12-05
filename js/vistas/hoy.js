// Vista «Hoy»: fecha, examenes, avance del dia, bloques por asignatura, acciones del dia y avisos.
// Orden pensado para el movil: lo primero que se ve es que toca hoy. Arriba solo van los avisos
// graves; el resto (plan sin actualizar, asignatura sin plan...) va al final.

import { formatear } from '../fechas.js';
import { anillo, boton, botonIcono, el, icono } from './dom.js';
import {
  agruparBloques, avisosOrdenados, detalleBloque, textoCambioPlan, extrasDelDia, fechaTitulo, hayAlgunPlan, progresoDia, proximosExamenes,
  siguienteDiaConTrabajo, textoHoras, textoHorasDe, textoParte, textoProgreso,
} from './modelo.js';
import { abrirDetalle, dialogoDia, marcarBloque } from './tarea.js';

const ICONOS_AVISO = Object.freeze({ mal: 'aviso', aviso: 'aviso', neutro: 'info' });
const ID_AVISOS = 'hoy-avisos';

// Estado propio de la vista (se conserva entre repintados).
const vista = { adelantando: false, dia: '' };

function varsColor(ctx, id) {
  const color = ctx.calculo?.asignaturas?.[id]?.color;
  return color ? { '--color-asig': color } : null;
}

// ---------- cabecera ----------

function cabecera(ctx, cuantosAvisos) {
  const { diaSemana, resto } = fechaTitulo(ctx.hoy);
  const examenes = proximosExamenes(ctx.calculo);
  return el('header', { clase: 'titular' },
    el('div', { clase: 'titular-linea' },
      el('div', { clase: 'titular-textos' },
        el('p', { clase: 'titular-dia', texto: diaSemana }),
        el('h2', { clase: 'titular-fecha', texto: resto })),
      cuantosAvisos > 0
        ? boton(cuantosAvisos === 1 ? '1 aviso' : `${cuantosAvisos} avisos`, {
          variante: 'texto',
          icono: 'info',
          clase: 'titular-avisos',
          clave: 'avisos:ir',
          alPulsar: () => {
            const destino = document.getElementById(ID_AVISOS);
            if (!destino) return;
            destino.scrollIntoView({ block: 'start' });
            destino.focus({ preventScroll: true });
          },
        })
        : null),
    examenes.length === 0 ? null : el('ul', { clase: 'examenes', 'aria-label': 'Próximos exámenes', tabindex: '0' },
      examenes.map((e) => el('li', { clase: e.dias === 0 ? 'chip-examen chip-examen-hoy' : 'chip-examen', vars: { '--color-asig': e.color }, title: `${e.nombre}: examen el ${formatear(e.examen, 'largo')}` },
        el('span', { clase: 'punto', 'aria-hidden': 'true' }),
        el('span', { clase: 'chip-examen-id', texto: e.id }),
        el('span', { clase: 'chip-examen-dias', texto: e.texto })))));
}

function tarjetaAviso({ titulo, texto, tono }) {
  return el('div', { clase: `aviso aviso-${tono}` },
    icono(ICONOS_AVISO[tono] ?? 'info'),
    el('div', { clase: 'aviso-cuerpo' },
      el('p', { clase: 'aviso-titulo', texto: titulo }),
      texto === '' ? null : el('p', { clase: 'aviso-texto', texto })));
}

// Los avisos graves (trabajo que no cabe antes de un examen) van siempre arriba y a la vista.
function avisosGraves(graves) {
  if (graves.length === 0) return null;
  return el('section', { clase: 'avisos avisos-graves', 'aria-label': 'Avisos importantes' }, graves.map(tarjetaAviso));
}

// El resto de avisos, al final de la pantalla.
function otrosAvisos(otros) {
  if (otros.length === 0) return null;
  return el('section', { id: ID_AVISOS, clase: 'avisos avisos-otros', 'aria-labelledby': `${ID_AVISOS}-titulo`, tabindex: '-1' },
    el('h3', { id: `${ID_AVISOS}-titulo`, clase: 'seccion-titulo', texto: otros.length === 1 ? 'Aviso' : 'Avisos' }),
    otros.map(tarjetaAviso));
}

// Aviso neutro, descartable, cuando un profesor ha cambiado su plan desde la ultima vez.
function avisoCambiosDePlan(ctx) {
  const cambios = Array.isArray(ctx.cambiosDePlan) ? ctx.cambiosDePlan : [];
  if (cambios.length === 0) return null;
  const carga = textoHoras(Math.max(ctx.calculo.cargaMaxima ?? 0, ctx.calculo.cargaDiaria ?? 0));
  return el('section', { clase: 'aviso', 'aria-label': 'Cambios en los planes' },
    icono('info'),
    el('div', { clase: 'aviso-cuerpo' },
      cambios.map((c) => el('p', { clase: 'aviso-titulo', texto: textoCambioPlan(c, ctx.calculo) })),
      el('p', { clase: 'aviso-texto', texto: `He recalculado el plan con los cambios: ahora son ${carga} al día como mucho.` }),
      el('div', { clase: 'aviso-acciones' },
        boton('Entendido', { variante: 'secundario', icono: 'visto', clave: 'cambios-plan:visto', alPulsar: () => ctx.planesVistos() }))));
}

// ---------- bloques ----------

function sigueHoy(ctx, bloque) {
  const bloques = ctx.calculo?.dia?.bloques;
  return Array.isArray(bloques) && bloques.some((b) => b.asignatura === bloque.asignatura && b.tarea === bloque.tarea);
}

function filaBloque(ctx, bloque, { origen }) {
  const clave = `${origen}:${bloque.asignatura}/${bloque.tarea}`;
  const detalle = detalleBloque(bloque);
  const parte = textoParte(bloque);
  const deHoy = origen === 'hoy';
  const aMedias = deHoy && !bloque.hecho && bloque.horasHoy > 0;
  const casilla = el('input', {
    type: 'checkbox',
    clase: 'casilla-entrada',
    clave: `${clave}:casilla`,
    checked: bloque.hecho === true,
    'aria-label': `${bloque.hecho ? 'Hecho' : 'Marcar como hecho'}: ${bloque.titulo}`,
    al: {
      change: (evento) => {
        if (evento.target.checked) {
          marcarBloque(ctx, bloque);
          return;
        }
        ctx.acciones.deshacerHoy(bloque);
        // Si con eso la tarea sale de la lista de hoy (era trabajo adelantado, o su sitio lo ocupa
        // otra cosa que ya has hecho), se dice: si no, parece que ha desaparecido sin mas.
        if (deHoy && !sigueHoy(ctx, bloque)) ctx.avisar(`«${bloque.titulo}» ya no está en lo de hoy: ha vuelto a su día del plan.`);
      },
    },
  });
  return el('li', { clase: bloque.hecho ? 'bloque bloque-hecho' : 'bloque' },
    el('label', { clase: 'casilla' }, casilla, el('span', { clase: 'casilla-marca', 'aria-hidden': 'true' }, icono('visto'))),
    el('button', { type: 'button', clase: 'bloque-cuerpo', clave: `${clave}:detalle`, 'aria-haspopup': 'dialog', al: { click: () => abrirDetalle(ctx, bloque) } },
      el('span', { clase: 'bloque-titulo', texto: bloque.titulo }),
      detalle === '' ? null : el('span', { clase: 'bloque-detalle', texto: detalle }),
      parte ? el('span', { clase: 'bloque-detalle', texto: parte }) : null,
      deHoy && bloque.anadido ? el('span', { clase: 'bloque-detalle', texto: 'Adelantada de otro día' }) : null,
      aMedias ? el('span', { clase: 'bloque-detalle bloque-a-medias', texto: `Llevas ${textoHorasDe(bloque.horasHoy, bloque.horas)}` }) : null),
    el('span', { clase: 'bloque-horas', texto: textoHoras(bloque.horas) }));
}

function gruposDeBloques(ctx, bloques, { origen }) {
  return agruparBloques(bloques, ctx.calculo.orden).map((grupo) => {
    const a = ctx.calculo.asignaturas[grupo.asignatura];
    const idTitulo = `grupo-${origen}-${grupo.asignatura}`;
    return el('section', { clase: 'grupo', vars: varsColor(ctx, grupo.asignatura), 'aria-labelledby': idTitulo },
      el('header', { clase: 'grupo-cabecera' },
        el('h3', { id: idTitulo, clase: 'grupo-nombre', texto: a?.nombre || grupo.asignatura }),
        el('span', { clase: 'grupo-horas', texto: textoHoras(grupo.horas) })),
      el('ul', { clase: 'bloques' }, grupo.bloques.map((b) => filaBloque(ctx, b, { origen }))));
  });
}

function tarjetaProgreso(progreso) {
  const porcentaje = `${Math.round(progreso.fraccion * 100)} %`;
  const detalle = progreso.extra > 0 ? `${textoProgreso(progreso)} · y ${textoHoras(progreso.extra)} extra` : textoProgreso(progreso);
  return el('section', { clase: 'tarjeta progreso', 'aria-label': 'Avance de hoy' },
    anillo(progreso.fraccion, porcentaje),
    el('div', { clase: 'progreso-texto' },
      el('p', { clase: 'progreso-cifra' },
        el('strong', { texto: textoHoras(progreso.hechas) }),
        el('span', { texto: ` de ${textoHoras(progreso.planificadas)}` })),
      el('p', { clase: 'progreso-detalle', texto: detalle })));
}

// Van debajo de la lista: son para un dia torcido, no para todos los dias, y asi la lista no se
// mueve cuando desaparecen (al completar el dia).
function accionesDelDia(ctx, dia, progreso) {
  return el('section', { clase: 'cambios-dia', 'aria-labelledby': 'cambios-dia-titulo' },
    el('h3', { id: 'cambios-dia-titulo', clase: 'seccion-titulo', texto: '¿Hoy no te da tiempo?' }),
    el('div', { clase: 'acciones-dia' },
      boton('Hoy no puedo estudiar', {
        variante: 'suave',
        icono: 'luna',
        clave: 'dia:libre',
        alPulsar: () => ctx.acciones.fijarDia(ctx.hoy, 0),
      }),
      boton('Hoy solo puedo…', {
        variante: 'suave',
        icono: 'reloj',
        clave: 'dia:horas',
        'aria-haspopup': 'dialog',
        alPulsar: () => dialogoDia(ctx, dia, { soloHoras: true, propuesta: Math.max(0.5, progreso.planificadas - 1) }),
      })));
}

function tarjetaLibre(ctx) {
  return el('section', { clase: 'tarjeta estado-dia estado-libre' },
    el('span', { clase: 'estado-dia-icono' }, icono('luna')),
    el('div', { clase: 'estado-dia-texto' },
      el('h3', { clase: 'estado-dia-titulo', texto: 'Hoy es día libre' }),
      el('p', { clase: 'estado-dia-detalle', texto: 'He repartido lo de hoy entre los próximos días. Descansa.' })),
    boton('Deshacer', {
      variante: 'secundario',
      icono: 'deshacer',
      clave: 'dia:normal',
      'aria-label': 'Deshacer el día libre',
      alPulsar: () => ctx.acciones.fijarDia(ctx.hoy, null),
    }));
}

function tarjetaFijado(ctx, dia) {
  return el('p', { clase: 'nota-fijado' },
    icono('reloj'),
    el('span', { texto: `Hoy has puesto un tope de ${textoHoras(dia.capacidad)}.` }),
    boton('Quitar', { variante: 'texto', clave: 'dia:normal', 'aria-label': 'Quitar el tope de hoy', alPulsar: () => ctx.acciones.fijarDia(ctx.hoy, null) }));
}

function tarjetaExamenHoy(ctx, dia) {
  if (dia.examenes.length === 0) return null;
  const nombres = dia.examenes.map((id) => ctx.calculo.asignaturas[id]?.nombre || id);
  return el('section', { clase: 'tarjeta estado-dia estado-examen' },
    el('span', { clase: 'estado-dia-icono' }, icono('examen')),
    el('div', { clase: 'estado-dia-texto' },
      el('h3', { clase: 'estado-dia-titulo', texto: dia.examenes.length === 1 ? 'Hoy tienes examen' : 'Hoy tienes exámenes' }),
      el('p', { clase: 'estado-dia-detalle', texto: `${nombres.join(' y ')}. ¡Mucha suerte!` })));
}

function seccionAdelantar(ctx, { completo }) {
  const siguiente = siguienteDiaConTrabajo(ctx.calculo.proximos);
  // Lo que no cabe en ningun dia antes de su examen (p. ej. tiempo extra pedido la vispera) solo
  // se puede hacer hoy: va primero.
  const sinSitio = Array.isArray(ctx.calculo.bloquesSinSitio) ? ctx.calculo.bloquesSinSitio : [];
  const hayAlgo = siguiente !== null || sinSitio.length > 0;
  const titulo = completo ? '¡Enhorabuena, todo lo de hoy está hecho!' : 'Hoy no tienes nada planificado';
  const detalle = completo ? 'Puedes dejarlo aquí o, si te ves con ganas, adelantar algo de otro día.' : 'Si quieres, puedes adelantar algo de los próximos días.';
  const tarjeta = el('section', { clase: completo ? 'tarjeta estado-dia estado-hecho' : 'tarjeta estado-dia' },
    el('span', { clase: 'estado-dia-icono' }, icono(completo ? 'estrella' : 'hoy')),
    el('div', { clase: 'estado-dia-texto' },
      el('h3', { clase: 'estado-dia-titulo', texto: titulo }),
      el('p', { clase: 'estado-dia-detalle', texto: hayAlgo ? detalle : 'No queda nada pendiente en el plan.' })),
    hayAlgo && !vista.adelantando
      ? boton('Adelantar trabajo', {
        variante: 'secundario',
        icono: 'adelantar',
        clave: 'adelantar:abrir',
        alPulsar: () => {
          vista.adelantando = true;
          ctx.repintar();
        },
      })
      : null);
  if (!vista.adelantando || !hayAlgo) return [tarjeta];
  return [
    tarjeta,
    el('section', { clase: 'adelanto', 'aria-labelledby': 'adelanto-titulo' },
      el('header', { clase: 'seccion-cabecera' },
        el('h3', { id: 'adelanto-titulo', clase: 'seccion-titulo', texto: siguiente ? `Para adelantar: lo del ${formatear(siguiente.fecha, 'largo')}` : 'Para adelantar' }),
        boton('Cerrar', {
          variante: 'texto',
          clave: 'adelantar:cerrar',
          alPulsar: () => {
            vista.adelantando = false;
            ctx.repintar();
          },
        })),
      sinSitio.length > 0 ? el('p', { clase: 'seccion-ayuda', texto: 'Esto no cabe en ningún día antes de su examen: si lo haces hoy, queda hecho.' }) : null,
      sinSitio.length > 0 ? gruposDeBloques(ctx, sinSitio, { origen: 'sin-sitio' }) : null,
      siguiente ? el('p', { clase: 'seccion-ayuda', texto: 'Lo que marques aquí cuenta como hecho hoy y desaparece de ese día.' }) : null,
      siguiente ? gruposDeBloques(ctx, siguiente.bloques, { origen: 'adelanto' }) : null),
  ];
}

// Trabajo de hoy que va aparte del plan de hoy, cada cosa con su «deshacer».
function seccionExtras(ctx, extras) {
  if (extras.length === 0) return null;
  return el('section', { clase: 'extras', 'aria-labelledby': 'extras-titulo' },
    el('h3', { id: 'extras-titulo', clase: 'seccion-titulo', texto: 'Extra de hoy' }),
    el('ul', { clase: 'bloques bloques-extra' }, extras.map((e) => {
      const nombre = ctx.calculo.asignaturas[e.asignatura]?.nombre || e.asignatura;
      let nota = '';
      if (e.continuacion) nota = ' · adelantado de otro día';
      else if (e.fueraDelPlan) nota = ' · ya no está en el plan';
      else if (e.completa) nota = ' · terminada';
      return el('li', { clase: 'bloque bloque-extra', vars: varsColor(ctx, e.asignatura) },
        el('span', { clase: 'extra-marca', 'aria-hidden': 'true' }, icono('visto')),
        el('div', { clase: 'bloque-cuerpo bloque-cuerpo-fijo' },
          el('span', { clase: 'bloque-titulo', texto: e.titulo }),
          el('span', { clase: 'bloque-detalle', texto: `${nombre}${nota}` })),
        el('span', { clase: 'bloque-horas', texto: textoHoras(e.horas) }),
        botonIcono('deshacer', `Deshacer: ${e.titulo}${e.continuacion ? ` (${textoHoras(e.horas)} adelantados)` : ''}`, {
          clave: `extra:${e.asignatura}/${e.tarea}${e.continuacion ? ':continuacion' : ''}`,
          // De la continuacion adelantada solo se quitan esas horas: el bloque de hoy sigue hecho.
          alPulsar: () => (e.continuacion ? ctx.acciones.quitarHorasHoy(e, e.horas) : ctx.acciones.deshacerHoy(e)),
        }));
    })));
}

// ---------- estados vacios ----------

function vacioSinAsignaturas(ctx) {
  return el('div', { clase: 'vacio' },
    el('span', { clase: 'vacio-icono' }, icono('asignaturas')),
    el('h3', { clase: 'vacio-titulo', texto: 'Aún no tienes asignaturas' }),
    el('p', { clase: 'vacio-texto', texto: 'Añade tus asignaturas y las fechas de sus exámenes para empezar a planificar.' }),
    el('div', { clase: 'vacio-acciones' },
      boton('Ir a Ajustes', { variante: 'primario', alPulsar: () => ctx.navegar('#ajustes') })));
}

function vacioSinPlanes(ctx) {
  let ocupado = false;
  const sincronizar = boton('Sincronizar ahora', {
    variante: 'primario',
    icono: 'girar',
    clave: 'vacio:sincronizar',
    alPulsar: async () => {
      if (ocupado) return;
      ocupado = true;
      sincronizar.disabled = true;
      await ctx.sincronizar();
    },
  });
  return el('div', { clase: 'vacio' },
    el('span', { clase: 'vacio-icono' }, icono('plan')),
    el('h3', { clase: 'vacio-titulo', texto: 'Todavía no hay ningún plan' }),
    el('p', { clase: 'vacio-texto', texto: 'El plan de cada asignatura lo escribe su profesor. Pídeselo y, cuando lo tenga, sincroniza desde tu ordenador: aparecerá aquí solo, repartido por días hasta cada examen.' }),
    el('div', { clase: 'vacio-acciones' }, sincronizar));
}

// ---------- vista ----------

export function pintarHoy(ctx) {
  const calculo = ctx.calculo;
  if (!calculo) {
    return el('div', { clase: 'vacio' },
      el('h3', { clase: 'vacio-titulo', texto: 'No he podido calcular el plan' }),
      el('p', { clase: 'vacio-texto', texto: 'Prueba a sincronizar de nuevo desde Ajustes.' }));
  }
  if (vista.dia !== ctx.hoy) {
    vista.dia = ctx.hoy;
    vista.adelantando = false;
  }
  if (calculo.orden.length === 0) {
    return el('div', { clase: 'vista-hoy' }, cabecera(ctx, 0), vacioSinAsignaturas(ctx));
  }

  const dia = calculo.dia;
  const hayPlan = hayAlgunPlan(calculo);
  const avisos = avisosOrdenados(hayPlan ? calculo.avisos : calculo.avisos.filter((a) => a.tipo !== 'sin-plan'), calculo);
  const graves = avisos.filter((a) => a.tono === 'mal');
  const otros = avisos.filter((a) => a.tono !== 'mal');
  const progreso = progresoDia(dia);
  const extras = extrasDelDia(dia);
  const hijos = [cabecera(ctx, otros.length), avisosGraves(graves), avisoCambiosDePlan(ctx), tarjetaExamenHoy(ctx, dia)];

  if (!hayPlan) {
    hijos.push(vacioSinPlanes(ctx));
  } else if (dia.libre) {
    hijos.push(tarjetaLibre(ctx), gruposDeBloques(ctx, dia.bloques, { origen: 'hoy' }), seccionExtras(ctx, extras));
  } else {
    if (dia.bloques.length > 0) hijos.push(tarjetaProgreso(progreso));
    if (dia.fijado) hijos.push(tarjetaFijado(ctx, dia));
    hijos.push(gruposDeBloques(ctx, dia.bloques, { origen: 'hoy' }));
    if (progreso.pendientes === 0) hijos.push(seccionAdelantar(ctx, { completo: progreso.completo }));
    hijos.push(seccionExtras(ctx, extras));
    // Con todo lo de hoy hecho (o sin nada para hoy) ya no tiene sentido recortar el dia.
    if (progreso.pendientes > 0) hijos.push(accionesDelDia(ctx, dia, progreso));
  }
  hijos.push(otrosAvisos(otros));
  const raiz = el('div', { clase: 'vista-hoy' });
  for (const hijo of hijos.flat(2)) if (hijo) raiz.append(hijo);
  return raiz;
}
