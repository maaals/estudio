// Ayudante de DOM de la interfaz: crear elementos, iconos SVG y dialogos accesibles.
// Todo el texto se inserta como nodos de texto (nunca innerHTML) y los estilos dinamicos van por
// CSSOM (style.setProperty), que la CSP permite.

import { ajustarPaso, textoHoras } from './modelo.js';

const ESPACIO_SVG = 'http://www.w3.org/2000/svg';

function anadir(nodo, hijos) {
  for (const hijo of hijos) {
    if (hijo === null || hijo === undefined || hijo === false || hijo === true) continue;
    if (Array.isArray(hijo)) anadir(nodo, hijo);
    else if (hijo instanceof Node) nodo.appendChild(hijo);
    else nodo.appendChild(document.createTextNode(String(hijo)));
  }
}

/**
 * Crea un elemento. Propiedades especiales: clase, texto, al ({ evento: funcion }),
 * vars ({ '--variable': valor }), clave (para conservar el foco al repintar). El resto son atributos.
 */
export function el(etiqueta, props, ...hijos) {
  const nodo = document.createElement(etiqueta);
  for (const [nombre, valor] of Object.entries(props ?? {})) {
    if (valor === null || valor === undefined || valor === false) continue;
    if (nombre === 'clase') nodo.className = valor;
    else if (nombre === 'texto') nodo.textContent = String(valor);
    else if (nombre === 'al') for (const [evento, fn] of Object.entries(valor)) nodo.addEventListener(evento, fn);
    else if (nombre === 'vars') for (const [variable, v] of Object.entries(valor)) nodo.style.setProperty(variable, v);
    else if (nombre === 'clave') nodo.dataset.clave = valor;
    else if (valor === true) nodo.setAttribute(nombre, '');
    else nodo.setAttribute(nombre, String(valor));
  }
  anadir(nodo, hijos);
  return nodo;
}

// ---------- iconos ----------

// Trazos sobre una rejilla de 24 × 24 (linea de 2, extremos redondos). c = circulo [cx, cy, r].
const ICONOS = {
  hoy: { d: ['M21.8 11.1V12a9.8 9.8 0 1 1-5.8-9', 'M22 4 12 14l-3-3'] },
  plan: { d: ['M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z', 'M16 2v4', 'M8 2v4', 'M3 10h18'] },
  asignaturas: { d: ['M4 19.5A2.5 2.5 0 0 1 6.5 17H20', 'M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z'] },
  ajustes: { d: ['M4 21v-7', 'M4 10V3', 'M12 21v-9', 'M12 8V3', 'M20 21v-5', 'M20 12V3', 'M1 14h6', 'M9 8h6', 'M17 16h6'] },
  visto: { d: ['M20 6 9 17l-5-5'] },
  derecha: { d: ['M9 18l6-6-6-6'] },
  izquierda: { d: ['M15 18l-6-6 6-6'] },
  aviso: { d: ['M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z', 'M12 9v4', 'M12 17h.01'] },
  info: { c: [[12, 12, 10]], d: ['M12 16v-4', 'M12 8h.01'] },
  error: { c: [[12, 12, 10]], d: ['M12 8v4', 'M12 16h.01'] },
  subir: { d: ['M12 19V5', 'M5 12l7-7 7 7'] },
  girar: { d: ['M23 4v6h-6', 'M1 20v-6h6', 'M3.5 9a9 9 0 0 1 14.9-3.4L23 10', 'M1 14l4.6 4.4A9 9 0 0 0 20.5 15'] },
  'sin-red': { d: ['M2 2l20 20', 'M22.6 16.9A5 5 0 0 0 18 10h-1.3a8 8 0 0 0-7.1-5.9', 'M5 5.3A8 8 0 0 0 9 20h9a5 5 0 0 0 1.7-.3'] },
  mas: { d: ['M12 5v14', 'M5 12h14'] },
  menos: { d: ['M5 12h14'] },
  papelera: { d: ['M3 6h18', 'M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6', 'M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2'] },
  reloj: { c: [[12, 12, 10]], d: ['M12 6v6l4 2'] },
  cerrar: { d: ['M18 6 6 18', 'M6 6l12 12'] },
  luna: { d: ['M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z'] },
  adelantar: { d: ['M13 19l9-7-9-7v14z', 'M2 19l9-7-9-7v14z'] },
  deshacer: { d: ['M3 7v6h6', 'M21 17a9 9 0 0 0-15-6.7L3 13'] },
  enlace: { d: ['M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6', 'M15 3h6v6', 'M10 14 21 3'] },
  examen: { d: ['M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z', 'M4 22v-7'] },
  instalar: { d: ['M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4', 'M7 10l5 5 5-5', 'M12 15V3'] },
  lapiz: { d: ['M12 20h9', 'M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z'] },
  estrella: { d: ['M12 2l3.1 6.3 6.9 1-5 4.9 1.2 6.8-6.2-3.2-6.2 3.2L7 14.2 2 9.3l6.9-1z'] },
  nota: { d: ['M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z'] },
  llave: { c: [[7.5, 15.5, 4.5]], d: ['M10.7 12.3 21 2', 'M16 7l3 3', 'M19 4l2 2'] },
  abajo: { d: ['M6 9l6 6 6-6'] },
};

/** Icono SVG decorativo (aria-hidden). */
export function icono(nombre, clase = '') {
  const svg = document.createElementNS(ESPACIO_SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', clase === '' ? 'icono' : `icono ${clase}`);
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const forma = ICONOS[nombre] ?? ICONOS.info;
  for (const [cx, cy, r] of forma.c ?? []) {
    const circulo = document.createElementNS(ESPACIO_SVG, 'circle');
    circulo.setAttribute('cx', cx);
    circulo.setAttribute('cy', cy);
    circulo.setAttribute('r', r);
    svg.appendChild(circulo);
  }
  for (const d of forma.d ?? []) {
    const trazo = document.createElementNS(ESPACIO_SVG, 'path');
    trazo.setAttribute('d', d);
    svg.appendChild(trazo);
  }
  return svg;
}

/** Anillo de progreso (0–1) con un texto dentro. */
export function anillo(fraccion, etiqueta) {
  const radio = 42;
  const largo = 2 * Math.PI * radio;
  const svg = document.createElementNS(ESPACIO_SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 100 100');
  svg.setAttribute('class', 'anillo-svg');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const circulo = (clase) => {
    const c = document.createElementNS(ESPACIO_SVG, 'circle');
    c.setAttribute('cx', 50);
    c.setAttribute('cy', 50);
    c.setAttribute('r', radio);
    c.setAttribute('class', clase);
    svg.appendChild(c);
    return c;
  };
  circulo('anillo-fondo');
  const f = Math.min(1, Math.max(0, fraccion));
  if (f > 0) {
    const avance = circulo('anillo-avance');
    avance.setAttribute('stroke-dasharray', `${(largo * f).toFixed(2)} ${largo.toFixed(2)}`);
    avance.setAttribute('transform', 'rotate(-90 50 50)');
  }
  return el('div', { clase: f >= 1 ? 'anillo anillo-completo' : 'anillo' }, svg, el('span', { clase: 'anillo-texto', texto: etiqueta }));
}

// ---------- piezas comunes ----------

/** Boton con icono opcional. variante: 'primario' | 'secundario' | 'suave' | 'peligro' | 'texto'. */
export function boton(texto, { variante = 'secundario', icono: nombreIcono = null, alPulsar, clave, clase = '', ...atributos } = {}) {
  return el('button', {
    type: 'button',
    clase: `boton boton-${variante}${clase === '' ? '' : ` ${clase}`}`,
    clave,
    al: alPulsar ? { click: alPulsar } : null,
    ...atributos,
  }, nombreIcono ? icono(nombreIcono) : null, el('span', { texto }));
}

/** Boton redondo solo con icono (necesita etiqueta accesible). */
export function botonIcono(nombreIcono, etiqueta, { alPulsar, clave, clase = '', ...atributos } = {}) {
  return el('button', {
    type: 'button',
    clase: `boton-icono${clase === '' ? '' : ` ${clase}`}`,
    'aria-label': etiqueta,
    title: etiqueta,
    clave,
    al: alPulsar ? { click: alPulsar } : null,
    ...atributos,
  }, icono(nombreIcono));
}

/** Etiqueta de estado. tono: 'bien' | 'aviso' | 'mal' | 'neutro'. */
export function etiqueta(texto, tono = 'neutro') {
  return el('span', { clase: `etiqueta etiqueta-${tono}`, texto });
}

/** Barra de progreso accesible. */
export function barra(valor, maximo, textoAccesible) {
  const fraccion = maximo > 0 ? Math.min(1, Math.max(0, valor / maximo)) : 0;
  const relleno = el('span', { clase: 'barra-relleno' });
  relleno.style.setProperty('--avance', `${(fraccion * 100).toFixed(1)}%`);
  return el('div', {
    clase: 'barra',
    role: 'progressbar',
    'aria-valuemin': 0,
    'aria-valuemax': 100,
    'aria-valuenow': Math.round(fraccion * 100),
    'aria-label': textoAccesible,
  }, relleno);
}

/**
 * Selector de horas en pasos de 0,5 con botones − y +.
 * Devuelve { nodo, valor() }. alCambiar(valor) se llama en cada pulsacion.
 */
export function selectorHoras({ valor, min = 0, max = 16, paso = 0.5, etiqueta: nombre, clave = 'horas', alCambiar = null }) {
  let actual = ajustarPaso(valor, 0, min, max);
  const salida = el('output', { clase: 'selector-valor', 'aria-live': 'polite', texto: textoHoras(actual) });
  const menos = botonIcono('menos', `Menos horas: ${nombre}`, { clave: `${clave}:menos`, clase: 'selector-boton' });
  const mas = botonIcono('mas', `Más horas: ${nombre}`, { clave: `${clave}:mas`, clase: 'selector-boton' });
  const refrescar = () => {
    salida.textContent = textoHoras(actual);
    menos.disabled = actual <= min;
    mas.disabled = actual >= max;
  };
  const mover = (delta) => {
    const nuevo = ajustarPaso(actual, delta, min, max);
    if (nuevo === actual) return;
    actual = nuevo;
    refrescar();
    if (alCambiar) alCambiar(actual);
  };
  menos.addEventListener('click', () => mover(-paso));
  mas.addEventListener('click', () => mover(paso));
  refrescar();
  const nodo = el('div', { clase: 'selector', role: 'group', 'aria-label': nombre }, menos, salida, mas);
  return { nodo, valor: () => actual };
}

// ---------- dialogos ----------

let contadorDialogos = 0;

// Mientras hay un dialogo abierto, la pagina de detras no se desplaza.
function bloquearFondo() {
  document.documentElement.classList.toggle('con-dialogo', document.querySelector('dialog[open]') !== null);
}

// Arrastrar o girar la rueda sobre el velo (fuera de la hoja) no mueve lo de detras.
function frenarFondo(evento) {
  if (evento.target === evento.currentTarget && evento.cancelable) evento.preventDefault();
}

/**
 * Abre un dialogo modal (<dialog>). `construir(cerrar)` devuelve el contenido; cerrar(valor)
 * lo cierra. Devuelve una promesa con el valor de cierre (undefined si se descarta).
 */
export function abrirDialogo({ titulo, construir, clase = '' }) {
  return new Promise((resolver) => {
    contadorDialogos += 1;
    const idTitulo = `dialogo-titulo-${contadorDialogos}`;
    let resultado;
    // Quien tenia el foco al abrir: si la vista se repinta mientras el dialogo esta abierto, ese
    // nodo ya no existe al cerrar y el foco se devuelve a su sustituto (misma data-clave).
    const origen = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const claveOrigen = origen?.dataset.clave;
    const dialogo = el('dialog', { clase: `hoja${clase === '' ? '' : ` ${clase}`}`, 'aria-labelledby': idTitulo });
    const cerrar = (valor) => {
      resultado = valor;
      if (dialogo.open) dialogo.close();
    };
    const cabecera = el('div', { clase: 'hoja-cabecera' },
      // El foco inicial va al titulo (lo lee el lector de pantalla) y no al boton de cerrar.
      el('h2', { id: idTitulo, clase: 'hoja-titulo', texto: titulo, tabindex: '-1', autofocus: true }),
      botonIcono('cerrar', 'Cerrar', { alPulsar: () => cerrar(undefined), clase: 'hoja-cerrar' }));
    const cuerpo = el('div', { clase: 'hoja-cuerpo' }, construir(cerrar));
    dialogo.append(cabecera, cuerpo);
    // Pulsar fuera de la hoja la cierra.
    dialogo.addEventListener('click', (evento) => {
      if (evento.target === dialogo) cerrar(undefined);
    });
    dialogo.addEventListener('touchmove', frenarFondo, { passive: false });
    dialogo.addEventListener('wheel', frenarFondo, { passive: false });
    dialogo.addEventListener('close', () => {
      dialogo.remove();
      bloquearFondo();
      if (claveOrigen && !origen.isConnected && !document.querySelector('dialog[open]')) {
        for (const candidato of document.querySelectorAll('[data-clave]')) {
          if (candidato.dataset.clave === claveOrigen && !candidato.disabled) {
            candidato.focus({ preventScroll: true });
            break;
          }
        }
      }
      resolver(resultado);
    });
    document.body.appendChild(dialogo);
    dialogo.showModal();
    bloquearFondo();
  });
}

/** Pregunta de si o no. → Promise<boolean> */
export function confirmar({ titulo, texto, aceptar = 'Aceptar', cancelar = 'Cancelar', peligro = false }) {
  return abrirDialogo({
    titulo,
    construir: (cerrar) => [
      texto ? el('p', { clase: 'hoja-texto', texto }) : null,
      el('div', { clase: 'hoja-acciones' },
        boton(cancelar, { variante: 'secundario', alPulsar: () => cerrar(false) }),
        boton(aceptar, { variante: peligro ? 'peligro' : 'primario', alPulsar: () => cerrar(true) })),
    ],
  }).then((valor) => valor === true);
}

/** Cierra todos los dialogos abiertos (al cambiar de pantalla). */
export function cerrarDialogos() {
  for (const dialogo of document.querySelectorAll('dialog[open]')) dialogo.close();
}

/**
 * Campo de formulario con su etiqueta, una ayuda opcional y su propio mensaje de error.
 * Devuelve { nodo, entrada, error(texto) }: error('…') muestra el mensaje bajo el campo y lo
 * asocia a la entrada (aria-invalid y aria-describedby); error('') lo quita. Al escribir se quita solo.
 */
export function campo({ id, etiqueta: nombre, ayuda = null, ...atributos }) {
  const idAyuda = ayuda ? `${id}-ayuda` : null;
  const idError = `${id}-error`;
  const entrada = el('input', { id, clase: 'campo-entrada', ...atributos, 'aria-describedby': idAyuda });
  const mensaje = el('p', { id: idError, clase: 'campo-error', role: 'alert', hidden: true });
  const error = (texto) => {
    const hay = typeof texto === 'string' && texto !== '';
    mensaje.textContent = hay ? texto : '';
    mensaje.hidden = !hay;
    const descrito = [hay ? idError : null, idAyuda].filter(Boolean).join(' ');
    if (hay) entrada.setAttribute('aria-invalid', 'true');
    else entrada.removeAttribute('aria-invalid');
    if (descrito === '') entrada.removeAttribute('aria-describedby');
    else entrada.setAttribute('aria-describedby', descrito);
  };
  entrada.addEventListener('input', () => {
    if (!mensaje.hidden) error('');
  });
  const nodo = el('div', { clase: 'campo' },
    el('label', { for: id, clase: 'campo-etiqueta', texto: nombre }),
    entrada,
    mensaje,
    ayuda ? el('p', { id: idAyuda, clase: 'campo-ayuda', texto: ayuda }) : null);
  return { nodo, entrada, error };
}

/** Mensaje de error de un formulario (role=alert). Devuelve { nodo, poner(texto) }. */
export function zonaError() {
  const nodo = el('p', { clase: 'error-formulario', role: 'alert', hidden: true });
  return {
    nodo,
    poner(texto) {
      nodo.textContent = texto ?? '';
      nodo.hidden = !texto;
    },
  };
}
