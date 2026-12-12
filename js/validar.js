// Validacion y normalizacion del plan.json que escribe el profesor (un modelo de lenguaje).
// Tolerante con lo inofensivo (va a `avisos`) y explicito con lo que hay que corregir (`errores`).
// Modulo puro: sin DOM, sin red, sin reloj. validarPlan y validarTextoPlan nunca lanzan.

export const TIPOS = Object.freeze(['teoria', 'practica', 'repaso', 'simulacro', 'entrega', 'otro']);
export const ESTADOS = Object.freeze(['pendiente', 'hecha']);
export const LIMITES = Object.freeze({
  tareas: 400,
  titulo: 200,
  notas: 2000,
  tema: 100,
  nombre: 200,
  horas: 40,
  idTarea: 100,
  idAsignatura: 40,
  ventana: 365,
  mensajes: 60,
});

const RE_ID_TAREA = /^[a-z0-9][a-z0-9-]*$/;
const RE_ID_ASIGNATURA = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
// Fecha sola, o fecha y hora con segundos, decimales y zona opcionales. Entre fecha y hora vale «T»
// o espacios; antes de la zona, espacios. Grupos: fecha, hh, mm, ss, decimales, zona, signo, zh, zm.
const RE_ACTUALIZADO =
  /^(\d{4}-\d{2}-\d{2})(?:(?:T|[ \t]+)(\d{2}):(\d{2})(?::(\d{2})(?:[.,](\d+))?)?[ \t]*(Z|([+-])(\d{2}):?(\d{2}))?)?$/i;
const DESFASE_MAXIMO_MIN = 14 * 60; // la zona horaria mas adelantada que existe es +14:00
const RE_HORAS_TEXTO = /^(\d+(?:[.,]\d+)?)\s*(?:h|hs|horas?)?\.?$/i;

const CAMPOS_PLAN = new Set(['version', 'asignatura', 'nombre', 'actualizado', 'notas', 'tareas']);
const CAMPOS_TAREA = new Set([
  'id', 'titulo', 'título', 'tema', 'tipo', 'horas', 'estado',
  'ventana_final_dias', 'ventanaFinalDias', 'notas',
]);
const SINONIMOS_ESTADO = new Map([
  ['pendiente', 'pendiente'], ['por hacer', 'pendiente'], ['pending', 'pendiente'],
  ['hecha', 'hecha'], ['hecho', 'hecha'], ['completada', 'hecha'], ['completado', 'hecha'],
  ['terminada', 'hecha'], ['terminado', 'hecha'], ['done', 'hecha'],
  // progreso.json llama «en-curso» a las empezadas: si el profesor lo copia, la tarea sigue pendiente
  ['en-curso', 'pendiente'], ['en curso', 'pendiente'], ['en progreso', 'pendiente'],
  ['a medias', 'pendiente'], ['in progress', 'pendiente'], ['in-progress', 'pendiente'],
]);

// ---------- utilidades compartidas (tambien las usa estado.js) ----------

// Una clave es segura si no coincide con nada heredado de Object.prototype
// (__proto__, constructor, toString…), para poder usarla en objetos-mapa.
export function esClaveSegura(clave) {
  return typeof clave === 'string' && clave !== '' && clave !== 'prototype' && !(clave in Object.prototype);
}

export function esIdTarea(s) {
  return typeof s === 'string' && s.length <= LIMITES.idTarea && RE_ID_TAREA.test(s) && esClaveSegura(s);
}

export function esIdAsignatura(s) {
  return typeof s === 'string' && s.length <= LIMITES.idAsignatura && RE_ID_ASIGNATURA.test(s) && esClaveSegura(s);
}

// 'YYYY-MM-DD' de un dia que existe. Sin Date: no depende de la zona horaria.
export function esFechaReal(s) {
  if (typeof s !== 'string') return false;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const anio = Number(m[1]);
  const mes = Number(m[2]);
  const dia = Number(m[3]);
  if (mes < 1 || mes > 12 || dia < 1) return false;
  const bisiesto = (anio % 4 === 0 && anio % 100 !== 0) || anio % 400 === 0;
  return dia <= [31, bisiesto ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mes - 1];
}

// Propone un id valido a partir de un texto cualquiera ('Tema 1: Teoría' → 'tema-1-teoria').
export function sugerirId(texto) {
  if (typeof texto !== 'string' && typeof texto !== 'number') return null;
  const id = sinTildes(String(texto).toLowerCase())
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, LIMITES.idTarea)
    .replace(/-+$/, '');
  return esIdTarea(id) ? id : null;
}

// ---------- utilidades internas ----------

function esObjeto(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function propia(obj, clave) {
  return Object.hasOwn(obj, clave) ? obj[clave] : undefined;
}

function sinTildes(s) {
  return s.normalize('NFD').replace(/\p{M}+/gu, '');
}

function recortar(s, max) {
  if (s.length <= max) return s;
  let corte = max;
  const c = s.charCodeAt(corte - 1);
  if (c >= 0xd800 && c <= 0xdbff) corte -= 1; // no partir un par sustituto
  return s.slice(0, corte).trimEnd();
}

// Describe un valor para un mensaje, sin riesgo de lanzar ni de alargarse.
function mostrar(v) {
  let t;
  if (typeof v === 'string') t = JSON.stringify(v);
  else if (v === undefined) t = 'nada';
  else if (v === null || typeof v === 'number' || typeof v === 'boolean') t = String(v);
  else if (Array.isArray(v)) t = 'una lista';
  else if (typeof v === 'object') t = 'un objeto';
  else t = `un valor de tipo ${typeof v}`;
  return t.length > 60 ? `${t.slice(0, 57)}…` : t;
}

function mayuscula(s) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

// Compone «<donde>: <texto>» o, sin contexto, el texto con mayuscula inicial.
function frase(donde, texto) {
  return donde ? `${donde}: ${texto}` : mayuscula(texto);
}

function limitar(lista, nombre) {
  if (lista.length <= LIMITES.mensajes) return lista;
  const resto = lista.length - LIMITES.mensajes;
  return [...lista.slice(0, LIMITES.mensajes), `… y ${resto} ${nombre} más del mismo estilo.`];
}

// Campo de texto opcional: devuelve '' si falta. Nunca genera errores, solo avisos.
function leerTexto(valor, campo, max, donde, avisos) {
  if (valor === undefined || valor === null) return '';
  let s;
  if (typeof valor === 'string') {
    s = valor;
  } else if (typeof valor === 'number' || typeof valor === 'boolean') {
    s = String(valor);
    avisos.push(frase(donde, `el campo "${campo}" debería ser un texto entre comillas; se ha leído como "${s}".`));
  } else {
    avisos.push(frase(donde, `el campo "${campo}" debería ser un texto y es ${mostrar(valor)}; se ignora.`));
    return '';
  }
  s = s.trim();
  if (s.length > max) {
    avisos.push(frase(donde, `el campo "${campo}" tiene ${s.length} caracteres y el máximo es ${max}; se ha recortado.`));
    s = recortar(s, max);
  }
  return s;
}

function etiquetaTarea(indice, id, titulo) {
  const base = `Tarea ${indice + 1} (tareas[${indice}]`;
  if (typeof id === 'string' && id.trim() !== '') return `${base}, id «${recortar(id.trim(), 60)}»)`;
  if (typeof id === 'number') return `${base}, id «${id}»)`;
  if (typeof titulo === 'string' && titulo.trim() !== '') return `${base}, «${recortar(titulo.trim(), 40)}»)`;
  return `${base})`;
}

// ---------- campos de una tarea ----------

function leerId(t, indice, donde, vistos, errores, avisos) {
  let id = propia(t, 'id');
  if (typeof id === 'number' && Number.isInteger(id) && id >= 0) {
    id = String(id);
    avisos.push(`${donde}: el campo "id" es un número; se ha leído como el texto "${id}". Escríbelo entre comillas.`);
  }
  const pista = (origen) => {
    const s = sugerirId(origen);
    return s ? ` Por ejemplo: "${s}".` : '';
  };
  if (id === undefined || id === null || (typeof id === 'string' && id.trim() === '')) {
    errores.push(
      `${donde}: falta el campo "id". Ponle un id único y estable, solo con minúsculas, números y guiones.` +
        pista(propia(t, 'titulo')),
    );
    return null;
  }
  if (typeof id !== 'string') {
    errores.push(`${donde}: el campo "id" debe ser un texto (minúsculas, números y guiones) y es ${mostrar(id)}.`);
    return null;
  }
  if (id !== id.trim()) {
    id = id.trim();
    avisos.push(`${donde}: el campo "id" tenía espacios al principio o al final; se han quitado.`);
  }
  if (!RE_ID_TAREA.test(id)) {
    errores.push(
      `${donde}: el campo "id" no es válido. Solo puede tener minúsculas sin tilde, números y guiones, ` +
        `y debe empezar por letra o número.${pista(id)}`,
    );
    return null;
  }
  if (id.length > LIMITES.idTarea) {
    errores.push(`${donde}: el campo "id" tiene ${id.length} caracteres y el máximo es ${LIMITES.idTarea}. Acórtalo.`);
    return null;
  }
  if (!esClaveSegura(id)) {
    errores.push(`${donde}: el id "${id}" es una palabra reservada y no se puede usar. Elige otro, por ejemplo "${id}-1".`);
    return null;
  }
  if (vistos.has(id)) {
    const antes = vistos.get(id);
    errores.push(
      `${donde}: el id "${id}" está repetido; ya lo usa la tarea ${antes + 1} (tareas[${antes}]). ` +
        'Cada tarea necesita un id distinto.',
    );
    return null;
  }
  vistos.set(id, indice);
  return id;
}

function leerTitulo(t, donde, errores, avisos) {
  let valor = propia(t, 'titulo');
  if (valor === undefined || valor === null) {
    const alias = propia(t, 'título');
    if (alias !== undefined && alias !== null) {
      valor = alias;
      avisos.push(`${donde}: el campo se llama "titulo" (sin tilde); se ha aceptado "título".`);
    }
  }
  if (valor === undefined || valor === null) {
    errores.push(`${donde}: falta el campo "titulo" (texto corto que verá el alumno).`);
    return null;
  }
  if (typeof valor !== 'string' && typeof valor !== 'number') {
    errores.push(`${donde}: el campo "titulo" debe ser un texto y es ${mostrar(valor)}.`);
    return null;
  }
  const titulo = leerTexto(valor, 'titulo', LIMITES.titulo, donde, avisos);
  if (titulo === '') {
    errores.push(`${donde}: el campo "titulo" está vacío.`);
    return null;
  }
  return titulo;
}

function leerHoras(t, donde, errores, avisos) {
  let v = propia(t, 'horas');
  if (v === undefined || v === null) {
    errores.push(`${donde}: falta el campo "horas" (número de horas estimadas, mayor que 0 y como máximo ${LIMITES.horas}).`);
    return null;
  }
  if (typeof v === 'string') {
    const m = RE_HORAS_TEXTO.exec(v.trim());
    if (!m) {
      errores.push(`${donde}: el campo "horas" debe ser un número (por ejemplo 1.5) y es ${mostrar(v)}.`);
      return null;
    }
    const n = Number(m[1].replace(',', '.'));
    avisos.push(`${donde}: el campo "horas" estaba escrito como texto (${mostrar(v)}); se ha leído como ${n}. Escríbelo como número, sin comillas.`);
    v = n;
  }
  if (typeof v !== 'number' || !Number.isFinite(v)) {
    errores.push(`${donde}: el campo "horas" debe ser un número (por ejemplo 1.5) y es ${mostrar(v)}.`);
    return null;
  }
  if (v <= 0) {
    errores.push(
      `${donde}: el campo "horas" debe ser mayor que 0 y es ${v}. Si la tarea ya está hecha, ` +
        'deja sus horas estimadas y pon "estado": "hecha".',
    );
    return null;
  }
  if (v > LIMITES.horas) {
    errores.push(`${donde}: el campo "horas" es ${v} y el máximo por tarea es ${LIMITES.horas}. Divide la tarea en varias más pequeñas.`);
    return null;
  }
  const redondeada = Math.max(0.5, Math.ceil(v * 2 - 1e-9) / 2);
  if (Math.abs(redondeada - v) > 1e-9) {
    avisos.push(`${donde}: el campo "horas" era ${v} y se ha redondeado hacia arriba a ${redondeada} (se trabaja en medias horas).`);
  }
  return redondeada;
}

function leerTipo(t, donde, avisos) {
  const v = propia(t, 'tipo');
  if (v === undefined || v === null) return 'otro';
  const s = typeof v === 'string' ? sinTildes(v.trim().toLowerCase()) : null;
  if (s === '') return 'otro';
  if (s !== null && TIPOS.includes(s)) return s;
  avisos.push(`${donde}: el campo "tipo" es ${mostrar(v)} y no es ninguno de ${TIPOS.join(', ')}; se usa "otro".`);
  return 'otro';
}

function leerEstado(t, donde, errores, avisos) {
  const v = propia(t, 'estado');
  if (v === undefined || v === null) return 'pendiente';
  const s = typeof v === 'string' ? sinTildes(v.trim().toLowerCase()) : null;
  if (s === '') return 'pendiente';
  const estado = s === null ? undefined : SINONIMOS_ESTADO.get(s);
  if (!estado) {
    errores.push(`${donde}: el campo "estado" debe ser "pendiente" o "hecha" y es ${mostrar(v)}.`);
    return null;
  }
  if (estado !== s) avisos.push(`${donde}: el campo "estado" era ${mostrar(v)}; se ha entendido como "${estado}".`);
  return estado;
}

// Devuelve null (sin ventana), un entero >= 1 o undefined si hay error.
function leerVentana(t, donde, errores, avisos) {
  const a = propia(t, 'ventana_final_dias');
  const b = propia(t, 'ventanaFinalDias');
  const hayA = a !== undefined && a !== null;
  const hayB = b !== undefined && b !== null;
  if (hayA && hayB && a !== b) {
    avisos.push(`${donde}: aparecen "ventana_final_dias" y "ventanaFinalDias" con valores distintos; se usa "ventana_final_dias".`);
  }
  let v = hayA ? a : b;
  if (v === undefined || v === null) return null;
  if (typeof v === 'string' && /^\d+$/.test(v.trim())) {
    avisos.push(`${donde}: el campo "ventana_final_dias" estaba escrito como texto (${mostrar(v)}); escríbelo como número, sin comillas.`);
    v = Number(v.trim());
  }
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 1) {
    errores.push(
      `${donde}: el campo "ventana_final_dias" debe ser un número entero de días, 1 o más ` +
        `(o null si la tarea no tiene que ir justo antes del examen), y es ${mostrar(v)}.`,
    );
    return undefined;
  }
  if (!Number.isInteger(v)) {
    avisos.push(`${donde}: el campo "ventana_final_dias" era ${v} y se ha redondeado a ${Math.ceil(v)} (días enteros).`);
    v = Math.ceil(v);
  }
  if (v > LIMITES.ventana) {
    avisos.push(`${donde}: el campo "ventana_final_dias" era ${v}; se limita a ${LIMITES.ventana}.`);
    v = LIMITES.ventana;
  }
  return v;
}

function validarTarea(t, indice, vistos, errores, avisos, desconocidos) {
  if (!esObjeto(t)) {
    errores.push(
      `Tarea ${indice + 1} (tareas[${indice}]): debe ser un objeto { "id": …, "titulo": …, "horas": … } y es ${mostrar(t)}.`,
    );
    return null;
  }
  const donde = etiquetaTarea(indice, propia(t, 'id'), propia(t, 'titulo'));
  const antes = errores.length;

  const id = leerId(t, indice, donde, vistos, errores, avisos);
  const titulo = leerTitulo(t, donde, errores, avisos);
  const horas = leerHoras(t, donde, errores, avisos);
  const tipo = leerTipo(t, donde, avisos);
  const estado = leerEstado(t, donde, errores, avisos);
  const ventanaFinalDias = leerVentana(t, donde, errores, avisos);
  const tema = leerTexto(propia(t, 'tema'), 'tema', LIMITES.tema, donde, avisos);
  const notas = leerTexto(propia(t, 'notas'), 'notas', LIMITES.notas, donde, avisos);

  for (const campo of Object.keys(t)) {
    if (CAMPOS_TAREA.has(campo)) continue;
    const d = desconocidos.get(campo);
    if (d) d.veces += 1;
    else desconocidos.set(campo, { veces: 1, primera: indice });
  }

  if (errores.length > antes) return null;
  return { id, titulo, tema, tipo, horas, estado, ventanaFinalDias, notas };
}

// ---------- cabecera del plan ----------

function leerVersion(obj, errores, avisos) {
  const v = propia(obj, 'version');
  if (v === undefined || v === null) {
    avisos.push('Falta el campo "version"; se asume 1. Añade "version": 1 al principio del plan.');
  } else if (v === '1') {
    avisos.push('El campo "version" debe ser el número 1, sin comillas; se ha aceptado "1".');
  } else if (v !== 1) {
    errores.push(`El campo "version" debe ser 1 y es ${mostrar(v)}. La app solo entiende la versión 1 del formato.`);
  }
}

function leerAsignatura(obj, idEsperado, errores, avisos) {
  const v = propia(obj, 'asignatura');
  if (v === undefined || v === null || (typeof v === 'string' && v.trim() === '')) {
    if (idEsperado && esIdAsignatura(idEsperado)) {
      avisos.push(`Falta el campo "asignatura"; se asume "${idEsperado}". Añade "asignatura": "${idEsperado}".`);
      return idEsperado;
    }
    errores.push('Falta el campo "asignatura" (el identificador corto de la asignatura, por ejemplo "AAA").');
    return null;
  }
  if (typeof v !== 'string') {
    errores.push(`El campo "asignatura" debe ser un texto (el identificador corto de la asignatura) y es ${mostrar(v)}.`);
    return null;
  }
  let id = v.trim();
  if (idEsperado && id !== idEsperado) {
    if (id.toLowerCase() !== idEsperado.toLowerCase()) {
      errores.push(
        `El campo "asignatura" es ${mostrar(id)} pero este plan pertenece a la asignatura "${idEsperado}". ` +
          `Pon "asignatura": "${idEsperado}" o guarda el plan en la carpeta de su asignatura.`,
      );
      return null;
    }
    avisos.push(`El campo "asignatura" es "${recortar(id, 60)}" y se esperaba "${idEsperado}" (cambian las mayúsculas); se usa "${idEsperado}".`);
    id = idEsperado;
  }
  if (!esIdAsignatura(id)) {
    errores.push(
      `El campo "asignatura" es ${mostrar(id)} y no es un identificador válido: solo letras sin tilde, números, ` +
        `guiones y guiones bajos, sin espacios y con ${LIMITES.idAsignatura} caracteres como máximo (por ejemplo "AAA").`,
    );
    return null;
  }
  return id;
}

// Forma canonica de «actualizado»: 'AAAA-MM-DD' o 'AAAA-MM-DDTHH:MM[:SS[.mmm]][Z|±HH:MM]'. Es una
// fecha ISO que Date.parse entiende, y volver a validarla la deja igual. null si no es valida.
function actualizadoCanonico(texto) {
  const m = RE_ACTUALIZADO.exec(texto);
  if (!m || !esFechaReal(m[1])) return null;
  const [, fecha, hh, mm, ss, decimales, zona, signo, zh, zm] = m;
  if (hh === undefined) return fecha;
  if (Number(hh) > 23 || Number(mm) > 59 || (ss !== undefined && Number(ss) > 59)) return null;
  let salida = `${fecha}T${hh}:${mm}`;
  if (ss !== undefined) salida += `:${ss}`;
  if (decimales !== undefined) salida += `.${decimales.slice(0, 3).padEnd(3, '0')}`;
  if (zona !== undefined) {
    if (signo === undefined) return `${salida}Z`;
    if (Number(zm) > 59 || Number(zh) * 60 + Number(zm) > DESFASE_MAXIMO_MIN) return null;
    salida += `${signo}${zh}:${zm}`;
  }
  return salida;
}

function leerActualizado(obj, avisos) {
  const v = propia(obj, 'actualizado');
  const ejemplo = 'por ejemplo "2026-12-01T18:30:00"';
  if (v === undefined || v === null || v === '') {
    avisos.push(`Falta el campo "actualizado" (fecha y hora de la última revisión del plan, ${ejemplo}).`);
    return null;
  }
  if (typeof v === 'string') {
    const canonico = actualizadoCanonico(v.trim());
    if (canonico !== null) return canonico;
  }
  avisos.push(`El campo "actualizado" es ${mostrar(v)} y no es una fecha válida (${ejemplo}); se ignora.`);
  return null;
}

function validarObjeto(obj, opciones, errores, avisos) {
  const esperado = opciones !== null && typeof opciones === 'object' ? opciones.idEsperado : undefined;
  const idEsperado = typeof esperado === 'string' && esperado.trim() !== '' ? esperado.trim() : null;

  if (!esObjeto(obj)) {
    if (obj === undefined || obj === null) {
      errores.push('El plan está vacío. Debe ser un objeto JSON con "version", "asignatura" y "tareas".');
    } else if (Array.isArray(obj)) {
      errores.push(
        'El plan debe ser un objeto JSON { "version": 1, "asignatura": …, "tareas": [ … ] }, no una lista. ' +
          'Si has escrito solo la lista de tareas, métela dentro del campo "tareas".',
      );
    } else {
      errores.push(`El plan debe ser un objeto JSON con "version", "asignatura" y "tareas", y es ${mostrar(obj)}.`);
    }
    return null;
  }

  leerVersion(obj, errores, avisos);
  const asignatura = leerAsignatura(obj, idEsperado, errores, avisos);
  const nombre = leerTexto(propia(obj, 'nombre'), 'nombre', LIMITES.nombre, '', avisos) || asignatura;
  const actualizado = leerActualizado(obj, avisos);
  const notas = leerTexto(propia(obj, 'notas'), 'notas', LIMITES.notas, '', avisos);

  const sobran = Object.keys(obj).filter((c) => !CAMPOS_PLAN.has(c));
  if (sobran.length > 0) {
    const lista = sobran.slice(0, 8).map((c) => `"${recortar(c, 40)}"`).join(', ');
    avisos.push(`Campos desconocidos en el plan (se ignoran): ${lista}${sobran.length > 8 ? '…' : ''}.`);
  }

  const lista = propia(obj, 'tareas');
  const tareas = [];
  if (lista === undefined || lista === null) {
    errores.push('Falta el campo "tareas" (la lista ordenada de tareas del plan).');
  } else if (!Array.isArray(lista)) {
    errores.push(`El campo "tareas" debe ser una lista [ … ] de tareas y es ${mostrar(lista)}.`);
  } else {
    if (lista.length > LIMITES.tareas) {
      errores.push(
        `El plan tiene ${lista.length} tareas y el máximo es ${LIMITES.tareas}. Agrupa tareas pequeñas ` +
          `(solo se han revisado las ${LIMITES.tareas} primeras).`,
      );
    } else if (lista.length === 0) {
      avisos.push('El plan no tiene ninguna tarea: la lista "tareas" está vacía.');
    }
    const vistos = new Map();
    const desconocidos = new Map();
    const total = Math.min(lista.length, LIMITES.tareas);
    for (let i = 0; i < total; i += 1) {
      const tarea = validarTarea(lista[i], i, vistos, errores, avisos, desconocidos);
      if (tarea) tareas.push(tarea);
    }
    for (const [campo, d] of desconocidos) {
      const donde = d.veces === 1 ? `la tarea ${d.primera + 1} (tareas[${d.primera}])` : `${d.veces} tareas (la primera, tareas[${d.primera}])`;
      avisos.push(`Campo desconocido "${recortar(campo, 40)}" en ${donde}; se ignora.`);
    }
  }

  if (errores.length > 0) return null;
  return { version: 1, asignatura, nombre, actualizado, notas, tareas };
}

// ---------- texto JSON ----------

// Quita comentarios y comas finales fuera de las cadenas (despistes habituales de un modelo).
function limpiarJson(texto) {
  const trozos = [];
  let i = 0;
  let enCadena = false;
  while (i < texto.length) {
    const c = texto[i];
    if (enCadena) {
      if (c === '\\') {
        trozos.push(texto.slice(i, i + 2));
        i += 2;
        continue;
      }
      if (c === '"') enCadena = false;
      trozos.push(c);
      i += 1;
      continue;
    }
    if (c === '"') {
      enCadena = true;
    } else if (c === '/' && texto[i + 1] === '/') {
      while (i < texto.length && texto[i] !== '\n') i += 1;
      continue;
    } else if (c === '/' && texto[i + 1] === '*') {
      const fin = texto.indexOf('*/', i + 2);
      i = fin < 0 ? texto.length : fin + 2;
      continue;
    } else if (c === ',') {
      let j = i + 1;
      while (j < texto.length && /\s/.test(texto[j])) j += 1;
      if (texto[j] === '}' || texto[j] === ']') {
        i += 1;
        continue;
      }
    }
    trozos.push(c);
    i += 1;
  }
  return trozos.join('');
}

function posicionDelError(error, texto) {
  const mensaje = String(error && error.message);
  let m = /line (\d+) column (\d+)/i.exec(mensaje);
  if (m) return { linea: Number(m[1]), columna: Number(m[2]) };
  m = /position (\d+)/i.exec(mensaje);
  if (!m) return null;
  const hasta = texto.slice(0, Number(m[1]));
  const saltos = hasta.split('\n');
  return { linea: saltos.length, columna: saltos[saltos.length - 1].length + 1 };
}

// Devuelve { valor } o { error }, y anota avisos por lo que haya tenido que arreglar.
function analizarTexto(texto, avisos) {
  let t = texto.replace(/^﻿/, '').trim();
  if (t === '') return { error: 'El archivo del plan está vacío.' };
  const valla = /^```[a-z]*[ \t]*\r?\n([\s\S]*?)\r?\n?```$/i.exec(t);
  if (valla) {
    t = valla[1].trim();
    avisos.push('El archivo venía envuelto en una valla de código (```); se ha ignorado. Guarda solo el JSON.');
  }
  try {
    return { valor: JSON.parse(t) };
  } catch (primerError) {
    try {
      const valor = JSON.parse(limpiarJson(limpiarJson(t)));
      avisos.push('El JSON tenía comentarios o comas sobrantes antes de un cierre (} o ]); se han ignorado, pero conviene quitarlos.');
      return { valor };
    } catch {
      const pos = posicionDelError(primerError, t);
      const lugar = pos ? ` cerca de la línea ${pos.linea}, columna ${pos.columna}` : '';
      return {
        error:
          `El archivo no es un JSON válido: hay un error de sintaxis${lugar}. Revisa comas, comillas dobles, ` +
          'llaves y corchetes, y que no haya texto fuera del objeto.',
      };
    }
  }
}

// ---------- API ----------

function resultado(plan, errores, avisos) {
  const ok = errores.length === 0 && plan !== null;
  return {
    ok,
    plan: ok ? plan : null,
    errores: limitar(errores, 'errores'),
    avisos: limitar(avisos, 'avisos'),
  };
}

function ejecutar(entrada, opciones) {
  const errores = [];
  const avisos = [];
  try {
    let obj = entrada;
    if (typeof obj === 'string') {
      const leido = analizarTexto(obj, avisos);
      if (leido.error) return resultado(null, [leido.error], avisos);
      obj = leido.valor;
      if (typeof obj === 'string') {
        return resultado(null, ['El plan debe ser un objeto JSON con "version", "asignatura" y "tareas", no un texto suelto.'], avisos);
      }
    }
    const plan = validarObjeto(obj, opciones, errores, avisos);
    if (plan === null && errores.length === 0) errores.push('El plan no se ha podido leer.');
    return resultado(plan, errores, avisos);
  } catch {
    // Solo se llega aqui con entradas hostiles (getters o proxies que lanzan).
    return {
      ok: false,
      plan: null,
      errores: ['El plan no se ha podido leer: su contenido no es un JSON normal.'],
      avisos: [],
    };
  }
}

// Valida y normaliza un plan ya analizado (objeto). Si recibe una cadena, la trata como texto JSON.
export function validarPlan(obj, opciones = {}) {
  return ejecutar(obj, opciones);
}

// Igual que validarPlan pero partiendo del texto del archivo: tolera BOM, vallas de codigo,
// comentarios y comas finales, y explica los errores de sintaxis en español.
export function validarTextoPlan(texto, opciones = {}) {
  if (typeof texto !== 'string') {
    return { ok: false, plan: null, errores: ['El archivo del plan no contiene texto.'], avisos: [] };
  }
  return ejecutar(texto, opciones);
}

// ---------- hechas.json: que dia marco el profesor cada tarea como hecha ----------
//
// El sincronizador del PC mantiene en la raiz del repositorio de datos un archivo hechas.json:
//   { "AAA": { "t1": "2026-12-09", "t0": null } }
// Cada tarea que el profesor tiene como «hecha» lleva el dia en que el sincronizador la vio hecha
// por primera vez, o null si ya lo estaba la primera vez que se subio el plan (no se sabe cuando).
// La app cuenta las que tienen fecha como estudiadas ese dia.

function claveLimpia() {
  return Object.create(null);
}

// Deja solo lo que se entiende: { ID: { tarea: 'AAAA-MM-DD' | null } } (objetos normales, claves seguras).
export function normalizarHechas(obj) {
  const salida = {};
  if (obj === null || typeof obj !== 'object' || Array.isArray(obj)) return salida;
  for (const id of Object.keys(obj).sort()) {
    const mapa = obj[id];
    if (!esIdAsignatura(id) || mapa === null || typeof mapa !== 'object' || Array.isArray(mapa)) continue;
    const limpio = {};
    for (const tarea of Object.keys(mapa).sort()) {
      if (!esIdTarea(tarea)) continue;
      const fecha = mapa[tarea];
      if (fecha === null) limpio[tarea] = null;
      else if (esFechaReal(fecha)) limpio[tarea] = fecha;
    }
    salida[id] = limpio;
  }
  return salida;
}

// Copia del plan con «hechaEl» en las tareas hechas que tienen fecha en el mapa de su asignatura.
export function anotarHechas(plan, mapa) {
  if (plan === null || typeof plan !== 'object' || !Array.isArray(plan.tareas)) return plan;
  const fechas = mapa !== null && typeof mapa === 'object' ? mapa : claveLimpia();
  return {
    ...plan,
    tareas: plan.tareas.map((t) => {
      if (t === null || typeof t !== 'object' || t.estado !== 'hecha' || !Object.hasOwn(fechas, t.id) || !esFechaReal(fechas[t.id])) return t;
      return { ...t, hechaEl: fechas[t.id] };
    }),
  };
}

// Mapa nuevo de una asignatura a partir del anterior (undefined = primera vez que se ve su plan) y del
// plan valido de ahora. Las tareas hechas que ya estaban conservan su fecha; las nuevas reciben la
// del campo «actualizado» del plan si es de hoy o de los dos dias anteriores, y si no la de hoy.
// La primera vez no se sabe cuando se hizo nada: todo queda en null.
export function actualizarHechas(previo, plan, hoy) {
  const salida = {};
  if (plan === null || typeof plan !== 'object' || !Array.isArray(plan.tareas) || !esFechaReal(hoy)) return salida;
  const primeraVez = previo === undefined || previo === null || typeof previo !== 'object';
  let fecha = hoy;
  const escrita = typeof plan.actualizado === 'string' ? plan.actualizado.slice(0, 10) : '';
  if (esFechaReal(escrita) && escrita <= hoy) {
    const [a, m, d] = hoy.split('-').map(Number);
    const limite = new Date(Date.UTC(a, m - 1, d - 2)).toISOString().slice(0, 10);
    if (escrita >= limite) fecha = escrita;
  }
  for (const t of plan.tareas) {
    if (t === null || typeof t !== 'object' || t.estado !== 'hecha' || !esIdTarea(t.id)) continue;
    if (primeraVez) salida[t.id] = null;
    else if (Object.hasOwn(previo, t.id) && (previo[t.id] === null || esFechaReal(previo[t.id]))) salida[t.id] = previo[t.id];
    else salida[t.id] = fecha;
  }
  const ordenado = {};
  for (const k of Object.keys(salida).sort()) ordenado[k] = salida[k];
  return ordenado;
}
