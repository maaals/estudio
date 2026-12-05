// Tests de js/datos.js: flujo real contra la API falsa de tools/servidor.mjs (puerto efimero y
// carpeta temporal), con almacenamiento local en memoria.

import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { arrancar } from '../tools/servidor.mjs';
import { ErrorGitHub, crearCliente } from '../js/github.js';
import {
  apiBasePorDefecto, borrarConexion, borrarDatosLocales, crearAlmacen, guardarConexion, guardarPlanesVistos, leerConexion,
  leerPlanesVistos,
} from '../js/datos.js';
import { ajustarTarea, anularRegistros, cambiarConfig, estadoInicial,fusionar, normalizarEstado, ponerDia, registrar, registrosVivos } from '../js/estado.js';

const TOKEN = 'token-de-prueba-abcdef';
const REPO = 'dueno/datos';
const CLAVE_ESTADO = 'estudio:estado';
const CLAVE_PLANES = 'estudio:planes';

// ---------- utilidades ----------

// Reloj compartido y monotono: cada lectura avanza un segundo.
let tic = Date.parse('2026-12-01T08:00:00.000Z');
const reloj = () => new Date((tic += 1000));

function memoria(inicial = {}) {
  const mapa = new Map(Object.entries(inicial));
  return {
    getItem: (clave) => (mapa.has(clave) ? mapa.get(clave) : null),
    setItem: (clave, valor) => {
      mapa.set(clave, String(valor));
    },
    removeItem: (clave) => {
      mapa.delete(clave);
    },
    mapa,
  };
}

// fetch con interruptor de red y contadores de concurrencia.
function crearRed() {
  const red = {
    cortada: false,
    perderRespuestasPut: 0, // la peticion llega al servidor pero la respuesta «se pierde»
    enVuelo: 0,
    maximoEnVuelo: 0,
    putsEnVuelo: 0,
    maximoPutsEnVuelo: 0,
    peticiones: 0,
    rechazadas: 0, // intentos con la red cortada
  };
  red.fetch = async (url, opciones) => {
    if (red.cortada) {
      red.rechazadas += 1;
      throw new TypeError('fetch failed');
    }
    const esPut = opciones?.method === 'PUT';
    red.peticiones += 1;
    red.enVuelo += 1;
    red.maximoEnVuelo = Math.max(red.maximoEnVuelo, red.enVuelo);
    if (esPut) {
      red.putsEnVuelo += 1;
      red.maximoPutsEnVuelo = Math.max(red.maximoPutsEnVuelo, red.putsEnVuelo);
    }
    try {
      const respuesta = await fetch(url, opciones);
      if (esPut && red.perderRespuestasPut > 0) {
        red.perderRespuestasPut -= 1;
        await respuesta.arrayBuffer();
        throw new TypeError('fetch failed');
      }
      return respuesta;
    } finally {
      red.enVuelo -= 1;
      if (esPut) red.putsEnVuelo -= 1;
    }
  };
  return red;
}

async function entorno(t, opciones = {}) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'plan-estudio-datos-'));
  const datos = path.join(base, 'datos');
  await fs.mkdir(path.join(base, 'raiz'));
  const srv = await arrancar({ raiz: path.join(base, 'raiz'), datos, repos: [REPO], ...opciones });
  const ent = { base, datos, srv, falsa: srv.servidor.falsa, abiertos: [] };
  t.after(async () => {
    for (const a of ent.abiertos) a.cerrar();
    await srv.cerrar();
    await fs.rm(base, { recursive: true, force: true });
  });
  ent.escribirArchivo = async (ruta, texto) => {
    const destino = path.join(datos, ...ruta.split('/'));
    await fs.mkdir(path.dirname(destino), { recursive: true });
    await fs.writeFile(destino, texto);
  };
  ent.remoto = async () => JSON.parse(await fs.readFile(path.join(datos, 'app.json'), 'utf8'));
  ent.peticiones = (metodo, fin) => ent.falsa.registro.filter((p) => p.metodo === metodo && p.ruta.endsWith(fin)).length;
  return ent;
}

// Un «dispositivo»: su propio almacenamiento local, su red y su almacen de datos.
function dispositivo(ent, { almacen = memoria(), red = crearRed(), token = TOKEN, repo = REPO, ...opciones } = {}) {
  const cliente = crearCliente({ token, repo, apiBase: ent.srv.apiBase, fetch: red.fetch, plazoMs: 5000 });
  const datosApp = crearAlmacen({ cliente, almacen, ahora: reloj, esperaMs: 15, reintentoMs: 0, ...opciones });
  ent.abiertos.push(datosApp);
  return { datos: datosApp, almacen, red, cliente };
}

function esperarSync(almacenDatos, deseado, plazoMs = 5000) {
  return new Promise((resolver, rechazar) => {
    if (almacenDatos.sync() === deseado) {
      resolver();
      return;
    }
    let desuscribir = () => {};
    const limite = setTimeout(() => {
      desuscribir();
      rechazar(new Error(`sync() no ha llegado a «${deseado}»; se quedo en «${almacenDatos.sync()}»`));
    }, plazoMs);
    desuscribir = almacenDatos.suscribir(() => {
      if (almacenDatos.sync() !== deseado) return;
      clearTimeout(limite);
      desuscribir();
      resolver();
    });
  });
}

const pausa = (ms) => new Promise((resolver) => setTimeout(resolver, ms));

// Espera (sin depender de la velocidad de la maquina) a que se cumpla una condicion.
async function hasta(condicion, plazoMs = 5000) {
  const limite = Date.now() + plazoMs;
  while (!condicion()) {
    if (Date.now() > limite) throw new Error('la condicion esperada no ha llegado a cumplirse');
    await pausa(3);
  }
}

const inicial = () => estadoInicial({
  asignaturas: [{ id: 'AAA', examen: '2027-01-24' }, { id: 'BBB', examen: '2027-01-29' }],
  horasMin: 5,
  horasMax: 8,
  ahora: reloj,
});

let contador = 0;
const anotar = (extra = {}) => {
  contador += 1;
  const id = `r-${contador}`;
  const fn = (estado) => registrar(estado, { asignatura: 'AAA', tarea: 't1-teoria', fecha: '2026-12-01', horas: 1, ...extra }, { id, ahora: reloj });
  return { id, fn };
};

const idsVivos = (estado) => registrosVivos(estado).map((r) => r.id).sort();

function planDe(id, extra = {}) {
  return {
    version: 1,
    asignatura: id,
    nombre: 'Asignatura de prueba — Álgebra ñ 🎓',
    actualizado: '2026-12-01T18:30:00',
    notas: '¡Ánimo! Queda poco 💪',
    tareas: [
      { id: 't1-teoria', titulo: 'Tema 1: teoría ✍️', tema: 'Tema 1', tipo: 'teoria', horas: 2 },
      { id: 't2-practica', titulo: 'Tema 1: práctica', tipo: 'practica', horas: 1.5, ventana_final_dias: 3 },
    ],
    ...extra,
  };
}

// ---------- conexion ----------

test('conexion: guardar, leer y borrar', () => {
  const almacen = memoria();
  assert.equal(leerConexion(almacen), null);
  const guardada = guardarConexion({ token: `  ${TOKEN}  `, repo: 'https://github.com/dueno/datos.git', apiBase: 'http://127.0.0.1:5173/fake-api' }, almacen);
  assert.deepEqual(guardada, { token: TOKEN, repo: REPO, apiBase: 'http://127.0.0.1:5173/fake-api' });
  assert.deepEqual(leerConexion(almacen), guardada);

  // Sin apiBase: en Node (sin `location`) se usa la API publica de GitHub.
  assert.deepEqual(guardarConexion({ token: TOKEN, repo: REPO }, almacen), { token: TOKEN, repo: REPO, apiBase: 'https://api.github.com' });
  assert.deepEqual(leerConexion(almacen), { token: TOKEN, repo: REPO, apiBase: 'https://api.github.com' });
  assert.ok(!('apiBase' in JSON.parse(almacen.getItem('estudio:conexion'))));

  borrarConexion(almacen);
  assert.equal(leerConexion(almacen), null);

  assert.throws(() => guardarConexion({ token: '', repo: REPO }, almacen), /token/);
  assert.throws(() => guardarConexion({ token: TOKEN, repo: 'sin-barra' }, almacen), /repositorio/);
  assert.throws(() => guardarConexion(null, almacen));
  assert.throws(() => leerConexion({}), TypeError);
  assert.equal(leerConexion(almacen), null, 'una conexion invalida no se guarda');
});

test('conexion: guardada corrupta → null, sin lanzar', () => {
  for (const basura of ['{no es json', 'null', '[]', '"texto"', '{"token":5,"repo":"a/b"}', '{"token":"x","repo":"sin-barra"}', '{"token":"  ","repo":"a/b"}']) {
    assert.equal(leerConexion(memoria({ 'estudio:conexion': basura })), null, basura);
  }
  const queLanza = { getItem: () => { throw new Error('bloqueado'); }, setItem: () => { throw new Error('lleno'); }, removeItem: () => { throw new Error('bloqueado'); } };
  assert.equal(leerConexion(queLanza), null);
  assert.throws(() => guardarConexion({ token: TOKEN, repo: REPO }, queLanza), /No se ha podido guardar/);
  borrarConexion(queLanza);
});

test('apiBasePorDefecto: API falsa en localhost, GitHub en el resto', () => {
  assert.equal(apiBasePorDefecto({ hostname: '127.0.0.1', origin: 'http://127.0.0.1:5173' }), 'http://127.0.0.1:5173/fake-api');
  assert.equal(apiBasePorDefecto({ hostname: 'localhost', origin: 'http://localhost:8080' }), 'http://localhost:8080/fake-api');
  assert.equal(apiBasePorDefecto({ hostname: 'usuario.github.io', origin: 'https://usuario.github.io' }), 'https://api.github.com');
  assert.equal(apiBasePorDefecto(undefined), 'https://api.github.com');
});

test('crearAlmacen valida sus argumentos', () => {
  assert.throws(() => crearAlmacen({ almacen: memoria() }), TypeError);
  assert.throws(() => crearAlmacen({ cliente: {}, almacen: memoria() }), TypeError);
  const cliente = crearCliente({ token: TOKEN, repo: REPO, apiBase: 'http://127.0.0.1:9/fake-api' });
  assert.throws(() => crearAlmacen({ cliente, almacen: {} }), TypeError);
});

// ---------- primer uso ----------

test('repo vacio: cargar devuelve estado null; el primer cambio crea app.json', async (t) => {
  const ent = await entorno(t);
  const d = dispositivo(ent);
  assert.equal(d.datos.estado(), null);
  assert.deepEqual(d.datos.planes(), {});

  const carga = await d.datos.cargar();
  assert.deepEqual(carga, { estado: null, planes: {}, desdeCache: false, error: null, primeraVez: true, ilegible: false });
  assert.equal(d.datos.primeraVez(), true, 'comprobado con el repo: aun no hay datos');
  assert.equal(d.datos.sync(), 'ok');

  const creado = d.datos.actualizar(() => inicial());
  assert.equal(creado.config.asignaturas.length, 2);
  assert.equal(d.datos.estado(), creado);
  assert.equal(d.datos.primeraVez(), false);
  assert.equal(d.datos.sync(), 'pendiente');
  assert.equal(d.datos.hayPendientes(), true);
  const local = JSON.parse(d.almacen.getItem(CLAVE_ESTADO));
  assert.equal(local.pendiente, true, 'lo pendiente queda guardado en local al momento');
  assert.deepEqual(local.estado, creado);
  await assert.rejects(ent.remoto(), 'todavia no se ha enviado nada');

  const tras = await d.datos.sincronizar();
  assert.equal(tras.error, null);
  assert.equal(tras.desdeCache, false);
  assert.equal(tras.primeraVez, false);
  assert.deepEqual(await ent.remoto(), creado);
  assert.equal(d.datos.sync(), 'ok');
  assert.equal(d.datos.hayPendientes(), false);
  assert.equal(JSON.parse(d.almacen.getItem(CLAVE_ESTADO)).pendiente, false);
  assert.match(d.datos.ultimaSincronizacion(), /^\d{4}-\d{2}-\d{2}T/);
  assert.equal((await fs.readFile(path.join(ent.datos, 'app.json'), 'utf8')).endsWith('}\n'), true, 'JSON legible, con salto final');
});

test('repo inexistente o sin acceso: no se confunde con «no hay datos»', async (t) => {
  const ent = await entorno(t);
  const d = dispositivo(ent, { repo: 'dueno/otro-repo' });
  const carga = await d.datos.cargar();
  assert.equal(carga.estado, null);
  assert.equal(carga.desdeCache, true);
  assert.ok(carga.error instanceof ErrorGitHub);
  assert.equal(carga.error.tipo, 'no-encontrado');
  assert.equal(carga.primeraVez, false, 'no se sabe si hay datos: no procede el alta inicial');
  assert.equal(d.datos.primeraVez(), false);
  assert.equal(d.datos.sync(), 'error');
  assert.equal(d.datos.ultimoError(), carga.error);
});

// ---------- planes ----------

test('planes: tildes y emojis intactos, validados y normalizados', async (t) => {
  const ent = await entorno(t);
  await ent.escribirArchivo('planes/AAA.json', JSON.stringify(planDe('AAA'), null, 2));
  await ent.escribirArchivo('planes/BBB.json', `﻿${JSON.stringify(planDe('BBB', { tareas: [{ id: 'x', titulo: 'Única', horas: 1.2 }] }))}`);
  await ent.escribirArchivo('planes/LEEME.md', 'no es un plan');
  await ent.escribirArchivo('planes/nombre con espacios.json', '{}');
  await ent.escribirArchivo('planes/archivadas/CCC.json', JSON.stringify(planDe('CCC')));
  const d = dispositivo(ent);

  const { planes, estado, error } = await d.datos.cargar();
  assert.equal(error, null);
  assert.equal(estado, null);
  assert.deepEqual(Object.keys(planes), ['AAA', 'BBB']);
  const { plan, errores, avisos, anterior } = planes.AAA;
  assert.deepEqual(errores, []);
  assert.deepEqual(avisos, []);
  assert.equal(anterior, false);
  assert.equal(plan.nombre, 'Asignatura de prueba — Álgebra ñ 🎓');
  assert.equal(plan.notas, '¡Ánimo! Queda poco 💪');
  assert.equal(plan.tareas[0].titulo, 'Tema 1: teoría ✍️');
  assert.equal(plan.tareas[1].ventanaFinalDias, 3);
  assert.equal(planes.BBB.plan.tareas[0].horas, 1.5, 'horas redondeadas hacia arriba');
  assert.equal(planes.BBB.avisos.length, 1);
  assert.equal(d.datos.planes(), planes);
});

test('planes: uno con errores no rompe nada y se conserva el ultimo plan valido', async (t) => {
  const ent = await entorno(t);
  await ent.escribirArchivo('planes/AAA.json', JSON.stringify(planDe('AAA')));
  await ent.escribirArchivo('planes/BBB.json', '{ "version": 1, "asignatura": "BBB", "tareas": [ { "id": "Mal Id", "horas": -1 } ] }');
  const d = dispositivo(ent);
  let { planes } = await d.datos.cargar();
  assert.equal(planes.BBB.plan, null);
  assert.ok(planes.BBB.errores.length >= 2);
  assert.match(planes.BBB.errores.join('\n'), /Tarea 1/);
  const bueno = planes.AAA.plan;

  // El profesor rompe el plan de AAA (JSON invalido): se sigue usando el anterior, con el error a la vista.
  await ent.escribirArchivo('planes/AAA.json', '{ "version": 1, "asignatura": "AAA", "tareas": [ ');
  ({ planes } = await d.datos.sincronizar());
  assert.deepEqual(planes.AAA.plan, bueno);
  assert.equal(planes.AAA.anterior, true);
  assert.match(planes.AAA.errores[0], /JSON/);

  // Tambien tras cerrar y abrir la app sin red.
  const red = crearRed();
  red.cortada = true;
  const reabierto = dispositivo(ent, { almacen: d.almacen, red });
  assert.deepEqual(reabierto.datos.planes().AAA.plan, bueno);
  assert.equal(reabierto.datos.planes().AAA.anterior, true);
  const sinRed = await reabierto.datos.cargar();
  assert.equal(sinRed.desdeCache, true);
  assert.deepEqual(sinRed.planes.AAA.plan, bueno);

  // Un plan de otra asignatura guardado en el archivo de AAA tambien es un error.
  await ent.escribirArchivo('planes/AAA.json', JSON.stringify(planDe('BBB')));
  ({ planes } = await d.datos.sincronizar());
  assert.equal(planes.AAA.anterior, true);
  assert.match(planes.AAA.errores.join('\n'), /"AAA"/);

  // Y cuando lo arregla, vuelve a ser el vigente.
  await ent.escribirArchivo('planes/AAA.json', JSON.stringify(planDe('AAA', { notas: 'Arreglado' })));
  ({ planes } = await d.datos.sincronizar());
  assert.equal(planes.AAA.anterior, false);
  assert.equal(planes.AAA.plan.notas, 'Arreglado');
  assert.deepEqual(planes.AAA.errores, []);
});

test('planes: solo se descargan los que han cambiado; los borrados desaparecen', async (t) => {
  const ent = await entorno(t);
  await ent.escribirArchivo('planes/AAA.json', JSON.stringify(planDe('AAA')));
  await ent.escribirArchivo('planes/BBB.json', JSON.stringify(planDe('BBB')));
  const d = dispositivo(ent);
  await d.datos.cargar();
  assert.equal(ent.peticiones('GET', '/planes/AAA.json'), 1);
  assert.equal(ent.peticiones('GET', '/planes/BBB.json'), 1);

  let avisos = 0;
  d.datos.suscribir((e) => {
    if (e.datos) avisos += 1;
  });
  await d.datos.sincronizar();
  assert.equal(ent.peticiones('GET', '/planes/AAA.json'), 1, 'mismo sha: no se vuelve a descargar');
  assert.equal(avisos, 0, 'sin cambios no se avisa de datos nuevos');

  await ent.escribirArchivo('planes/BBB.json', JSON.stringify(planDe('BBB', { notas: 'Cambiado' })));
  await fs.rm(path.join(ent.datos, 'planes', 'AAA.json'));
  const { planes } = await d.datos.sincronizar();
  assert.deepEqual(Object.keys(planes), ['BBB']);
  assert.equal(planes.BBB.plan.notas, 'Cambiado');
  assert.equal(ent.peticiones('GET', '/planes/BBB.json'), 2);
  assert.equal(avisos, 1);

  // Una app recien abierta con la misma copia local tampoco los vuelve a bajar.
  const reabierto = dispositivo(ent, { almacen: d.almacen });
  assert.equal(reabierto.datos.planes().BBB.plan.notas, 'Cambiado', 'disponibles desde la copia local antes de cargar');
  await reabierto.datos.cargar();
  assert.equal(ent.peticiones('GET', '/planes/BBB.json'), 2);
});

// ---------- envio ----------

test('varios cambios seguidos se envian juntos, en una sola escritura', async (t) => {
  const ent = await entorno(t);
  const d = dispositivo(ent, { esperaMs: 250 });
  await d.datos.cargar();
  d.datos.actualizar(() => inicial());
  const ids = [];
  for (let i = 0; i < 5; i += 1) {
    const { id, fn } = anotar();
    ids.push(id);
    d.datos.actualizar(fn);
    await pausa(3);
  }
  assert.equal(ent.peticiones('PUT', '/app.json'), 0, 'aun dentro de la espera');
  await esperarSync(d.datos, 'ok');
  assert.equal(ent.peticiones('PUT', '/app.json'), 1);
  assert.deepEqual(idsVivos(await ent.remoto()), ids.sort());
  assert.deepEqual(await ent.remoto(), d.datos.estado());
});

test('lo pendiente sobrevive a cerrar la app antes de enviarlo', async (t) => {
  const ent = await entorno(t);
  const d = dispositivo(ent, { esperaMs: 60000 });
  await d.datos.cargar();
  d.datos.actualizar(() => inicial());
  const { id, fn } = anotar({ horas: 2.5, completa: true });
  d.datos.actualizar(fn);
  d.datos.cerrar(); // se cierra la app sin haber enviado nada
  await assert.rejects(ent.remoto());

  const reabierto = dispositivo(ent, { almacen: d.almacen });
  assert.deepEqual(idsVivos(reabierto.datos.estado()), [id], 'visible nada mas abrir, antes de cargar');
  assert.equal(reabierto.datos.hayPendientes(), true);
  const carga = await reabierto.datos.cargar();
  assert.equal(carga.error, null);
  assert.deepEqual(idsVivos(carga.estado), [id]);
  assert.deepEqual(await ent.remoto(), carga.estado);
  assert.equal((await ent.remoto()).registros[id].horas, 2.5);
  assert.equal(reabierto.datos.hayPendientes(), false);
});

test('sin red: se trabaja con la copia local y la cola se envia al volver', async (t) => {
  const ent = await entorno(t);
  await ent.escribirArchivo('planes/AAA.json', JSON.stringify(planDe('AAA')));
  const d = dispositivo(ent);
  await d.datos.cargar();
  d.datos.actualizar(() => inicial());
  await d.datos.sincronizar();
  const enviado = await ent.remoto();

  d.red.cortada = true;
  const a = anotar();
  d.datos.actualizar(a.fn);
  const sinRed = await d.datos.sincronizar();
  assert.equal(sinRed.desdeCache, true);
  assert.equal(sinRed.error.tipo, 'red');
  assert.deepEqual(idsVivos(sinRed.estado), [a.id]);
  assert.equal(sinRed.planes.AAA.plan.asignatura, 'AAA', 'los planes salen de la copia local');
  assert.equal(d.datos.sync(), 'sin-conexion');
  assert.equal(d.datos.hayPendientes(), true);
  assert.deepEqual(await ent.remoto(), enviado, 'el remoto no ha cambiado');

  // Mas trabajo sin red, tambien con el envio automatico fallando.
  const b = anotar({ tarea: 't2-practica' });
  const rechazadas = d.red.rechazadas;
  d.datos.actualizar(b.fn);
  await hasta(() => d.red.rechazadas > rechazadas && d.datos.sync() === 'sin-conexion');
  assert.equal(d.datos.hayPendientes(), true);
  d.datos.cerrar();

  // Se cierra la app y se abre otra vez, todavia sin red.
  const red2 = crearRed();
  red2.cortada = true;
  const reabierto = dispositivo(ent, { almacen: d.almacen, red: red2 });
  const carga = await reabierto.datos.cargar();
  assert.equal(carga.desdeCache, true);
  assert.deepEqual(idsVivos(carga.estado), [a.id, b.id].sort());
  assert.equal(carga.planes.AAA.plan.asignatura, 'AAA');
  const c = anotar();
  reabierto.datos.actualizar(c.fn);

  // Vuelve la red.
  red2.cortada = false;
  const conRed = await reabierto.datos.sincronizar();
  assert.equal(conRed.error, null);
  assert.equal(conRed.desdeCache, false);
  assert.equal(reabierto.datos.sync(), 'ok');
  assert.deepEqual(idsVivos(await ent.remoto()), [a.id, b.id, c.id].sort());
  assert.deepEqual(await ent.remoto(), reabierto.datos.estado());
});

test('reintento automatico: lo pendiente se envia solo cuando vuelve la red', async (t) => {
  const ent = await entorno(t);
  const d = dispositivo(ent, { reintentoMs: 25 });
  await d.datos.cargar();
  d.datos.actualizar(() => inicial());
  await d.datos.sincronizar();
  d.red.cortada = true;
  const { id, fn } = anotar();
  d.datos.actualizar(fn);
  await esperarSync(d.datos, 'sin-conexion');
  await hasta(() => d.red.rechazadas >= 4); // el primer envio y varios reintentos fallidos
  assert.equal(d.datos.hayPendientes(), true);
  d.red.cortada = false;
  await esperarSync(d.datos, 'ok');
  assert.deepEqual(idsVivos(await ent.remoto()), [id]);
});

test('los envios nunca se solapan, aunque se pidan muchos a la vez', async (t) => {
  const ent = await entorno(t);
  ent.falsa.retrasoMs = 3;
  const d = dispositivo(ent, { esperaMs: 1 });
  await d.datos.cargar();
  d.datos.actualizar(() => inicial());
  const ids = [];
  const promesas = [];
  for (let i = 0; i < 25; i += 1) {
    const { id, fn } = anotar();
    ids.push(id);
    d.datos.actualizar(fn);
    if (i % 3 === 0) promesas.push(d.datos.sincronizar());
    if (i % 4 === 0) promesas.push(d.datos.cargar());
    await pausa(i % 5);
  }
  await Promise.all(promesas);
  await d.datos.sincronizar();
  assert.equal(d.red.maximoPutsEnVuelo, 1, 'una sola escritura en vuelo cada vez');
  assert.equal(d.red.maximoEnVuelo, 1, 'sin planes que bajar, todas las peticiones van de una en una');
  assert.equal(d.datos.sync(), 'ok');
  assert.deepEqual(idsVivos(await ent.remoto()), ids.sort());
  assert.deepEqual(await ent.remoto(), d.datos.estado());
});

test('cambios hechos durante un envio no se pierden ni se dan por enviados', async (t) => {
  const ent = await entorno(t);
  const d = dispositivo(ent, { esperaMs: 60000 });
  await d.datos.cargar();
  d.datos.actualizar(() => inicial());
  const primero = anotar();
  d.datos.actualizar(primero.fn);
  const segundo = anotar();
  let colado = false;
  ent.falsa.antes = async ({ metodo }) => {
    if (metodo !== 'PUT' || colado) return;
    colado = true;
    d.datos.actualizar(segundo.fn); // llega justo mientras viaja la escritura
  };
  await d.datos.sincronizar();
  assert.ok(colado);
  assert.equal(ent.peticiones('PUT', '/app.json'), 2, 'una segunda escritura lleva el cambio tardio');
  assert.equal(d.datos.hayPendientes(), false);
  assert.deepEqual(idsVivos(await ent.remoto()), [primero.id, segundo.id].sort());
});

test('respuesta perdida: la escritura llego pero el dispositivo no lo sabe', async (t) => {
  const ent = await entorno(t);
  const d = dispositivo(ent);
  await d.datos.cargar();
  d.datos.actualizar(() => inicial());
  await d.datos.sincronizar();
  const { id, fn } = anotar();
  d.datos.actualizar(fn);
  d.red.perderRespuestasPut = 1;
  const fallida = await d.datos.sincronizar();
  assert.equal(fallida.error.tipo, 'red');
  assert.equal(d.datos.hayPendientes(), true, 'ante la duda, sigue pendiente');
  assert.deepEqual(idsVivos(await ent.remoto()), [id], 'pero el remoto ya lo tiene');

  const putsAntes = ent.peticiones('PUT', '/app.json');
  const buena = await d.datos.sincronizar();
  assert.equal(buena.error, null);
  assert.equal(d.datos.hayPendientes(), false);
  assert.equal(ent.peticiones('PUT', '/app.json'), putsAntes, 'no hace falta escribir otra vez: el remoto ya coincide');
  assert.deepEqual(await ent.remoto(), d.datos.estado());

  // Misma situacion detectada por el envio automatico (sin releer antes): conflicto → releer → resuelto.
  const otro = anotar();
  d.datos.actualizar(otro.fn);
  d.red.perderRespuestasPut = 1;
  await esperarSync(d.datos, 'sin-conexion');
  d.datos.actualizar((e) => ponerDia(e, '2026-12-24', 0, { ahora: reloj }));
  await esperarSync(d.datos, 'ok');
  const remoto = await ent.remoto();
  assert.deepEqual(idsVivos(remoto), [id, otro.id].sort());
  assert.equal(remoto.dias['2026-12-24'].horas, 0);
  assert.deepEqual(remoto, d.datos.estado());
});

// ---------- varios dispositivos ----------

test('conflicto de sha: dos dispositivos parten de lo mismo y ninguno pisa al otro', async (t) => {
  const ent = await entorno(t);
  const movil = dispositivo(ent);
  await movil.datos.cargar();
  movil.datos.actualizar(() => inicial());
  await movil.datos.sincronizar();
  const pc = dispositivo(ent);
  await pc.datos.cargar();
  assert.deepEqual(pc.datos.estado(), movil.datos.estado());

  const conflictos = () => ent.falsa.registro.filter((r) => r.estado === 409).length;
  const m = anotar();
  const p = anotar({ asignatura: 'BBB', tarea: 'x' });
  movil.datos.actualizar(m.fn);
  movil.datos.actualizar((e) => ponerDia(e, '2026-12-25', 0, { ahora: reloj })); // «hoy no puedo estudiar»
  await esperarSync(movil.datos, 'ok'); // el movil envia primero
  assert.equal(conflictos(), 0);

  // El PC no sabe nada de eso: su envio automatico lleva un sha viejo → 409 → relee, fusiona y reenvia.
  pc.datos.actualizar(p.fn);
  pc.datos.actualizar((e) => ajustarTarea(e, { asignatura: 'AAA', tarea: 't1-teoria', extraHoras: 1.5 }, { ahora: reloj }));
  await esperarSync(pc.datos, 'ok');
  assert.equal(conflictos(), 1);

  const remoto = await ent.remoto();
  assert.deepEqual(idsVivos(remoto), [m.id, p.id].sort());
  assert.equal(remoto.dias['2026-12-25'].horas, 0);
  assert.equal(remoto.ajustes['AAA/t1-teoria'].extraHoras, 1.5);
  assert.deepEqual(pc.datos.estado(), remoto, 'el PC ya tiene tambien lo del movil');

  await movil.datos.sincronizar();
  assert.deepEqual(movil.datos.estado(), remoto, 'y el movil recibe lo del PC');
});

test('el mismo dia tocado en dos dispositivos: gana el ultimo cambio en ambos', async (t) => {
  const ent = await entorno(t);
  const a = dispositivo(ent);
  await a.datos.cargar();
  a.datos.actualizar(() => inicial());
  await a.datos.sincronizar();
  const b = dispositivo(ent);
  await b.datos.cargar();

  a.datos.actualizar((e) => ponerDia(e, '2026-12-10', 0, { ahora: reloj }));
  b.datos.actualizar((e) => ponerDia(e, '2026-12-10', 6, { ahora: reloj })); // posterior
  await Promise.all([a.datos.sincronizar(), b.datos.sincronizar()]);
  await a.datos.sincronizar();
  await b.datos.sincronizar();
  assert.equal(a.datos.estado().dias['2026-12-10'].horas, 6);
  assert.deepEqual(a.datos.estado(), b.datos.estado());
  assert.deepEqual(await ent.remoto(), a.datos.estado());
});

test('varios dispositivos escribiendo a la vez convergen sin perder ningun registro', async (t) => {
  const ent = await entorno(t);
  // Generador pseudoaleatorio con semilla (mulberry32).
  let semilla = 20261201;
  const azar = () => {
    semilla = (semilla + 0x6d2b79f5) | 0;
    let x = Math.imul(semilla ^ (semilla >>> 15), 1 | semilla);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
  const entero = (n) => Math.floor(azar() * n);

  const primero = dispositivo(ent, { esperaMs: 5 });
  await primero.datos.cargar();
  primero.datos.actualizar(() => inicial());
  await primero.datos.sincronizar();
  const dispositivos = [primero, dispositivo(ent, { esperaMs: 5 }), dispositivo(ent, { esperaMs: 5 })];
  await Promise.all(dispositivos.slice(1).map((d) => d.datos.cargar()));

  const esperados = new Set();
  const anulados = new Set();
  for (let ronda = 0; ronda < 20; ronda += 1) {
    ent.falsa.retrasoMs = entero(4);
    for (const d of dispositivos) {
      d.red.cortada = azar() < 0.2; // a ratos, alguno se queda sin red
      const operaciones = entero(4);
      for (let i = 0; i < operaciones; i += 1) {
        const tipo = entero(10);
        if (tipo < 6) {
          const { id, fn } = anotar({ asignatura: azar() < 0.5 ? 'AAA' : 'BBB', tarea: `t${entero(3)}`, fecha: `2026-12-0${1 + entero(3)}`, horas: 0.5 * (1 + entero(4)) });
          esperados.add(id);
          d.datos.actualizar(fn);
        } else if (tipo < 8) {
          d.datos.actualizar((e) => ponerDia(e, `2026-12-1${entero(3)}`, azar() < 0.3 ? null : entero(9), { ahora: reloj }));
        } else if (tipo < 9) {
          d.datos.actualizar((e) => ajustarTarea(e, { asignatura: 'AAA', tarea: `t${entero(3)}`, extraHoras: entero(4) }, { ahora: reloj }));
        } else {
          const filtro = { asignatura: 'AAA', tarea: `t${entero(3)}`, fecha: `2026-12-0${1 + entero(3)}` };
          for (const r of registrosVivos(d.datos.estado())) {
            if (r.asignatura === filtro.asignatura && r.tarea === filtro.tarea && r.fecha === filtro.fecha) anulados.add(r.id);
          }
          d.datos.actualizar((e) => anularRegistros(e, filtro, { ahora: reloj }));
        }
      }
    }
    // Unos sincronizan a la vez, otros dejan actuar al envio automatico.
    await Promise.all(dispositivos.filter(() => azar() < 0.6).map((d) => d.datos.sincronizar()));
    await pausa(entero(12));
  }

  // Lo que deberia quedar: la fusion de todo lo que cada dispositivo tiene en local.
  const fusionEsperada = dispositivos.map((d) => d.datos.estado()).reduce((x, y) => fusionar(x, y));

  ent.falsa.retrasoMs = 0;
  for (const d of dispositivos) d.red.cortada = false;
  await Promise.all(dispositivos.map((d) => d.datos.sincronizar()));
  for (const d of dispositivos) await d.datos.sincronizar();

  const remoto = await ent.remoto();
  assert.deepEqual(remoto, fusionEsperada);
  for (const d of dispositivos) {
    assert.deepEqual(d.datos.estado(), remoto);
    assert.equal(d.datos.sync(), 'ok');
    assert.equal(d.datos.hayPendientes(), false);
    assert.ok(d.red.maximoPutsEnVuelo <= 1);
  }
  assert.ok(esperados.size > 30, `se han generado ${esperados.size} registros`);
  for (const id of esperados) assert.ok(Object.hasOwn(remoto.registros, id), `falta el registro ${id}`);
  const vivos = new Set(idsVivos(remoto));
  for (const id of esperados) assert.equal(vivos.has(id), !anulados.has(id), `registro ${id}`);
  assert.ok(ent.falsa.registro.some((r) => r.estado === 409) || ent.falsa.registro.some((r) => r.estado === 422), 'ha habido conflictos reales');
});

test('dos pestanas con el mismo almacenamiento local no se pisan', async (t) => {
  const ent = await entorno(t);
  const almacen = memoria();
  const una = dispositivo(ent, { almacen, esperaMs: 60000 });
  await una.datos.cargar();
  una.datos.actualizar(() => inicial());
  await una.datos.sincronizar();
  const otra = dispositivo(ent, { almacen, esperaMs: 60000 });
  await otra.datos.cargar();

  const a = anotar();
  const b = anotar();
  una.datos.actualizar(a.fn);
  otra.datos.actualizar(b.fn); // ve lo que la primera acaba de guardar y lo conserva
  assert.deepEqual(idsVivos(otra.datos.estado()), [a.id, b.id].sort());
  assert.deepEqual(idsVivos(JSON.parse(almacen.getItem(CLAVE_ESTADO)).estado), [a.id, b.id].sort());
  una.datos.cerrar(); // la primera se cierra sin enviar

  await otra.datos.sincronizar();
  assert.deepEqual(idsVivos(await ent.remoto()), [a.id, b.id].sort());
});

// ---------- situaciones raras ----------

test('cache local corrupta: nunca lanza y se recupera del remoto', async (t) => {
  const ent = await entorno(t);
  const origen = dispositivo(ent);
  await origen.datos.cargar();
  origen.datos.actualizar(() => inicial());
  const { id, fn } = anotar();
  origen.datos.actualizar(fn);
  await origen.datos.sincronizar();
  await ent.escribirArchivo('planes/AAA.json', JSON.stringify(planDe('AAA')));
  const remoto = await ent.remoto();
  const identidad = `${ent.srv.apiBase}|${REPO}`;

  const basuras = [
    '{no es json',
    '',
    'null',
    '[]',
    '"texto"',
    '12',
    '{"v":1}',
    JSON.stringify({ v: 1, id: identidad, pendiente: true, estado: null }),
    JSON.stringify({ v: 1, id: identidad, pendiente: true, estado: 'basura' }),
    JSON.stringify({ v: 1, id: identidad, pendiente: true, sha: 123, estado: { registros: 'basura', dias: [1, 2], config: 7, ajustes: null } }),
    JSON.stringify({ v: 1, id: identidad, pendiente: 'si', estado: { registros: { '__proto__': { horas: 1 }, 'x y': {}, constructor: 5 } } }),
    `{"v":1,"id":${JSON.stringify(identidad)},"pendiente":true,"estado":{"registros":{"__proto__":{"asignatura":"AAA","tarea":"t","fecha":"2026-12-01"}}}}`,
    '\u0000￿',
  ];
  for (const basura of basuras) {
    for (const clavePlanes of [basura, JSON.stringify({ v: 1, id: identidad, planes: { AAA: { texto: 5 }, '__proto__': { texto: '{}' }, BBB: 'x', CCC: { texto: 'no json', bueno: 'tampoco', sha: 7 } } })]) {
      const almacen = memoria({ [CLAVE_ESTADO]: basura, [CLAVE_PLANES]: clavePlanes });
      const d = dispositivo(ent, { almacen });
      assert.doesNotThrow(() => d.datos.estado(), basura);
      assert.doesNotThrow(() => d.datos.planes(), basura);
      const carga = await d.datos.cargar();
      assert.equal(carga.error, null, basura);
      assert.deepEqual(carga.estado, remoto, basura);
      assert.deepEqual(Object.keys(carga.planes), ['AAA'], basura);
      assert.equal(carga.planes.AAA.plan.asignatura, 'AAA');
      assert.equal(d.datos.sync(), 'ok');
      assert.deepEqual(await ent.remoto(), remoto, 'una cache corrupta no estropea el remoto');
      assert.equal(JSON.parse(almacen.getItem(CLAVE_ESTADO)).estado.registros[id].horas, 1, 'la cache queda reparada');
      d.datos.cerrar();
    }
  }
  assert.equal({}.horas, undefined, 'sin contaminar Object.prototype');

  // Sin red y con la cache corrupta: tampoco lanza; simplemente no hay datos.
  const red = crearRed();
  red.cortada = true;
  const almacen = memoria({ [CLAVE_ESTADO]: '{no es json', [CLAVE_PLANES]: '<<<' });
  const aislado = dispositivo(ent, { almacen, red });
  const carga = await aislado.datos.cargar();
  assert.equal(carga.estado, null);
  assert.deepEqual(carga.planes, {});
  assert.equal(carga.desdeCache, true);
  assert.equal(carga.error.tipo, 'red');
  // Lo ilegible se aparta por si hiciera falta recuperarlo a mano.
  assert.equal(JSON.parse(almacen.getItem('estudio:rescate')).texto, '{no es json');
});

test('cache de otro repositorio: no se mezcla, y lo que tuviera pendiente se aparta', async (t) => {
  const ent = await entorno(t);
  const ajeno = registrar(inicial(), { asignatura: 'ZZZ', tarea: 'ajena', fecha: '2026-12-01', horas: 3 }, { id: 'ajeno-1', ahora: reloj });
  const texto = JSON.stringify({ v: 1, id: 'https://api.github.com|otro/repo', pendiente: true, sha: 'abc', estado: ajeno });
  const almacen = memoria({ [CLAVE_ESTADO]: texto });
  const d = dispositivo(ent, { almacen });
  assert.equal(d.datos.estado(), null);
  const carga = await d.datos.cargar();
  assert.equal(carga.estado, null);
  assert.equal(d.datos.hayPendientes(), false);
  await assert.rejects(ent.remoto(), 'no se ha enviado nada ajeno');
  assert.equal(JSON.parse(almacen.getItem('estudio:rescate')).texto, texto);
});

test('token invalido (401): error visible, datos locales intactos y envio al corregirlo', async (t) => {
  const ent = await entorno(t, { tokens: [TOKEN] });
  const bueno = dispositivo(ent);
  await bueno.datos.cargar();
  bueno.datos.actualizar(() => inicial());
  await bueno.datos.sincronizar();
  const antes = await ent.remoto();

  // El token caduca: la app sigue funcionando en local.
  const caducado = dispositivo(ent, { almacen: bueno.almacen, token: 'token-caducado', reintentoMs: 20 });
  const carga = await caducado.datos.cargar();
  assert.ok(carga.error instanceof ErrorGitHub);
  assert.equal(carga.error.tipo, 'auth');
  assert.equal(carga.error.status, 401);
  assert.equal(carga.desdeCache, true);
  assert.deepEqual(carga.estado, antes);
  assert.equal(caducado.datos.sync(), 'error');

  const { id, fn } = anotar();
  caducado.datos.actualizar(fn);
  // El envio automatico tambien se rechaza (1 peticion de la carga + 1 del envio).
  await hasta(() => caducado.red.peticiones >= 2 && caducado.datos.sync() === 'error');
  assert.equal(caducado.datos.ultimoError().tipo, 'auth');
  assert.equal(caducado.datos.hayPendientes(), true);
  const peticiones = caducado.red.peticiones;
  await pausa(120);
  assert.equal(caducado.red.peticiones, peticiones, 'con el token rechazado no se reintenta solo');
  assert.deepEqual(await ent.remoto(), antes);
  assert.ok(!JSON.stringify(carga.error.message).includes('token-caducado'));
  caducado.datos.cerrar();

  // El usuario pone un token valido: lo pendiente sale.
  const renovado = dispositivo(ent, { almacen: bueno.almacen });
  const tras = await renovado.datos.cargar();
  assert.equal(tras.error, null);
  assert.deepEqual(idsVivos(await ent.remoto()), [id]);
  assert.equal(renovado.datos.sync(), 'ok');
});

test('limite de peticiones: queda pendiente con error y se envia despues', async (t) => {
  const ent = await entorno(t);
  const d = dispositivo(ent);
  await d.datos.cargar();
  d.datos.actualizar(() => inicial());
  await d.datos.sincronizar();
  ent.falsa.limite = true;
  const { id, fn } = anotar();
  d.datos.actualizar(fn);
  const limitada = await d.datos.sincronizar();
  assert.equal(limitada.error.tipo, 'limite');
  assert.equal(limitada.desdeCache, true);
  assert.equal(d.datos.sync(), 'error');
  assert.equal(d.datos.hayPendientes(), true);
  ent.falsa.limite = false;
  assert.equal((await d.datos.sincronizar()).error, null);
  assert.deepEqual(idsVivos(await ent.remoto()), [id]);
});

test('app.json remoto ilegible: sin copia local no hay estado; con copia local se repara', async (t) => {
  const ent = await entorno(t);
  const d = dispositivo(ent);
  await d.datos.cargar();
  d.datos.actualizar(() => inicial());
  const { id, fn } = anotar();
  d.datos.actualizar(fn);
  await d.datos.sincronizar();
  const bueno = await ent.remoto();

  for (const roto of ['{ "version": 1, "registros": {', '', '[1,2,3]', 'null']) {
    await ent.escribirArchivo('app.json', roto);
    const nuevo = dispositivo(ent);
    const carga = await nuevo.datos.cargar();
    assert.equal(carga.estado, null, roto);
    assert.equal(carga.error, null);
    assert.equal(carga.primeraVez, true, 'leido y sin estado aprovechable: se puede empezar de cero');
    assert.equal(await fs.readFile(path.join(ent.datos, 'app.json'), 'utf8'), roto, 'sin copia local no se toca');

    const conCopia = await d.datos.sincronizar();
    assert.equal(conCopia.error, null);
    assert.deepEqual(conCopia.estado, bueno);
    assert.deepEqual(await ent.remoto(), bueno, 'el dispositivo con copia local lo repara');
    assert.deepEqual(idsVivos(await ent.remoto()), [id]);
  }
});

test('app.json borrado en remoto: la copia local nunca se descarta y el archivo se vuelve a crear', async (t) => {
  const ent = await entorno(t);
  const d = dispositivo(ent, { esperaMs: 60000 });
  await d.datos.cargar();
  d.datos.actualizar(() => inicial());
  await d.datos.sincronizar();

  await fs.rm(path.join(ent.datos, 'app.json'));
  const { id, fn } = anotar();
  d.datos.actualizar(fn);
  const recreado = await d.datos.sincronizar();
  assert.equal(recreado.error, null);
  assert.deepEqual(idsVivos(await ent.remoto()), [id]);

  // Sin nada pendiente tampoco se acepta el borrado: el diario sigue en local y vuelve al repo.
  const antes = d.datos.estado();
  await fs.rm(path.join(ent.datos, 'app.json'));
  const repuesto = await d.datos.sincronizar();
  assert.equal(repuesto.error, null);
  assert.equal(repuesto.primeraVez, false);
  assert.deepEqual(repuesto.estado, antes);
  assert.deepEqual(d.datos.estado(), antes);
  assert.deepEqual(await ent.remoto(), antes);
  assert.equal(d.datos.sync(), 'ok');
  assert.deepEqual(JSON.parse(d.almacen.getItem(CLAVE_ESTADO)).estado, antes);
  assert.equal(d.almacen.getItem('estudio:rescate'), null, 'no se ha descartado nada');

  // Borrado justo antes de un envio automatico (el sha guardado ya no vale): se crea de nuevo.
  const rapido = dispositivo(ent, { almacen: d.almacen, esperaMs: 5 });
  await rapido.datos.cargar();
  await fs.rm(path.join(ent.datos, 'app.json'));
  const otro = anotar();
  rapido.datos.actualizar(otro.fn);
  await esperarSync(rapido.datos, 'ok');
  assert.deepEqual(idsVivos(await ent.remoto()), [id, otro.id].sort());
});

test('actualizar: ninguna funcion puede borrar registros ni retroceder cambios', async (t) => {
  const ent = await entorno(t);
  const d = dispositivo(ent);
  await d.datos.cargar();
  d.datos.actualizar(() => inicial());
  const a = anotar();
  const b = anotar();
  d.datos.actualizar(a.fn);
  d.datos.actualizar(b.fn);
  d.datos.actualizar((e) => ponerDia(e, '2026-12-24', 0, { ahora: reloj }));
  const antes = d.datos.estado();

  // Una funcion con un fallo: devuelve un estado nuevo sin lo anterior.
  const tras = d.datos.actualizar(() => normalizarEstado({ config: antes.config }));
  assert.deepEqual(tras, antes);
  const c = anotar();
  const conNuevo = d.datos.actualizar(() => c.fn(normalizarEstado(null)));
  assert.deepEqual(idsVivos(conNuevo), [a.id, b.id, c.id].sort());
  assert.equal(conNuevo.dias['2026-12-24'].horas, 0);
  assert.deepEqual(conNuevo.config, antes.config);

  // Los cambios legitimos (anular, deshacer un dia libre) siguen funcionando.
  d.datos.actualizar((e) => anularRegistros(e, { asignatura: 'AAA', tarea: 't1-teoria' }, { ahora: reloj }));
  d.datos.actualizar((e) => ponerDia(e, '2026-12-24', null, { ahora: reloj }));
  assert.deepEqual(idsVivos(d.datos.estado()), []);
  assert.equal(d.datos.estado().dias['2026-12-24'].horas, null);
  await d.datos.sincronizar();
  assert.deepEqual(await ent.remoto(), d.datos.estado());
  assert.equal(Object.keys((await ent.remoto()).registros).length, 3, 'las lapidas se conservan');
});

test('actualizar: funciones que lanzan o no devuelven nada no cambian el estado', async (t) => {
  const ent = await entorno(t);
  const d = dispositivo(ent);
  await d.datos.cargar();
  assert.equal(d.datos.actualizar(() => null), null);
  assert.equal(d.datos.sync(), 'ok');
  d.datos.actualizar(() => inicial());
  await d.datos.sincronizar();
  const antes = d.datos.estado();
  let avisos = 0;
  d.datos.suscribir(() => {
    avisos += 1;
  });

  assert.throws(() => d.datos.actualizar(() => { throw new RangeError('fallo de la interfaz'); }), RangeError);
  assert.throws(() => d.datos.actualizar((e) => registrar(e, { asignatura: 'AAA', tarea: 'Mal Id', fecha: '2026-12-01' }, { id: 'x', ahora: reloj })), TypeError);
  assert.throws(() => d.datos.actualizar('no es funcion'), TypeError);
  assert.throws(() => d.datos.actualizar(() => 'no es un estado'), TypeError);
  assert.equal(d.datos.actualizar(() => undefined), antes);
  assert.equal(d.datos.actualizar((e) => e), antes, 'devolver lo mismo no es un cambio');
  assert.equal(d.datos.actualizar((e) => normalizarEstado(e)), antes);
  assert.equal(d.datos.estado(), antes);
  assert.equal(d.datos.hayPendientes(), false);
  assert.equal(d.datos.sync(), 'ok');
  assert.equal(avisos, 0);
});

test('suscribir: avisa de cambios de datos y de estado de sincronizacion', async (t) => {
  const ent = await entorno(t);
  const d = dispositivo(ent, { esperaMs: 60000 });
  const eventos = [];
  const desuscribir = d.datos.suscribir((e) => eventos.push(`${e.datos ? 'datos' : 'sync'}:${e.sync}`));
  d.datos.suscribir(() => {
    throw new Error('un oyente roto no molesta a los demas');
  });
  assert.throws(() => d.datos.suscribir(null), TypeError);

  await d.datos.cargar();
  assert.deepEqual(eventos, ['sync:sincronizando', 'sync:ok']);
  eventos.length = 0;
  d.datos.actualizar(() => inicial());
  assert.deepEqual(eventos, ['datos:pendiente']);
  eventos.length = 0;
  await d.datos.sincronizar();
  assert.deepEqual(eventos, ['sync:sincronizando', 'sync:ok']);

  // Otro dispositivo cambia algo: al sincronizar llega un aviso de datos.
  const otro = dispositivo(ent);
  await otro.datos.cargar();
  otro.datos.actualizar(anotar().fn);
  await otro.datos.sincronizar();
  eventos.length = 0;
  await d.datos.sincronizar();
  assert.deepEqual(eventos, ['sync:sincronizando', 'datos:sincronizando', 'sync:ok']);

  eventos.length = 0;
  desuscribir();
  d.datos.actualizar(anotar().fn);
  await d.datos.sincronizar();
  assert.deepEqual(eventos, []);
});

test('almacenamiento local lleno o bloqueado: sigue funcionando en memoria y envia', async (t) => {
  const ent = await entorno(t);
  const bloqueado = {
    getItem: () => { throw new Error('bloqueado'); },
    setItem: () => { throw new Error('QuotaExceededError'); },
    removeItem: () => { throw new Error('bloqueado'); },
  };
  const d = dispositivo(ent, { almacen: bloqueado });
  assert.equal((await d.datos.cargar()).error, null);
  d.datos.actualizar(() => inicial());
  const { id, fn } = anotar();
  d.datos.actualizar(fn);
  assert.equal(d.datos.guardaEnLocal(), false);
  assert.deepEqual(idsVivos(d.datos.estado()), [id]);
  await esperarSync(d.datos, 'ok');
  assert.deepEqual(await ent.remoto(), d.datos.estado());
});

test('tras cerrar() no quedan envios programados', async (t) => {
  const ent = await entorno(t);
  const d = dispositivo(ent, { esperaMs: 10 });
  await d.datos.cargar();
  d.datos.actualizar(() => inicial());
  d.datos.cerrar();
  const antes = d.almacen.getItem(CLAVE_ESTADO);
  d.datos.actualizar(anotar().fn); // un almacen cerrado ya no admite cambios ni toca la copia local
  await pausa(60);
  assert.equal(ent.peticiones('PUT', '/app.json'), 0);
  assert.equal(d.almacen.getItem(CLAVE_ESTADO), antes);
  assert.equal(JSON.parse(antes).pendiente, true, 'lo que estaba pendiente sigue guardado en local');
});

// ---------- clientes de mentira: respuestas que la API falsa no da ----------

test('escritura con sha sobre un archivo desaparecido que responde 404: se relee y se crea de nuevo', async (t) => {
  const ent = await entorno(t);
  const d = dispositivo(ent);
  await d.datos.cargar();
  d.datos.actualizar(() => inicial());
  await d.datos.sincronizar();

  const envuelto = {
    ...d.cliente,
    async escribir(ruta, contenido, opciones = {}) {
      if (opciones.sha && (await d.cliente.leer(ruta)) === null) {
        throw new ErrorGitHub('no encontrado', { status: 404, tipo: 'no-encontrado' });
      }
      return d.cliente.escribir(ruta, contenido, opciones);
    },
  };
  const datosApp = crearAlmacen({ cliente: envuelto, almacen: d.almacen, ahora: reloj, esperaMs: 5, reintentoMs: 0 });
  ent.abiertos.push(datosApp);
  await datosApp.cargar();
  await fs.rm(path.join(ent.datos, 'app.json'));
  const { id, fn } = anotar();
  datosApp.actualizar(fn);
  await esperarSync(datosApp, 'ok');
  assert.deepEqual(idsVivos(await ent.remoto()), [id]);
});

test('errores persistentes al escribir: numero de intentos acotado y nada se pierde', async (t) => {
  const ent = await entorno(t);
  const d = dispositivo(ent);
  await d.datos.cargar();
  d.datos.actualizar(() => inicial());
  await d.datos.sincronizar();

  for (const [tipo, status, intentosEsperados] of [['conflicto', 422, 6], ['no-encontrado', 404, 6], ['otro', 500, 1], ['auth', 403, 1]]) {
    let intentos = 0;
    const terco = {
      ...d.cliente,
      async escribir() {
        intentos += 1;
        throw new ErrorGitHub('siempre falla', { status, tipo });
      },
    };
    const datosApp = crearAlmacen({ cliente: terco, almacen: d.almacen, ahora: reloj, esperaMs: 60000, reintentoMs: 0 });
    ent.abiertos.push(datosApp);
    await datosApp.cargar(); // (si queda algo pendiente de la vuelta anterior, ya lo intenta enviar)
    const { id, fn } = anotar();
    datosApp.actualizar(fn);
    intentos = 0;
    const resultado = await datosApp.sincronizar();
    assert.equal(resultado.error.tipo, tipo);
    assert.equal(intentos, intentosEsperados, tipo);
    assert.equal(datosApp.sync(), 'error');
    assert.equal(datosApp.hayPendientes(), true);
    assert.ok(idsVivos(datosApp.estado()).includes(id));
    assert.ok(idsVivos(JSON.parse(d.almacen.getItem(CLAVE_ESTADO)).estado).includes(id), 'sigue guardado en local');
    datosApp.cerrar();
  }

  // Un cliente que lanza cualquier cosa (no un ErrorGitHub) tampoco rompe nada.
  const raro = { ...d.cliente, leer: async () => { throw new RangeError('fallo inesperado'); } };
  const datosApp = crearAlmacen({ cliente: raro, almacen: d.almacen, ahora: reloj, reintentoMs: 0 });
  ent.abiertos.push(datosApp);
  const carga = await datosApp.cargar();
  assert.equal(carga.error.tipo, 'otro');
  assert.equal(carga.desdeCache, true);
  assert.ok(carga.estado !== null);

  // Con un cliente normal, todo lo acumulado sale.
  const normal = dispositivo(ent, { almacen: d.almacen });
  assert.equal((await normal.datos.cargar()).error, null);
  assert.equal(idsVivos(await ent.remoto()).length, 4);
});

test('lectura atrasada del remoto: lo ya anotado nunca desaparece de la vista', async (t) => {
  const ent = await entorno(t);
  const d = dispositivo(ent);
  await d.datos.cargar();
  d.datos.actualizar(() => inicial());
  await d.datos.sincronizar();

  // Cliente que, cuando se le pide, devuelve una version anterior de app.json (cache intermedia).
  let viejo = null;
  let atrasadas = 0;
  const conRetraso = {
    ...d.cliente,
    async leer(ruta) {
      if (ruta === 'app.json' && atrasadas > 0 && viejo !== null) {
        atrasadas -= 1;
        return viejo;
      }
      return d.cliente.leer(ruta);
    },
  };
  const datosApp = crearAlmacen({ cliente: conRetraso, almacen: memoria(), ahora: reloj, esperaMs: 60000, reintentoMs: 0 });
  ent.abiertos.push(datosApp);
  await datosApp.cargar();
  viejo = await d.cliente.leer('app.json');

  const { id, fn } = anotar();
  datosApp.actualizar(fn);
  await datosApp.sincronizar();
  assert.deepEqual(idsVivos(await ent.remoto()), [id]);

  let retrocesos = 0;
  datosApp.suscribir(() => {
    if (!idsVivos(datosApp.estado()).includes(id)) retrocesos += 1;
  });
  atrasadas = 1;
  const resultado = await datosApp.sincronizar();
  assert.equal(atrasadas, 0, 'se ha servido la lectura atrasada');
  assert.equal(retrocesos, 0);
  assert.equal(resultado.error, null);
  assert.deepEqual(idsVivos(resultado.estado), [id]);
  assert.equal(datosApp.hayPendientes(), false);
  assert.deepEqual(await ent.remoto(), datosApp.estado());
});

// ---------- regresiones de la revision ----------

// Retiene en el servidor la primera peticion que coincida, hasta que se llame a soltar().
function retener(ent, metodo, finRuta) {
  let avisarLlegada;
  let soltar;
  const llegada = new Promise((resolver) => { avisarLlegada = resolver; });
  const paso = new Promise((resolver) => { soltar = resolver; });
  let usada = false;
  ent.falsa.antes = async (p) => {
    if (usada || p.metodo !== metodo || !p.ruta.endsWith(finRuta)) return;
    usada = true;
    avisarLlegada();
    await paso;
  };
  return { llegada, soltar };
}

async function dosPestanas(ent, opcionesUna = {}, opcionesOtra = {}) {
  const almacen = memoria();
  const una = dispositivo(ent, { almacen, esperaMs: 60000, ...opcionesUna });
  await una.datos.cargar();
  una.datos.actualizar(() => inicial());
  await una.datos.sincronizar();
  const otra = dispositivo(ent, { almacen, esperaMs: 60000, ...opcionesOtra });
  await otra.datos.cargar();
  return { almacen, una, otra };
}

const copiaLocal = (almacen) => JSON.parse(almacen.getItem(CLAVE_ESTADO));

test('dos pestanas: una sincronizacion en curso no pisa lo que la otra guarda entretanto', async (t) => {
  const ent = await entorno(t);
  const { almacen, una, otra } = await dosPestanas(ent);

  // «una» sincroniza y su lectura de app.json se queda esperando en el servidor.
  const lectura = retener(ent, 'GET', '/app.json');
  const ciclo = una.datos.sincronizar();
  await lectura.llegada;
  // Mientras tanto se marca una tarea en «otra»: queda en la copia local, pendiente.
  const { id, fn } = anotar();
  otra.datos.actualizar(fn);
  assert.deepEqual(idsVivos(copiaLocal(almacen).estado), [id]);
  lectura.soltar();
  const resultado = await ciclo;

  assert.equal(resultado.error, null);
  assert.deepEqual(idsVivos(copiaLocal(almacen).estado), [id], 'la copia local conserva el registro de la otra pestana');
  assert.deepEqual(idsVivos(una.datos.estado()), [id]);
  // La otra pestana se cierra sin haber enviado nada: el registro ya no depende de ella.
  otra.datos.cerrar();
  una.datos.cerrar();
  assert.deepEqual(idsVivos(await ent.remoto()), [id], 'lo ha enviado la pestana que estaba sincronizando');
  const nueva = dispositivo(ent, { almacen });
  assert.deepEqual(idsVivos((await nueva.datos.cargar()).estado), [id]);
});

test('dos pestanas: un envio en vuelo no pisa lo que la otra guarda entretanto', async (t) => {
  const ent = await entorno(t);
  const { almacen, una, otra } = await dosPestanas(ent, { esperaMs: 5 });

  const envio = retener(ent, 'PUT', '/app.json');
  const deUna = anotar();
  una.datos.actualizar(deUna.fn); // a los 5 ms empieza su envio, que se queda esperando
  await envio.llegada;
  const deOtra = anotar();
  otra.datos.actualizar(deOtra.fn);
  envio.soltar();
  await hasta(() => una.datos.sync() === 'ok');

  const ambos = [deUna.id, deOtra.id].sort();
  assert.deepEqual(idsVivos(copiaLocal(almacen).estado), ambos, 'la copia local conserva los dos registros');
  assert.equal(copiaLocal(almacen).pendiente, false);
  otra.datos.cerrar();
  una.datos.cerrar();
  assert.deepEqual(idsVivos(await ent.remoto()), ambos);
  const nueva = dispositivo(ent, { almacen });
  assert.deepEqual(idsVivos((await nueva.datos.cargar()).estado), ambos);
});

test('dos pestanas: lo pendiente de una pestana cerrada lo envia sola la que sigue abierta', async (t) => {
  const ent = await entorno(t);
  const { una, otra } = await dosPestanas(ent, { esperaMs: 10 });
  const { id, fn } = anotar();
  otra.datos.actualizar(fn);
  otra.datos.cerrar(); // se cierra antes de enviarlo

  assert.deepEqual(idsVivos(una.datos.estado()), [id], 'al repintar, la otra pestana lo ve');
  assert.equal(una.datos.sync(), 'pendiente');
  await hasta(() => una.datos.sync() === 'ok');
  assert.deepEqual(idsVivos(await ent.remoto()), [id]);
  assert.equal(una.datos.hayPendientes(), false);
});

test('dos pestanas: si la otra ya lo ha enviado, sync() no se queda en «pendiente»', async (t) => {
  const ent = await entorno(t);
  const { una, otra } = await dosPestanas(ent, {}, { esperaMs: 10 });
  const { id, fn } = anotar();
  otra.datos.actualizar(fn);
  assert.deepEqual(idsVivos(una.datos.estado()), [id]); // «una» lo absorbe cuando aun esta sin enviar
  assert.equal(una.datos.sync(), 'pendiente');
  await hasta(() => otra.datos.sync() === 'ok');
  assert.deepEqual(idsVivos(await ent.remoto()), [id]);

  const escrituras = ent.peticiones('PUT', '/app.json');
  una.datos.estado();
  assert.equal(una.datos.sync(), 'ok');
  assert.equal(una.datos.hayPendientes(), false);
  await una.datos.sincronizar();
  assert.equal(ent.peticiones('PUT', '/app.json'), escrituras, 'no hace falta reenviar nada');

  // Lo mismo si esta pestana venia de un fallo de red: lo que confirma la otra borra el aviso.
  una.red.cortada = true;
  const fallido = anotar();
  una.datos.actualizar(fallido.fn);
  await una.datos.sincronizar();
  assert.equal(una.datos.sync(), 'sin-conexion');
  otra.datos.estado(); // la otra pestana (con red) lo ve y lo envia
  await hasta(() => otra.datos.sync() === 'ok' && !otra.datos.hayPendientes());
  assert.deepEqual(idsVivos(await ent.remoto()), [id, fallido.id].sort());
  una.datos.estado();
  assert.equal(una.datos.sync(), 'ok');
  assert.equal(una.datos.ultimoError(), null);
});

test('un 404 pasajero al leer app.json no borra nada: ni la memoria, ni la copia local, ni el remoto', async (t) => {
  const ent = await entorno(t);
  const red = crearRed();
  const normal = red.fetch;
  let falsos404 = 0;
  red.fetch = async (url, opciones) => {
    if (falsos404 > 0 && (opciones?.method ?? 'GET') === 'GET' && String(url).endsWith('/contents/app.json')) {
      falsos404 -= 1;
      return new Response('{"message":"Not Found"}', { status: 404, headers: { 'Content-Type': 'application/json' } });
    }
    return normal(url, opciones);
  };
  const d = dispositivo(ent, { red, esperaMs: 60000 });
  await d.datos.cargar();
  d.datos.actualizar(() => inicial());
  const { id, fn } = anotar();
  d.datos.actualizar(fn);
  await d.datos.sincronizar();
  const bueno = await ent.remoto();

  falsos404 = 1; // el archivo sigue existiendo en el servidor
  const carga = await d.datos.cargar();
  assert.equal(falsos404, 0, 'se ha servido el 404 falso');
  assert.equal(carga.error, null);
  assert.equal(carga.primeraVez, false);
  assert.deepEqual(carga.estado, bueno);
  assert.deepEqual(idsVivos(d.datos.estado()), [id]);
  assert.deepEqual(copiaLocal(d.almacen).estado, bueno);
  assert.deepEqual(await ent.remoto(), bueno);
  assert.equal(d.datos.sync(), 'ok');
  assert.equal(d.datos.hayPendientes(), false);
  assert.equal(d.almacen.getItem('estudio:rescate'), null);
});

test('alta inicial sin haber podido leer el repo: no pisa la config ya establecida', async (t) => {
  const ent = await entorno(t);
  const a = dispositivo(ent, { esperaMs: 60000 });
  await a.datos.cargar();
  a.datos.actualizar(() => inicial());
  const tres = [{ id: 'AAA', examen: '2027-01-24' }, { id: 'BBB', examen: '2027-01-29' }, { id: 'CCC', examen: '2027-01-30' }];
  a.datos.actualizar((e) => cambiarConfig(e, { horasMax: 7, asignaturas: tres }, { ahora: reloj }));
  await a.datos.sincronizar();
  const configBuena = a.datos.estado().config;

  // Dispositivo nuevo sin red: no hay estado, pero tampoco se sabe si lo hay en el repo.
  const red = crearRed();
  red.cortada = true;
  const b = dispositivo(ent, { red, esperaMs: 60000 });
  const carga = await b.datos.cargar();
  assert.deepEqual([carga.estado, carga.desdeCache, carga.error.tipo, carga.primeraVez], [null, true, 'red', false]);
  assert.equal(b.datos.primeraVez(), false);

  // Aun asi se hace el alta (config mas reciente que la buena) y se anota trabajo.
  b.datos.actualizar(() => inicial());
  const { id, fn } = anotar();
  b.datos.actualizar(fn);
  assert.equal(copiaLocal(b.almacen).provisional, true);
  b.datos.cerrar();

  // La app se reabre ya con red: la config provisional cede; el trabajo anotado se conserva.
  red.cortada = false;
  const b2 = dispositivo(ent, { almacen: b.almacen, red, esperaMs: 60000 });
  const tras = await b2.datos.cargar();
  assert.equal(tras.error, null);
  assert.deepEqual(tras.estado.config, configBuena);
  assert.deepEqual(idsVivos(tras.estado), [id]);
  assert.equal('provisional' in copiaLocal(b.almacen), false);
  const remoto = await ent.remoto();
  assert.deepEqual(remoto.config, configBuena);
  assert.deepEqual(idsVivos(remoto), [id]);
  await a.datos.sincronizar();
  assert.deepEqual(a.datos.estado().config, configBuena);
  assert.deepEqual(idsVivos(a.datos.estado()), [id]);
});

test('alta inicial provisional: si el repo estaba vacio, vale; si otro dispositivo se adelanto, cede', async (t) => {
  const ent = await entorno(t);
  // Sin red y con el repo realmente vacio: al volver la red, el alta se envia tal cual.
  const red = crearRed();
  red.cortada = true;
  const a = dispositivo(ent, { red, esperaMs: 60000 });
  assert.equal((await a.datos.cargar()).primeraVez, false);
  const creado = a.datos.actualizar(() => inicial());
  red.cortada = false;
  const tras = await a.datos.sincronizar();
  assert.equal(tras.error, null);
  assert.deepEqual(tras.estado, creado);
  assert.deepEqual(await ent.remoto(), creado);
  assert.equal('provisional' in copiaLocal(a.almacen), false);
  // Ya contrastada, la config de «a» se cambia y se propaga con normalidad.
  a.datos.actualizar((e) => cambiarConfig(e, { horasMax: 6 }, { ahora: reloj }));
  await a.datos.sincronizar();
  assert.equal((await ent.remoto()).config.horasMax, 6);
  a.datos.cerrar();

  // Dos dispositivos ven el repo vacio y hacen el alta a la vez: manda el que llega primero.
  await fs.rm(path.join(ent.datos, 'app.json'));
  const b = dispositivo(ent, { esperaMs: 60000 });
  const c = dispositivo(ent, { esperaMs: 60000 });
  assert.equal((await b.datos.cargar()).primeraVez, true);
  assert.equal((await c.datos.cargar()).primeraVez, true);
  b.datos.actualizar(() => inicial());
  b.datos.actualizar((e) => cambiarConfig(e, { horasMax: 7.5 }, { ahora: reloj }));
  await b.datos.sincronizar();
  c.datos.actualizar(() => estadoInicial({ asignaturas: [{ id: 'ZZZ', examen: '2027-02-01' }], ahora: reloj }));
  const { id, fn } = anotar();
  c.datos.actualizar(fn);
  const resuelto = await c.datos.sincronizar();
  assert.equal(resuelto.error, null);
  assert.deepEqual(resuelto.estado.config, b.datos.estado().config);
  assert.deepEqual((await ent.remoto()).config, b.datos.estado().config);
  assert.deepEqual(idsVivos(await ent.remoto()), [id]);
});

// ---------- regresiones de la revision de la interfaz ----------

test('un 404 del repositorio (sin acceso, movido o borrado) no vacia los planes ni pierde el ultimo plan bueno', async (t) => {
  const repos = [REPO];
  const ent = await entorno(t, { repos });
  await ent.escribirArchivo('planes/AAA.json', JSON.stringify(planDe('AAA')));
  await ent.escribirArchivo('planes/BBB.json', JSON.stringify(planDe('BBB')));
  const d = dispositivo(ent);
  await d.datos.cargar();
  d.datos.actualizar(() => inicial());
  await d.datos.sincronizar();
  assert.deepEqual(Object.keys(d.datos.planes()).sort(), ['AAA', 'BBB']);

  // El profesor rompe el plan de AAA: se sigue usando el anterior
  await ent.escribirArchivo('planes/AAA.json', '{ "version": 1, "asignatura": "AAA", "tareas": "roto" }');
  await d.datos.sincronizar();
  assert.equal(d.datos.planes().AAA.anterior, true);
  assert.ok(d.datos.planes().AAA.plan !== null);
  const copiaAntes = d.almacen.getItem(CLAVE_PLANES);

  // El repositorio deja de verse: todo responde 404
  repos.length = 0;
  const sinRepo = await d.datos.sincronizar();
  assert.equal(sinRepo.error?.tipo, 'no-encontrado');
  assert.deepEqual(Object.keys(sinRepo.planes).sort(), ['AAA', 'BBB'], 'los planes siguen en memoria');
  assert.equal(d.datos.planes().AAA.anterior, true);
  assert.equal(d.almacen.getItem(CLAVE_PLANES), copiaAntes, 'la copia local de los planes no se toca');
  assert.equal(ent.peticiones('GET', '/contents/planes'), 3, 'con el repo en 404 ni siquiera se piden los planes');

  // Otra pestana o una recarga siguen teniendo los planes
  const recarga = dispositivo(ent, { almacen: d.almacen });
  assert.deepEqual(Object.keys(recarga.datos.planes()).sort(), ['AAA', 'BBB']);

  // Vuelve el acceso: AAA sigue funcionando con su plan anterior
  repos.push(REPO);
  const vuelta = await d.datos.sincronizar();
  assert.equal(vuelta.error, null);
  assert.equal(vuelta.planes.AAA.anterior, true);
  assert.ok(vuelta.planes.AAA.plan !== null, 'no se ha perdido el ultimo plan bueno');
  assert.ok(vuelta.planes.BBB.plan !== null);
});

test('cerrar() corta un ciclo en marcha: ni mas peticiones con el token ni escrituras en el almacen local', async (t) => {
  const ent = await entorno(t);
  await ent.escribirArchivo('planes/AAA.json', JSON.stringify(planDe('AAA')));
  const d = dispositivo(ent, { esperaMs: 60000 });
  await d.datos.cargar();
  d.datos.actualizar(() => inicial());
  await d.datos.sincronizar();
  d.datos.actualizar(anotar().fn); // queda pendiente de enviar

  // Se retiene la primera peticion del ciclo y, con ella en vuelo, se cierra y se borra todo
  let soltar;
  const retenida = new Promise((resolver) => { soltar = resolver; });
  let vistas = 0;
  ent.falsa.antes = async () => {
    vistas += 1;
    if (vistas === 1) await retenida;
  };
  const ciclo = d.datos.sincronizar();
  await hasta(() => vistas === 1);
  const antes = ent.falsa.registro.length;
  d.datos.cerrar();
  borrarDatosLocales(d.almacen);
  soltar();
  const resultado = await ciclo;
  await pausa(50);
  ent.falsa.antes = null;

  assert.equal(resultado.error?.tipo, 'cerrado');
  assert.equal(ent.falsa.registro.length, antes, 'ninguna peticion despues de cerrar (ni PUT de app.json ni lista de planes)');
  assert.equal(ent.peticiones('PUT', '/app.json'), 1, 'solo el envio anterior al cierre');
  assert.deepEqual([...d.almacen.mapa.keys()], [], 'el almacen local sigue vacio');
});

test('borrarDatosLocales quita estado, planes y rescate, y deja la conexion', () => {
  const almacen = memoria({
    'estudio:conexion': '{"token":"x","repo":"dueno/datos"}',
    [CLAVE_ESTADO]: '{}',
    [CLAVE_PLANES]: '{}',
    'estudio:rescate': '{}',
    'estudio:planes-vistos': '{}',
    'otra:cosa': '1',
  });
  borrarDatosLocales(almacen);
  assert.deepEqual([...almacen.mapa.keys()].sort(), ['estudio:conexion', 'otra:cosa']);
  assert.throws(() => borrarDatosLocales(null), TypeError);
});

test('planes vistos: se guardan y se leen; lo ilegible cuenta como nada visto', () => {
  const almacen = memoria({});
  assert.equal(leerPlanesVistos(almacen), null);
  assert.equal(guardarPlanesVistos({ AAA: { actualizado: 'x', tareas: 2, horas: 5 } }, almacen), true);
  assert.deepEqual(leerPlanesVistos(almacen), { AAA: { actualizado: 'x', tareas: 2, horas: 5 } });
  assert.equal(guardarPlanesVistos(null, almacen), false);
  almacen.mapa.set('estudio:planes-vistos', '[1,2');
  assert.equal(leerPlanesVistos(almacen), null);
});

test('el mismo repositorio escrito con otras mayusculas es el mismo: lo pendiente se envia al reconectar', async (t) => {
  const ent = await entorno(t, { repos: null });
  const d = dispositivo(ent, { esperaMs: 60000 });
  await d.datos.cargar();
  d.datos.actualizar(() => inicial());
  await d.datos.sincronizar();
  d.red.cortada = true;
  const { id, fn } = anotar();
  d.datos.actualizar(fn);
  await d.datos.sincronizar();
  assert.equal(d.datos.hayPendientes(), true);
  d.datos.cerrar();

  const otra = dispositivo(ent, { almacen: d.almacen, repo: 'Dueno/DATOS' });
  assert.deepEqual(idsVivos(otra.datos.estado()), [id], 'la copia local se reconoce como propia');
  const carga = await otra.datos.cargar();
  assert.equal(carga.error, null);
  assert.equal(otra.datos.hayPendientes(), false);
  assert.deepEqual(idsVivos(await ent.remoto()), [id]);
  assert.equal(d.almacen.getItem('estudio:rescate'), null);
});

test('app.json existente pero ilegible: primeraVez va acompanado de «ilegible» para poder avisar', async (t) => {
  const ent = await entorno(t);
  await ent.escribirArchivo('app.json', '{ "version": 1, "config": { "asignaturas": [');
  const d = dispositivo(ent);
  const carga = await d.datos.cargar();
  assert.equal(carga.estado, null);
  assert.equal(carga.primeraVez, true);
  assert.equal(carga.ilegible, true);
  assert.equal(d.datos.remotoIlegible(), true);

  // Sin archivo, no hay nada ilegible
  const vacio = await entorno(t);
  const e = dispositivo(vacio);
  const limpia = await e.datos.cargar();
  assert.equal(limpia.primeraVez, true);
  assert.equal(limpia.ilegible, false);
  assert.equal(e.datos.remotoIlegible(), false);

  // Tras el alta, el archivo ya es legible
  d.datos.actualizar(() => inicial());
  const despues = await d.datos.sincronizar();
  assert.equal(despues.ilegible, false);
});

test('enviarAhora: manda lo pendiente sin esperar al temporizador', async (t) => {
  const ent = await entorno(t);
  const d = dispositivo(ent, { esperaMs: 60000 });
  await d.datos.cargar();
  d.datos.actualizar(() => inicial());
  await d.datos.sincronizar();
  const puts = ent.peticiones('PUT', '/app.json');
  await d.datos.enviarAhora(); // sin nada pendiente no hace peticiones
  assert.equal(ent.peticiones('PUT', '/app.json'), puts);

  const { id, fn } = anotar();
  d.datos.actualizar(fn);
  assert.equal(d.datos.hayPendientes(), true);
  await d.datos.enviarAhora();
  assert.equal(d.datos.hayPendientes(), false);
  assert.equal(ent.peticiones('PUT', '/app.json'), puts + 1);
  assert.ok(idsVivos(await ent.remoto()).includes(id));
  assert.equal(d.datos.sync(), 'ok');
});
