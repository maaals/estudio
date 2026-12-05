// Rellena un directorio de datos con un app.json y unos planes de ejemplo, para probar la app con
// el servidor de desarrollo (tools/servidor.mjs) sin tocar ningun repositorio real.
//
//   node tools/datos-prueba.mjs [--destino <dir>] [--hoy AAAA-MM-DD]
//
// Por defecto escribe en local/datos-prueba/ (que es de donde lee el servidor de desarrollo).
// Todo es inventado: cuatro asignaturas (AAA, BBB, CCC, DDD) con examenes a 40-56 dias de «hoy».
//   AAA y BBB  planes validos y realistas (con tareas de recta final, un titulo muy largo y textos
//              con caracteres de HTML para comprobar que la interfaz los escapa).
//   CCC        sin plan todavia.
//   DDD        un plan con errores (ids repetidos, horas negativas...).
// Ademas deja algunos registros de dias anteriores, un dia libre y un dia con las horas fijadas.

import path from 'node:path';
import { promises as fs } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { esFecha, hoyLocal, sumarDias } from '../js/fechas.js';

const RAIZ_PROYECTO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DESTINO_POR_DEFECTO = path.join(RAIZ_PROYECTO, 'local', 'datos-prueba');

/** Dias desde «hoy» hasta el examen de cada asignatura de ejemplo. */
export const EXAMENES = Object.freeze({ AAA: 40, BBB: 45, CCC: 50, DDD: 56 });

const TITULO_LARGO = 'Tema 4: problemas largos de fotogrametría con pares estereoscópicos, corrección de la '
  + 'curvatura, cálculo de alturas por la longitud de las sombras y comparación con el mapa de referencia';

// [id, titulo, tema, tipo, horas, extras]
const TAREAS_AAA = [
  ['t1-teoria', 'Tema 1: coordenadas selenográficas', 'Tema 1', 'teoria', 2],
  ['t1-ejercicios', 'Tema 1: ejercicios de la hoja 1', 'Tema 1', 'practica', 1.5],
  ['t2-teoria', 'Tema 2: proyecciones cartográficas', 'Tema 2', 'teoria', 2.5,
    { notas: 'Fíjate sobre todo en la proyección estereográfica: cae siempre en el examen.\nLas demás, solo la idea general.' }],
  ['t2-ejercicios', 'Tema 2: ejercicios de <b>proyecciones</b> & escalas', 'Tema 2', 'practica', 2,
    { notas: 'Haz los ejercicios 1-8 de la hoja 2. Si en alguno te sale escala < 1:1000 o un ángulo > 90°, revisa las unidades. <script>alert("esto no debe ejecutarse")</script>' }],
  ['t2-resumen', 'Tema 2: hacer el resumen en una hoja', 'Tema 2', 'otro', 0.5],
  ['t3-teoria-1', 'Tema 3: relieve y sombras (primera parte)', 'Tema 3', 'teoria', 3],
  ['t3-teoria-2', 'Tema 3: relieve y sombras (segunda parte)', 'Tema 3', 'teoria', 2],
  ['t3-ejercicios', 'Tema 3: ejercicios de alturas por sombras', 'Tema 3', 'practica', 2.5],
  ['entrega-1', 'Entrega 1: mapa de un cráter a escala', 'Entregas', 'entrega', 3,
    { notas: 'Se entrega en papel milimetrado. No hace falta pasarlo a limpio hasta el final.' }],
  ['t4-teoria', 'Tema 4: fotogrametría', 'Tema 4', 'teoria', 3],
  ['t4-ejercicios', 'Tema 4: ejercicios cortos', 'Tema 4', 'practica', 2],
  ['t4-problemas-largos', TITULO_LARGO, 'Tema 4', 'practica', 2.5],
  ['t5-teoria', 'Tema 5: nomenclatura de los accidentes', 'Tema 5', 'teoria', 1.5],
  ['t5-ejercicios', 'Tema 5: ejercicios de identificación', 'Tema 5', 'practica', 1],
  ['t5-test', 'Tema 5: test de autoevaluación', 'Tema 5', 'practica', 0.5],
  ['t6-teoria-1', 'Tema 6: sistemas de referencia (primera parte)', 'Tema 6', 'teoria', 3],
  ['t6-teoria-2', 'Tema 6: sistemas de referencia (segunda parte)', 'Tema 6', 'teoria', 2.5],
  ['t6-ejercicios', 'Tema 6: cambios de sistema de referencia', 'Tema 6', 'practica', 3],
  ['entrega-2', 'Entrega 2: informe «Mares & tierras altas»', 'Entregas', 'entrega', 3],
  ['repaso-t1-t3', 'Repaso de los temas 1 a 3', 'Repaso', 'repaso', 2.5],
  ['repaso-t4-t6', 'Repaso de los temas 4 a 6', 'Repaso', 'repaso', 2.5],
  ['examen-anterior', 'Examen de otro año, sin mirar los apuntes', 'Exámenes', 'simulacro', 3],
  ['examen-anterior-correccion', 'Corregir el examen de otro año y apuntar los fallos', 'Exámenes', 'repaso', 1],
  ['formulario', 'Preparar la hoja de fórmulas', 'Repaso', 'otro', 1],
  ['simulacro-final', 'Simulacro final cronometrado', 'Recta final', 'simulacro', 3,
    { ventana: 5, notas: 'Tres horas seguidas, como en el examen de verdad. Sin móvil.' }],
  ['simulacro-correccion', 'Corregir el simulacro final', 'Recta final', 'repaso', 1, { ventana: 4 }],
  ['dudas', 'Lista de dudas para la última tutoría', 'Recta final', 'otro', 0.5, { ventana: 3 }],
  ['repaso-final', 'Repaso final: fallos frecuentes y fórmulas', 'Recta final', 'repaso', 2.5, { ventana: 2 }],
];

const TAREAS_BBB = [
  ['presentacion', 'Leer la guía de la asignatura', 'Introducción', 'otro', 0.5, { estado: 'hecha' }],
  ['t1-teoria', 'Tema 1: la célula vegetal', 'Tema 1', 'teoria', 2],
  ['t1-esquemas', 'Tema 1: esquemas de orgánulos', 'Tema 1', 'practica', 1.5],
  ['t2-teoria', 'Tema 2: tejidos y órganos', 'Tema 2', 'teoria', 3],
  ['t2-laminas', 'Tema 2: láminas de cortes de tallo, raíz & hoja', 'Tema 2', 'practica', 2],
  ['t3-teoria', 'Tema 3: fotosíntesis', 'Tema 3', 'teoria', 3,
    { notas: 'Las fases luminosa y oscura por separado. El ciclo de Calvin, con su esquema.' }],
  ['t3-problemas', 'Tema 3: problemas de rendimiento (CO2 < 400 ppm, luz > 50 %)', 'Tema 3', 'practica', 2],
  ['t3-resumen', 'Tema 3: resumen de una página', 'Tema 3', 'otro', 0.5],
  ['practica-1', 'Práctica 1: informe del semillero', 'Prácticas', 'entrega', 2.5],
  ['t4-teoria', 'Tema 4: riego y nutrición', 'Tema 4', 'teoria', 2.5],
  ['t4-problemas', 'Tema 4: problemas de disoluciones nutritivas', 'Tema 4', 'practica', 2.5],
  ['t5-teoria', 'Tema 5: control del clima', 'Tema 5', 'teoria', 2],
  ['t5-casos', 'Tema 5: casos prácticos de ventilación', 'Tema 5', 'practica', 1.5],
  ['practica-2', 'Práctica 2: curva de crecimiento', 'Prácticas', 'entrega', 3],
  ['t6-teoria', 'Tema 6: plagas y enfermedades', 'Tema 6', 'teoria', 3],
  ['t6-fichas', 'Tema 6: fichas de identificación', 'Tema 6', 'practica', 2],
  ['t7-teoria', 'Tema 7: reproducción y esquejes', 'Tema 7', 'teoria', 2],
  ['t7-ejercicios', 'Tema 7: ejercicios', 'Tema 7', 'practica', 1],
  ['repaso-t1-t4', 'Repaso de los temas 1 a 4', 'Repaso', 'repaso', 2.5],
  ['repaso-t5-t7', 'Repaso de los temas 5 a 7', 'Repaso', 'repaso', 2],
  ['test-global', 'Test global de 60 preguntas', 'Exámenes', 'simulacro', 1.5],
  ['simulacro', 'Simulacro de examen', 'Recta final', 'simulacro', 3, { ventana: 6 }],
  ['simulacro-correccion', 'Corregir el simulacro', 'Recta final', 'repaso', 1, { ventana: 5 }],
  ['repaso-final', 'Repaso final con los esquemas', 'Recta final', 'repaso', 2, { ventana: 2 }],
];

function comoTarea([id, titulo, tema, tipo, horas, extras = {}]) {
  const tarea = { id, titulo, tema, tipo, horas };
  if (extras.estado) tarea.estado = extras.estado;
  if (extras.ventana) tarea.ventana_final_dias = extras.ventana;
  if (extras.notas) tarea.notas = extras.notas;
  return tarea;
}

function json(valor) {
  return `${JSON.stringify(valor, null, 2)}\n`;
}

/**
 * Genera los archivos de ejemplo. Funcion pura: misma entrada, misma salida.
 * @param {object} [opciones]
 * @param {string} [opciones.hoy] fecha local 'AAAA-MM-DD' (por defecto, la de `ahora`)
 * @param {Date} [opciones.ahora] reloj para las marcas de tiempo
 * @returns {{ [ruta: string]: string }} ruta relativa → contenido
 */
export function generarDatos({ hoy, ahora = new Date() } = {}) {
  const dia = hoy ?? hoyLocal(ahora);
  if (!esFecha(dia)) throw new TypeError(`La fecha «${String(hoy)}» no es una fecha AAAA-MM-DD válida.`);
  const ts = ahora.toISOString();
  // Marca de tiempo de algo hecho `n` dias atras (a media tarde, hora universal).
  const tsDe = (n) => `${sumarDias(dia, -n)}T17:30:00.000Z`;

  const estado = {
    version: 1,
    config: {
      modificado: tsDe(10),
      asignaturas: Object.entries(EXAMENES).map(([id, dias]) => ({ id, examen: sumarDias(dia, dias) })),
      horasMin: 5,
      horasMax: 8,
      horasDiaExamen: 3,
    },
    dias: {
      [sumarDias(dia, 3)]: { horas: 3, ts: tsDe(1) },
      [sumarDias(dia, 6)]: { horas: 0, ts: tsDe(1) },
    },
    registros: {
      'prueba-01': { asignatura: 'AAA', tarea: 't1-teoria', fecha: sumarDias(dia, -3), horas: 2, completa: false, borrado: false, ts: tsDe(3) },
      'prueba-02': { asignatura: 'BBB', tarea: 't1-teoria', fecha: sumarDias(dia, -3), horas: 2, completa: false, borrado: false, ts: tsDe(3) },
      'prueba-03': { asignatura: 'AAA', tarea: 't1-ejercicios', fecha: sumarDias(dia, -2), horas: 1.5, completa: false, borrado: false, ts: tsDe(2) },
      'prueba-04': { asignatura: 'BBB', tarea: 't1-esquemas', fecha: sumarDias(dia, -2), horas: 1, completa: true, borrado: false, ts: tsDe(2) },
      'prueba-05': { asignatura: 'AAA', tarea: 't2-teoria', fecha: sumarDias(dia, -1), horas: 1.5, completa: false, borrado: false, ts: tsDe(1) },
      'prueba-06': { asignatura: 'BBB', tarea: 't2-teoria', fecha: sumarDias(dia, -1), horas: 2, completa: false, borrado: false, ts: tsDe(1) },
      'prueba-07': { asignatura: 'BBB', tarea: 't2-laminas', fecha: sumarDias(dia, -1), horas: 1, completa: false, borrado: true, ts: tsDe(1) },
    },
    ajustes: {
      'AAA/t2-teoria': { extraHoras: 0.5, ts: tsDe(1) },
    },
  };

  const planAAA = {
    version: 1,
    asignatura: 'AAA',
    nombre: 'Cartografía lunar',
    actualizado: `${sumarDias(dia, -2)}T18:30:00`,
    notas: 'Vas a buen ritmo. Esta semana, prioridad a los temas 2 y 3; la entrega 1 puede esperar unos días.',
    tareas: TAREAS_AAA.map(comoTarea),
  };
  const planBBB = {
    version: 1,
    asignatura: 'BBB',
    nombre: 'Botánica de invernadero',
    actualizado: `${sumarDias(dia, -9)}T09:00:00`,
    notas: '',
    tareas: TAREAS_BBB.map(comoTarea),
  };
  // Plan con errores a proposito: id repetido, id no valido, horas negativas y una tarea sin titulo.
  const planDDD = {
    version: 1,
    asignatura: 'DDD',
    nombre: 'Acústica de salas',
    actualizado: `${sumarDias(dia, -1)}T12:00:00`,
    tareas: [
      { id: 't1-teoria', titulo: 'Tema 1: el sonido en un recinto', tipo: 'teoria', horas: 2 },
      { id: 't1-teoria', titulo: 'Tema 1: ejercicios', tipo: 'practica', horas: 1.5 },
      { id: 'Tema 2', titulo: 'Tema 2: tiempo de reverberación', tipo: 'teoria', horas: 2 },
      { id: 't2-ejercicios', titulo: 'Tema 2: ejercicios', tipo: 'practica', horas: -1 },
      { id: 't3-teoria', tipo: 'teoria', horas: 2 },
    ],
  };

  return {
    'app.json': json(estado),
    'planes/AAA.json': json(planAAA),
    'planes/BBB.json': json(planBBB),
    'planes/DDD.json': json(planDDD),
    // CCC no tiene plan a proposito. `ts` solo deja constancia de cuando se generaron los datos.
    'LEEME.txt': `Datos de prueba inventados, generados por tools/datos-prueba.mjs el ${ts} para el día ${dia}.\n`,
  };
}

/**
 * Escribe los archivos en `destino`. Los planes/*.json que hubiera de antes y no formen parte de
 * los datos nuevos se borran (si no, «CCC sin plan» dejaria de ser cierto). No toca nada mas.
 * @returns {Promise<string[]>} rutas relativas escritas
 */
export async function escribirDatos(destino, archivos) {
  const raiz = path.resolve(destino);
  await fs.mkdir(path.join(raiz, 'planes'), { recursive: true });
  for (const nombre of await fs.readdir(path.join(raiz, 'planes'))) {
    if (/\.json$/i.test(nombre) && !Object.hasOwn(archivos, `planes/${nombre}`)) {
      await fs.rm(path.join(raiz, 'planes', nombre), { force: true });
    }
  }
  const escritos = [];
  for (const [ruta, contenido] of Object.entries(archivos)) {
    const completa = path.join(raiz, ...ruta.split('/'));
    await fs.mkdir(path.dirname(completa), { recursive: true });
    await fs.writeFile(completa, contenido, 'utf8');
    escritos.push(ruta);
  }
  return escritos;
}

// ---------- linea de comandos ----------

const AYUDA = [
  'Uso: node tools/datos-prueba.mjs [opciones]',
  '',
  '  --destino <dir>     Carpeta donde escribir (por defecto, local/datos-prueba/).',
  '  --hoy AAAA-MM-DD    Fecha que se toma como «hoy» (por defecto, la de este equipo).',
  '  --ayuda             Muestra esta ayuda.',
].join('\n');

/** Interpreta los argumentos. → { destino, hoy, ayuda } o lanza un Error con un mensaje claro. */
export function leerArgumentos(argumentos) {
  const opciones = { destino: DESTINO_POR_DEFECTO, hoy: undefined, ayuda: false };
  for (let i = 0; i < argumentos.length; i += 1) {
    const a = argumentos[i];
    if (a === '--ayuda' || a === '--help' || a === '-h') opciones.ayuda = true;
    else if (a === '--destino' || a === '--hoy') {
      const valor = argumentos[i + 1];
      if (valor === undefined || valor.startsWith('--')) throw new Error(`Falta el valor de ${a}.`);
      i += 1;
      if (a === '--destino') opciones.destino = path.resolve(valor);
      else if (!esFecha(valor)) throw new Error(`«${valor}» no es una fecha AAAA-MM-DD válida.`);
      else opciones.hoy = valor;
    } else throw new Error(`No entiendo la opción «${a}».`);
  }
  return opciones;
}

function esProgramaPrincipal() {
  if (!process.argv[1]) return false;
  const igualar = (r) => (process.platform === 'win32' ? path.resolve(r).toLowerCase() : path.resolve(r));
  return igualar(process.argv[1]) === igualar(fileURLToPath(import.meta.url));
}

if (esProgramaPrincipal()) {
  try {
    const opciones = leerArgumentos(process.argv.slice(2));
    if (opciones.ayuda) {
      console.log(AYUDA);
    } else {
      const escritos = await escribirDatos(opciones.destino, generarDatos({ hoy: opciones.hoy }));
      console.log(`Datos de prueba escritos en ${opciones.destino}:`);
      for (const ruta of escritos) console.log(`  ${ruta}`);
      if (opciones.destino === DESTINO_POR_DEFECTO) {
        console.log('Arranca el servidor con «node tools/servidor.mjs» y conecta con cualquier token de prueba.');
      }
    }
  } catch (error) {
    console.error(`${error.message}\n\n${AYUDA}`);
    process.exitCode = 1;
  }
}
