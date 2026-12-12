// Tests del sincronizador (tools/sync.mjs) contra la API falsa de tools/servidor.mjs, en un puerto
// efimero y con carpetas temporales. Nada de red real, ni de tokens reales, ni de «gh».

import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { arrancar, shaBlob } from '../tools/servidor.mjs';
import {
  AYUDA_TOKEN, anotarEnRegistro, leerConfig, obtenerToken, principal, sincronizar, validarConfig,
} from '../tools/sync.mjs';
import { cambiarConfig, estadoInicial, registrar } from '../js/estado.js';

const SYNC = fileURLToPath(new URL('../tools/sync.mjs', import.meta.url));
const TOKEN = 'token-de-prueba-123';
const REPO = 'dueno/datos';
const AHORA = new Date(2026, 2, 2, 10, 0, 0); // 2 de marzo de 2026, hora local
const MAS_TARDE = new Date(2026, 2, 2, 11, 30, 0);
const EXAMENES = { AAA: '2026-04-20', BBB: '2026-04-24', CCC: '2026-04-28' };
const CAMPOS_PROGRESO = ['generado', 'asignatura', 'examen', 'diasHastaExamen', 'resumen', 'tareas', 'actividad', 'diasLibres', 'notas'];

// ---------- ayudas ----------

function tareas(n = 3) {
  return Array.from({ length: n }, (_, i) => ({
    id: `t${i + 1}`, titulo: `Tema ${i + 1}: teoría`, tema: `Tema ${i + 1}`, tipo: 'teoria', horas: 2,
  }));
}

function textoPlan(id, cambios = {}) {
  const plan = { version: 1, asignatura: id, nombre: `Asignatura ${id}`, actualizado: '2026-03-01T18:00:00', tareas: tareas(), ...cambios };
  return `${JSON.stringify(plan, null, 2)}\n`;
}

async function existe(ruta) {
  try {
    await fs.stat(ruta);
    return true;
  } catch {
    return false;
  }
}

async function leerSiExiste(ruta) {
  try {
    return await fs.readFile(ruta, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

// Foto de una carpeta: { ruta relativa: 'tamano:mtime' } de todos sus archivos y carpetas.
async function foto(carpeta, prefijo = '') {
  const salida = {};
  let nombres;
  try {
    nombres = await fs.readdir(carpeta);
  } catch {
    return salida;
  }
  for (const nombre of nombres.sort()) {
    const completa = path.join(carpeta, nombre);
    const info = await fs.stat(completa);
    const rel = prefijo === '' ? nombre : `${prefijo}/${nombre}`;
    if (info.isDirectory()) {
      salida[`${rel}/`] = 'carpeta';
      Object.assign(salida, await foto(completa, rel));
    } else {
      salida[rel] = `${info.size}:${info.mtimeMs}`;
    }
  }
  return salida;
}

// Monta un escenario: repo remoto falso vacio + una carpeta local por asignatura.
async function montar(t, { ids = ['AAA', 'BBB'], sinCarpeta = [] } = {}) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'plan-sync-'));
  const remoto = path.join(base, 'remoto');
  const locales = path.join(base, 'carpetas con ñ');
  await fs.mkdir(remoto);
  await fs.mkdir(path.join(base, 'estaticos'));
  await fs.mkdir(locales);
  const srv = await arrancar({ raiz: path.join(base, 'estaticos'), datos: remoto, repos: [REPO] });
  t.after(async () => {
    await srv.cerrar();
    await fs.rm(base, { recursive: true, force: true });
  });
  const carpeta = (id) => path.join(locales, `Asignatura ${id}`);
  for (const id of ids) {
    if (!sinCarpeta.includes(id)) await fs.mkdir(carpeta(id));
  }
  const config = {
    repo: REPO,
    apiBase: srv.apiBase,
    horasMin: 5,
    horasMax: 8,
    horasDiaExamen: 3,
    asignaturas: ids.map((id) => ({ id, carpeta: carpeta(id), examen: EXAMENES[id] })),
  };
  const lineas = [];
  const e = {
    base,
    remoto,
    locales,
    srv,
    config,
    lineas,
    carpeta,
    en: (id, nombre) => path.join(carpeta(id), 'planificacion', nombre),
    async ponerPlan(id, contenido) {
      await fs.mkdir(path.join(carpeta(id), 'planificacion'), { recursive: true });
      await fs.writeFile(e.en(id, 'plan.json'), contenido);
    },
    async ponerRemoto(ruta, texto) {
      await fs.mkdir(path.dirname(path.join(remoto, ruta)), { recursive: true });
      await fs.writeFile(path.join(remoto, ruta), texto);
    },
    leerRemoto: (ruta) => leerSiExiste(path.join(remoto, ruta)),
    peticiones: (metodo) => srv.servidor.falsa.registro.filter((r) => r.metodo === metodo).map((r) => r.ruta),
    olvidarPeticiones() {
      srv.servidor.falsa.registro.length = 0;
    },
    async progreso(id) {
      return JSON.parse(await fs.readFile(e.en(id, 'progreso.json'), 'utf8'));
    },
    sync: (extra = {}) => sincronizar({
      config,
      token: TOKEN,
      ahora: AHORA,
      raiz: base,
      esperar: async () => {},
      log: (nivel, texto) => lineas.push({ nivel, texto }),
      ...extra,
    }),
  };
  return e;
}

const rutaApi = (ruta) => `/repos/${REPO}/contents/${ruta}`;
const deAsignatura = (resultado, id) => resultado.asignaturas.find((a) => a.id === id);

// ---------- app.json ----------

test('crea app.json si falta, a partir de la configuracion local', async (t) => {
  const e = await montar(t);
  const r = await e.sync();
  assert.equal(r.codigo, 0);
  assert.equal(r.appCreado, true);
  const texto = await e.leerRemoto('app.json');
  assert.ok(texto !== null, 'app.json deberia existir en el repo');
  const estado = JSON.parse(texto);
  const esperado = estadoInicial({
    asignaturas: [{ id: 'AAA', examen: EXAMENES.AAA }, { id: 'BBB', examen: EXAMENES.BBB }],
    horasMin: 5, horasMax: 8, horasDiaExamen: 3, ahora: AHORA,
  });
  assert.deepEqual(estado, esperado);
  assert.equal(estado.config.modificado, AHORA.toISOString());
  assert.equal(texto, `${JSON.stringify(esperado, null, 2)}\n`);
});

test('no pisa un app.json que ya existe: su configuracion manda', async (t) => {
  const e = await montar(t);
  let estado = estadoInicial({
    asignaturas: [{ id: 'AAA', examen: '2026-05-05' }, { id: 'ZZZ', examen: '2026-05-09' }],
    horasMin: 3, horasMax: 6, horasDiaExamen: 2, ahora: new Date(2026, 1, 1, 9, 0, 0),
  });
  estado = registrar(estado, { asignatura: 'AAA', tarea: 't1', fecha: '2026-03-01', horas: 1.5 }, { id: 'r-1', ahora: new Date(2026, 2, 1, 20, 0, 0) });
  const original = `${JSON.stringify(estado, null, 2)}\n`;
  await e.ponerRemoto('app.json', original);
  await e.ponerPlan('AAA', textoPlan('AAA'));

  const r = await e.sync();
  assert.equal(r.codigo, 0);
  assert.equal(r.appCreado, false);
  assert.equal(await e.leerRemoto('app.json'), original);
  assert.ok(!e.peticiones('PUT').includes(rutaApi('app.json')), 'no debe escribir app.json');
  // El progreso sale de la config de la app (examen el 5 de mayo), no de la del PC.
  const progreso = await e.progreso('AAA');
  assert.equal(progreso.examen, '2026-05-05');
  assert.equal(progreso.tareas[0].horasDedicadas, 1.5);
  // BBB esta en la config local pero no en la de la app: se avisa.
  assert.ok(e.lineas.some((l) => l.nivel === 'aviso' && l.texto.includes('BBB')));
});

test('app.json ilegible: no se toca y no se escribe ningun progreso', async (t) => {
  const e = await montar(t, { ids: ['AAA'] });
  await e.ponerRemoto('app.json', '{ esto no es json');
  await e.ponerPlan('AAA', textoPlan('AAA'));
  const r = await e.sync();
  assert.equal(r.codigo, 0);
  assert.equal(await e.leerRemoto('app.json'), '{ esto no es json');
  assert.equal(await e.leerRemoto('planes/AAA.json'), textoPlan('AAA'), 'el plan si se sube');
  assert.equal(await existe(e.en('AAA', 'progreso.json')), false);
  assert.ok(e.lineas.some((l) => l.nivel === 'aviso' && l.texto.includes('app.json')));
});

// ---------- planes ----------

test('sube un plan valido tal cual (el texto original)', async (t) => {
  const e = await montar(t);
  const texto = textoPlan('AAA', { notas: 'Ánimo con el tema 2 — ñ, ü, 😀' });
  await e.ponerPlan('AAA', texto);
  const r = await e.sync();
  assert.equal(r.codigo, 0);
  assert.equal(await e.leerRemoto('planes/AAA.json'), texto);
  assert.equal(deAsignatura(r, 'AAA').plan, 'subido');
  assert.equal(deAsignatura(r, 'AAA').tareas, 3);
  assert.equal(deAsignatura(r, 'BBB').plan, 'sin-plan');
  assert.equal(await e.leerRemoto('planes/BBB.json'), null);
  assert.ok(r.escrituras.remotas.includes('planes/AAA.json'));
  // Una linea de resumen por asignatura
  const resumen = e.lineas.filter((l) => l.nivel === 'resumen').map((l) => l.texto);
  assert.equal(resumen.length, 2);
  assert.match(resumen[0], /^AAA: plan subido \(3 tareas\)/);
  assert.match(resumen[1], /^BBB: sin plan\.json/);
});

test('plan invalido: escribe plan.ERROR.txt, no lo sube y el remoto anterior se conserva', async (t) => {
  const e = await montar(t, { ids: ['AAA'] });
  const bueno = textoPlan('AAA');
  await e.ponerPlan('AAA', bueno);
  await e.sync();
  assert.equal(await e.leerRemoto('planes/AAA.json'), bueno);

  const malo = textoPlan('AAA', {
    tareas: [
      { id: 't1', titulo: 'Tema 1', horas: 2 },
      { id: 't1', titulo: 'Tema 1 otra vez', horas: 2 },
      { id: 'Tema 3', titulo: 'Tema 3', horas: 0 },
    ],
  });
  await e.ponerPlan('AAA', malo);
  e.olvidarPeticiones();
  const r = await e.sync({ ahora: MAS_TARDE });
  assert.equal(r.codigo, 0);
  assert.equal(deAsignatura(r, 'AAA').plan, 'con-errores');
  assert.ok(deAsignatura(r, 'AAA').errores >= 3);
  assert.deepEqual(e.peticiones('PUT'), [], 'un plan con errores no se sube');
  assert.equal(await e.leerRemoto('planes/AAA.json'), bueno);

  const informe = await fs.readFile(e.en('AAA', 'plan.ERROR.txt'), 'utf8');
  assert.match(informe, /NO SE HA SUBIDO/);
  assert.match(informe, /Asignatura: AAA/);
  assert.match(informe, /repetido/);
  assert.match(informe, /tareas\[2\]/);
  assert.match(informe, /^1\. /m);
  assert.ok(!informe.includes(e.base), 'el informe no debe llevar rutas del PC');
  assert.ok(r.escrituras.locales.includes(e.en('AAA', 'plan.ERROR.txt')));

  // El progreso sigue saliendo de la ultima version valida (la del repo).
  assert.deepEqual((await e.progreso('AAA')).tareas.map((x) => x.id), ['t1', 't2', 't3']);

  // Otra pasada sin tocar nada: el informe no se reescribe.
  const antes = await foto(e.locales);
  const r2 = await e.sync({ ahora: MAS_TARDE });
  assert.deepEqual(await foto(e.locales), antes);
  assert.deepEqual(r2.escrituras, { remotas: [], locales: [] });
  assert.equal(deAsignatura(r2, 'AAA').problema, 'plan.json con errores');
});

test('al corregir el plan se borra plan.ERROR.txt y se sube', async (t) => {
  const e = await montar(t, { ids: ['AAA'] });
  await e.ponerPlan('AAA', '{ "version": 1, "asignatura": "AAA", "tareas": "ninguna" }');
  const r1 = await e.sync();
  assert.equal(deAsignatura(r1, 'AAA').plan, 'con-errores');
  assert.equal(await existe(e.en('AAA', 'plan.ERROR.txt')), true);
  assert.equal(await e.leerRemoto('planes/AAA.json'), null);

  const corregido = textoPlan('AAA');
  await e.ponerPlan('AAA', corregido);
  const r2 = await e.sync({ ahora: MAS_TARDE });
  assert.equal(deAsignatura(r2, 'AAA').plan, 'subido');
  assert.equal(await existe(e.en('AAA', 'plan.ERROR.txt')), false);
  assert.equal(await e.leerRemoto('planes/AAA.json'), corregido);
});

test('el plan de otra asignatura (asignatura distinta de la carpeta) no se sube', async (t) => {
  const e = await montar(t, { ids: ['AAA'] });
  await e.ponerPlan('AAA', textoPlan('BBB'));
  const r = await e.sync();
  assert.equal(deAsignatura(r, 'AAA').plan, 'con-errores');
  assert.equal(await e.leerRemoto('planes/AAA.json'), null);
  assert.equal(await e.leerRemoto('planes/BBB.json'), null);
  assert.match(await fs.readFile(e.en('AAA', 'plan.ERROR.txt'), 'utf8'), /"AAA"/);
});

test('si plan.json desaparece, el plan.ERROR.txt antiguo se retira', async (t) => {
  const e = await montar(t, { ids: ['AAA'] });
  await e.ponerPlan('AAA', '[]');
  await e.sync();
  assert.equal(await existe(e.en('AAA', 'plan.ERROR.txt')), true);
  await fs.rm(e.en('AAA', 'plan.json'));
  await e.sync();
  assert.equal(await existe(e.en('AAA', 'plan.ERROR.txt')), false);
});

test('sin cambios no hay escrituras: ni en el repo (sha) ni en disco (mtime)', async (t) => {
  const e = await montar(t, { ids: ['AAA', 'BBB', 'CCC'] });
  await e.ponerPlan('AAA', textoPlan('AAA'));
  await e.ponerPlan('BBB', textoPlan('BBB', { tareas: tareas(5) }));
  await e.ponerPlan('CCC', '{ "tareas": [ { "id": "X" } ] }'); // con errores
  const r1 = await e.sync();
  assert.equal(r1.codigo, 0);
  assert.ok(r1.escrituras.remotas.length >= 3);

  const shas = async () => ({
    app: shaBlob(await fs.readFile(path.join(e.remoto, 'app.json'))),
    aaa: shaBlob(await fs.readFile(path.join(e.remoto, 'planes', 'AAA.json'))),
    bbb: shaBlob(await fs.readFile(path.join(e.remoto, 'planes', 'BBB.json'))),
  });
  const shasAntes = await shas();
  const remotoAntes = await foto(e.remoto);
  const localAntes = await foto(e.locales);
  e.olvidarPeticiones();

  const r2 = await e.sync({ ahora: MAS_TARDE });
  assert.equal(r2.codigo, 0);
  assert.equal(r2.appCreado, false);
  assert.deepEqual(e.peticiones('PUT'), []);
  assert.deepEqual(await shas(), shasAntes);
  assert.deepEqual(await foto(e.remoto), remotoAntes);
  assert.deepEqual(await foto(e.locales), localAntes);
  assert.deepEqual(r2.escrituras, { remotas: [], locales: [] });
  assert.ok(r2.asignaturas.every((a) => a.novedad === false));
  assert.equal(deAsignatura(r2, 'AAA').plan, 'sin-cambios');
  assert.equal(deAsignatura(r2, 'AAA').progreso, 'sin-cambios');
  // Ni rastro de archivos temporales
  assert.ok(Object.keys(localAntes).every((n) => !n.includes('.tmp-')), JSON.stringify(Object.keys(localAntes)));
});

// ---------- progreso.json ----------

test('progreso.json: forma esperada, sangria de 2 y estable entre ejecuciones', async (t) => {
  const e = await montar(t);
  await e.ponerPlan('AAA', textoPlan('AAA'));
  await e.ponerPlan('BBB', textoPlan('BBB'));
  await e.sync();

  const texto = await fs.readFile(e.en('AAA', 'progreso.json'), 'utf8');
  const progreso = JSON.parse(texto);
  assert.equal(texto, `${JSON.stringify(progreso, null, 2)}\n`);
  assert.deepEqual(Object.keys(progreso), CAMPOS_PROGRESO);
  assert.equal(progreso.generado, AHORA.toISOString());
  assert.equal(progreso.asignatura, 'AAA');
  assert.equal(progreso.examen, EXAMENES.AAA);
  assert.equal(progreso.diasHastaExamen, 49);
  assert.equal(progreso.resumen.horasTotales, 6);
  assert.equal(progreso.resumen.horasHechas, 0);
  assert.equal(progreso.resumen.horasRestantes, 6);
  assert.deepEqual(progreso.tareas.map((x) => x.id), ['t1', 't2', 't3']);
  assert.ok(progreso.tareas.every((x) => x.estado === 'pendiente' && x.planificadaPara.length > 0));
  assert.equal(progreso.actividad.length, 14);
  assert.equal(progreso.actividad.at(-1).fecha, '2026-03-02');
  // Solo datos de su asignatura
  assert.ok(!texto.includes('BBB'));

  // Mas tarde el mismo dia y sin cambios: ni siquiera cambia «generado».
  await e.sync({ ahora: MAS_TARDE });
  assert.equal(await fs.readFile(e.en('AAA', 'progreso.json'), 'utf8'), texto);

  // El alumno estudia (cambia app.json): ahora si se reescribe, con la hora nueva.
  let estado = JSON.parse(await e.leerRemoto('app.json'));
  estado = registrar(estado, { asignatura: 'AAA', tarea: 't1', fecha: '2026-03-02', horas: 2, completa: true }, { id: 'r-1', ahora: MAS_TARDE });
  await e.ponerRemoto('app.json', `${JSON.stringify(estado, null, 2)}\n`);
  const antesBBB = await fs.readFile(e.en('BBB', 'progreso.json'), 'utf8');
  const r3 = await e.sync({ ahora: MAS_TARDE });
  const nuevo = await e.progreso('AAA');
  assert.equal(nuevo.generado, MAS_TARDE.toISOString());
  assert.equal(nuevo.tareas[0].estado, 'hecha');
  assert.equal(nuevo.tareas[0].terminadaEl, '2026-03-02');
  assert.equal(nuevo.resumen.horasHechas, 2);
  assert.equal(nuevo.actividad.at(-1).horas, 2);
  assert.equal(deAsignatura(r3, 'AAA').progreso, 'escrito');
  // El de BBB solo se reescribe si de verdad le cambia algo.
  if (deAsignatura(r3, 'BBB').progreso === 'sin-cambios') {
    assert.equal(await fs.readFile(e.en('BBB', 'progreso.json'), 'utf8'), antesBBB);
  }
});

test('crea la subcarpeta planificacion solo si la carpeta de la asignatura existe', async (t) => {
  const e = await montar(t, { ids: ['AAA', 'BBB'], sinCarpeta: ['BBB'] });
  assert.equal(await existe(path.join(e.carpeta('AAA'), 'planificacion')), false);
  const r = await e.sync();
  assert.equal(r.codigo, 0);
  const progreso = await e.progreso('AAA');
  assert.equal(progreso.resumen.estado, 'sin-plan');
  assert.deepEqual(progreso.tareas, []);
  assert.equal(await existe(e.carpeta('BBB')), false);
});

test('carpeta inexistente: avisa y sigue con las demas', async (t) => {
  const e = await montar(t, { ids: ['AAA', 'BBB', 'CCC'], sinCarpeta: ['BBB'] });
  await e.ponerPlan('AAA', textoPlan('AAA'));
  await e.ponerPlan('CCC', textoPlan('CCC'));
  // BBB tiene plan en el repo (subido en su dia): cuenta para el calculo aunque aqui no este su carpeta.
  await e.ponerRemoto('planes/BBB.json', textoPlan('BBB'));

  const r = await e.sync();
  assert.equal(r.codigo, 0);
  assert.equal(deAsignatura(r, 'BBB').plan, 'sin-carpeta');
  assert.equal(deAsignatura(r, 'BBB').problema, 'carpeta no encontrada');
  assert.match(deAsignatura(r, 'BBB').linea, /^BBB: no existe la carpeta/);
  assert.equal(await existe(e.carpeta('BBB')), false, 'no debe crear la carpeta de la asignatura');
  assert.equal(deAsignatura(r, 'AAA').plan, 'subido');
  assert.equal(deAsignatura(r, 'CCC').plan, 'subido');
  assert.equal(await existe(e.en('CCC', 'progreso.json')), true);
  assert.equal(await e.leerRemoto('planes/BBB.json'), textoPlan('BBB'));
  assert.ok(e.peticiones('GET').includes(rutaApi('planes/BBB.json')), 'el plan remoto de BBB entra en el calculo');
});

test('carpetas relativas: se resuelven contra «raiz»', async (t) => {
  const e = await montar(t, { ids: ['AAA'] });
  await e.ponerPlan('AAA', textoPlan('AAA'));
  e.config.asignaturas[0].carpeta = path.relative(e.base, e.carpeta('AAA'));
  const r = await e.sync();
  assert.equal(deAsignatura(r, 'AAA').plan, 'subido');
  assert.equal(await existe(e.en('AAA', 'progreso.json')), true);
});

// ---------- robustez de lectura ----------

test('plan.json con BOM UTF-8 y saltos CRLF se lee bien y se sube sin BOM', async (t) => {
  const e = await montar(t, { ids: ['AAA'] });
  const texto = textoPlan('AAA', { notas: 'Ñandú' }).replace(/\n/g, '\r\n');
  await e.ponerPlan('AAA', Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(texto, 'utf8')]));
  const r = await e.sync();
  assert.equal(deAsignatura(r, 'AAA').plan, 'subido');
  assert.equal(await existe(e.en('AAA', 'plan.ERROR.txt')), false);
  const remoto = await fs.readFile(path.join(e.remoto, 'planes', 'AAA.json'));
  assert.ok(remoto.equals(Buffer.from(texto, 'utf8')), 'en el repo queda el texto original (CRLF) sin la marca BOM');

  e.olvidarPeticiones();
  const r2 = await e.sync({ ahora: MAS_TARDE });
  assert.equal(deAsignatura(r2, 'AAA').plan, 'sin-cambios');
  assert.deepEqual(e.peticiones('PUT'), []);
});

test('plan.json en UTF-16 con BOM (Windows PowerShell) tambien se entiende', async (t) => {
  const e = await montar(t, { ids: ['AAA'] });
  const texto = textoPlan('AAA', { notas: 'Señal y década' });
  await e.ponerPlan('AAA', Buffer.from(`\uFEFF${texto}`, 'utf16le'));
  const r = await e.sync();
  assert.equal(deAsignatura(r, 'AAA').plan, 'subido');
  assert.equal(await e.leerRemoto('planes/AAA.json'), texto);
});

test('plan.json guardado en «ANSI» de Windows (no es UTF-8): las tildes llegan bien al repo', async (t) => {
  const e = await montar(t, { ids: ['AAA'] });
  const texto = textoPlan('AAA', { notas: 'Señal, década y ¿cuánto?' });
  await e.ponerPlan('AAA', Buffer.from(texto, 'latin1'));
  const r = await e.sync();
  assert.equal(deAsignatura(r, 'AAA').plan, 'subido');
  assert.equal(await existe(e.en('AAA', 'plan.ERROR.txt')), false);
  assert.equal(await e.leerRemoto('planes/AAA.json'), texto, 'en el repo queda en UTF-8');

  e.olvidarPeticiones();
  const r2 = await e.sync({ ahora: MAS_TARDE });
  assert.equal(deAsignatura(r2, 'AAA').plan, 'sin-cambios');
  assert.deepEqual(e.peticiones('PUT'), []);
});

test('JSON truncado que se completa en el reintento: ni plan.ERROR.txt ni subida a medias', async (t) => {
  const e = await montar(t, { ids: ['AAA'] });
  const texto = textoPlan('AAA');
  await e.ponerPlan('AAA', texto.slice(0, Math.floor(texto.length / 2)));
  const pausas = [];
  const r = await e.sync({
    esperar: async (ms) => {
      pausas.push(ms);
      await e.ponerPlan('AAA', texto); // el profesor termina de guardar durante la pausa
    },
  });
  assert.equal(pausas.length, 1);
  assert.ok(pausas[0] > 0);
  assert.equal(deAsignatura(r, 'AAA').plan, 'subido');
  assert.equal(await existe(e.en('AAA', 'plan.ERROR.txt')), false);
  assert.equal(await e.leerRemoto('planes/AAA.json'), texto);
});

test('JSON truncado que sigue asi tras los reintentos: entonces si informa', async (t) => {
  const e = await montar(t, { ids: ['AAA'] });
  const texto = textoPlan('AAA');
  await e.ponerPlan('AAA', texto.slice(0, Math.floor(texto.length / 2)));
  let pausas = 0;
  const r = await e.sync({ esperar: async () => { pausas += 1; } });
  assert.equal(pausas, 2, 'una lectura y dos reintentos');
  assert.equal(deAsignatura(r, 'AAA').plan, 'con-errores');
  assert.match(await fs.readFile(e.en('AAA', 'plan.ERROR.txt'), 'utf8'), /JSON válido/);
  assert.equal(await e.leerRemoto('planes/AAA.json'), null);
});

test('un plan con errores de contenido (JSON bien formado) no espera reintentos', async (t) => {
  const e = await montar(t, { ids: ['AAA'] });
  await e.ponerPlan('AAA', '{ "version": 1, "asignatura": "AAA" }');
  let pausas = 0;
  await e.sync({ esperar: async () => { pausas += 1; } });
  assert.equal(pausas, 0);
  assert.equal(await existe(e.en('AAA', 'plan.ERROR.txt')), true);
});

test('archivo bloqueado (EBUSY) a la primera: se reintenta y se sube', async (t) => {
  const e = await montar(t, { ids: ['AAA'] });
  await e.ponerPlan('AAA', textoPlan('AAA'));
  let lecturas = 0;
  const r = await e.sync({
    leerArchivo: async (ruta) => {
      lecturas += 1;
      if (lecturas === 1) throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
      return fs.readFile(ruta);
    },
  });
  assert.equal(lecturas, 2);
  assert.equal(deAsignatura(r, 'AAA').plan, 'subido');
  assert.equal(await existe(e.en('AAA', 'plan.ERROR.txt')), false);
});

test('archivo bloqueado (EPERM) en todos los intentos: informa, no sube y luego se recupera', async (t) => {
  const e = await montar(t, { ids: ['AAA'] });
  await e.ponerPlan('AAA', textoPlan('AAA'));
  let lecturas = 0;
  const r = await e.sync({
    leerArchivo: async () => {
      lecturas += 1;
      throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' });
    },
  });
  assert.equal(lecturas, 3);
  assert.equal(r.codigo, 0);
  assert.equal(deAsignatura(r, 'AAA').plan, 'bloqueado');
  assert.equal(await e.leerRemoto('planes/AAA.json'), null);
  const informe = await fs.readFile(e.en('AAA', 'plan.ERROR.txt'), 'utf8');
  assert.match(informe, /NO SE HA PODIDO LEER/);
  assert.match(informe, /EPERM/);

  const r2 = await e.sync({ ahora: MAS_TARDE });
  assert.equal(deAsignatura(r2, 'AAA').plan, 'subido');
  assert.equal(await existe(e.en('AAA', 'plan.ERROR.txt')), false);
});

// ---------- conflictos y fallos del repo ----------

test('conflicto al subir un plan: relee y reintenta', async (t) => {
  const e = await montar(t, { ids: ['AAA'] });
  const texto = textoPlan('AAA', { tareas: tareas(4) });
  await e.ponerPlan('AAA', texto);
  let colado = false;
  e.srv.servidor.falsa.antes = async ({ metodo, ruta }) => {
    if (metodo === 'PUT' && ruta === rutaApi('planes/AAA.json') && !colado) {
      colado = true; // otro PC sube su version justo antes
      await e.ponerRemoto('planes/AAA.json', textoPlan('AAA', { tareas: tareas(1) }));
    }
  };
  const r = await e.sync();
  assert.equal(r.codigo, 0);
  assert.equal(deAsignatura(r, 'AAA').plan, 'subido');
  assert.equal(await e.leerRemoto('planes/AAA.json'), texto);
  assert.equal(e.peticiones('PUT').filter((x) => x === rutaApi('planes/AAA.json')).length, 2);
  // El progreso sale de lo que ha quedado en el repo (4 tareas)
  assert.equal((await e.progreso('AAA')).tareas.length, 4);
});

test('si la app crea app.json a la vez, no se pisa', async (t) => {
  const e = await montar(t, { ids: ['AAA'] });
  const deLaApp = `${JSON.stringify(estadoInicial({ asignaturas: [{ id: 'AAA', examen: '2026-06-01' }], ahora: AHORA }), null, 2)}\n`;
  let colado = false;
  e.srv.servidor.falsa.antes = async ({ metodo, ruta }) => {
    if (metodo === 'PUT' && ruta === rutaApi('app.json') && !colado) {
      colado = true;
      await e.ponerRemoto('app.json', deLaApp);
    }
  };
  const r = await e.sync();
  assert.equal(r.codigo, 0);
  assert.equal(r.appCreado, false);
  assert.equal(await e.leerRemoto('app.json'), deLaApp);
  assert.equal((await e.progreso('AAA')).examen, '2026-06-01');
});

test('si GitHub rechaza la creacion de app.json y sigue sin existir: avisa y no escribe progreso', async (t) => {
  const e = await montar(t, { ids: ['AAA'] });
  await e.ponerPlan('AAA', textoPlan('AAA'));
  const r = await e.sync({
    fetch: async (url, opciones) => {
      if (opciones.method === 'PUT' && String(url).endsWith('/contents/app.json')) {
        return new Response(JSON.stringify({ message: 'Conflict' }), { status: 409, headers: { 'Content-Type': 'application/json' } });
      }
      return fetch(url, opciones);
    },
  });
  assert.equal(r.codigo, 0);
  assert.equal(r.appCreado, false);
  assert.equal(await e.leerRemoto('app.json'), null);
  assert.equal(await e.leerRemoto('planes/AAA.json'), textoPlan('AAA'), 'el plan si se sube');
  assert.equal(await existe(e.en('AAA', 'progreso.json')), false);
  assert.ok(e.lineas.some((l) => l.nivel === 'aviso' && /No se ha podido crear app\.json/.test(l.texto)));
});

test('sin red: mensaje breve y codigo 0; la revision local se hace igual', async (t) => {
  const e = await montar(t);
  await e.ponerPlan('AAA', textoPlan('AAA'));
  await e.ponerPlan('BBB', '{ "tareas": 3 }');
  const r = await e.sync({ fetch: async () => { throw new TypeError('fetch failed'); } });
  assert.equal(r.codigo, 0);
  assert.equal(r.motivo, 'sin-red');
  assert.ok(e.lineas.some((l) => /Sin conexión/.test(l.texto)));
  assert.deepEqual(e.srv.servidor.falsa.registro, []);
  assert.equal(await existe(e.en('AAA', 'progreso.json')), false);
  assert.equal(await existe(e.en('BBB', 'plan.ERROR.txt')), true, 'avisar al profesor no depende de la red');
  assert.equal(deAsignatura(r, 'AAA').plan, 'pendiente');
});

test('limite de peticiones de GitHub: codigo 0 (se reintentara)', async (t) => {
  const e = await montar(t, { ids: ['AAA'] });
  e.srv.servidor.falsa.limite = true;
  const r = await e.sync();
  assert.equal(r.codigo, 0);
  assert.equal(r.motivo, 'limite');
});

test('token rechazado: mensaje claro y codigo 1', async (t) => {
  const e = await montar(t, { ids: ['AAA'] });
  await e.ponerPlan('AAA', textoPlan('AAA'));
  const r = await e.sync({ token: 'invalido-abc' });
  assert.equal(r.codigo, 1);
  assert.equal(r.motivo, 'auth');
  const error = e.lineas.find((l) => l.nivel === 'error');
  assert.match(error.texto, /gh auth login/);
  assert.ok(!error.texto.includes('invalido-abc'), 'el token no se imprime');
  assert.deepEqual(await foto(e.remoto), {});
});

test('token sin permiso de escritura: codigo 1 y nada escrito', async (t) => {
  const e = await montar(t, { ids: ['AAA'] });
  const r = await e.sync({ token: 'solo-lectura-abc' });
  assert.equal(r.codigo, 1);
  assert.equal(r.motivo, 'auth');
  assert.deepEqual(await foto(e.remoto), {});
});

test('repositorio inexistente: mensaje claro y codigo 1', async (t) => {
  const e = await montar(t, { ids: ['AAA'] });
  e.config.repo = 'dueno/no-existe';
  const r = await e.sync();
  assert.equal(r.codigo, 1);
  assert.equal(r.motivo, 'repo');
  assert.ok(e.lineas.some((l) => l.nivel === 'error' && l.texto.includes('dueno/no-existe')));
  assert.deepEqual(await foto(e.remoto), {});
});

test('el token se tacha aunque un mensaje lo llegara a contener', async (t) => {
  const e = await montar(t, { ids: ['AAA'] });
  e.config.repo = `dueno/${TOKEN}`; // repo inexistente cuyo nombre coincide con el token: el mensaje nombra el repo
  const r = await e.sync();
  assert.equal(r.codigo, 1);
  assert.equal(r.motivo, 'repo');
  assert.ok(e.lineas.length > 0);
  assert.ok(e.lineas.every((l) => !l.texto.includes(TOKEN)), 'el token no debe salir en ningun mensaje');
  assert.ok(e.lineas.some((l) => l.texto.includes('dueno/***')));
});

test('sin token o con configuracion no valida no se hace ninguna peticion', async (t) => {
  const e = await montar(t, { ids: ['AAA'] });
  const sinToken = await e.sync({ token: '' });
  assert.equal(sinToken.codigo, 2);
  assert.equal(sinToken.motivo, 'sin-token');
  assert.ok(e.lineas.some((l) => l.texto === AYUDA_TOKEN));
  const malConfig = await sincronizar({ config: { repo: 'sin-barra', asignaturas: [] }, token: TOKEN, log: (n, x) => e.lineas.push({ nivel: n, texto: x }) });
  assert.equal(malConfig.codigo, 1);
  assert.equal(malConfig.motivo, 'config');
  assert.deepEqual(e.srv.servidor.falsa.registro, []);
});

// ---------- --dry-run ----------

test('dryRun no escribe nada y cuenta lo que haria', async (t) => {
  const e = await montar(t);
  await e.ponerPlan('AAA', textoPlan('AAA'));
  await e.ponerPlan('BBB', '{ "tareas": 3 }');
  const localAntes = await foto(e.locales);
  const r = await e.sync({ dryRun: true });
  assert.equal(r.codigo, 0);
  assert.equal(r.dryRun, true);
  assert.deepEqual(e.peticiones('PUT'), []);
  assert.deepEqual(await foto(e.remoto), {});
  assert.deepEqual(await foto(e.locales), localAntes);
  assert.deepEqual(r.escrituras.remotas, ['app.json', 'planes/AAA.json', 'hechas.json']);
  assert.deepEqual([...r.escrituras.locales].sort(), [
    e.en('AAA', 'progreso.json'), e.en('BBB', 'plan.ERROR.txt'), e.en('BBB', 'progreso.json'),
  ].sort());
  assert.match(deAsignatura(r, 'AAA').linea, /se subiría el plan/);
  assert.match(deAsignatura(r, 'AAA').linea, /se actualizaría progreso\.json/);
});

// ---------- token ----------

test('obtenerToken: GH_TOKEN, luego GITHUB_TOKEN, luego «gh auth token»', async () => {
  const llamadas = [];
  const ejecutar = async (archivo, argumentos) => {
    llamadas.push([archivo, ...argumentos]);
    return 'tok-de-gh\r\n';
  };
  assert.equal(await obtenerToken({ env: { GH_TOKEN: ' tok-a ', GITHUB_TOKEN: 'tok-b' }, ejecutar }), 'tok-a');
  assert.equal(await obtenerToken({ env: { GH_TOKEN: '  ', GITHUB_TOKEN: 'tok-b' }, ejecutar }), 'tok-b');
  assert.deepEqual(llamadas, [], 'con variable de entorno no se llama a gh');
  assert.equal(await obtenerToken({ env: {}, gh: 'C:\\ruta con espacios\\gh.exe', ejecutar }), 'tok-de-gh');
  assert.deepEqual(llamadas, [['C:\\ruta con espacios\\gh.exe', 'auth', 'token']]);
});

test('obtenerToken: con varios candidatos de gh, prueba el siguiente si el primero falla', async () => {
  const llamadas = [];
  const ejecutar = async (archivo) => {
    llamadas.push(archivo);
    return archivo === 'gh' ? 'tok-del-path\n' : null;
  };
  assert.equal(await obtenerToken({ env: {}, gh: ['C:\\ya no existe\\gh.exe', 'gh'], ejecutar }), 'tok-del-path');
  assert.deepEqual(llamadas, ['C:\\ya no existe\\gh.exe', 'gh']);
  llamadas.length = 0;
  assert.equal(await obtenerToken({ env: {}, gh: ['gh', 'gh', ''], ejecutar: async (a) => { llamadas.push(a); return null; } }), null);
  assert.deepEqual(llamadas, ['gh'], 'no repite candidatos');
});

test('obtenerToken: null si gh no esta, falla o no devuelve un token', async () => {
  assert.equal(await obtenerToken({ env: {}, ejecutar: async () => null }), null);
  assert.equal(await obtenerToken({ env: {}, ejecutar: async () => '' }), null);
  assert.equal(await obtenerToken({ env: {}, ejecutar: async () => 'no has iniciado sesion' }), null);
  assert.equal(await obtenerToken({ env: {}, ejecutar: async () => { throw new Error('ENOENT'); } }), null);
  // Con el ejecutor de verdad y un programa que no existe (nunca el gh real).
  const falso = path.join(os.tmpdir(), `no-existe-${process.pid}`, 'gh.exe');
  assert.equal(await obtenerToken({ env: {}, gh: falso }), null);
});

// ---------- configuracion ----------

test('validarConfig: acepta el formato del contrato y explica lo que falla', () => {
  const buena = validarConfig({
    repo: 'https://github.com/dueno/datos', horasMin: 5, horasMax: 8, horasDiaExamen: 3,
    asignaturas: [{ id: 'AAA', carpeta: ' C:\\x\\AAA ', examen: '2027-01-24' }],
  });
  assert.deepEqual(buena.errores, []);
  assert.deepEqual(buena.config, {
    repo: 'dueno/datos', apiBase: undefined, horasMin: 5, horasMax: 8, horasDiaExamen: 3,
    asignaturas: [{ id: 'AAA', carpeta: 'C:\\x\\AAA', examen: '2027-01-24' }],
  });

  const mala = validarConfig({
    repo: 'solo-nombre', horasMax: 'ocho',
    asignaturas: [{ id: 'A A', carpeta: '', examen: '2027-02-30' }, { id: 'BBB', carpeta: 'x', examen: '2027-01-01' }, { id: 'bbb', carpeta: 'y', examen: '2027-01-01' }],
  });
  assert.equal(mala.config, null);
  assert.equal(mala.errores.length, 6);
  assert.equal(validarConfig(null).config, null);
  assert.equal(validarConfig({ repo: 'a/b', asignaturas: [] }).config, null);
});

test('leerConfig: archivo ausente, JSON roto y archivo con BOM', async (t) => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'plan-sync-cfg-'));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const ausente = await leerConfig(path.join(base, 'no-esta.json'));
  assert.equal(ausente.config, null);
  assert.match(ausente.errores.join('\n'), /No existe el archivo de configuración/);

  await fs.writeFile(path.join(base, 'rota.json'), '{ "repo": ');
  assert.match((await leerConfig(path.join(base, 'rota.json'))).errores.join('\n'), /no es un JSON válido/);

  const buena = { repo: 'dueno/datos', asignaturas: [{ id: 'AAA', carpeta: 'x', examen: '2027-01-24' }] };
  await fs.writeFile(path.join(base, 'bom.json'), `\uFEFF${JSON.stringify(buena)}`);
  const leida = await leerConfig(path.join(base, 'bom.json'));
  assert.deepEqual(leida.errores, []);
  assert.equal(leida.config.repo, 'dueno/datos');
});

// ---------- registro ----------

test('anotarEnRegistro: añade lineas con fecha y recorta al pasar del maximo', async (t) => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'plan-sync-log-'));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const ruta = path.join(base, 'sync.log');
  await anotarEnRegistro(ruta, [], { ahora: AHORA });
  assert.equal(await existe(ruta), false, 'sin lineas no crea el archivo');

  await anotarEnRegistro(ruta, ['AAA: plan subido.', 'dos\nlineas'], { ahora: AHORA });
  await anotarEnRegistro(ruta, ['Sin cambios.'], { ahora: MAS_TARDE });
  assert.equal(await fs.readFile(ruta, 'utf8'), [
    '2026-03-02 10:00:00  AAA: plan subido.',
    '2026-03-02 10:00:00  dos',
    '2026-03-02 10:00:00  lineas',
    '2026-03-02 11:30:00  Sin cambios.',
    '',
  ].join('\n'));

  for (let i = 0; i < 60; i += 1) {
    await anotarEnRegistro(ruta, [`línea de relleno número ${i} ${'x'.repeat(80)}`], { ahora: AHORA, maximo: 2000 });
  }
  const texto = await fs.readFile(ruta, 'utf8');
  assert.ok(Buffer.byteLength(texto) <= 2000, `ocupa ${Buffer.byteLength(texto)} bytes`);
  const lineas = texto.split('\n').filter((l) => l !== '');
  assert.ok(lineas.length >= 5);
  assert.ok(lineas.every((l) => /^2026-03-02 10:00:00 {2}línea de relleno número \d+ x{80}$/.test(l)), 'solo lineas enteras');
  assert.match(lineas.at(-1), /número 59 /);
  assert.deepEqual((await fs.readdir(base)).sort(), ['sync.log']);
});

// ---------- linea de comandos ----------

// Entorno para el programa hijo: sin tokens y con un PATH vacio (asi es imposible que encuentre
// el «gh» de verdad de esta maquina).
function entornoLimpio(pathVacio, extra = {}) {
  const env = {};
  for (const [clave, valor] of Object.entries(process.env)) {
    if (!['PATH', 'GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN'].includes(clave.toUpperCase())) env[clave] = valor;
  }
  return { ...env, PATH: pathVacio, ...extra };
}

function cli(argumentos, env) {
  return new Promise((resolver) => {
    execFile(process.execPath, [SYNC, ...argumentos], { env, cwd: env.PATH, windowsHide: true, timeout: 60000 }, (error, stdout, stderr) => {
      resolver({ codigo: error ? error.code : 0, stdout, stderr });
    });
  });
}

async function montarCli(t, opciones) {
  const e = await montar(t, opciones);
  e.rutaConfig = path.join(e.base, 'cfg', 'sync.config.json');
  e.rutaRegistro = path.join(e.base, 'cfg', 'sync.log');
  e.pathVacio = path.join(e.base, 'path-vacio');
  await fs.mkdir(path.join(e.base, 'cfg'));
  await fs.mkdir(e.pathVacio);
  e.guardarConfig = () => fs.writeFile(e.rutaConfig, JSON.stringify(e.config, null, 2));
  await e.guardarConfig();
  e.ghFalso = path.join(e.base, 'no-existe', 'gh.exe');
  e.cli = (argumentos = [], extra = {}) => cli(['--config', e.rutaConfig, '--gh', e.ghFalso, ...argumentos], entornoLimpio(e.pathVacio, extra));
  return e;
}

test('CLI: sin token termina con codigo 2 y explica como instalar gh e iniciar sesion', async (t) => {
  const e = await montarCli(t, { ids: ['AAA'] });
  await e.ponerPlan('AAA', textoPlan('AAA'));
  const r = await e.cli();
  assert.equal(r.codigo, 2);
  assert.match(r.stderr, /No encuentro un token de GitHub/);
  assert.match(r.stderr, /winget install --id GitHub\.cli/);
  assert.match(r.stderr, /gh auth login/);
  assert.deepEqual(e.srv.servidor.falsa.registro, [], 'sin token no se hace ninguna peticion');
  assert.deepEqual(await foto(e.remoto), {});
  assert.match(await fs.readFile(e.rutaRegistro, 'utf8'), /ERROR: No encuentro un token de GitHub/);
});

test('CLI: sin «gh» en el PATH y sin variables de entorno tambien es codigo 2', async (t) => {
  const e = await montarCli(t, { ids: ['AAA'] });
  const r = await cli(['--config', e.rutaConfig], entornoLimpio(e.pathVacio));
  assert.equal(r.codigo, 2);
  assert.deepEqual(e.srv.servidor.falsa.registro, []);
});

test('CLI: ejecucion normal, una linea por asignatura, registro con fecha y token nunca a la vista', async (t) => {
  const e = await montarCli(t, { ids: ['AAA', 'BBB'], sinCarpeta: ['BBB'] });
  await e.ponerPlan('AAA', textoPlan('AAA'));
  const r = await e.cli([], { GH_TOKEN: TOKEN });
  assert.equal(r.codigo, 0, r.stderr);
  const lineas = r.stdout.split(/\r?\n/).filter((l) => l !== '');
  assert.equal(lineas.filter((l) => l.startsWith('AAA: ')).length, 1);
  assert.equal(lineas.filter((l) => l.startsWith('BBB: ')).length, 1);
  assert.match(r.stdout, /AAA: plan subido \(3 tareas\); progreso\.json actualizado\./);
  assert.equal(await e.leerRemoto('planes/AAA.json'), textoPlan('AAA'));
  assert.ok((await e.leerRemoto('app.json')) !== null);
  const registro1 = await fs.readFile(e.rutaRegistro, 'utf8');
  assert.match(registro1, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} {2}Creado app\.json/m);
  assert.match(registro1, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} {2}AAA: plan subido/m);

  // Segunda ejecucion: GITHUB_TOKEN tambien vale; nada que hacer.
  e.olvidarPeticiones();
  const r2 = await e.cli(['--verbose'], { GITHUB_TOKEN: TOKEN });
  assert.equal(r2.codigo, 0, r2.stderr);
  assert.match(r2.stdout, /AAA: plan sin cambios; progreso sin cambios\./);
  assert.deepEqual(e.peticiones('PUT'), []);
  const registro2 = await fs.readFile(e.rutaRegistro, 'utf8');
  assert.ok(registro2.startsWith(registro1), 'el registro solo crece');
  assert.ok(registro2.length > registro1.length);

  for (const texto of [r.stdout, r.stderr, r2.stdout, r2.stderr, registro2]) {
    assert.ok(!texto.includes(TOKEN), 'el token no debe aparecer en ninguna salida');
  }
});

test('CLI: sin cambios deja una sola linea en el registro, con lo que sigue pendiente', async (t) => {
  const e = await montarCli(t, { ids: ['AAA', 'BBB'], sinCarpeta: ['BBB'] });
  await e.ponerPlan('AAA', textoPlan('AAA'));
  await e.cli([], { GH_TOKEN: TOKEN });
  const antes = (await fs.readFile(e.rutaRegistro, 'utf8')).split('\n').length;
  await e.cli([], { GH_TOKEN: TOKEN });
  const lineas = (await fs.readFile(e.rutaRegistro, 'utf8')).split('\n');
  assert.equal(lineas.length, antes + 1);
  assert.match(lineas.at(-2), /Sin cambios \(2 asignaturas\)\. Sigue pendiente: BBB \(carpeta no encontrada\)\.$/);
});

test('CLI: sin red termina con codigo 0 y un mensaje breve', async (t) => {
  const e = await montarCli(t, { ids: ['AAA'] });
  await e.ponerPlan('AAA', textoPlan('AAA'));
  // Un puerto local en el que ya no escucha nadie.
  const otro = await arrancar({ raiz: path.join(e.base, 'estaticos'), datos: e.remoto });
  await otro.cerrar();
  e.config.apiBase = otro.apiBase;
  await e.guardarConfig();
  const r = await e.cli([], { GH_TOKEN: TOKEN });
  assert.equal(r.codigo, 0, r.stderr);
  assert.match(r.stdout, /Sin conexión con GitHub/);
  assert.equal(r.stdout.split(/\r?\n/).filter((l) => l !== '').length, 1, r.stdout);
  assert.equal(await existe(e.en('AAA', 'progreso.json')), false);
  assert.ok(!`${r.stdout}${r.stderr}`.includes(TOKEN));
});

test('CLI: --dry-run no escribe nada (ni repo, ni carpetas, ni registro)', async (t) => {
  const e = await montarCli(t);
  await e.ponerPlan('AAA', textoPlan('AAA'));
  await e.ponerPlan('BBB', '{ "tareas": [] ');
  const localAntes = await foto(e.locales);
  const r = await e.cli(['--dry-run'], { GH_TOKEN: TOKEN });
  assert.equal(r.codigo, 0, r.stderr);
  assert.match(r.stdout, /Simulación/);
  assert.match(r.stdout, /Se crearía app\.json/);
  assert.match(r.stdout, /AAA: se subiría el plan \(3 tareas\); se actualizaría progreso\.json\./);
  assert.match(r.stdout, /BBB: plan\.json con 1 error: no se sube/);
  assert.deepEqual(e.peticiones('PUT'), []);
  assert.deepEqual(await foto(e.remoto), {});
  assert.deepEqual(await foto(e.locales), localAntes);
  assert.equal(await existe(e.rutaRegistro), false);
});

test('CLI: configuracion ausente o token rechazado terminan con codigo 1', async (t) => {
  const e = await montarCli(t, { ids: ['AAA'] });
  const sinConfig = await cli(['--config', path.join(e.base, 'cfg', 'otra.json'), '--gh', e.ghFalso], entornoLimpio(e.pathVacio, { GH_TOKEN: TOKEN }));
  assert.equal(sinConfig.codigo, 1);
  assert.match(sinConfig.stderr, /No existe el archivo de configuración/);

  const rechazado = await e.cli([], { GH_TOKEN: 'invalido-xyz' });
  assert.equal(rechazado.codigo, 1);
  assert.match(rechazado.stderr, /gh auth login/);
  assert.ok(!`${rechazado.stdout}${rechazado.stderr}`.includes('invalido-xyz'));
  assert.ok(!(await fs.readFile(e.rutaRegistro, 'utf8')).includes('invalido-xyz'));
});

test('CLI: tambien arranca si se le llama a traves de un enlace a la carpeta del proyecto', async (t) => {
  // El enlace apunta a una COPIA del programa en la carpeta temporal, nunca al proyecto de verdad:
  // asi, pase lo que pase al borrar, lo unico que se puede perder es la copia.
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'plan-sync-enlace-'));
  const copia = path.join(base, 'copia');
  const enlace = path.join(base, 'proyecto enlazado');
  t.after(async () => {
    await fs.rmdir(enlace).catch(() => fs.unlink(enlace).catch(() => {})); // primero el enlace, sin seguirlo
    await fs.rm(base, { recursive: true, force: true });
  });
  const proyecto = path.dirname(path.dirname(SYNC));
  await fs.mkdir(path.join(copia, 'tools'), { recursive: true });
  await fs.mkdir(path.join(copia, 'js'));
  await fs.copyFile(SYNC, path.join(copia, 'tools', 'sync.mjs'));
  for (const nombre of await fs.readdir(path.join(proyecto, 'js'))) {
    if (nombre.endsWith('.js')) await fs.copyFile(path.join(proyecto, 'js', nombre), path.join(copia, 'js', nombre));
  }
  try {
    await fs.symlink(copia, enlace, 'junction');
  } catch (error) {
    t.skip(`no se pueden crear enlaces aqui (${error.code})`);
    return;
  }
  const ejecutar = (programa) => new Promise((resolver) => {
    execFile(process.execPath, [programa, '--help'], { env: entornoLimpio(base), cwd: base, windowsHide: true, timeout: 60000 }, (error, stdout, stderr) => {
      resolver({ codigo: error ? error.code : 0, stdout, stderr });
    });
  });
  const directo = await ejecutar(path.join(copia, 'tools', 'sync.mjs'));
  assert.equal(directo.codigo, 0, directo.stderr);
  assert.match(directo.stdout, /--dry-run/);
  const porEnlace = await ejecutar(path.join(enlace, 'tools', 'sync.mjs'));
  assert.equal(porEnlace.codigo, 0, porEnlace.stderr);
  assert.equal(porEnlace.stdout, directo.stdout, 'a traves del enlace el programa debe ejecutarse, no quedarse mudo');
});

test('principal: --help y opciones desconocidas no tocan nada', async () => {
  const salida = [];
  const errores = [];
  const opciones = { env: {}, escribir: (x) => salida.push(x), escribirError: (x) => errores.push(x) };
  assert.equal(await principal(['--help'], opciones), 0);
  assert.match(salida.join('\n'), /--dry-run/);
  assert.equal(await principal(['--no-existe'], opciones), 1);
  assert.match(errores.join('\n'), /Opción desconocida: --no-existe/);
  assert.equal(await principal(['--config'], opciones), 1);
});

// ---------- regresiones de la revision ----------

// Un fetch que pasa todo a la API falsa pero dice que el repositorio es publico.
async function fetchPublico(url, opciones) {
  const respuesta = await fetch(url, opciones);
  if (!/\/repos\/[^/]+\/[^/]+$/.test(String(url))) return respuesta;
  const datos = await respuesta.json();
  return new Response(JSON.stringify({ ...datos, private: false }), { status: respuesta.status, headers: { 'Content-Type': 'application/json' } });
}

async function esSoloLectura(ruta) {
  return ((await fs.stat(ruta)).mode & 0o200) === 0;
}

test('validarConfig: dos asignaturas no pueden compartir carpeta', () => {
  const raiz = os.tmpdir();
  const con = (c1, c2) => validarConfig({
    repo: REPO,
    asignaturas: [{ id: 'AAA', carpeta: c1, examen: '2027-01-24' }, { id: 'BBB', carpeta: c2, examen: '2027-01-25' }],
  }, { raiz });

  const repetida = con('carpetas/x', 'carpetas/x');
  assert.equal(repetida.config, null);
  assert.equal(repetida.errores.length, 1);
  assert.match(repetida.errores[0], /^asignaturas\[1\]: la carpeta "carpetas\/x" ya está puesta en asignaturas\[0\]/);
  // La misma carpeta escrita de otra manera: con vueltas, con barra final, relativa y absoluta.
  assert.equal(con('carpetas/x', `${path.join('carpetas', 'y', '..', 'x')}${path.sep}`).config, null);
  assert.equal(con('carpetas/x', path.join(raiz, 'carpetas', 'x')).config, null);
  if (process.platform === 'win32') assert.equal(con('carpetas\\x', 'CARPETAS\\X').config, null, 'Windows no distingue mayusculas');
  // Carpetas distintas (aunque una este dentro de la otra) si valen.
  assert.notEqual(con('carpetas/x', 'carpetas/y').config, null);
  assert.notEqual(con('carpetas/x', 'carpetas/x/dentro').config, null);
});

test('dos ids en la misma carpeta: error de configuracion y ni una escritura ni una peticion', async (t) => {
  const e = await montar(t);
  await e.ponerPlan('AAA', textoPlan('AAA'));
  e.config.asignaturas[1].carpeta = e.config.asignaturas[0].carpeta;
  const antes = await foto(e.locales);
  for (let pasada = 1; pasada <= 2; pasada += 1) {
    const r = await e.sync();
    assert.equal(r.codigo, 1);
    assert.equal(r.motivo, 'config');
    assert.deepEqual(r.escrituras, { remotas: [], locales: [] });
  }
  assert.ok(e.lineas.some((l) => l.nivel === 'error' && /ya está puesta en asignaturas\[0\]/.test(l.texto)));
  assert.deepEqual(e.srv.servidor.falsa.registro, []);
  assert.deepEqual(await foto(e.locales), antes, 'ni plan.ERROR.txt falso ni progreso.json de la asignatura equivocada');
  assert.deepEqual(await foto(e.remoto), {});
});

test('dos carpetas que son la misma a traves de un enlace tambien se rechazan', async (t) => {
  const e = await montar(t);
  await e.ponerPlan('AAA', textoPlan('AAA'));
  const enlace = path.join(e.locales, 'enlace a AAA');
  try {
    await fs.symlink(e.carpeta('AAA'), enlace, 'junction');
  } catch (error) {
    t.skip(`no se pueden crear enlaces aqui (${error.code})`);
    return;
  }
  try {
    e.config.asignaturas[1].carpeta = enlace;
    const antes = await foto(e.carpeta('AAA'));
    const r = await e.sync();
    assert.equal(r.codigo, 1);
    assert.equal(r.motivo, 'config');
    assert.ok(e.lineas.some((l) => l.nivel === 'error' && /AAA y de BBB son en realidad la misma/.test(l.texto)));
    assert.deepEqual(e.srv.servidor.falsa.registro, []);
    assert.deepEqual(await foto(e.carpeta('AAA')), antes);
  } finally {
    await fs.rmdir(enlace).catch(() => fs.unlink(enlace).catch(() => {})); // el enlace, sin seguirlo
  }
});

test('repositorio publico: no se sube nada y se dice por que', async (t) => {
  const e = await montar(t);
  await e.ponerPlan('AAA', textoPlan('AAA'));
  await e.ponerPlan('BBB', '{ "tareas": 3 }');
  const r = await e.sync({ fetch: fetchPublico });
  assert.equal(r.codigo, 1);
  assert.equal(r.motivo, 'repo-publico');
  assert.equal(r.appCreado, false);
  assert.deepEqual(e.peticiones('PUT'), []);
  assert.deepEqual(await foto(e.remoto), {});
  assert.deepEqual(r.escrituras.remotas, []);
  const error = e.lineas.find((l) => l.nivel === 'error');
  assert.match(error.texto, /dueno\/datos es público/);
  assert.match(error.texto, /no subo nada/);
  assert.match(error.texto, /"permitirRepoPublico": true/);
  // Lo que no sale del PC se hace igual; el progreso, que depende del repo, no.
  assert.equal(await existe(e.en('BBB', 'plan.ERROR.txt')), true);
  assert.equal(await existe(e.en('AAA', 'progreso.json')), false);
  // En una simulacion tampoco «se subiria».
  const simulado = await e.sync({ fetch: fetchPublico, dryRun: true });
  assert.equal(simulado.motivo, 'repo-publico');
  assert.deepEqual(simulado.escrituras.remotas, []);
});

test('repositorio publico con app.json ya creado: tampoco se suben los planes', async (t) => {
  const e = await montar(t, { ids: ['AAA'] });
  await e.ponerPlan('AAA', textoPlan('AAA'));
  assert.equal((await e.sync()).codigo, 0); // mientras era privado
  await e.ponerPlan('AAA', textoPlan('AAA', { notas: 'versión nueva' }));
  e.olvidarPeticiones();
  const r = await e.sync({ fetch: fetchPublico, ahora: MAS_TARDE });
  assert.equal(r.codigo, 1);
  assert.equal(r.motivo, 'repo-publico');
  assert.deepEqual(e.peticiones('PUT'), []);
  assert.equal(await e.leerRemoto('planes/AAA.json'), textoPlan('AAA'));
});

test('repositorio publico permitido expresamente en la configuracion: se sincroniza', async (t) => {
  const e = await montar(t, { ids: ['AAA'] });
  await e.ponerPlan('AAA', textoPlan('AAA'));
  e.config.permitirRepoPublico = true;
  const r = await e.sync({ fetch: fetchPublico });
  assert.equal(r.codigo, 0);
  assert.equal(await e.leerRemoto('planes/AAA.json'), textoPlan('AAA'));
  assert.ok(e.lineas.some((l) => l.nivel === 'detalle' && /es público/.test(l.texto)));
  // Solo vale un booleano: "si" o 1 no abren la puerta por despiste.
  for (const valor of ['true', 1, 'si']) {
    const v = validarConfig({ ...e.config, permitirRepoPublico: valor });
    assert.equal(v.config, null);
    assert.match(v.errores.join('\n'), /permitirRepoPublico/);
  }
  assert.equal(validarConfig({ ...e.config, permitirRepoPublico: false }).config.permitirRepoPublico, undefined);
});

test('plan.json en UTF-8 con un byte suelto en ANSI: las tildes llegan bien y se avisa al profesor', async (t) => {
  const e = await montar(t, { ids: ['AAA'] });
  const texto = textoPlan('AAA', { nombre: 'Álgebra y geometría', notas: 'Teoría del año. Diseño MARCA' });
  const bytes = Buffer.from(texto, 'utf8');
  // La ñ de «Diseño» (C3 B1 en UTF-8) pasa a ser el byte F1, como al añadir una linea en ANSI.
  const i = bytes.indexOf(Buffer.from('Diseño MARCA', 'utf8')) + 4;
  assert.deepEqual([...bytes.subarray(i, i + 2)], [0xc3, 0xb1]);
  await e.ponerPlan('AAA', Buffer.concat([bytes.subarray(0, i), Buffer.from([0xf1]), bytes.subarray(i + 2)]));

  const r = await e.sync();
  assert.equal(deAsignatura(r, 'AAA').plan, 'subido');
  assert.equal(await e.leerRemoto('planes/AAA.json'), texto, 'en el repo queda el texto bien leido, sin «Ã»');
  assert.equal(deAsignatura(r, 'AAA').avisos, 1);
  const avisos = await fs.readFile(e.en('AAA', 'plan.AVISOS.txt'), 'utf8');
  assert.match(avisos, /mezcla dos codificaciones/);
  const linea = texto.slice(0, texto.indexOf('Diseño')).split('\n').length;
  assert.ok(avisos.includes(`está en la línea ${linea})`), avisos);
  assert.equal(await existe(e.en('AAA', 'plan.ERROR.txt')), false);

  e.olvidarPeticiones();
  const antes = await foto(e.locales);
  const r2 = await e.sync({ ahora: MAS_TARDE });
  assert.equal(deAsignatura(r2, 'AAA').plan, 'sin-cambios');
  assert.deepEqual(e.peticiones('PUT'), []);
  assert.deepEqual(await foto(e.locales), antes);
});

test('plan.json en ANSI con un caracter suelto en UTF-8: tambien se lee bien', async (t) => {
  const e = await montar(t, { ids: ['AAA'] });
  const texto = textoPlan('AAA', { notas: 'Señal y década, MARCA' });
  const ansi = Buffer.from(texto, 'latin1');
  const i = ansi.indexOf(Buffer.from('MARCA', 'latin1'));
  await e.ponerPlan('AAA', Buffer.concat([ansi.subarray(0, i), Buffer.from('año', 'utf8'), ansi.subarray(i + 5)]));
  const r = await e.sync();
  assert.equal(deAsignatura(r, 'AAA').plan, 'subido');
  assert.equal(await e.leerRemoto('planes/AAA.json'), texto.replace('MARCA', 'año'));
  assert.match(await fs.readFile(e.en('AAA', 'plan.AVISOS.txt'), 'utf8'), /mezcla dos codificaciones/);
});

test('plan.json todo en ANSI con parejas que parecen UTF-8 por casualidad («QUÉ…», «PERDIÓ»»): sigue siendo ANSI', async (t) => {
  const e = await montar(t, { ids: ['AAA'] });
  // En windows-1252, «É…» son los bytes C9 85 y «Ó»» son D3 BB: las dos parejas son UTF-8 bien formado.
  const texto = textoPlan('AAA', { nombre: '¿QUÉ…? «PERDIÓ» la sesión', notas: 'Señal y década' });
  const ansi = Buffer.from([...texto].map((c) => (c === '…' ? 0x85 : c.codePointAt(0))));
  assert.ok(ansi.includes(Buffer.from([0xc9, 0x85])) && ansi.includes(Buffer.from([0xd3, 0xbb])));
  await e.ponerPlan('AAA', ansi);
  const r = await e.sync();
  assert.equal(deAsignatura(r, 'AAA').plan, 'subido');
  assert.equal(await e.leerRemoto('planes/AAA.json'), texto);
  assert.equal(deAsignatura(r, 'AAA').avisos, 0);
  assert.equal(await existe(e.en('AAA', 'plan.AVISOS.txt')), false, 'no hay mezcla de la que avisar');
});

test('CLI: «--gh --dry-run» y «--config --dry-run» no se comen la opcion siguiente', async (t) => {
  const e = await montarCli(t, { ids: ['AAA'] });
  await e.ponerPlan('AAA', textoPlan('AAA'));
  const env = entornoLimpio(e.pathVacio, { GH_TOKEN: TOKEN });

  // Falta la ruta de gh: no puede tomar «--dry-run» como ruta y sincronizar de verdad.
  const sinGh = await cli(['--config', e.rutaConfig, '--gh', '--dry-run'], env);
  assert.equal(sinGh.codigo, 1);
  assert.match(sinGh.stderr, /Falta la ruta después de --gh\./);
  assert.deepEqual(e.srv.servidor.falsa.registro, [], 'ni una peticion');
  assert.deepEqual(await foto(e.remoto), {});
  assert.equal(await existe(e.rutaRegistro), false);
  assert.equal(await existe(e.en('AAA', 'progreso.json')), false);

  // Falta la ruta de la configuracion: no busca un archivo «--dry-run» ni deja sync.log donde este.
  const sinConfig = await cli(['--config', '--dry-run'], env);
  assert.equal(sinConfig.codigo, 1);
  assert.match(sinConfig.stderr, /Falta la ruta después de --config\./);
  assert.deepEqual(await fs.readdir(e.pathVacio), [], 'la carpeta de trabajo sigue vacia');
  const sinConfigCorta = await cli(['--config', '-v'], env);
  assert.equal(sinConfigCorta.codigo, 1);
  assert.match(sinConfigCorta.stderr, /Falta la ruta después de --config\./);

  // Con «=» la ruta va pegada y lo demas se entiende igual.
  const conIgual = await cli([`--config=${e.rutaConfig}`, `--gh=${e.ghFalso}`, '--dry-run'], env);
  assert.equal(conIgual.codigo, 0, conIgual.stderr);
  assert.match(conIgual.stdout, /Simulación/);
  assert.match(conIgual.stdout, /AAA: se subiría el plan/);
  assert.deepEqual(e.peticiones('PUT'), []);
  assert.equal(await existe(e.rutaRegistro), false);
});

test('los avisos de un plan valido se dejan en plan.AVISOS.txt, junto al plan', async (t) => {
  const e = await montar(t, { ids: ['AAA'] });
  const plan = JSON.parse(textoPlan('AAA'));
  plan.tareas[0]['ventana_final_días'] = 3; // errata: campo desconocido, se ignora
  plan.tareas[1].horas = 1.2; // se redondea a 1,5
  plan.tareas[2].tipo = 'examen'; // tipo desconocido
  await e.ponerPlan('AAA', JSON.stringify(plan, null, 2));
  const rutaAvisos = e.en('AAA', 'plan.AVISOS.txt');

  // Una simulacion lo cuenta pero no lo escribe.
  const simulado = await e.sync({ dryRun: true });
  assert.ok(simulado.escrituras.locales.includes(rutaAvisos));
  assert.equal(await existe(rutaAvisos), false);

  const r = await e.sync();
  assert.equal(deAsignatura(r, 'AAA').plan, 'subido');
  assert.equal(deAsignatura(r, 'AAA').avisos, 3);
  assert.match(deAsignatura(r, 'AAA').linea, /^AAA: plan subido \(3 tareas\); 3 avisos para el profesor en plan\.AVISOS\.txt; progreso\.json actualizado\.$/);
  assert.ok(r.escrituras.locales.includes(rutaAvisos));
  const avisos = await fs.readFile(rutaAvisos, 'utf8');
  assert.match(avisos, /^AVISOS SOBRE plan\.json: EL PLAN ES VÁLIDO/);
  assert.match(avisos, /Asignatura: AAA/);
  assert.match(avisos, /Avisos \(3\):/);
  assert.match(avisos, /ventana_final_días/);
  assert.match(avisos, /redondeado/);
  assert.match(avisos, /"examen"/);
  assert.match(avisos, /^3\. /m);
  assert.ok(!avisos.includes(e.base), 'el archivo no debe llevar rutas del PC');
  assert.equal(await existe(e.en('AAA', 'plan.ERROR.txt')), false);
  // progreso.json, que el profesor lee seguro, le manda a ese archivo.
  assert.match((await e.progreso('AAA')).notas, /3 avisos sobre plan\.json: están en plan\.AVISOS\.txt/);

  // Sin cambios no se reescribe nada.
  const antes = await foto(e.locales);
  const r2 = await e.sync({ ahora: MAS_TARDE });
  assert.deepEqual(await foto(e.locales), antes);
  assert.deepEqual(r2.escrituras, { remotas: [], locales: [] });
  assert.equal(deAsignatura(r2, 'AAA').novedad, false);

  // Con errores, los avisos van dentro de plan.ERROR.txt y plan.AVISOS.txt se retira.
  plan.tareas[1].horas = 0;
  await e.ponerPlan('AAA', JSON.stringify(plan, null, 2));
  const r3 = await e.sync({ ahora: MAS_TARDE });
  assert.equal(deAsignatura(r3, 'AAA').plan, 'con-errores');
  assert.equal(deAsignatura(r3, 'AAA').avisos, 0);
  assert.equal(await existe(rutaAvisos), false);
  assert.match(await fs.readFile(e.en('AAA', 'plan.ERROR.txt'), 'utf8'), /ventana_final_días/);

  // Se arregla todo menos un aviso: vuelve el archivo, con uno.
  plan.tareas[1].horas = 1.5;
  delete plan.tareas[0]['ventana_final_días'];
  plan.tareas[0].ventana_final_dias = 3;
  await e.ponerPlan('AAA', JSON.stringify(plan, null, 2));
  const r4 = await e.sync({ ahora: MAS_TARDE });
  assert.equal(deAsignatura(r4, 'AAA').avisos, 1);
  assert.match(await fs.readFile(rutaAvisos, 'utf8'), /Avisos \(1\):/);
  assert.match((await e.progreso('AAA')).notas, /1 aviso sobre plan\.json: está en plan\.AVISOS\.txt/);

  // Sin avisos, el archivo desaparece y progreso.json deja de mencionarlo.
  plan.tareas[2].tipo = 'repaso';
  await e.ponerPlan('AAA', JSON.stringify(plan, null, 2));
  const r5 = await e.sync({ ahora: MAS_TARDE });
  assert.equal(deAsignatura(r5, 'AAA').avisos, 0);
  assert.equal(await existe(rutaAvisos), false);
  assert.ok(!(await e.progreso('AAA')).notas.includes('plan.AVISOS.txt'));
  assert.doesNotMatch(deAsignatura(r5, 'AAA').linea, /aviso/);
});

test('si plan.json desaparece, plan.AVISOS.txt tambien se retira', async (t) => {
  const e = await montar(t, { ids: ['AAA'] });
  await e.ponerPlan('AAA', textoPlan('AAA', { campo_inventado: 1 }));
  await e.sync();
  assert.equal(await existe(e.en('AAA', 'plan.AVISOS.txt')), true);
  await fs.rm(e.en('AAA', 'plan.json'));
  await e.sync({ ahora: MAS_TARDE });
  assert.equal(await existe(e.en('AAA', 'plan.AVISOS.txt')), false);
});

test('carpeta con barras sin doblar que son escapes validos de JSON: se rechaza y se explica', async (t) => {
  // En el archivo: "carpeta": "D:\notas\fisica\tema" → al leer el JSON, \n, \f y \t son caracteres de control.
  const carpeta = JSON.parse(String.raw`"D:\notas\fisica\tema"`);
  assert.equal(carpeta, 'D:\notas\fisica\tema');
  const v = validarConfig({ repo: REPO, asignaturas: [{ id: 'AAA', carpeta, examen: '2027-01-24' }] });
  assert.equal(v.config, null);
  assert.equal(v.errores.length, 1);
  assert.match(v.errores[0], /^asignaturas\[0\]: "carpeta" lleva caracteres que no pueden estar en una ruta/);
  assert.ok(v.errores[0].includes(String.raw`"D:\notas\fisica\tema"`), 'la ruta se enseña como esta escrita, en una sola linea');
  assert.ok(!/[\n\t\f]/.test(v.errores[0]), 'el mensaje no sale partido');
  assert.match(v.errores[0], /cada barra de la ruta va doble/);
  // Las rutas normales, con barras dobles o con barras hacia delante, siguen valiendo.
  assert.notEqual(validarConfig({ repo: REPO, asignaturas: [{ id: 'AAA', carpeta: 'D:\\notas\\fisica\\tema', examen: '2027-01-24' }] }).config, null);
  assert.notEqual(validarConfig({ repo: REPO, asignaturas: [{ id: 'AAA', carpeta: 'D:/notas/fisica/tema', examen: '2027-01-24' }] }).config, null);

  // Por el camino completo: no se crea app.json con esa asignatura ni se hace peticion alguna.
  const e = await montar(t, { ids: ['AAA'] });
  e.config.asignaturas[0].carpeta = carpeta;
  const r = await e.sync();
  assert.equal(r.codigo, 1);
  assert.equal(r.motivo, 'config');
  assert.deepEqual(e.srv.servidor.falsa.registro, []);
  const ruta = path.join(e.base, 'barras.json');
  await fs.writeFile(ruta, JSON.stringify(e.config));
  assert.match((await leerConfig(ruta)).errores.join('\n'), /cada barra de la ruta va doble/);
});

test('progreso.json y plan.ERROR.txt de solo lectura: se actualizan y siguen de solo lectura', async (t) => {
  const e = await montar(t);
  await e.ponerPlan('AAA', textoPlan('AAA'));
  await e.ponerPlan('BBB', '{ "tareas": 3 }');
  await e.sync();
  const protegidos = [e.en('AAA', 'progreso.json'), e.en('BBB', 'plan.ERROR.txt')];
  for (const ruta of protegidos) await fs.chmod(ruta, 0o444);
  t.after(async () => {
    for (const ruta of protegidos) await fs.chmod(ruta, 0o666).catch(() => {});
  });
  assert.equal(await esSoloLectura(protegidos[0]), true);
  const errorAntes = await fs.readFile(protegidos[1], 'utf8');

  await e.ponerPlan('AAA', textoPlan('AAA', { tareas: [{ id: 'nueva', titulo: 'Nueva', horas: 3 }] }));
  await e.ponerPlan('BBB', '{ "version": 1, "asignatura": "BBB", "tareas": "ninguna" }');
  const r = await e.sync({ ahora: MAS_TARDE });
  assert.equal(r.codigo, 0);
  assert.equal(deAsignatura(r, 'AAA').progreso, 'escrito');
  assert.ok(!e.lineas.some((l) => l.nivel === 'aviso'), JSON.stringify(e.lineas.filter((l) => l.nivel === 'aviso')));
  assert.deepEqual((await e.progreso('AAA')).tareas.map((x) => x.id), ['nueva']);
  assert.notEqual(await fs.readFile(protegidos[1], 'utf8'), errorAntes);
  for (const ruta of protegidos) assert.equal(await esSoloLectura(ruta), true, 'quien lo marco de solo lectura lo sigue teniendo asi');
  assert.ok(Object.keys(await foto(e.locales)).every((n) => !n.includes('.tmp-')));

  // Y al arreglar el plan, el plan.ERROR.txt de solo lectura se retira.
  await e.ponerPlan('BBB', textoPlan('BBB'));
  await e.sync({ ahora: MAS_TARDE });
  assert.equal(await existe(protegidos[1]), false);
});

test('los mensajes de fallo en disco nombran la causa: carpeta en lugar de archivo, permisos', async (t) => {
  const e = await montar(t, { ids: ['AAA', 'BBB', 'CCC'] });
  await fs.mkdir(e.en('AAA', 'plan.json'), { recursive: true }); // plan.json es una carpeta
  await fs.writeFile(path.join(e.carpeta('BBB'), 'planificacion'), 'soy un archivo'); // y aqui la subcarpeta es un archivo
  await e.ponerPlan('CCC', textoPlan('CCC'));
  let pausas = 0;
  let lecturasCCC = 0;
  const r = await e.sync({
    esperar: async () => { pausas += 1; },
    leerArchivo: async (ruta) => {
      if (ruta === e.en('CCC', 'plan.json')) {
        lecturasCCC += 1;
        throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' });
      }
      return fs.readFile(ruta);
    },
  });
  assert.equal(r.codigo, 0);
  assert.equal(deAsignatura(r, 'AAA').plan, 'bloqueado');
  assert.equal(lecturasCCC, 3);
  assert.equal(pausas, 2, 'solo espera por el archivo sin permiso: una carpeta no se arregla esperando');
  const deCarpeta = await fs.readFile(e.en('AAA', 'plan.ERROR.txt'), 'utf8');
  assert.match(deCarpeta, /Motivo: EISDIR: hay una carpeta con ese nombre/);
  assert.match(deCarpeta, /hay una CARPETA que se llama plan\.json/);
  assert.doesNotMatch(deCarpeta, /cierra los programas/);
  const sinPermiso = await fs.readFile(e.en('CCC', 'plan.ERROR.txt'), 'utf8');
  assert.match(sinPermiso, /Motivo: EPERM: el sistema no deja acceder/);
  assert.match(sinPermiso, /permisos restringidos/);
  // BBB: no hay donde dejar progreso.json y el aviso dice por que.
  assert.equal(deAsignatura(r, 'BBB').progreso, 'error');
  const aviso = e.lineas.find((l) => l.nivel === 'aviso' && l.texto.startsWith('BBB: '));
  assert.match(aviso.texto, /ENOTDIR: hay un archivo donde debería haber una carpeta/);
  assert.equal(await fs.readFile(path.join(e.carpeta('BBB'), 'planificacion'), 'utf8'), 'soy un archivo');
});

test('si la configuracion del PC ya no coincide con la de la app, se avisa (no solo con --verbose)', async (t) => {
  const e = await montarCli(t);
  await e.ponerPlan('AAA', textoPlan('AAA'));
  const primera = await e.sync();
  assert.equal(primera.codigo, 0);
  assert.ok(!e.lineas.some((l) => /no coincide/.test(l.texto)), 'recien creado app.json no hay nada que avisar');

  // Alguien cambia examen y horas en sync.config.json creyendo que manda: no tiene efecto, y se dice.
  e.config.asignaturas[0].examen = '2026-05-10';
  e.config.horasMin = 2;
  e.config.horasMax = 3;
  e.lineas.length = 0;
  const r = await e.sync({ ahora: MAS_TARDE });
  assert.equal(r.codigo, 0);
  const aviso = e.lineas.find((l) => l.nivel === 'aviso' && /no coincide con la de la app/.test(l.texto));
  assert.ok(aviso, JSON.stringify(e.lineas));
  assert.ok(aviso.texto.includes(`examen de AAA: 2026-05-10 aquí y ${EXAMENES.AAA} en la app`));
  assert.ok(aviso.texto.includes('horasMin: 2 aquí y 5 en la app'));
  assert.ok(aviso.texto.includes('horasMax: 3 aquí y 8 en la app'));
  assert.ok(!aviso.texto.includes('horasDiaExamen'), 'lo que coincide no se menciona');
  assert.ok(!aviso.texto.includes('BBB'));
  assert.equal((await e.progreso('AAA')).examen, EXAMENES.AAA, 'sigue mandando la app');

  // Por la linea de comandos, sin --verbose: sale por pantalla y queda en sync.log.
  await e.guardarConfig();
  const porCli = await e.cli([], { GH_TOKEN: TOKEN });
  assert.equal(porCli.codigo, 0, porCli.stderr);
  assert.match(porCli.stdout, /Aviso: La configuración de este PC no coincide con la de la app/);
  assert.match(await fs.readFile(e.rutaRegistro, 'utf8'), /Aviso: La configuración de este PC no coincide.*examen de AAA: 2026-05-10 aquí/);

  // Si la configuracion del PC no dice nada de las horas, no se compara con ellas.
  delete e.config.horasMin;
  delete e.config.horasMax;
  delete e.config.horasDiaExamen;
  e.config.asignaturas[0].examen = EXAMENES.AAA;
  let estado = JSON.parse(await e.leerRemoto('app.json'));
  estado = { ...estado, config: { ...estado.config, horasMin: 3, horasMax: 6, modificado: MAS_TARDE.toISOString() } };
  await e.ponerRemoto('app.json', `${JSON.stringify(estado, null, 2)}\n`);
  e.lineas.length = 0;
  await e.sync({ ahora: MAS_TARDE });
  assert.ok(!e.lineas.some((l) => /no coincide/.test(l.texto)), JSON.stringify(e.lineas));
});

// ---------- w3: el profesor se entera por progreso.json de que su plan no ha llegado a la app ----------

test('plan.json con errores: progreso.json.notas lo dice delante y deja de decirlo al arreglarlo', async (t) => {
  const e = await montar(t, { ids: ['AAA', 'BBB'] });
  // AAA tenia un plan bueno en la app; BBB nunca ha tenido ninguno.
  await e.ponerPlan('AAA', textoPlan('AAA'));
  await e.sync();
  assert.ok(!(await e.progreso('AAA')).notas.includes('plan.ERROR.txt'));

  await e.ponerPlan('AAA', textoPlan('AAA').replace('"tareas": [', '"tareas": [ {"id": "rota", "titulo": "sin cerrar", '));
  await e.ponerPlan('BBB', textoPlan('BBB', { tareas: [{ id: 't1', titulo: 'Tema 1', horas: 0 }, { id: 't2', titulo: 'Tema 2', horas: 2, estado: 'empezada' }] }));
  const r = await e.sync({ ahora: MAS_TARDE });
  assert.equal(deAsignatura(r, 'AAA').plan, 'con-errores');
  assert.equal(deAsignatura(r, 'BBB').plan, 'con-errores');
  assert.equal(deAsignatura(r, 'AAA').progreso, 'escrito', 'progreso.json cambia para avisar del error');

  const aaa = await e.progreso('AAA');
  assert.match(aaa.notas, /^ATENCIÓN: plan\.json tiene 1 error y NO se ha subido: la app sigue con la versión anterior del plan\. Corrígelo antes de nada: los detalles están en plan\.ERROR\.txt, junto al plan\./);
  assert.deepEqual(aaa.tareas.map((x) => x.id), ['t1', 't2', 't3'], 'el resto sigue saliendo del plan anterior');
  assert.deepEqual(Object.keys(aaa), CAMPOS_PROGRESO, 'sin claves nuevas en progreso.json');
  const bbb = await e.progreso('BBB');
  assert.match(bbb.notas, /^ATENCIÓN: plan\.json tiene 2 errores y NO se ha subido: la app todavía no tiene ningún plan de esta asignatura\./);
  assert.equal(bbb.resumen.estado, 'sin-plan');

  // Otra pasada sin cambios: la nota sigue, pero no se reescribe nada.
  const antes = await foto(e.locales);
  const r2 = await e.sync({ ahora: MAS_TARDE });
  assert.deepEqual(r2.escrituras, { remotas: [], locales: [] });
  assert.deepEqual(await foto(e.locales), antes);

  // Arreglado: se sube y la nota desaparece.
  await e.ponerPlan('AAA', textoPlan('AAA', { notas: 'arreglado' }));
  await e.sync({ ahora: MAS_TARDE });
  assert.equal(await existe(e.en('AAA', 'plan.ERROR.txt')), false);
  assert.ok(!(await e.progreso('AAA')).notas.includes('plan.ERROR.txt'));
  assert.ok(!(await e.progreso('AAA')).notas.includes('ATENCIÓN'));
  // La simulacion (--dry-run) no escribe la nota.
  await e.ponerPlan('AAA', '{ "tareas": 3 }');
  const progresoAntes = await fs.readFile(e.en('AAA', 'progreso.json'), 'utf8');
  await e.sync({ ahora: MAS_TARDE, dryRun: true });
  assert.equal(await fs.readFile(e.en('AAA', 'progreso.json'), 'utf8'), progresoAntes);
});

test('plan.json que no se deja leer: progreso.json.notas tambien avisa de que no se ha subido', async (t) => {
  const e = await montar(t, { ids: ['AAA'] });
  await e.ponerPlan('AAA', textoPlan('AAA'));
  await e.sync();
  const r = await e.sync({
    ahora: MAS_TARDE,
    leerArchivo: async (ruta) => {
      if (ruta === e.en('AAA', 'plan.json')) throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
      return fs.readFile(ruta);
    },
  });
  assert.equal(deAsignatura(r, 'AAA').plan, 'bloqueado');
  assert.match((await e.progreso('AAA')).notas, /^ATENCIÓN: plan\.json no se ha podido leer y NO se ha subido: la app sigue con la versión anterior del plan\..*plan\.ERROR\.txt/);
});

test('app.json con la config cambiada desde la app (con marcas por campo): no se toca y el aviso compara lo que se ve', async (t) => {
  const e = await montar(t, { ids: ['AAA', 'BBB'] });
  await e.ponerPlan('AAA', textoPlan('AAA'));
  await e.sync(); // crea app.json desde la config del PC (sin marcas)
  const creado = JSON.parse(await e.leerRemoto('app.json'));
  assert.equal(creado.config.marcas, undefined, 'recien creado no lleva marcas');

  // En la app: se cambia el maximo de horas (deja el minimo pedido por encima) y se da de baja BBB.
  let estado = cambiarConfig(creado, { horasMax: 4 }, { ahora: new Date(2026, 2, 2, 10, 30, 0) });
  estado = cambiarConfig(estado, { asignaturas: [{ id: 'AAA', examen: EXAMENES.AAA }] }, { ahora: new Date(2026, 2, 2, 10, 40, 0) });
  assert.ok(estado.config.marcas, 'la config de la app ya lleva marcas');
  const texto = `${JSON.stringify(estado, null, 2)}\n`;
  await e.ponerRemoto('app.json', texto);

  e.lineas.length = 0;
  e.olvidarPeticiones();
  const r = await e.sync({ ahora: MAS_TARDE });
  assert.equal(r.codigo, 0);
  assert.equal(await e.leerRemoto('app.json'), texto, 'app.json no se toca');
  assert.ok(!e.peticiones('PUT').includes(rutaApi('app.json')));
  const avisos = e.lineas.filter((l) => l.nivel === 'aviso').map((l) => l.texto);
  const aviso = avisos.find((x) => /no coincide con la de la app/.test(x));
  assert.ok(aviso, JSON.stringify(avisos));
  assert.ok(aviso.includes('horasMax: 8 aquí y 4 en la app'));
  assert.ok(aviso.includes('horasMin: 5 aquí y 4 en la app'), 'se compara con el minimo que se ve, no con el pedido');
  assert.ok(!aviso.includes('marcas'));
  assert.ok(avisos.some((x) => x.startsWith('BBB está en la configuración de este PC pero no en la de la app')), 'la baja hecha en la app se respeta y se dice');
  const progreso = await e.progreso('AAA');
  assert.ok(progreso.resumen.cargaDiariaGlobal <= 4, 'el plan usa las horas de la app');

  // Si el PC copia lo que dice la app, el aviso de configuracion calla.
  e.config.horasMax = 4;
  e.config.horasMin = 4;
  e.config.asignaturas = e.config.asignaturas.filter((a) => a.id === 'AAA');
  e.lineas.length = 0;
  await e.sync({ ahora: MAS_TARDE });
  assert.ok(!e.lineas.some((l) => /no coincide|no en la de la app/.test(l.texto)), JSON.stringify(e.lineas));
});

// ---------- hechas.json: el dia en que el profesor da cada tarea por hecha ----------

test('hechas.json: la primera vez no pone fecha; despues apunta el dia en que ve la tarea hecha', async (t) => {
  const e = await montar(t, { ids: ['AAA'] });
  const conHechas = (ids, actualizado) => textoPlan('AAA', {
    actualizado,
    tareas: tareas().map((x) => (ids.includes(x.id) ? { ...x, estado: 'hecha' } : x)),
  });
  // Primer plan: t1 ya viene hecha y no se sabe cuando.
  await e.ponerPlan('AAA', conHechas(['t1'], '2026-03-01T18:00:00'));
  let r = await e.sync();
  assert.equal(r.codigo, 0);
  assert.deepEqual(JSON.parse(await e.leerRemoto('hechas.json')), { AAA: { t1: null } });
  let progreso = await e.progreso('AAA');
  assert.equal(progreso.tareas.find((x) => x.id === 't1').horasDedicadas, 0);

  // Misma ejecucion otra vez: nada que escribir.
  e.olvidarPeticiones();
  r = await e.sync();
  assert.ok(!e.peticiones('PUT').some((ruta) => ruta.endsWith('hechas.json')));

  // El profesor marca t2 en la sesion de hoy: cuenta como estudiada hoy, con sus horas previstas.
  await e.ponerPlan('AAA', conHechas(['t1', 't2'], '2026-03-02T09:30:00'));
  r = await e.sync();
  assert.equal(r.codigo, 0);
  assert.deepEqual(JSON.parse(await e.leerRemoto('hechas.json')), { AAA: { t1: null, t2: '2026-03-02' } });
  progreso = await e.progreso('AAA');
  const t2 = progreso.tareas.find((x) => x.id === 't2');
  assert.equal(t2.estado, 'hecha');
  assert.equal(t2.horasDedicadas, 2);
  assert.equal(t2.terminadaEl, '2026-03-02');
  assert.equal(progreso.actividad.find((d) => d.fecha === '2026-03-02').horas, 2);
  assert.deepEqual(Object.keys(progreso), CAMPOS_PROGRESO);

  // Un «actualizado» viejo no manda: se apunta el dia en que se ve.
  await e.ponerPlan('AAA', conHechas(['t1', 't2', 't3'], '2026-01-10T09:30:00'));
  await e.sync({ ahora: new Date(2026, 2, 5, 10, 0, 0) });
  assert.deepEqual(JSON.parse(await e.leerRemoto('hechas.json')), { AAA: { t1: null, t2: '2026-03-02', t3: '2026-03-05' } });

  // Si el profesor la vuelve a dejar pendiente, se olvida su fecha.
  await e.ponerPlan('AAA', conHechas(['t1', 't3'], '2026-03-05T12:00:00'));
  await e.sync({ ahora: new Date(2026, 2, 5, 13, 0, 0) });
  assert.deepEqual(JSON.parse(await e.leerRemoto('hechas.json')), { AAA: { t1: null, t3: '2026-03-05' } });
});
