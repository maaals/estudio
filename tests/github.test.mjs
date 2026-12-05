// Tests de js/github.js contra la API falsa de tools/servidor.mjs (puerto efimero, carpeta temporal).

import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { arrancar, shaBlob } from '../tools/servidor.mjs';
import { ErrorGitHub, aBase64, crearCliente, deBase64, normalizarRepo } from '../js/github.js';

const TOKEN = 'token-secreto-de-prueba-1234567890';
const REPO = 'dueno/datos';

let base;
let datos;
let srv;

before(async () => {
  base = await fs.mkdtemp(path.join(os.tmpdir(), 'plan-estudio-github-'));
  datos = path.join(base, 'datos');
  await fs.mkdir(path.join(base, 'raiz'));
  srv = await arrancar({ raiz: path.join(base, 'raiz'), datos, tokens: [TOKEN, 'solo-lectura-1'], repos: [REPO] });
});

after(async () => {
  await srv.cerrar();
  await fs.rm(base, { recursive: true, force: true });
});

const cliente = (extra = {}) => crearCliente({ token: TOKEN, repo: REPO, apiBase: srv.apiBase, ...extra });

// fetch espia: anota cada llamada y delega en el fetch real.
function espia() {
  const llamadas = [];
  const fetchEspia = (url, opciones) => {
    llamadas.push({ url: String(url), opciones });
    return fetch(url, opciones);
  };
  return { llamadas, fetch: fetchEspia };
}

// fetch de mentira que responde siempre lo mismo.
function fetchFijo(status, cuerpo, cabeceras = {}) {
  return async () => new Response(typeof cuerpo === 'string' ? cuerpo : JSON.stringify(cuerpo), { status, headers: cabeceras });
}

async function errorDe(promesa) {
  try {
    await promesa;
  } catch (error) {
    return error;
  }
  assert.fail('se esperaba un error');
  return null;
}

function comprobarError(error, tipo, status) {
  assert.ok(error instanceof ErrorGitHub, `debe ser ErrorGitHub y es ${error}`);
  assert.ok(error instanceof Error);
  assert.equal(error.name, 'ErrorGitHub');
  assert.equal(error.tipo, tipo);
  if (status !== undefined) assert.equal(error.status, status);
  assert.ok(error.message.length > 0);
  assert.ok(!error.message.includes(TOKEN), 'el mensaje no contiene el token');
  assert.ok(!JSON.stringify({ ...error, m: error.message, s: error.stack }).includes(TOKEN), 'el error no contiene el token');
}

// ---------- base64 ----------

test('base64: ida y vuelta con tildes, eñes, emojis y textos largos', () => {
  const textos = ['', 'a', 'ab', 'abc', 'áéíóú ñ Ñ ü ¿? ¡!', 'Acción — 🎓📚 👩🏽‍🎓', '漢字\n\t"comillas"', 'x'.repeat(100000) + 'ñ🎓'.repeat(30000)];
  for (const texto of textos) {
    const b64 = aBase64(texto);
    assert.equal(b64, Buffer.from(texto, 'utf8').toString('base64'));
    assert.equal(deBase64(b64), texto);
  }
});

test('base64: decodifica el formato de GitHub, partido en lineas de 60', () => {
  const texto = 'Planificación del día: 📅 teoría, práctica y repaso. '.repeat(20);
  const partido = `${Buffer.from(texto, 'utf8').toString('base64').match(/.{1,60}/g).join('\n')}\n`;
  assert.ok(partido.split('\n').length > 10);
  assert.equal(deBase64(partido), texto);
  assert.equal(deBase64(partido.replace(/\n/g, '\r\n')), texto);
  assert.throws(() => deBase64('***no es base64***'));
});

// ---------- repo y validacion de argumentos ----------

test('normalizarRepo', () => {
  assert.equal(normalizarRepo('dueno/nombre'), 'dueno/nombre');
  assert.equal(normalizarRepo('  dueno/nombre.con-puntos_y  '), 'dueno/nombre.con-puntos_y');
  assert.equal(normalizarRepo('https://github.com/dueno/nombre'), 'dueno/nombre');
  assert.equal(normalizarRepo('https://github.com/dueno/nombre.git'), 'dueno/nombre');
  assert.equal(normalizarRepo('github.com/dueno/nombre/'), 'dueno/nombre');
  assert.equal(normalizarRepo('git@github.com:dueno/nombre.git'), 'dueno/nombre');
  for (const malo of ['', 'solo', 'a/b/c', '/b', 'a/', 'a b/c', '-a/b', 'a/..', 'a/.', 'a/b?x=1', 'a/b#c', '../b', null, 5, {}]) {
    assert.equal(normalizarRepo(malo), null, String(malo));
  }
});

test('crearCliente valida token, repo y apiBase, sin filtrar el token', () => {
  const crear = (extra) => () => crearCliente({ token: TOKEN, repo: REPO, apiBase: srv.apiBase, ...extra });
  for (const token of [undefined, '', '   ', 5, 'con espacio dentro', `${TOKEN}\r\nX-Otra: 1`, 'tóken-con-tilde', `${TOKEN}\u0000`]) {
    assert.throws(crear({ token }), (e) => {
      assert.ok(e instanceof ErrorGitHub);
      assert.equal(e.tipo, 'auth');
      assert.ok(!e.message.includes(TOKEN));
      return true;
    }, String(token));
  }
  for (const repo of [undefined, '', 'sin-barra', 'a/b/c', '../x']) {
    assert.throws(crear({ repo }), ErrorGitHub, String(repo));
  }
  for (const apiBase of ['no es url', 'http://ejemplo.test/api', 'ftp://ejemplo.test', 'https://usuario:clave@ejemplo.test', 'https://ejemplo.test/?a=1']) {
    assert.throws(crear({ apiBase }), ErrorGitHub, apiBase);
  }
  assert.throws(crear({ fetch: null }), ErrorGitHub);
  // El token con espacios alrededor se recorta; la barra final de apiBase se quita.
  const c = crearCliente({ token: `  ${TOKEN}\n`, repo: 'https://github.com/dueno/datos.git', apiBase: `${srv.apiBase}/` });
  assert.equal(c.repo, REPO);
  assert.equal(c.apiBase, srv.apiBase);
  assert.ok(!JSON.stringify(c).includes(TOKEN), 'el cliente no expone el token');
  assert.equal(crearCliente({ token: TOKEN, repo: REPO }).apiBase, 'https://api.github.com');
});

// ---------- flujo real contra la API falsa ----------

test('comprobar: repositorio accesible, privado y con permiso de escritura', async () => {
  assert.deepEqual(await cliente().comprobar(), { ok: true, puedeEscribir: true, privado: true });
  assert.deepEqual(await cliente({ token: 'solo-lectura-1' }).comprobar(), { ok: true, puedeEscribir: false, privado: true });
});

test('repositorio vacio: leer → null, listar → []', async () => {
  assert.equal(await cliente().leer('app.json'), null);
  assert.equal(await cliente().leer('planes/AAA.json'), null);
  assert.deepEqual(await cliente().listar('planes'), []);
  assert.deepEqual(await cliente().listar(''), []);
});

test('escribir y leer: tildes, eñes y emojis llegan intactos', async () => {
  const c = cliente();
  const texto = `${JSON.stringify({ nombre: 'Álgebra y cálculo ñ', notas: '¡Ánimo! 🎓📚 👩🏽‍🎓 — «comillas»', largo: 'áé🎯'.repeat(200) }, null, 2)}\n`;
  const { sha } = await c.escribir('planes/AAA.json', texto, { mensaje: 'Plan con acentos: áéí 🎓' });
  assert.equal(sha, shaBlob(texto), 'sha de git del contenido en UTF-8');
  assert.equal(await fs.readFile(path.join(datos, 'planes', 'AAA.json'), 'utf8'), texto);

  const leido = await c.leer('planes/AAA.json');
  assert.deepEqual(leido, { contenido: texto, sha });

  // La API falsa, como GitHub, manda el base64 partido en lineas.
  const crudo = await (await fetch(`${srv.apiBase}/repos/${REPO}/contents/planes/AAA.json`, { headers: { Authorization: `Bearer ${TOKEN}` } })).json();
  assert.ok(crudo.content.trim().includes('\n'));
});

test('leer un archivo vacio y uno escrito a mano con BOM', async () => {
  const c = cliente();
  await c.escribir('vacio.txt', '');
  assert.deepEqual(await c.leer('vacio.txt'), { contenido: '', sha: shaBlob('') });
  await fs.writeFile(path.join(datos, 'con-bom.json'), '﻿{"a":"ñ"}');
  assert.equal((await c.leer('con-bom.json')).contenido, '{"a":"ñ"}');
});

test('actualizar con el sha correcto; sha viejo o ausente → conflicto', async () => {
  const c = cliente();
  const v1 = await c.escribir('app.json', '{"v":1}');
  const v2 = await c.escribir('app.json', '{"v":2}', { sha: v1.sha });
  assert.notEqual(v2.sha, v1.sha);

  comprobarError(await errorDe(c.escribir('app.json', '{"v":3}', { sha: v1.sha })), 'conflicto', 409);
  comprobarError(await errorDe(c.escribir('app.json', '{"v":3}')), 'conflicto', 422);
  comprobarError(await errorDe(c.escribir('nuevo-con-sha.json', '{}', { sha: v1.sha })), 'conflicto', 409);
  assert.deepEqual(await c.leer('app.json'), { contenido: '{"v":2}', sha: v2.sha }, 'los conflictos no escriben nada');
});

test('listar devuelve nombre, ruta y sha', async () => {
  const c = cliente();
  await c.escribir('planes/BBB.json', '{"b":"ñ"}');
  const lista = await c.listar('planes');
  assert.deepEqual(lista.map((e) => e.nombre), ['AAA.json', 'BBB.json']);
  const bbb = lista[1];
  assert.equal(bbb.ruta, 'planes/BBB.json');
  assert.equal(bbb.sha, shaBlob('{"b":"ñ"}'));
  assert.equal(bbb.tipo, 'file');
  assert.equal((await c.leer(bbb.ruta)).sha, bbb.sha);
  assert.ok((await c.listar('/')).some((e) => e.nombre === 'planes' && e.tipo === 'dir'));
  assert.deepEqual(await c.listar('planes/AAA.json'), [], 'listar un archivo no devuelve nada');
});

test('leer una carpeta es un error, no un archivo', async () => {
  comprobarError(await errorDe(cliente().leer('planes')), 'otro');
});

test('las rutas se codifican por segmento', async () => {
  const { llamadas, fetch: fetchEspia } = espia();
  const c = cliente({ fetch: fetchEspia });
  const ruta = 'carpeta con espacios/año ñ/100% listo #1 & más+.json';
  await c.escribir(ruta, 'contenido');
  assert.equal((await c.leer(ruta)).contenido, 'contenido');
  assert.equal(await fs.readFile(path.join(datos, 'carpeta con espacios', 'año ñ', '100% listo #1 & más+.json'), 'utf8'), 'contenido');
  const esperada = `${srv.apiBase}/repos/dueno/datos/contents/carpeta%20con%20espacios/a%C3%B1o%20%C3%B1/100%25%20listo%20%231%20%26%20m%C3%A1s%2B.json`;
  assert.deepEqual(llamadas.map((l) => l.url), [esperada, esperada]);
  assert.deepEqual((await c.listar('carpeta con espacios/año ñ')).map((e) => e.ruta), [ruta]);
  // Barras sobrantes: se ignoran.
  assert.equal((await c.leer(`/${ruta.replace('/', '//')}/`)).contenido, 'contenido');
});

test('rutas con «..» o «.» se rechazan sin hacer ninguna peticion', async () => {
  const { llamadas, fetch: fetchEspia } = espia();
  const c = cliente({ fetch: fetchEspia });
  for (const ruta of ['../app.json', 'planes/../../x', './app.json', 'a/./b', '..']) {
    comprobarError(await errorDe(c.leer(ruta)), 'otro');
    comprobarError(await errorDe(c.escribir(ruta, 'x')), 'otro');
    comprobarError(await errorDe(c.listar(ruta)), 'otro');
  }
  comprobarError(await errorDe(c.escribir('', 'x')), 'otro');
  comprobarError(await errorDe(c.escribir('a.json', { no: 'texto' })), 'otro');
  comprobarError(await errorDe(c.leer(null)), 'otro');
  assert.equal(llamadas.length, 0);
});

test('rutas con texto mal formado (sustituto UTF-16 suelto) → ErrorGitHub, nunca URIError', async () => {
  const { llamadas, fetch: fetchEspia } = espia();
  const c = cliente({ fetch: fetchEspia });
  for (const ruta of ['planes/a\ud800.json', 'pla\udfffnes', '\ud800', 'a/b\udc00\ud800/c']) {
    for (const operacion of [() => c.leer(ruta), () => c.listar(ruta), () => c.escribir(ruta, 'x', {})]) {
      const error = await errorDe(operacion());
      comprobarError(error, 'otro', 0);
      assert.match(error.message, /ruta/);
    }
  }
  assert.equal(llamadas.length, 0, 'no se hace ninguna peticion');
  // Un par de sustitutos bien formado (un emoji) sigue siendo una ruta valida.
  await c.escribir('emoji-🎓.txt', 'vale');
  assert.equal((await c.leer('emoji-🎓.txt')).contenido, 'vale');
});

test('cabeceras: Bearer, Accept, version de la API y cache no-store; el token nunca va en la URL', async () => {
  const { llamadas, fetch: fetchEspia } = espia();
  const c = cliente({ fetch: fetchEspia });
  await c.comprobar();
  await c.leer('app.json');
  await c.listar('planes');
  const actual = await c.leer('app.json');
  await c.escribir('app.json', '{"v":4}', { sha: actual.sha, mensaje: 'prueba' });
  assert.equal(llamadas.length, 5);
  for (const { url, opciones } of llamadas) {
    assert.ok(!url.includes(TOKEN), url);
    assert.ok(!url.includes('?'), 'sin parametros en la URL');
    assert.equal(opciones.headers.Authorization, `Bearer ${TOKEN}`);
    assert.equal(opciones.headers.Accept, 'application/vnd.github+json');
    assert.equal(opciones.headers['X-GitHub-Api-Version'], '2022-11-28');
    assert.equal(opciones.cache, 'no-store');
  }
  const put = llamadas[4];
  assert.equal(put.opciones.method, 'PUT');
  const cuerpo = JSON.parse(put.opciones.body);
  assert.deepEqual(Object.keys(cuerpo).sort(), ['content', 'message', 'sha']);
  assert.equal(cuerpo.message, 'prueba');
  assert.equal(cuerpo.sha, actual.sha);
  assert.equal(Buffer.from(cuerpo.content, 'base64').toString('utf8'), '{"v":4}');
  assert.ok(!put.opciones.body.includes(TOKEN));
});

test('se llama a fetch sin `this` (en el navegador fallaria como metodo de otro objeto)', async () => {
  let receptor = 'sin llamar';
  const opciones = {
    token: TOKEN,
    repo: REPO,
    apiBase: srv.apiBase,
    fetch(url, init) {
      receptor = this;
      return fetch(url, init);
    },
  };
  await crearCliente(opciones).comprobar();
  assert.equal(receptor, undefined);
});

test('token invalido → auth (401), sin el token en el error', async () => {
  const malo = cliente({ token: 'otro-token-que-no-vale' });
  for (const promesa of [malo.comprobar(), malo.leer('app.json'), malo.listar('planes'), malo.escribir('x.json', '{}')]) {
    const error = await errorDe(promesa);
    comprobarError(error, 'auth', 401);
    assert.ok(!error.message.includes('otro-token-que-no-vale'));
  }
  await assert.rejects(fs.stat(path.join(datos, 'x.json')));
});

test('token sin permiso de escritura → auth (403) al escribir', async () => {
  const lector = cliente({ token: 'solo-lectura-1' });
  assert.equal((await lector.leer('app.json')).contenido, '{"v":4}');
  comprobarError(await errorDe(lector.escribir('y.json', '{}')), 'auth', 403);
});

test('repositorio inexistente → no-encontrado al comprobar y al escribir; leer → null', async () => {
  const otro = cliente({ repo: 'dueno/no-existe' });
  comprobarError(await errorDe(otro.comprobar()), 'no-encontrado', 404);
  comprobarError(await errorDe(otro.escribir('a.json', '{}')), 'no-encontrado', 404);
  assert.equal(await otro.leer('app.json'), null);
  assert.deepEqual(await otro.listar('planes'), []);
});

test('limite de peticiones (403 y 429 con x-ratelimit-remaining: 0) → limite', async (t) => {
  t.after(() => {
    srv.servidor.falsa.limite = false;
  });
  const c = cliente();
  for (const estado of [403, 429]) {
    srv.servidor.falsa.limite = estado;
    for (const promesa of [c.comprobar(), c.leer('app.json'), c.listar('planes'), c.escribir('z.json', '{}')]) {
      const error = await errorDe(promesa);
      comprobarError(error, 'limite', estado);
      assert.ok(error.reintentarEn > Date.now() && error.reintentarEn < Date.now() + 120000);
    }
  }
  srv.servidor.falsa.limite = false;
  assert.equal((await c.comprobar()).ok, true);
});

test('archivo demasiado grande para ir en el JSON: se pide en crudo', async () => {
  const pequeno = await arrancar({ raiz: path.join(base, 'raiz'), datos, limiteInline: 50 });
  try {
    const { llamadas, fetch: fetchEspia } = espia();
    const c = crearCliente({ token: TOKEN, repo: REPO, apiBase: pequeno.apiBase, fetch: fetchEspia });
    const texto = `{"notas":"${'Más de un mega, en pequeño 🎓 '.repeat(20)}"}`;
    const { sha } = await c.escribir('grande.json', texto);
    assert.deepEqual(await c.leer('grande.json'), { contenido: texto, sha });
    assert.equal(llamadas.length, 3);
    assert.equal(llamadas[2].opciones.headers.Accept, 'application/vnd.github.raw+json');
    assert.equal(llamadas[2].opciones.headers.Authorization, `Bearer ${TOKEN}`);
  } finally {
    await pequeno.cerrar();
  }
});

// ---------- red y clasificacion de errores (con fetch de mentira) ----------

test('sin red → tipo red, y nunca se propaga el error original', async () => {
  const fallos = [
    () => Promise.reject(new TypeError('fetch failed')),
    () => { throw new Error(`boom con ${TOKEN} dentro`); },
    async () => ({ status: 200, headers: new Headers(), text: () => Promise.reject(new Error('cortado a medias')) }),
  ];
  for (const fetchRoto of fallos) {
    const c = cliente({ fetch: fetchRoto });
    for (const promesa of [c.comprobar(), c.leer('app.json'), c.listar('planes'), c.escribir('a.json', '{}')]) {
      const error = await errorDe(promesa);
      comprobarError(error, 'red', 0);
      assert.equal(error.cause, undefined);
    }
  }
  // Servidor apagado de verdad.
  const apagado = await arrancar({ raiz: path.join(base, 'raiz'), datos });
  await apagado.cerrar();
  comprobarError(await errorDe(crearCliente({ token: TOKEN, repo: REPO, apiBase: apagado.apiBase }).leer('app.json')), 'red', 0);
});

test('una peticion que no contesta se corta al pasar el plazo → red', async () => {
  let cortada = false;
  const fetchColgado = (url, opciones) => new Promise((resolver, rechazar) => {
    opciones.signal.addEventListener('abort', () => {
      cortada = true;
      rechazar(new DOMException('abortada', 'AbortError'));
    });
  });
  const inicio = Date.now();
  comprobarError(await errorDe(cliente({ fetch: fetchColgado, plazoMs: 40 }).leer('app.json')), 'red', 0);
  assert.ok(cortada);
  assert.ok(Date.now() - inicio < 5000);
});

test('clasificacion de respuestas de error', async () => {
  const casos = [
    [401, { message: 'Bad credentials' }, {}, 'auth'],
    [403, { message: 'Resource not accessible by personal access token' }, {}, 'auth'],
    [403, { message: 'API rate limit exceeded' }, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '4102444800' }, 'limite'],
    [403, { message: 'You have exceeded a secondary rate limit.' }, { 'retry-after': '30' }, 'limite'],
    [403, { message: 'You have exceeded a secondary rate limit.' }, {}, 'limite'],
    [429, { message: 'Too many requests' }, {}, 'limite'],
    [404, { message: 'Not Found' }, {}, 'no-encontrado'],
    [409, { message: 'app.json does not match abc' }, {}, 'conflicto'],
    [500, 'Internal Server Error', {}, 'otro'],
    [502, '<html>Bad Gateway</html>', {}, 'otro'],
    [400, { message: 'Problems parsing JSON' }, {}, 'otro'],
  ];
  for (const [status, cuerpo, cabeceras, tipo] of casos) {
    const c = cliente({ fetch: fetchFijo(status, cuerpo, cabeceras) });
    comprobarError(await errorDe(c.comprobar()), tipo, status);
    comprobarError(await errorDe(c.escribir('a.json', '{}', { sha: 'abc' })), tipo, status);
  }
  // 422 solo es conflicto al escribir.
  const c422 = cliente({ fetch: fetchFijo(422, { message: 'Invalid request.\n\n"sha" wasn\'t supplied.' }) });
  comprobarError(await errorDe(c422.escribir('a.json', '{}')), 'conflicto', 422);
  comprobarError(await errorDe(c422.comprobar()), 'otro', 422);

  const conReinicio = await errorDe(cliente({ fetch: fetchFijo(403, {}, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '4102444800' }) }).comprobar());
  assert.equal(conReinicio.reintentarEn, 4102444800000);
  const conEspera = await errorDe(cliente({ fetch: fetchFijo(429, {}, { 'retry-after': '30' }) }).comprobar());
  assert.ok(Math.abs(conEspera.reintentarEn - (Date.now() + 30000)) < 5000);
});

test('un mensaje del servidor que repita el token se limpia', async () => {
  const c = cliente({ fetch: fetchFijo(500, { message: `fallo interno procesando Bearer ${TOKEN}` }) });
  const error = await errorDe(c.comprobar());
  comprobarError(error, 'otro', 500);
  assert.match(error.message, /\*\*\*/);
});

test('respuestas 2xx que no se entienden → otro', async () => {
  comprobarError(await errorDe(cliente({ fetch: fetchFijo(200, 'esto no es JSON') }).comprobar()), 'otro');
  comprobarError(await errorDe(cliente({ fetch: fetchFijo(200, 'null') }).leer('a.json')), 'otro');
  comprobarError(await errorDe(cliente({ fetch: fetchFijo(200, { content: {} }) }).escribir('a.json', '{}')), 'otro');
  comprobarError(await errorDe(cliente({ fetch: fetchFijo(200, { type: 'file', sha: 'abc', size: 3, encoding: 'base64', content: '***' }) }).leer('a.json')), 'otro');
  assert.deepEqual(await cliente({ fetch: fetchFijo(200, { type: 'file' }) }).listar('planes'), []);
  assert.deepEqual(await cliente({ fetch: fetchFijo(200, {}) }).comprobar(), { ok: true, puedeEscribir: false, privado: false });
});
