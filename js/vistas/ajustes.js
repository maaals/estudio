// Vista «Ajustes»: horas al dia, asignaturas y examenes, sincronizacion, conexion e instalacion.

import { diasEntre, formatear, sumarDias } from '../fechas.js';
import { abrirDialogo, boton, botonIcono, campo, confirmar, el, icono, selectorHoras } from './dom.js';
import {
  errorAsignatura, limpiarId, MAX_DIAS_EXAMEN, mensajeError, textoFaltan, textoMomento, textoSync, validarExamen, validarHoras,
} from './modelo.js';

// Estado propio de la vista (se conserva entre repintados).
const vista = { errorHoras: '', comprobacion: null, comprobando: false, sincronizando: false, desconectando: false };

// Lista de asignaturas que hay AHORA en el estado (no la del momento en que se pinto la pantalla).
function asignaturasActuales(ctx) {
  return ctx.estado?.config?.asignaturas ?? [];
}

const mismoId = (a, b) => a.toLocaleLowerCase('en') === b.toLocaleLowerCase('en');

function seccion(id, titulo, ...contenido) {
  return el('section', { clase: 'tarjeta ajustes-seccion', 'aria-labelledby': id },
    el('h2', { id, clase: 'tarjeta-titulo', texto: titulo }),
    ...contenido);
}

function filaAjuste(nombre, ayuda, control) {
  return el('div', { clase: 'ajuste' },
    el('div', { clase: 'ajuste-texto' },
      el('span', { clase: 'ajuste-nombre', texto: nombre }),
      ayuda ? el('span', { clase: 'ajuste-ayuda', texto: ayuda }) : null),
    control);
}

// ---------- horas ----------

function seccionHoras(ctx, config) {
  const cambiar = (campoHoras, valor) => {
    const actual = ctx.estado?.config ?? config;
    const propuesta = { horasMin: actual.horasMin, horasMax: actual.horasMax, horasDiaExamen: actual.horasDiaExamen, [campoHoras]: valor };
    const fallo = validarHoras(propuesta);
    vista.errorHoras = fallo ?? '';
    if (fallo) ctx.repintar();
    else ctx.acciones.cambiarConfig({ [campoHoras]: valor });
  };
  const minimo = selectorHoras({
    valor: config.horasMin, min: 0, max: config.horasMax, etiqueta: 'Mínimo de horas al día', clave: 'horas-min',
    alCambiar: (v) => cambiar('horasMin', v),
  });
  const maximo = selectorHoras({
    valor: config.horasMax, min: Math.max(0.5, config.horasMin), max: 16, etiqueta: 'Máximo de horas al día', clave: 'horas-max',
    alCambiar: (v) => cambiar('horasMax', v),
  });
  const examen = selectorHoras({
    valor: config.horasDiaExamen, min: 0, max: 16, etiqueta: 'Tope de horas en día de examen', clave: 'horas-examen',
    alCambiar: (v) => cambiar('horasDiaExamen', v),
  });
  return seccion('ajustes-horas', 'Horas de estudio',
    filaAjuste('Mínimo al día', 'Lo que estudias un día normal.', minimo.nodo),
    filaAjuste('Máximo al día', 'Tu tope cuando el plan aprieta.', maximo.nodo),
    filaAjuste('En día de examen', 'Tope de estudio el día que te examinas.', examen.nodo),
    vista.errorHoras ? el('p', { clase: 'error-formulario', role: 'alert', texto: vista.errorHoras }) : null);
}

// ---------- asignaturas ----------

// Identificadores de los planes que ya hay en el repositorio y aun no estan dados de alta.
export function planesSinAsignatura(ctx, usados) {
  return Object.keys(ctx.planes ?? {}).filter((id) => !usados.some((otro) => mismoId(otro, id))).sort();
}

/** Botones con los planes que ya hay en el repositorio: al pulsar uno se escribe su identificador. */
export function sugerenciasDePlanes(ids, alElegir) {
  if (ids.length === 0) return null;
  return el('div', { clase: 'sugerencias', role: 'group', 'aria-label': 'Planes que ya hay en tu repositorio' },
    el('span', { clase: 'sugerencias-titulo', texto: ids.length === 1 ? 'Ya hay un plan en tu repositorio:' : 'Ya hay planes en tu repositorio:' }),
    ids.slice(0, 12).map((id) => boton(id, { variante: 'suave', clase: 'boton-chico', alPulsar: () => alElegir(id) })));
}

// Anadir una asignatura o cambiar la fecha de su examen. Al guardar se parte siempre de la lista
// que hay en ese momento en el estado: si mientras el dialogo estaba abierto ha llegado un cambio
// de otra pestana o de otro dispositivo, no se pisa.
function dialogoAsignatura(ctx, existente = null) {
  return abrirDialogo({
    titulo: existente ? `Examen de ${existente.id}` : 'Añadir asignatura',
    construir: (cerrar) => {
      const id = existente ? null : campo({
        id: 'asignatura-id',
        etiqueta: 'Identificador',
        ayuda: 'El nombre corto que usa su profesor (el del archivo de su plan), por ejemplo AAA.',
        type: 'text',
        autocomplete: 'off',
        autocapitalize: 'characters',
        autocorrect: 'off',
        spellcheck: 'false',
        maxlength: 40,
      });
      const examen = campo({
        id: 'asignatura-examen',
        etiqueta: 'Fecha del examen',
        type: 'date',
        value: existente ? existente.examen : null,
        min: sumarDias(ctx.hoy, 1),
        max: sumarDias(ctx.hoy, MAX_DIAS_EXAMEN),
      });
      const guardar = () => {
        const fecha = examen.entrada.value;
        const actuales = asignaturasActuales(ctx);
        if (existente) {
          if (!actuales.some((a) => a.id === existente.id)) {
            ctx.avisar(`${existente.id} ya no está entre tus asignaturas.`);
            cerrar(undefined);
            return;
          }
          // Dejar la fecha como estaba siempre vale; cambiarla exige una fecha futura y razonable.
          const fallo = fecha === existente.examen ? null : validarExamen(fecha, ctx.hoy);
          if (fallo) {
            examen.error(fallo);
            examen.entrada.focus();
            return;
          }
          if (fecha !== existente.examen) {
            ctx.acciones.cambiarAsignaturas((lista) => lista.map((a) => (a.id === existente.id ? { id: a.id, examen: fecha } : a)));
          }
          cerrar('guardada');
          return;
        }
        const nueva = { id: limpiarId(id.entrada.value), examen: fecha };
        const fallo = errorAsignatura(nueva, actuales.map((a) => a.id), ctx.hoy, Object.keys(ctx.planes ?? {}));
        id.error(fallo?.campo === 'id' ? fallo.mensaje : '');
        examen.error(fallo?.campo === 'examen' ? fallo.mensaje : '');
        if (fallo) {
          (fallo.campo === 'id' ? id : examen).entrada.focus();
          return;
        }
        ctx.acciones.cambiarAsignaturas((lista) => (lista.some((a) => mismoId(a.id, nueva.id)) ? null : [...lista, nueva]));
        cerrar('guardada');
      };
      const sugerencias = existente ? null : sugerenciasDePlanes(planesSinAsignatura(ctx, asignaturasActuales(ctx).map((a) => a.id)), (elegido) => {
        id.entrada.value = elegido;
        id.error('');
        examen.entrada.focus();
      });
      return el('form', { clase: 'formulario', novalidate: true, al: {
        submit: (evento) => {
          evento.preventDefault();
          guardar();
        },
      } },
      id ? id.nodo : null,
      sugerencias,
      examen.nodo,
      el('div', { clase: 'hoja-acciones' },
        boton('Cancelar', { variante: 'secundario', alPulsar: () => cerrar(undefined) }),
        boton(existente ? 'Guardar' : 'Añadir', { variante: 'primario', type: 'submit' })));
    },
  });
}

function seccionAsignaturas(ctx, config) {
  const calculo = ctx.calculo;
  return seccion('ajustes-asignaturas', 'Asignaturas y exámenes',
    config.asignaturas.length === 0
      ? el('p', { clase: 'ajustes-texto', texto: 'Aún no has añadido ninguna asignatura.' })
      : el('ul', { clase: 'lista-simple' }, config.asignaturas.map((a) => {
        const datos = calculo?.asignaturas?.[a.id];
        const nombre = datos?.nombre && datos.nombre !== a.id ? datos.nombre : '';
        return el('li', { clase: 'fila', vars: datos?.color ? { '--color-asig': datos.color } : null },
          el('span', { clase: 'punto', 'aria-hidden': 'true' }),
          el('div', { clase: 'fila-texto' },
            el('span', { clase: 'fila-principal' }, el('strong', { texto: a.id }), nombre === '' ? null : el('span', { clase: 'fila-nombre', texto: nombre })),
            el('span', { clase: 'fila-secundario', texto: `${formatear(a.examen, 'largo')} · ${textoFaltan(diasEntre(ctx.hoy, a.examen)).toLocaleLowerCase('es')}` })),
          botonIcono('lapiz', `Cambiar la fecha del examen de ${a.id}`, {
            clave: `asignatura:${a.id}:editar`,
            'aria-haspopup': 'dialog',
            alPulsar: () => dialogoAsignatura(ctx, a),
          }),
          botonIcono('papelera', `Quitar ${a.id}`, {
            clave: `asignatura:${a.id}:quitar`,
            'aria-haspopup': 'dialog',
            alPulsar: async () => {
              const seguro = await confirmar({
                titulo: `¿Quitar ${a.id}?`,
                texto: 'Dejará de aparecer en el plan. Lo que ya has marcado no se borra: si la vuelves a añadir, recuperas tu progreso.',
                aceptar: 'Quitar',
                peligro: true,
              });
              // Se quita de la lista de ahora, no de la que habia al abrir la pregunta.
              if (seguro) ctx.acciones.cambiarAsignaturas((lista) => lista.filter((x) => x.id !== a.id));
            },
          }));
      })),
    boton('Añadir asignatura', { variante: 'secundario', icono: 'mas', clave: 'asignatura:anadir', 'aria-haspopup': 'dialog', alPulsar: () => dialogoAsignatura(ctx) }));
}

// ---------- sincronizacion ----------

function seccionSync(ctx) {
  const almacen = ctx.almacen;
  const estado = textoSync(almacen.sync());
  const ultima = textoMomento(almacen.ultimaSincronizacion(), new Date());
  const fallo = almacen.ultimoError();
  const ocupado = vista.sincronizando || almacen.sync() === 'sincronizando';
  return seccion('ajustes-sync', 'Sincronización',
    el('div', { clase: `estado-sync estado-sync-${estado.tono}` },
      el('p', { clase: 'estado-sync-titulo', texto: estado.etiqueta }),
      el('p', { clase: 'ajustes-texto', texto: fallo ? mensajeError(fallo) : estado.descripcion })),
    el('p', { clase: 'ajustes-texto ajustes-ultima', texto: ultima === '' ? 'Aún no se ha sincronizado en esta sesión.' : `Última sincronización: ${ultima}.` }),
    boton(ocupado ? 'Sincronizando…' : 'Sincronizar ahora', {
      variante: 'secundario',
      icono: 'girar',
      clave: 'sync:ahora',
      disabled: ocupado,
      alPulsar: async () => {
        vista.sincronizando = true;
        ctx.repintar();
        try {
          await ctx.sincronizar();
        } finally {
          vista.sincronizando = false;
          ctx.repintar();
        }
      },
    }));
}

// ---------- conexion ----------

/** Dialogo para pegar un token nuevo (desde Ajustes o desde el aviso de «el token ya no vale»). */
export function dialogoToken(ctx) {
  return abrirDialogo({
    titulo: 'Cambiar token',
    construir: (cerrar) => {
      const token = campo({
        id: 'token-nuevo',
        etiqueta: 'Token nuevo',
        ayuda: `Tiene que poder leer y escribir en ${ctx.conexion?.repo ?? 'tu repositorio de datos'}.`,
        type: 'password',
        autocomplete: 'off',
        autocapitalize: 'none',
        autocorrect: 'off',
        spellcheck: 'false',
      });
      const guardar = boton('Guardar', { variante: 'primario', type: 'submit' });
      let ocupado = false;
      return el('form', { clase: 'formulario', novalidate: true, al: {
        submit: async (evento) => {
          evento.preventDefault();
          if (ocupado) return;
          if (token.entrada.value.trim() === '') {
            token.error('Pega el token nuevo.');
            token.entrada.focus();
            return;
          }
          ocupado = true;
          guardar.disabled = true;
          token.error('');
          try {
            await ctx.cambiarToken(token.entrada.value);
            ctx.avisar('Token cambiado.');
            cerrar('cambiado');
          } catch (fallo) {
            token.error(mensajeError(fallo));
            ocupado = false;
            guardar.disabled = false;
            token.entrada.focus();
          }
        },
      } },
      token.nodo,
      el('div', { clase: 'hoja-acciones' },
        boton('Cancelar', { variante: 'secundario', alPulsar: () => cerrar(undefined) }),
        guardar));
    },
  });
}

function seccionConexion(ctx) {
  const comprobacion = vista.comprobacion;
  return seccion('ajustes-conexion', 'Conexión',
    el('dl', { clase: 'datos' },
      el('div', { clase: 'dato' }, el('dt', { texto: 'Repositorio de datos' }), el('dd', { clase: 'dato-codigo', texto: ctx.conexion.repo }))),
    ctx.modoPruebas
      ? el('p', { clase: 'nota-pruebas' }, icono('info'), el('span', { texto: 'Modo de pruebas: se usa la API falsa del servidor local.' }))
      : null,
    comprobacion
      ? el('p', { clase: comprobacion.ok ? 'comprobacion comprobacion-ok' : 'comprobacion comprobacion-mal', role: 'status' },
        icono(comprobacion.ok ? 'visto' : 'aviso'),
        el('span', { texto: comprobacion.mensaje }))
      : null,
    el('div', { clase: 'ajustes-botones' },
      boton(vista.comprobando ? 'Comprobando…' : 'Comprobar', {
        variante: 'secundario',
        clave: 'conexion:comprobar',
        disabled: vista.comprobando,
        alPulsar: async () => {
          vista.comprobando = true;
          vista.comprobacion = null;
          ctx.repintar();
          const r = await ctx.comprobarConexion();
          vista.comprobando = false;
          let mensaje = r.mensaje;
          if (r.ok) mensaje = r.privado ? 'Todo en orden: el token puede leer y escribir.' : 'El token funciona, pero ojo: el repositorio es público.';
          vista.comprobacion = { ok: r.ok, mensaje };
          ctx.repintar();
        },
      }),
      boton('Cambiar token', { variante: 'secundario', clave: 'conexion:token', 'aria-haspopup': 'dialog', alPulsar: () => dialogoToken(ctx) }),
      boton(vista.desconectando ? 'Desconectando…' : 'Desconectar', {
        variante: 'peligro-suave',
        clave: 'conexion:desconectar',
        'aria-haspopup': 'dialog',
        disabled: vista.desconectando,
        alPulsar: async () => {
          const pendientes = ctx.almacen.hayPendientes();
          const seguro = await confirmar({
            titulo: '¿Desconectar este dispositivo?',
            texto: `Se borrarán de este dispositivo el token y la copia de tus datos. Lo que ya está sincronizado sigue a salvo en tu repositorio y podrás volver a conectar cuando quieras.${pendientes ? ' Antes intentaré enviar los cambios que aún no se han enviado.' : ''}`,
            aceptar: 'Desconectar',
            peligro: true,
          });
          if (!seguro) return;
          vista.comprobacion = null;
          vista.desconectando = true;
          ctx.repintar();
          let hecho = false;
          try {
            hecho = await ctx.desconectar();
          } finally {
            vista.desconectando = false;
          }
          if (hecho) return;
          ctx.repintar();
          const perder = await confirmar({
            titulo: 'Hay cambios sin enviar',
            texto: 'No he podido enviar tus últimos cambios al repositorio (puede que no haya conexión). Si desconectas ahora, se pierden. Puedes cancelar y probar más tarde.',
            aceptar: 'Desconectar y perderlos',
            peligro: true,
          });
          if (perder) await ctx.desconectar({ forzar: true });
        },
      })));
}

// ---------- instalar ----------

function seccionInstalar(ctx) {
  const { disponible, instalada } = ctx.instalacion;
  return seccion('ajustes-instalar', 'Instalar la app',
    instalada
      ? el('p', { clase: 'ajustes-texto', texto: 'Ya la estás usando como app instalada.' })
      : el('p', { clase: 'ajustes-texto', texto: 'Ponla en tu pantalla de inicio para abrirla como cualquier otra app, también sin conexión.' }),
    disponible
      ? boton('Instalar en este dispositivo', { variante: 'primario', icono: 'instalar', clave: 'instalar', alPulsar: () => ctx.instalacion.pedir() })
      : null,
    instalada ? null : el('ul', { clase: 'instrucciones' },
      el('li', {}, el('strong', { texto: 'iPhone o iPad: ' }), 'en Safari, pulsa Compartir y elige «Añadir a pantalla de inicio». Después tendrás que volver a pegar el token dentro de la app instalada: no comparte los datos con Safari.'),
      el('li', {}, el('strong', { texto: 'Android: ' }), 'en el menú del navegador, elige «Instalar aplicación» o «Añadir a pantalla de inicio».')));
}

// ---------- vista ----------

export function pintarAjustes(ctx) {
  const estado = ctx.estado;
  if (!estado) {
    return el('div', { clase: 'vacio' }, el('h3', { clase: 'vacio-titulo', texto: 'Aún no hay datos' }));
  }
  const config = estado.config;
  return el('div', { clase: 'vista-ajustes' },
    seccionHoras(ctx, config),
    seccionAsignaturas(ctx, config),
    seccionSync(ctx),
    seccionConexion(ctx),
    seccionInstalar(ctx));
}
