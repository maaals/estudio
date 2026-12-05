// Tests del servidor de desarrollo: estaticos, seguridad de rutas y API falsa.

import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { arrancar, crearServidor, shaBlob, tipoMime } from '../tools/servidor.mjs';
import { fileURLToPath } from 'node:url';
import { ErrorGitHub, crearCliente } from '../js/github.js';

let base; // carpeta temporal: base/raiz (estaticos), base/datos (API), base/secreto.txt (fuera de ambas)
let raiz;
let datos;
let srv;

const SECRETO = 'NO-DEBE-SALIR';
const AUTORIZADO = { Authorization: 'Bearer token-de-prueba' };

// Peticion HTTP cruda: la ruta viaja tal cual (fetch normalizaria los «..»).
function pedir(ruta, { metodo = 'GET', cabeceras = {}, cuerpo, puerto = srv.puerto } = {}) {
  return new Promise((resolver, rechazar) => {
    const req = http.request({ host: '127.0.0.1', port: puerto, path: ruta, method: metodo, headers: cabeceras }, (res) => {
      const trozos = [];
      res.on('data', (t) => trozos.push(t));
      res.on('end', () => {
        const crudo = Buffer.concat(trozos);
        resolver({ estado: res.statusCode, cabeceras: res.headers, crudo, texto: crudo.toString('utf8') });
      });
    });
    req.on('error', rechazar);
    if (cuerpo !== undefined) req.write(cuerpo);
    req.end();
  });
}

const api = (ruta) => `/fake-api/repos/dueno/repo${ruta}`;
const enB64 = (texto) => Buffer.from(texto, 'utf8').toString('base64');

function poner(ruta, texto, { sha, cabeceras = AUTORIZADO } = {}) {
  const cuerpo = JSON.stringify({ message: 'prueba', content: enB64(texto), ...(sha ? { sha } : {}) });
  return pedir(api(`/contents/${ruta}`), { metodo: 'PUT', cabeceras: { ...cabeceras, 'Content-Type': 'application/json' }, cuerpo });
}

before(async () => {
  base = await fs.mkdtemp(path.join(os.tmpdir(), 'plan-estudio-servidor-'));
  raiz = path.join(base, 'raiz');
  datos = path.join(base, 'datos');
  await fs.mkdir(path.join(raiz, 'js'), { recursive: true });
  await fs.mkdir(path.join(raiz, 'css'));
  await fs.mkdir(path.join(raiz, 'icons'));
  await fs.mkdir(path.join(raiz, 'local'));
  await fs.mkdir(path.join(raiz, '.git'));
  await fs.mkdir(path.join(raiz, 'docs'));
  await fs.writeFile(path.join(base, 'secreto.txt'), SECRETO);
  await fs.writeFile(path.join(raiz, 'index.html'), '<!doctype html><title>Página</title>');
  await fs.writeFile(path.join(raiz, 'js', 'app.js'), 'export const x = 1;');
  await fs.writeFile(path.join(raiz, 'css', 'estilos.css'), 'body{}');
  await fs.writeFile(path.join(raiz, 'manifest.webmanifest'), '{}');
  await fs.writeFile(path.join(raiz, 'datos.json'), '{"a":1}');
  await fs.writeFile(path.join(raiz, 'icons', 'icono.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  await fs.writeFile(path.join(raiz, 'icons', 'icono.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  await fs.writeFile(path.join(raiz, 'archivo.raro'), 'x');
  await fs.writeFile(path.join(raiz, 'docs', 'index.html'), 'docs');
  await fs.writeFile(path.join(raiz, 'local', 'privado.md'), SECRETO);
  await fs.writeFile(path.join(raiz, '.git', 'config'), SECRETO);
  await fs.writeFile(path.join(raiz, '.gitignore'), SECRETO);
  srv = await arrancar({ raiz, datos });
});

after(async () => {
  await srv.cerrar();
  await fs.rm(base, { recursive: true, force: true });
});

// ---------- estaticos ----------

test('estaticos: tipos MIME y Cache-Control: no-cache', async () => {
  const esperados = [
    ['/', 'text/html; charset=utf-8'],
    ['/index.html', 'text/html; charset=utf-8'],
    ['/js/app.js', 'text/javascript; charset=utf-8'],
    ['/css/estilos.css', 'text/css; charset=utf-8'],
    ['/manifest.webmanifest', 'application/manifest+json; charset=utf-8'],
    ['/datos.json', 'application/json; charset=utf-8'],
    ['/icons/icono.png', 'image/png'],
    ['/icons/icono.svg', 'image/svg+xml'],
    ['/archivo.raro', 'application/octet-stream'],
  ];
  for (const [ruta, tipo] of esperados) {
    const r = await pedir(ruta);
    assert.equal(r.estado, 200, ruta);
    assert.equal(r.cabeceras['content-type'], tipo, ruta);
    assert.equal(r.cabeceras['cache-control'], 'no-cache', ruta);
    assert.equal(r.cabeceras['x-content-type-options'], 'nosniff', ruta);
  }
  assert.equal((await pedir('/')).texto, '<!doctype html><title>Página</title>');
  assert.deepEqual([...(await pedir('/icons/icono.png')).crudo], [0x89, 0x50, 0x4e, 0x47]);
});

test('estaticos: parametros de consulta, carpetas, HEAD y metodos no permitidos', async () => {
  assert.equal((await pedir('/js/app.js?v=3')).estado, 200);
  assert.equal((await pedir('/docs/')).texto, 'docs');
  assert.equal((await pedir('/docs')).estado, 404);
  assert.equal((await pedir('/no-existe.js')).estado, 404);
  const cabeza = await pedir('/js/app.js', { metodo: 'HEAD' });
  assert.equal(cabeza.estado, 200);
  assert.equal(cabeza.cabeceras['content-length'], '19');
  assert.equal(cabeza.crudo.length, 0);
  for (const metodo of ['POST', 'PUT', 'DELETE']) {
    // (un DELETE con cuerpo y sin Content-Length seria una peticion mal formada por parte del cliente)
    const r = await pedir('/index.html', { metodo, cuerpo: metodo === 'DELETE' ? undefined : 'x' });
    assert.equal(r.estado, 405, metodo);
    assert.equal(r.cabeceras['cache-control'], 'no-store');
  }
});

test('estaticos: no se sirve local/, .git ni nada que empiece por punto', async () => {
  const rutas = [
    '/local/privado.md', '/LOCAL/privado.md', '/Local/privado.md', '/local./privado.md', '/local%20/privado.md',
    '/local/', '/local', '/./local/privado.md', '/js/../local/privado.md', '/js/%2e%2e/local/privado.md',
    '/.git/config', '/.GIT/config', '/.gitignore', '/%2egit/config', '/js/../.git/config', '/GIT~1/config',
    '/local::$DATA/privado.md', '/local/privado.md::$DATA',
  ];
  for (const ruta of rutas) {
    const r = await pedir(ruta);
    assert.equal(r.estado, 404, ruta);
    assert.ok(!r.texto.includes(SECRETO), ruta);
  }
});

test('estaticos: sin path traversal', async () => {
  const rutas = [
    '/../secreto.txt', '/../../secreto.txt', '/js/../../secreto.txt', '/%2e%2e/secreto.txt', '/%2E%2E/secreto.txt',
    '/..%2fsecreto.txt', '/..%2Fsecreto.txt', '/..%5csecreto.txt', '/..\\secreto.txt', '/js/..%5c..%5csecreto.txt',
    '/%252e%252e/secreto.txt', '/js/%2e%2e/%2e%2e/secreto.txt', '//secreto.txt', '/js//app.js',
    '/index.html%00.png', '/%00', '/%ff', '/%', '/C:/Windows/win.ini', '/C%3A/Windows/win.ini',
    `/${encodeURIComponent(path.join(base, 'secreto.txt'))}`,
  ];
  for (const ruta of rutas) {
    const r = await pedir(ruta);
    assert.equal(r.estado, 404, ruta);
    assert.ok(!r.texto.includes(SECRETO), ruta);
    assert.equal(r.cabeceras['cache-control'], 'no-store', ruta);
  }
});

test('estaticos: un enlace simbolico hacia fuera de la raiz no se sirve', async (t) => {
  // En Windows una union de carpetas («junction») no necesita permisos especiales.
  const fuera = path.join(base, 'fuera');
  await fs.mkdir(fuera);
  await fs.writeFile(path.join(fuera, 'secreto.txt'), SECRETO);
  t.after(() => fs.rm(fuera, { recursive: true, force: true }));
  const enRaiz = path.join(raiz, 'enlace');
  const enDatos = path.join(datos, 'enlace');
  try {
    await fs.mkdir(datos, { recursive: true });
    await fs.symlink(fuera, enRaiz, 'junction');
    await fs.symlink(fuera, enDatos, 'junction');
  } catch {
    t.skip('este sistema no deja crear enlaces simbolicos');
    return;
  }
  t.after(async () => {
    await fs.rm(enRaiz, { force: true });
    await fs.rm(enDatos, { force: true });
  });
  assert.equal(await fs.readFile(path.join(enRaiz, 'secreto.txt'), 'utf8'), SECRETO, 'el enlace funciona en disco');

  const estatico = await pedir('/enlace/secreto.txt');
  assert.equal(estatico.estado, 404);
  assert.ok(!estatico.texto.includes(SECRETO));

  const lectura = await pedir(api('/contents/enlace/secreto.txt'), { cabeceras: AUTORIZADO });
  assert.equal(lectura.estado, 404);
  assert.ok(!lectura.texto.includes(enB64(SECRETO)));
  const escritura = await poner('enlace/nuevo.txt', 'PISADO');
  assert.equal(escritura.estado, 422);
  assert.deepEqual(await fs.readdir(fuera), ['secreto.txt'], 'no se ha escrito a traves del enlace');
});

// ---------- escucha ----------

test('solo escucha en 127.0.0.1, aunque se pida otra interfaz', async () => {
  assert.equal(srv.servidor.address().address, '127.0.0.1');
  for (const argumentos of [[0, '0.0.0.0'], [{ port: 0, host: '0.0.0.0' }], [0]]) {
    const otro = crearServidor({ raiz, datos });
    await new Promise((resolver) => otro.listen(...argumentos, resolver));
    assert.equal(otro.address().address, '127.0.0.1');
    await new Promise((resolver) => otro.close(resolver));
  }
});

test('rechaza peticiones con una cabecera Host ajena', async () => {
  const r = await pedir('/index.html', { cabeceras: { Host: 'ejemplo.test' } });
  assert.equal(r.estado, 403);
  const bien = await pedir('/index.html', { cabeceras: { Host: `localhost:${srv.puerto}` } });
  assert.equal(bien.estado, 200);
});

test('crearServidor exige raiz y datos', () => {
  assert.throws(() => crearServidor({ raiz }), TypeError);
  assert.throws(() => crearServidor(), TypeError);
});

test('tipoMime y shaBlob', () => {
  assert.equal(tipoMime('a/b/C.JS'), 'text/javascript; charset=utf-8');
  assert.equal(tipoMime('sin-extension'), 'application/octet-stream');
  // Valores de referencia de git: `git hash-object` de un archivo vacio y de «hola\n».
  assert.equal(shaBlob(''), 'e69de29bb2d1d6434b8b29ae775ad8c2e48c5391');
  assert.equal(shaBlob('hello world\n'), '3b18e512dba79e4c8300dd08aeb37f8e728b8dad');
  assert.equal(shaBlob(Buffer.from('hello\n')), 'ce013625030ba8dba906f756967f9e9ca394464a');
  assert.match(shaBlob('ñ'), /^[0-9a-f]{40}$/);
});

// ---------- API falsa ----------

test('API: exige Authorization (401) y responde no-store', async () => {
  for (const ruta of [api(''), api('/contents/app.json'), api('/contents/')]) {
    const r = await pedir(ruta);
    assert.equal(r.estado, 401, ruta);
    assert.equal(JSON.parse(r.texto).message, 'Requires authentication');
    assert.equal(r.cabeceras['cache-control'], 'no-store');
  }
  const sinToken = await poner('x.json', '{}', { cabeceras: {} });
  assert.equal(sinToken.estado, 401);
  const invalido = await pedir(api(''), { cabeceras: { Authorization: 'Bearer invalido-123' } });
  assert.equal(invalido.estado, 401);
  assert.equal(JSON.parse(invalido.texto).message, 'Bad credentials');
});

test('API: datos del repositorio', async () => {
  const r = await pedir(api(''), { cabeceras: AUTORIZADO });
  assert.equal(r.estado, 200);
  const repo = JSON.parse(r.texto);
  assert.equal(repo.full_name, 'dueno/repo');
  assert.equal(repo.private, true);
  assert.equal(repo.permissions.push, true);
  const lector = JSON.parse((await pedir(api(''), { cabeceras: { Authorization: 'Bearer solo-lectura-1' } })).texto);
  assert.equal(lector.permissions.push, false);
  assert.equal((await poner('lector.json', '{}', { cabeceras: { Authorization: 'Bearer solo-lectura-1' } })).estado, 403);
});

test('API: repositorio vacio o ruta inexistente → 404', async () => {
  const vacio = await pedir(api('/contents/'), { cabeceras: AUTORIZADO });
  assert.equal(vacio.estado, 404);
  assert.equal((await pedir(api('/contents/app.json'), { cabeceras: AUTORIZADO })).estado, 404);
  assert.equal((await pedir(api('/contents/planes'), { cabeceras: AUTORIZADO })).estado, 404);
  assert.equal((await pedir(api('/otra-cosa'), { cabeceras: AUTORIZADO })).estado, 404);
  assert.equal((await pedir('/fake-api/usuarios', { cabeceras: AUTORIZADO })).estado, 404);
});

test('API: crear, leer (base64 con saltos de linea), actualizar y conflictos de sha', async () => {
  const texto = `{"título": "Acción ñ — 🎓📚", "relleno": "${'áé'.repeat(60)}"}\n`;
  const creado = await poner('carpeta/nuevo.json', texto);
  assert.equal(creado.estado, 201);
  const sha = JSON.parse(creado.texto).content.sha;
  assert.equal(sha, shaBlob(texto));
  assert.equal(await fs.readFile(path.join(datos, 'carpeta', 'nuevo.json'), 'utf8'), texto);

  const leido = await pedir(api('/contents/carpeta/nuevo.json'), { cabeceras: AUTORIZADO });
  assert.equal(leido.estado, 200);
  const archivo = JSON.parse(leido.texto);
  assert.equal(archivo.type, 'file');
  assert.equal(archivo.encoding, 'base64');
  assert.equal(archivo.sha, sha);
  assert.equal(archivo.path, 'carpeta/nuevo.json');
  assert.ok(archivo.content.includes('\n'), 'el base64 llega partido en lineas, como en GitHub');
  assert.ok(archivo.content.split('\n').every((linea) => linea.length <= 60));
  assert.equal(Buffer.from(archivo.content, 'base64').toString('utf8'), texto);

  const sinSha = await poner('carpeta/nuevo.json', 'otro');
  assert.equal(sinSha.estado, 422);
  assert.match(JSON.parse(sinSha.texto).message, /sha/);
  const shaViejo = await poner('carpeta/nuevo.json', 'otro', { sha: shaBlob('no soy yo') });
  assert.equal(shaViejo.estado, 409);
  const shaSobrante = await poner('carpeta/inexistente.json', 'otro', { sha });
  assert.equal(shaSobrante.estado, 409);
  assert.equal(await fs.readFile(path.join(datos, 'carpeta', 'nuevo.json'), 'utf8'), texto, 'un conflicto no escribe nada');

  const actualizado = await poner('carpeta/nuevo.json', 'versión 2', { sha });
  assert.equal(actualizado.estado, 200);
  assert.equal(JSON.parse(actualizado.texto).content.sha, shaBlob('versión 2'));
});

test('API: listar una carpeta', async () => {
  await poner('planes/BBB.json', '{"b":1}');
  await poner('planes/AAA.json', '{"a":1}');
  await poner('planes/sub/x.json', '{}');
  const r = await pedir(api('/contents/planes'), { cabeceras: AUTORIZADO });
  assert.equal(r.estado, 200);
  const lista = JSON.parse(r.texto);
  assert.deepEqual(lista.map((e) => [e.type, e.name, e.path]), [
    ['file', 'AAA.json', 'planes/AAA.json'],
    ['file', 'BBB.json', 'planes/BBB.json'],
    ['dir', 'sub', 'planes/sub'],
  ]);
  assert.equal(lista[0].sha, shaBlob('{"a":1}'));
  assert.ok(lista.every((e) => !('content' in e)));
  const raizRepo = JSON.parse((await pedir(api('/contents'), { cabeceras: AUTORIZADO })).texto);
  assert.ok(raizRepo.some((e) => e.name === 'planes' && e.type === 'dir'));
});

test('API: peticiones PUT mal formadas', async () => {
  const cabeceras = { ...AUTORIZADO, 'Content-Type': 'application/json' };
  const malJson = await pedir(api('/contents/m.json'), { metodo: 'PUT', cabeceras, cuerpo: '{no es json' });
  assert.equal(malJson.estado, 400);
  const casos = [
    { content: enB64('x') }, // falta message
    { message: 'm' }, // falta content
    { message: 'm', content: '***' }, // base64 invalido
    { message: 'm', content: enB64('x'), sha: 5 },
  ];
  for (const caso of casos) {
    const r = await pedir(api('/contents/m.json'), { metodo: 'PUT', cabeceras, cuerpo: JSON.stringify(caso) });
    assert.equal(r.estado, 422, JSON.stringify(caso));
  }
  assert.equal((await poner('planes', 'x')).estado, 422, 'no se puede escribir encima de una carpeta');
  await assert.rejects(fs.stat(path.join(datos, 'm.json')));
});

test('API: sin path traversal al leer ni al escribir', async () => {
  const rutas = [
    '../secreto.txt', '../../secreto.txt', '%2e%2e/secreto.txt', '..%2fsecreto.txt', '..%2F..%2Fsecreto.txt',
    '..%5csecreto.txt', 'planes/../../secreto.txt', 'planes/%2e%2e/%2e%2e/secreto.txt', 'planes//AAA.json',
    '.git/config', 'planes/.GIT/x', 'a%00b.json', 'C:/secreto.txt', 'C%3A%5Csecreto.txt',
    encodeURIComponent(path.join(base, 'secreto.txt')),
  ];
  for (const ruta of rutas) {
    const lectura = await pedir(api(`/contents/${ruta}`), { cabeceras: AUTORIZADO });
    assert.equal(lectura.estado, 404, `GET ${ruta}`);
    assert.ok(!lectura.texto.includes(SECRETO) && !lectura.texto.includes(enB64(SECRETO)), `GET ${ruta}`);
    const escritura = await poner(ruta, 'PISADO');
    assert.ok(escritura.estado === 404 || escritura.estado === 422, `PUT ${ruta} → ${escritura.estado}`);
  }
  // Tampoco a traves del nombre del dueno o del repo.
  for (const ruta of ['/fake-api/repos/../../secreto.txt', '/fake-api/repos/%2e%2e/%2e%2e/contents/secreto.txt', '/fake-api/../secreto.txt']) {
    const r = await pedir(ruta, { cabeceras: AUTORIZADO });
    assert.equal(r.estado, 404, ruta);
    assert.ok(!r.texto.includes(SECRETO), ruta);
  }
  assert.equal(await fs.readFile(path.join(base, 'secreto.txt'), 'utf8'), SECRETO, 'el archivo de fuera sigue intacto');
  assert.deepEqual((await fs.readdir(base)).sort(), ['datos', 'raiz', 'secreto.txt'], 'no se ha creado nada fuera de datos/');
});

test('API: dos escrituras simultaneas con el mismo sha → una gana y la otra recibe 409', async () => {
  const inicial = JSON.parse((await poner('carrera.json', 'v0')).texto).content.sha;
  const resultados = await Promise.all([1, 2, 3, 4].map((n) => poner('carrera.json', `v${n}`, { sha: inicial })));
  const estados = resultados.map((r) => r.estado).sort();
  assert.deepEqual(estados, [200, 409, 409, 409]);
  const ganador = resultados.findIndex((r) => r.estado === 200) + 1;
  assert.equal(await fs.readFile(path.join(datos, 'carrera.json'), 'utf8'), `v${ganador}`);
  const restos = (await fs.readdir(datos)).filter((n) => n.includes('.tmp-'));
  assert.deepEqual(restos, [], 'no quedan archivos temporales');
});

test('API: opciones de simulacion (tokens, repos, limite, archivos grandes, registro)', async () => {
  const otro = await arrancar({ raiz, datos, tokens: ['bueno'], repos: ['dueno/repo'], limiteInline: 5 });
  try {
    const con = (token) => ({ Authorization: `Bearer ${token}` });
    const malo = await pedir(api(''), { cabeceras: con('malo'), puerto: otro.puerto });
    assert.equal(malo.estado, 401);
    assert.equal((await pedir(api(''), { cabeceras: con('bueno'), puerto: otro.puerto })).estado, 200);
    assert.equal((await pedir('/fake-api/repos/dueno/otro', { cabeceras: con('bueno'), puerto: otro.puerto })).estado, 404);
    assert.equal((await pedir('/fake-api/repos/dueno/otro/contents/carrera.json', { cabeceras: con('bueno'), puerto: otro.puerto })).estado, 404);

    // Archivo mayor que el limite: sin contenido en el JSON, pero disponible en crudo.
    const grande = JSON.parse((await pedir(api('/contents/planes/AAA.json'), { cabeceras: con('bueno'), puerto: otro.puerto })).texto);
    assert.equal(grande.content, '');
    assert.equal(grande.encoding, 'none');
    assert.equal(grande.sha, shaBlob('{"a":1}'));
    const crudo = await pedir(api('/contents/planes/AAA.json'), {
      cabeceras: { ...con('bueno'), Accept: 'application/vnd.github.raw+json' }, puerto: otro.puerto,
    });
    assert.equal(crudo.texto, '{"a":1}');

    otro.servidor.falsa.limite = true;
    const limitado = await pedir(api(''), { cabeceras: con('bueno'), puerto: otro.puerto });
    assert.equal(limitado.estado, 403);
    assert.equal(limitado.cabeceras['x-ratelimit-remaining'], '0');
    assert.match(limitado.cabeceras['x-ratelimit-reset'], /^\d+$/);
    otro.servidor.falsa.limite = 429;
    assert.equal((await pedir(api(''), { cabeceras: con('bueno'), puerto: otro.puerto })).estado, 429);
    otro.servidor.falsa.limite = false;

    const ultima = otro.servidor.falsa.registro.at(-1);
    assert.deepEqual(ultima, { metodo: 'GET', ruta: '/repos/dueno/repo', estado: 429 });
  } finally {
    await otro.cerrar();
  }
});

// ---------- regresiones de la revision ----------

test('API: un cuerpo demasiado grande recibe un 413 de verdad, no un corte de conexion', async () => {
  const contenido = 'x'.repeat(9 * 1024 * 1024);
  const cuerpo = JSON.stringify({ message: 'grande', content: enB64(contenido) });
  const r = await pedir(api('/contents/grande.txt'), {
    metodo: 'PUT', cabeceras: { ...AUTORIZADO, 'Content-Type': 'application/json' }, cuerpo,
  });
  assert.equal(r.estado, 413);
  assert.equal(JSON.parse(r.texto).message, 'Payload Too Large');
  assert.deepEqual(srv.servidor.falsa.registro.at(-1), { metodo: 'PUT', ruta: '/repos/dueno/repo/contents/grande.txt', estado: 413 });
  await assert.rejects(fs.stat(path.join(datos, 'grande.txt')), 'no se ha guardado nada');

  // A traves del cliente de la app es un error del servidor con su codigo, no «sin conexion».
  const cliente = crearCliente({ token: 'token-de-prueba', repo: 'dueno/repo', apiBase: srv.apiBase });
  await assert.rejects(cliente.escribir('grande.txt', contenido, {}), (error) => {
    assert.ok(error instanceof ErrorGitHub);
    assert.equal(error.status, 413);
    assert.equal(error.tipo, 'otro');
    return true;
  });
  // El servidor sigue atendiendo con normalidad.
  assert.equal((await poner('tras-el-grande.txt', 'pequeño')).estado, 201);
});

test('API: las rutas distinguen mayusculas de minusculas, como en GitHub', async () => {
  assert.equal((await poner('grafia/aaa.json', 'plan de aaa')).estado, 201);
  const leer = (ruta) => pedir(api(`/contents/${ruta}`), { cabeceras: AUTORIZADO });
  assert.equal((await leer('grafia/aaa.json')).estado, 200);
  // Con otra grafia es otra ruta: no existe, aunque el disco (Windows, macOS) si la encuentre.
  for (const ruta of ['grafia/AAA.json', 'grafia/Aaa.json', 'GRAFIA/aaa.json', 'Grafia']) {
    const r = await leer(ruta);
    assert.equal(r.estado, 404, `GET ${ruta}`);
    assert.ok(!r.texto.includes(enB64('plan de aaa')), `GET ${ruta}`);
  }
  const lista = JSON.parse((await leer('grafia')).texto);
  assert.deepEqual(lista.map((e) => e.path), ['grafia/aaa.json']);

  // Escribir con otra grafia: en GitHub seria un archivo nuevo. Nunca toca el que ya habia.
  const discoSinMayusculas = await fs.stat(path.join(datos, 'grafia', 'AAA.json')).then(() => true, () => false);
  const otra = await poner('grafia/AAA.json', 'plan de AAA');
  const enOtraCarpeta = await poner('GRAFIA/bbb.json', 'plan de bbb');
  if (discoSinMayusculas) {
    // Este disco no puede guardar los dos: error claro en vez de un 422 «falta el sha» engañoso.
    assert.equal(otra.estado, 501);
    assert.match(JSON.parse(otra.texto).message, /mayúsculas/);
    assert.equal(enOtraCarpeta.estado, 501);
  } else {
    assert.equal(otra.estado, 201);
    assert.equal(enOtraCarpeta.estado, 201);
    assert.equal(Buffer.from(JSON.parse((await leer('grafia/AAA.json')).texto).content, 'base64').toString('utf8'), 'plan de AAA');
  }
  assert.equal(await fs.readFile(path.join(datos, 'grafia', 'aaa.json'), 'utf8'), 'plan de aaa');
  assert.equal(Buffer.from(JSON.parse((await leer('grafia/aaa.json')).texto).content, 'base64').toString('utf8'), 'plan de aaa');

  // Con la grafia exacta todo sigue igual: actualizar con sha y crear archivos nuevos al lado.
  assert.equal((await poner('grafia/aaa.json', 'v2', { sha: shaBlob('plan de aaa') })).estado, 200);
  assert.equal((await poner('grafia/Nuevo.json', 'x')).estado, 201);
  assert.equal((await leer('grafia/Nuevo.json')).estado, 200);
  assert.equal((await leer('grafia/nuevo.json')).estado, 404);
});

test('estaticos: las rutas distinguen mayusculas de minusculas, como en GitHub Pages', async () => {
  assert.equal((await pedir('/js/app.js')).estado, 200);
  assert.equal((await pedir('/docs/')).estado, 200);
  for (const ruta of ['/JS/app.js', '/js/App.js', '/js/APP.JS', '/Index.html', '/DOCS/', '/Manifest.webmanifest']) {
    const r = await pedir(ruta);
    assert.equal(r.estado, 404, ruta);
    assert.ok(!r.texto.includes('export const'), ruta);
  }
});

test('estaticos: sw.js sale con la VERSION de los archivos tal como estan (desarrollo); sin armazon, tal cual', async () => {
  const { calcularVersion, versionDeclarada } = await import('../tools/version-sw.mjs');
  const proyecto = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const propio = crearServidor({ raiz: proyecto, datos });
  const { puerto } = await new Promise((resolver) => {
    propio.listen(0, '127.0.0.1', () => resolver({ puerto: propio.address().port }));
  });
  try {
    const r = await pedir('/sw.js', { puerto });
    assert.equal(r.estado, 200);
    assert.equal(versionDeclarada(r.texto), calcularVersion(proyecto));
  } finally {
    await new Promise((resolver) => propio.close(resolver));
  }
  // En una raiz sin el armazon completo, sw.js se sirve sin tocar
  await fs.writeFile(path.join(raiz, 'sw.js'), "const ARMAZON = ['./no-existe.js'];\nconst VERSION = 'abc';\n");
  const r = await pedir('/sw.js');
  assert.equal(r.estado, 200);
  assert.match(r.texto, /const VERSION = 'abc';/);
});
