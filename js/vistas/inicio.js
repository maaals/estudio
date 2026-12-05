// Pantallas previas a la app: conexion con el repositorio de datos, carga, alta inicial y
// «no se han podido leer tus datos».

import { diasEntre, formatear, sumarDias } from '../fechas.js';
import { planesSinAsignatura, sugerenciasDePlanes } from './ajustes.js';
import { boton, botonIcono, campo, confirmar, el, icono, selectorHoras, zonaError } from './dom.js';
import {
  ENLACE_TOKEN, errorAsignatura, HORAS_POR_DEFECTO, limpiarId, MAX_DIAS_EXAMEN, mensajeError, repoPropuesto, textoFaltan,
  validarHoras,
} from './modelo.js';

// ---------- cargando ----------

export function pintarCargando() {
  return el('div', { clase: 'cargando', role: 'status' },
    el('span', { clase: 'cargando-rueda' }, icono('girar')),
    el('p', { texto: 'Cargando tus datos…' }));
}

// ---------- conexion ----------

function paso(numero, ...contenido) {
  return el('li', { clase: 'paso' },
    el('span', { clase: 'paso-numero', 'aria-hidden': 'true', texto: numero }),
    el('p', { clase: 'paso-texto' }, ...contenido));
}

export function pintarConexion(ctx) {
  const error = zonaError();
  if (ctx.errorConexion) error.poner(mensajeError(ctx.errorConexion));

  const repo = campo({
    id: 'conexion-repo',
    etiqueta: 'Repositorio de datos',
    ayuda: 'El repositorio privado donde se guardan tus planes y tu progreso, con la forma «usuario/repositorio».',
    type: 'text',
    name: 'repo',
    value: repoPropuesto(ctx.anfitrion),
    placeholder: 'usuario/estudio-datos',
    autocomplete: 'off',
    autocapitalize: 'none',
    autocorrect: 'off',
    spellcheck: 'false',
    inputmode: 'url',
    required: true,
  });
  const token = campo({
    id: 'conexion-token',
    etiqueta: 'Token de acceso',
    // En GitHub Pages el almacenamiento es de toda la direccion <usuario>.github.io, no de la app.
    ayuda: 'Se guarda en este dispositivo y solo se envía a GitHub. Otras páginas que publiques en tu misma dirección de GitHub Pages podrían leerlo: usa un token limitado a tu repositorio de datos y con caducidad.',
    type: 'password',
    name: 'token',
    autocomplete: 'off',
    autocapitalize: 'none',
    autocorrect: 'off',
    spellcheck: 'false',
    required: true,
  });
  const enviar = boton('Conectar', { variante: 'primario', type: 'submit', clase: 'boton-ancho' });

  let ocupado = false;
  const intentar = async (aceptarPublico) => {
    if (ocupado) return;
    error.poner('');
    repo.error('');
    token.error('');
    if (repo.entrada.value.trim() === '') {
      repo.error('Escribe el repositorio de datos («usuario/repositorio»).');
      repo.entrada.focus();
      return;
    }
    if (token.entrada.value.trim() === '') {
      token.error('Pega el token de acceso.');
      token.entrada.focus();
      return;
    }
    ocupado = true;
    enviar.disabled = true;
    enviar.lastChild.textContent = 'Conectando…';
    try {
      await ctx.conectar({ repo: repo.entrada.value, token: token.entrada.value, aceptarPublico });
    } catch (fallo) {
      ocupado = false;
      enviar.disabled = false;
      enviar.lastChild.textContent = 'Conectar';
      if (fallo?.tipo === 'publico') {
        const seguir = await confirmar({
          titulo: 'Ese repositorio es público',
          texto: 'Cualquiera podría ver tus planes y tu progreso. Lo recomendable es que el repositorio de datos sea privado. ¿Quieres conectar de todas formas?',
          aceptar: 'Conectar igualmente',
          cancelar: 'Cancelar',
          peligro: true,
        });
        if (seguir) await intentar(true);
        return;
      }
      // El mensaje va junto al campo que hay que corregir.
      if (fallo?.tipo === 'auth' || fallo?.tipo === 'solo-lectura') {
        token.error(mensajeError(fallo));
        token.entrada.focus();
      } else if (fallo?.tipo === 'no-encontrado' || fallo?.tipo === 'repo') {
        repo.error(mensajeError(fallo));
        repo.entrada.focus();
      } else error.poner(mensajeError(fallo));
    }
  };

  const formulario = el('form', { clase: 'tarjeta formulario', novalidate: true, al: {
    submit: (evento) => {
      evento.preventDefault();
      intentar(false);
    },
  } }, repo.nodo, token.nodo, error.nodo, enviar);

  return el('div', { clase: 'inicio' },
    el('header', { clase: 'inicio-cabecera' },
      el('img', { clase: 'inicio-icono', src: './icons/icon-192.png', alt: '', width: 72, height: 72 }),
      el('h2', { clase: 'inicio-titulo', texto: 'Conecta tus datos' }),
      el('p', { clase: 'inicio-texto', texto: 'Tu plan de estudio vive en un repositorio privado de GitHub. Para que la app pueda leerlo y guardar tu progreso necesita un token de acceso.' })),
    // En iOS la app instalada no comparte el almacenamiento con Safari: hay que conectar desde ella.
    ctx.instalacion?.instalada === true
      ? null
      : el('p', { clase: 'nota-pruebas' }, icono('info'), el('span', { texto: 'En iPhone o iPad, instala primero la app (en Safari: Compartir → «Añadir a pantalla de inicio») y conecta desde la app ya instalada: no comparte los datos con Safari.' })),
    ctx.modoPruebas
      ? el('p', { clase: 'nota-pruebas' }, icono('info'), el('span', { texto: 'Modo de pruebas: estás en local, se usa la API falsa del servidor de desarrollo y vale cualquier token.' }))
      : null,
    el('section', { clase: 'tarjeta', 'aria-labelledby': 'pasos-titulo' },
      el('h3', { id: 'pasos-titulo', clase: 'tarjeta-titulo', texto: 'Cómo crear el token' }),
      el('ol', { clase: 'pasos' },
        paso('1', 'Abre ',
          el('a', { href: ENLACE_TOKEN, target: '_blank', rel: 'noopener noreferrer', clase: 'enlace' },
            'la página de GitHub para crear un token de acceso detallado', icono('enlace')),
          ' («fine-grained»), ponle un nombre y elige cuándo caduca.'),
        paso('2', 'En «Repository access» elige «Only select repositories» y marca ', el('strong', { texto: 'solo' }), ' tu repositorio de datos.'),
        paso('3', 'En «Permissions» → «Repository permissions», pon «Contents» en ', el('strong', { texto: '«Read and write»' }), '. Genera el token y pégalo aquí abajo.'))),
    formulario);
}

// ---------- no se han podido leer los datos ----------

export function pintarErrorLectura(ctx) {
  const error = ctx.ultimoResultado?.error ?? null;
  let ocupado = false;
  const reintentar = boton('Reintentar', {
    variante: 'primario',
    icono: 'girar',
    alPulsar: async () => {
      if (ocupado) return;
      ocupado = true;
      reintentar.disabled = true;
      await ctx.sincronizar();
      ocupado = false;
      reintentar.disabled = false;
    },
  });
  return el('div', { clase: 'vacio' },
    el('span', { clase: 'vacio-icono vacio-icono-aviso' }, icono('sin-red')),
    el('h2', { clase: 'vacio-titulo', texto: 'No se han podido leer tus datos' }),
    el('p', { clase: 'vacio-texto', texto: error ? mensajeError(error) : 'No he conseguido leer el repositorio. Vuelve a intentarlo dentro de un momento.' }),
    el('p', { clase: 'vacio-texto', texto: `Repositorio: ${ctx.conexion?.repo ?? ''}` }),
    el('div', { clase: 'vacio-acciones' },
      reintentar,
      boton('Cambiar la conexión', {
        variante: 'texto',
        alPulsar: async () => {
          const seguro = await confirmar({
            titulo: '¿Cambiar la conexión?',
            texto: 'Se borrarán de este dispositivo el token y los datos guardados, y tendrás que conectar de nuevo.',
            aceptar: 'Cambiar',
          });
          if (seguro) ctx.desconectar({ forzar: true });
        },
      })));
}

// ---------- alta inicial ----------

// Borrador del alta. Vive fuera de la pantalla para que no se pierda si hay que volver a pintarla
// (por ejemplo, tras un fallo de red a mitad). Es de un repositorio concreto: con otro, se vacia.
const borrador = { repo: null, asignaturas: [], horasMin: HORAS_POR_DEFECTO.horasMin, horasMax: HORAS_POR_DEFECTO.horasMax, id: '', examen: '' };

function vaciarBorrador(repo = null) {
  borrador.repo = repo;
  borrador.asignaturas = [];
  borrador.horasMin = HORAS_POR_DEFECTO.horasMin;
  borrador.horasMax = HORAS_POR_DEFECTO.horasMax;
  borrador.id = '';
  borrador.examen = '';
}

export function pintarAlta(ctx) {
  const repo = ctx.conexion?.repo ?? '';
  if (borrador.repo !== repo) vaciarBorrador(repo);
  const ilegible = ctx.almacen?.remotoIlegible?.() === true;
  const lista = el('ul', { clase: 'lista-simple', 'aria-label': 'Asignaturas añadidas' });
  const errorHoras = zonaError();
  const empezar = boton('Empezar', { variante: 'primario', clase: 'boton-ancho' });

  const id = campo({
    id: 'alta-id',
    etiqueta: 'Identificador',
    ayuda: 'El nombre corto que usa su profesor (el del archivo de su plan), por ejemplo AAA.',
    type: 'text',
    value: borrador.id === '' ? null : borrador.id,
    autocomplete: 'off',
    autocapitalize: 'characters',
    autocorrect: 'off',
    spellcheck: 'false',
    maxlength: 40,
  });
  const examen = campo({
    id: 'alta-examen',
    etiqueta: 'Fecha del examen',
    type: 'date',
    value: borrador.examen === '' ? null : borrador.examen,
    min: sumarDias(ctx.hoy, 1),
    max: sumarDias(ctx.hoy, MAX_DIAS_EXAMEN),
  });
  id.entrada.addEventListener('input', () => { borrador.id = id.entrada.value; });
  examen.entrada.addEventListener('input', () => { borrador.examen = examen.entrada.value; });

  const zonaSugerencias = el('div', { clase: 'sugerencias-zona' });
  const refrescar = () => {
    lista.replaceChildren(...borrador.asignaturas.map((a, i) => el('li', { clase: 'fila' },
      el('div', { clase: 'fila-texto' },
        el('strong', { texto: a.id }),
        el('span', { clase: 'fila-secundario', texto: `Examen el ${formatear(a.examen, 'largo')} · ${textoFaltan(diasEntre(ctx.hoy, a.examen)).toLocaleLowerCase('es')}` })),
      botonIcono('papelera', `Quitar ${a.id}`, {
        alPulsar: () => {
          borrador.asignaturas.splice(i, 1);
          refrescar();
          id.entrada.focus();
        },
      }))));
    lista.hidden = borrador.asignaturas.length === 0;
    // Los planes que ya estan en el repositorio se proponen: asi el identificador coincide seguro.
    const sugerencias = sugerenciasDePlanes(planesSinAsignatura(ctx, borrador.asignaturas.map((a) => a.id)), (elegido) => {
      id.entrada.value = elegido;
      borrador.id = elegido;
      id.error('');
      examen.entrada.focus();
    });
    zonaSugerencias.replaceChildren(...(sugerencias ? [sugerencias] : []));
  };

  // Pasa a la lista lo escrito en el formulario. → true si se ha anadido.
  const anadir = () => {
    const nueva = { id: limpiarId(id.entrada.value), examen: examen.entrada.value };
    const fallo = errorAsignatura(nueva, borrador.asignaturas.map((a) => a.id), ctx.hoy, Object.keys(ctx.planes ?? {}));
    id.error(fallo?.campo === 'id' ? fallo.mensaje : '');
    examen.error(fallo?.campo === 'examen' ? fallo.mensaje : '');
    if (fallo) {
      (fallo.campo === 'id' ? id : examen).entrada.focus();
      return false;
    }
    borrador.asignaturas.push(nueva);
    id.entrada.value = '';
    examen.entrada.value = '';
    borrador.id = '';
    borrador.examen = '';
    refrescar();
    return true;
  };

  const minimo = selectorHoras({
    valor: borrador.horasMin, min: 0, max: 16, etiqueta: 'Mínimo de horas al día', clave: 'alta-min',
    alCambiar: (v) => { borrador.horasMin = v; },
  });
  const maximo = selectorHoras({
    valor: borrador.horasMax, min: 0.5, max: 16, etiqueta: 'Máximo de horas al día', clave: 'alta-max',
    alCambiar: (v) => { borrador.horasMax = v; },
  });

  let ocupado = false;
  empezar.addEventListener('click', async () => {
    if (ocupado) return;
    // Una asignatura escrita pero sin anadir tambien cuenta: se anade (o se dice que le falta).
    const aMedias = limpiarId(id.entrada.value) !== '' || examen.entrada.value !== '';
    if (aMedias && !anadir()) return;
    if (borrador.asignaturas.length === 0) {
      id.error('Añade al menos una asignatura, con la fecha de su examen.');
      id.entrada.focus();
      return;
    }
    const fallo = validarHoras({ horasMin: borrador.horasMin, horasMax: borrador.horasMax, horasDiaExamen: HORAS_POR_DEFECTO.horasDiaExamen });
    errorHoras.poner(fallo ?? '');
    if (fallo) return;
    if (ilegible) {
      ocupado = true;
      const seguir = await confirmar({
        titulo: '¿Empezar de cero?',
        texto: 'En tu repositorio ya hay un archivo de datos (app.json), pero está dañado y no se puede leer. Si sigues, se sustituye por uno nuevo; el anterior solo quedará en el historial del repositorio.',
        aceptar: 'Empezar de cero',
        peligro: true,
      });
      ocupado = false;
      if (!seguir) return;
    }
    const asignaturas = borrador.asignaturas.map((a) => ({ id: a.id, examen: a.examen }));
    const { horasMin, horasMax } = borrador;
    vaciarBorrador();
    ctx.acciones.altaInicial({ asignaturas, horasMin, horasMax, horasDiaExamen: HORAS_POR_DEFECTO.horasDiaExamen });
    ctx.navegar('#hoy');
  });

  refrescar();

  return el('div', { clase: 'inicio' },
    el('header', { clase: 'inicio-cabecera' },
      el('h2', { clase: 'inicio-titulo', texto: 'Vamos a preparar tu plan' }),
      el('p', { clase: 'inicio-texto', texto: ilegible
        ? 'Dime qué asignaturas tienes y cuándo son los exámenes; el resto lo podrás cambiar después en Ajustes.'
        : 'Todavía no hay datos en tu repositorio. Dime qué asignaturas tienes y cuándo son los exámenes; el resto lo podrás cambiar después en Ajustes.' })),
    ilegible
      ? el('div', { clase: 'aviso aviso-aviso aviso-bloque', role: 'note' },
        icono('aviso'),
        el('div', { clase: 'aviso-cuerpo' },
          el('p', { clase: 'aviso-titulo', texto: 'Ya hay un archivo de datos, pero no se puede leer' }),
          el('p', { clase: 'aviso-texto', texto: 'En tu repositorio existe app.json, pero está dañado. Si ya usabas la app en otro dispositivo, no sigas: recupera antes ese archivo desde el historial del repositorio. Si empiezas aquí, se sustituye por uno nuevo.' })))
      : null,
    el('section', { clase: 'tarjeta', 'aria-labelledby': 'alta-asignaturas' },
      el('h3', { id: 'alta-asignaturas', clase: 'tarjeta-titulo', texto: 'Tus asignaturas' }),
      lista,
      el('form', { clase: 'formulario', novalidate: true, al: {
        submit: (evento) => {
          evento.preventDefault();
          if (anadir()) id.entrada.focus();
        },
      } },
      el('div', { clase: 'campos-dos' }, id.nodo, examen.nodo),
      zonaSugerencias,
      boton('Añadir asignatura', { variante: 'secundario', icono: 'mas', type: 'submit' }))),
    el('section', { clase: 'tarjeta', 'aria-labelledby': 'alta-horas' },
      el('h3', { id: 'alta-horas', clase: 'tarjeta-titulo', texto: 'Cuánto estudias al día' }),
      el('div', { clase: 'ajuste' },
        el('div', { clase: 'ajuste-texto' }, el('span', { clase: 'ajuste-nombre', texto: 'Mínimo' }), el('span', { clase: 'ajuste-ayuda', texto: 'Lo que estudias un día normal.' })),
        minimo.nodo),
      el('div', { clase: 'ajuste' },
        el('div', { clase: 'ajuste-texto' }, el('span', { clase: 'ajuste-nombre', texto: 'Máximo' }), el('span', { clase: 'ajuste-ayuda', texto: 'Tu tope cuando el plan aprieta.' })),
        maximo.nodo),
      errorHoras.nodo),
    empezar);
}
