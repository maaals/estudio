// Acciones del estudiante sobre el estado: cada una es un cambio puro (js/estado.js) aplicado con
// almacen.actualizar(). Sin DOM: el almacen, la fecha de hoy y el reloj se inyectan.
//
// Las horas de una tarea en un dia van en UN registro con un id que sale de (dia, asignatura,
// tarea), el mismo en todos los dispositivos. Asi, marcar el mismo bloque en el movil y en el PC
// antes de que se sincronicen no lo cuenta dos veces: al fusionar es la misma clave y las dos
// copias se unen (el maximo de horas; terminada si lo esta en alguna). Solo lo que rebaja a
// proposito (deshacer, quitar horas, reabrir) gana a lo que hubiera: ver registrar() y
// anularRegistros() en estado.js. Los registros de ese dia con otro id (de versiones anteriores)
// se absorben.

import {
  ajustarTarea, anularRegistros, cambiarConfig, estadoInicial, extraDe, horasRegistradas, ponerDia, registrar,
  registrosVivos,
} from '../estado.js';

const LARGO_MAXIMO_ID = 100;

// Resumen corto y estable de un texto (cyrb53), para ids que no caben enteros.
function resumir(texto) {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < texto.length; i += 1) {
    const c = texto.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${(h2 >>> 0).toString(36)}${(h1 >>> 0).toString(36)}`;
}

/** Id del registro que lleva las horas de una tarea en un dia (igual en todos los dispositivos). */
export function idDelDia(asignatura, tarea, fecha) {
  const legible = `d:${fecha}:${asignatura}:${tarea}`;
  return legible.length <= LARGO_MAXIMO_ID ? legible : `d:${fecha}:h${resumir(`${asignatura}:${tarea}`)}`;
}

function medias(n) {
  return Math.round(n * 2) / 2;
}

// Deja en `fecha` un unico registro de la tarea con esas horas (y esa marca de completa).
function ponerEnDia(estado, { asignatura, tarea, fecha }, { horas, completa }, ahora) {
  if (!(horas > 0) && !completa) return anularRegistros(estado, { asignatura, tarea, fecha }, { ahora });
  const id = idDelDia(asignatura, tarea, fecha);
  // El registro del dia no se anula para volver a escribirlo: eso lo cambiaria de generacion y
  // dejaria de unirse con lo apuntado en otro dispositivo.
  const nuevo = anularRegistros(estado, { asignatura, tarea, fecha, salvo: id }, { ahora });
  return registrar(nuevo, { asignatura, tarea, fecha, horas, completa }, { id, ahora });
}

function resumenDelDia(estado, asignatura, tarea, fecha) {
  let completa = false;
  for (const r of registrosVivos(estado)) {
    if (r.asignatura === asignatura && r.tarea === tarea && r.fecha === fecha && r.completa) completa = true;
  }
  return { horas: medias(horasRegistradas(estado, asignatura, tarea, { enFecha: fecha })), completa };
}

/**
 * @param {object} opciones
 * @param {() => object} opciones.almacen devuelve el almacen de datos vigente (crearAlmacen)
 * @param {() => string} opciones.hoy devuelve la fecha local de hoy
 * @param {() => Date} [opciones.ahora]
 */
export function crearAcciones({ almacen, hoy, ahora = () => new Date() }) {
  const aplicar = (cambio) => almacen().actualizar((estado) => cambio(estado, { ahora: ahora() }));

  // Horas que anade marcar un bloque: lo que le falta (o el bloque entero si viene de otro dia).
  const horasDe = (bloque) => (bloque.pendiente > 0 ? bloque.pendiente : (bloque.hecho ? 0 : (bloque.horas ?? 0)));
  // Horas de hoy que deberia tener la tarea una vez hecho ese bloque, segun lo que veia quien lo marca.
  // Un bloque calculado otro dia (un dialogo que se quedo abierto al pasar la medianoche) habla de
  // las horas de aquel dia, no de las de hoy: no apunta ninguna.
  const objetivo = (bloque) => {
    if (typeof bloque.fechaCalculo === 'string' && bloque.fechaCalculo !== hoy()) return 0;
    return medias((typeof bloque.horasHoy === 'number' ? bloque.horasHoy : 0) + horasDe(bloque));
  };

  return Object.freeze({
    /** Marca un bloque como hecho hoy. Repetirlo (aqui o en otro dispositivo) no suma dos veces. */
    marcar(bloque) {
      const { asignatura, tarea } = bloque;
      const fecha = hoy();
      return aplicar((estado, { ahora: a }) => {
        const actual = resumenDelDia(estado, asignatura, tarea, fecha);
        return ponerEnDia(estado, { asignatura, tarea, fecha }, { horas: Math.max(actual.horas, objetivo(bloque)), completa: actual.completa }, a);
      });
    },

    /** Quita todo lo apuntado hoy para esa tarea. */
    deshacerHoy({ asignatura, tarea }) {
      return aplicar((estado, contexto) => anularRegistros(estado, { asignatura, tarea, fecha: hoy() }, contexto));
    },

    /** Quita `horas` de lo apuntado hoy para esa tarea (trabajo adelantado de mas) y la deja sin terminar. */
    quitarHorasHoy({ asignatura, tarea }, horas) {
      const fecha = hoy();
      return aplicar((estado, { ahora: a }) => {
        const actual = resumenDelDia(estado, asignatura, tarea, fecha);
        return ponerEnDia(estado, { asignatura, tarea, fecha }, { horas: Math.max(0, medias(actual.horas - horas)), completa: false }, a);
      });
    },

    /** Da la tarea por terminada del todo (aunque no se hayan gastado sus horas). */
    terminar(bloque, { conHoras = true } = {}) {
      const { asignatura, tarea } = bloque;
      const fecha = hoy();
      return aplicar((estado, { ahora: a }) => {
        const actual = resumenDelDia(estado, asignatura, tarea, fecha);
        const horas = conHoras ? Math.max(actual.horas, objetivo(bloque)) : actual.horas;
        return ponerEnDia(estado, { asignatura, tarea, fecha }, { horas, completa: true }, a);
      });
    },

    /** Deshace «terminada del todo» (de cualquier dia): la tarea vuelve al plan con las horas que le queden. */
    reabrir({ asignatura, tarea }) {
      return aplicar((estado, { ahora: a }) => {
        const fechas = new Set();
        for (const r of registrosVivos(estado)) {
          if (r.asignatura === asignatura && r.tarea === tarea && r.completa) fechas.add(r.fecha);
        }
        let nuevo = estado;
        for (const fecha of fechas) {
          const horas = medias(horasRegistradas(nuevo, asignatura, tarea, { enFecha: fecha }));
          nuevo = ponerEnDia(nuevo, { asignatura, tarea, fecha }, { horas, completa: false }, a);
        }
        return fechas.size === 0 ? null : nuevo;
      });
    },

    /** Pide mas horas para una tarea: se suman a las que ya tuviera pedidas. */
    masTiempo({ asignatura, tarea }, horas) {
      return aplicar((estado, contexto) => ajustarTarea(
        estado,
        { asignatura, tarea, extraHoras: extraDe(estado, asignatura, tarea) + horas, fecha: hoy() },
        contexto,
      ));
    },

    /** Quita `horas` del tiempo extra pedido para una tarea (sin `horas`, lo quita todo). */
    menosTiempo({ asignatura, tarea }, horas = Infinity) {
      return aplicar((estado, contexto) => {
        const actual = extraDe(estado, asignatura, tarea);
        if (!(actual > 0)) return null;
        return ajustarTarea(estado, { asignatura, tarea, extraHoras: Math.max(0, medias(actual - horas)) || 0, fecha: hoy() }, contexto);
      });
    },

    /** Fija las horas de un dia (0 = libre; null = volver a lo normal). */
    fijarDia(fecha, horas) {
      return aplicar((estado, contexto) => ponerDia(estado, fecha, horas, contexto));
    },

    /** Cambia horasMin, horasMax, horasDiaExamen y/o asignaturas. */
    cambiarConfig(cambios) {
      return aplicar((estado, contexto) => cambiarConfig(estado, cambios, contexto));
    },

    /**
     * Cambia la lista de asignaturas a partir de la que hay AHORA en el estado (no de la que se
     * pinto en pantalla): `fn(lista)` devuelve la lista nueva. Asi un dialogo que lleva un rato
     * abierto no pisa lo que haya llegado entretanto de otra pestana o de otro dispositivo.
     */
    cambiarAsignaturas(fn) {
      return aplicar((estado, contexto) => {
        const actuales = (estado?.config?.asignaturas ?? []).map((x) => ({ id: x.id, examen: x.examen }));
        const nuevas = fn(actuales);
        return Array.isArray(nuevas) ? cambiarConfig(estado, { asignaturas: nuevas }, contexto) : null;
      });
    },

    /** Crea el estado por primera vez. */
    altaInicial({ asignaturas, horasMin, horasMax, horasDiaExamen }) {
      return almacen().actualizar((estado) => (estado !== null
        ? cambiarConfig(estado, { asignaturas, horasMin, horasMax, horasDiaExamen }, { ahora: ahora() })
        : estadoInicial({ asignaturas, horasMin, horasMax, horasDiaExamen, ahora: ahora() })));
    },

    /** Hay algo apuntado hoy para esa tarea (para ofrecer «Deshacer lo de hoy»). */
    hayRegistrosHoy({ asignatura, tarea }) {
      const fecha = hoy();
      return registrosVivos(almacen().estado()).some((r) => r.asignatura === asignatura && r.tarea === tarea && r.fecha === fecha);
    },
  });
}
