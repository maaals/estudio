// Tests del armazon de la PWA: manifest, iconos, generador de iconos y service worker.

import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { existsSync, readFileSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32 as crcDeZlib, inflateSync } from 'node:zlib';
import { ICONOS, codificarPNG, crc32, dibujarIcono } from '../tools/generar-iconos.mjs';
import { actualizarVersion, calcularVersion, rutasArmazon, versionDeclarada } from '../tools/version-sw.mjs';

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), '..');
const enRaiz = (ruta) => join(RAIZ, ruta);
const HAY_APP = existsSync(enRaiz('index.html'));

// ---------- Utilidades PNG (lector independiente del generador) ----------

const FIRMA_PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function leerPNG(datos) {
  assert.ok(datos.subarray(0, 8).equals(FIRMA_PNG), 'firma PNG');
  const trozos = [];
  let pos = 8;
  while (pos < datos.length) {
    const largo = datos.readUInt32BE(pos);
    const tipo = datos.toString('latin1', pos + 4, pos + 8);
    const cuerpo = datos.subarray(pos + 8, pos + 8 + largo);
    const crc = datos.readUInt32BE(pos + 8 + largo);
    assert.equal(crc, crcDeZlib(datos.subarray(pos + 4, pos + 8 + largo)), `CRC del trozo ${tipo}`);
    trozos.push({ tipo, cuerpo });
    pos += 12 + largo;
  }
  assert.equal(trozos[0].tipo, 'IHDR');
  assert.equal(trozos.at(-1).tipo, 'IEND');
  const ihdr = trozos[0].cuerpo;
  const ancho = ihdr.readUInt32BE(0);
  const alto = ihdr.readUInt32BE(4);
  const tipoColor = ihdr[9];
  assert.equal(ihdr[8], 8, '8 bits por canal');
  assert.ok(tipoColor === 2 || tipoColor === 6, 'RGB o RGBA');
  const canales = tipoColor === 6 ? 4 : 3;
  const crudo = inflateSync(Buffer.concat(trozos.filter((t) => t.tipo === 'IDAT').map((t) => t.cuerpo)));
  const fila = ancho * canales;
  assert.equal(crudo.length, (fila + 1) * alto, 'tamano de los datos de imagen');
  const pixeles = Buffer.alloc(fila * alto);
  for (let y = 0; y < alto; y++) {
    assert.equal(crudo[y * (fila + 1)], 0, 'filtro 0 en cada fila');
    crudo.copy(pixeles, y * fila, y * (fila + 1) + 1, (y + 1) * (fila + 1));
  }
  const pixel = (x, y) => [...pixeles.subarray((y * ancho + x) * canales, (y * ancho + x + 1) * canales)];
  return { ancho, alto, tipoColor, canales, pixeles, pixel };
}

const leerIcono = (archivo) => leerPNG(readFileSync(enRaiz(`icons/${archivo}`)));
const esBlanco = ([r, g, b]) => r > 240 && g > 240 && b > 240;

// ---------- Manifest ----------

test('manifest: JSON valido con los campos del contrato', () => {
  const manifest = JSON.parse(readFileSync(enRaiz('manifest.webmanifest'), 'utf8'));
  assert.equal(manifest.name, 'Plan de estudio');
  assert.equal(manifest.short_name, 'Estudio');
  assert.equal(manifest.start_url, './');
  assert.equal(manifest.scope, './');
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.lang, 'es');
  assert.match(manifest.theme_color, /^#[0-9a-f]{6}$/i);
  assert.match(manifest.background_color, /^#[0-9a-f]{6}$/i);
  assert.ok(Array.isArray(manifest.icons));

  const tiene = (sizes, purpose) =>
    manifest.icons.some((i) => i.sizes === sizes && (i.purpose ?? 'any') === purpose);
  assert.ok(tiene('192x192', 'any'), 'icono 192');
  assert.ok(tiene('512x512', 'any'), 'icono 512');
  assert.ok(tiene('512x512', 'maskable'), 'icono 512 maskable');
});

test('manifest: rutas relativas e iconos reales con el tamano declarado', () => {
  const manifest = JSON.parse(readFileSync(enRaiz('manifest.webmanifest'), 'utf8'));
  for (const icono of manifest.icons) {
    assert.match(icono.src, /^\.\/icons\/[a-z0-9-]+\.png$/, `ruta relativa: ${icono.src}`);
    assert.equal(icono.type, 'image/png');
    assert.ok(existsSync(enRaiz(icono.src)), `existe ${icono.src}`);
    const { ancho, alto } = leerPNG(readFileSync(enRaiz(icono.src)));
    assert.equal(`${ancho}x${alto}`, icono.sizes, `dimensiones reales de ${icono.src}`);
  }
});

// ---------- Iconos ----------

test('iconos: existen y sus dimensiones reales coinciden', () => {
  const esperados = {
    'icon-192.png': 192,
    'icon-512.png': 512,
    'icon-maskable-512.png': 512,
    'apple-touch-icon.png': 180,
  };
  assert.deepEqual(ICONOS.map((i) => i.archivo).sort(), Object.keys(esperados).sort());
  for (const [archivo, tam] of Object.entries(esperados)) {
    assert.ok(existsSync(enRaiz(`icons/${archivo}`)), `existe icons/${archivo}`);
    const { ancho, alto } = leerIcono(archivo);
    assert.equal(ancho, tam, `ancho de ${archivo}`);
    assert.equal(alto, tam, `alto de ${archivo}`);
  }
});

test('iconos: el de Apple y el maskable no tienen transparencia', () => {
  for (const archivo of ['apple-touch-icon.png', 'icon-maskable-512.png']) {
    const png = leerIcono(archivo);
    assert.equal(png.tipoColor, 2, `${archivo} es RGB sin canal alfa`);
    assert.ok(!esBlanco(png.pixel(0, 0)), `${archivo}: fondo a sangre en la esquina`);
  }
});

test('iconos: el maskable tiene el motivo dentro del 60 % central', () => {
  const png = leerIcono('icon-maskable-512.png');
  const [min, max] = [png.ancho * 0.2, png.ancho * 0.8];
  let blancos = 0;
  for (let y = 0; y < png.alto; y++) {
    for (let x = 0; x < png.ancho; x++) {
      if (!esBlanco(png.pixel(x, y))) continue;
      blancos++;
      assert.ok(x >= min && x < max && y >= min && y < max, `pixel blanco fuera de zona segura (${x}, ${y})`);
    }
  }
  assert.ok(blancos > png.ancho * png.alto * 0.1, 'hay motivo blanco');
});

test('iconos: los normales tienen esquinas transparentes y centro opaco', () => {
  for (const archivo of ['icon-192.png', 'icon-512.png']) {
    const png = leerIcono(archivo);
    assert.equal(png.tipoColor, 6, `${archivo} es RGBA`);
    const ultimo = png.ancho - 1;
    for (const [x, y] of [[0, 0], [ultimo, 0], [0, ultimo], [ultimo, ultimo]]) {
      assert.equal(png.pixel(x, y)[3], 0, `${archivo}: esquina transparente`);
    }
    const mitad = png.ancho >> 1;
    assert.equal(png.pixel(mitad, 0)[3], 255, `${archivo}: borde superior opaco`);
    assert.equal(png.pixel(mitad, mitad)[3], 255, `${archivo}: centro opaco`);
  }
});

test('iconos: los archivos en disco son los que produce el generador', () => {
  for (const icono of ICONOS) {
    const enDisco = leerIcono(icono.archivo);
    const nuevo = dibujarIcono(icono);
    assert.equal(enDisco.canales, nuevo.canales, icono.archivo);
    assert.ok(enDisco.pixeles.equals(nuevo.pixeles), `${icono.archivo} esta al dia (node tools/generar-iconos.mjs)`);
  }
});

// ---------- Codificador PNG ----------

test('codificador PNG: CRC32 propio igual que el de zlib', () => {
  assert.equal(crc32(Buffer.from('123456789')), 0xcbf43926);
  for (const texto of ['', 'a', 'IEND', 'plan de estudio']) {
    assert.equal(crc32(Buffer.from(texto)), crcDeZlib(Buffer.from(texto)));
  }
});

test('codificador PNG: ida y vuelta en RGB y RGBA', () => {
  for (const canales of [3, 4]) {
    const [ancho, alto] = [5, 3];
    const pixeles = Buffer.from(Array.from({ length: ancho * alto * canales }, (_, i) => (i * 37) % 256));
    const png = leerPNG(codificarPNG({ ancho, alto, canales, pixeles }));
    assert.equal(png.ancho, ancho);
    assert.equal(png.alto, alto);
    assert.equal(png.canales, canales);
    assert.ok(png.pixeles.equals(pixeles));
  }
  assert.throws(() => codificarPNG({ ancho: 2, alto: 2, canales: 3, pixeles: Buffer.alloc(5) }));
  assert.throws(() => codificarPNG({ ancho: 1, alto: 1, canales: 1, pixeles: Buffer.alloc(1) }));
});

// ---------- Archivos de configuracion ----------

test('package.json: modulos ES, sin dependencias y con los scripts acordados', () => {
  const paquete = JSON.parse(readFileSync(enRaiz('package.json'), 'utf8'));
  assert.equal(paquete.type, 'module');
  assert.equal(paquete.private, true);
  assert.deepEqual(paquete.scripts, {
    test: 'node --test "tests/*.test.mjs"',
    dev: 'node tools/servidor.mjs',
    sync: 'node tools/sync.mjs',
  });
  assert.equal(paquete.dependencies, undefined);
  assert.equal(paquete.devDependencies, undefined);
});

test('.gitignore, .nojekyll y .claude/launch.json', () => {
  const ignorados = readFileSync(enRaiz('.gitignore'), 'utf8').split(/\r?\n/);
  for (const linea of ['local/', 'node_modules/', '*.log', '.claude/settings.local.json']) {
    assert.ok(ignorados.includes(linea), `.gitignore incluye ${linea}`);
  }
  assert.ok(existsSync(enRaiz('.nojekyll')));
  const lanzador = JSON.parse(readFileSync(enRaiz('.claude/launch.json'), 'utf8'));
  assert.deepEqual(lanzador.configurations, [
    { name: 'plan-estudio', runtimeExecutable: 'node', runtimeArgs: ['tools/servidor.mjs'], port: 5173 },
  ]);
});

// ---------- Service worker ----------

const CODIGO_SW = readFileSync(enRaiz('sw.js'), 'utf8');
const ORIGEN = 'https://ejemplo.test';
const BASE = `${ORIGEN}/app/`;
const VERSION_SW = versionDeclarada(CODIGO_SW);
const CACHE_PROPIA = `plan-estudio:${BASE}:${VERSION_SW}`;

const respuestaFalsa = (cuerpo, status = 200) => ({
  cuerpo, status, type: 'basic', clone() { return { ...this }; },
});
const peticionFalsa = (url, extra = {}) => ({ url, method: 'GET', mode: 'cors', ...extra });

// Ejecuta sw.js en un contexto aislado con caches (varias, por nombre) y red simuladas.
function crearEntorno(red) {
  const oyentes = {};
  const caches = new Map(); // nombre → Map url → respuesta
  const llamadas = [];
  const hechos = { saltado: false, reclamado: false };
  const urlDe = (clave) => (typeof clave === 'string' ? clave : clave.url);
  const abrir = (nombre) => {
    if (!caches.has(nombre)) caches.set(nombre, new Map());
    const guardado = caches.get(nombre);
    return {
      async put(clave, respuesta) { guardado.set(urlDe(clave), respuesta); },
      async match(clave) { return guardado.get(urlDe(clave))?.clone(); },
    };
  };
  const contexto = vm.createContext({
    URL,
    console,
    caches: {
      open: async (nombre) => abrir(nombre),
      keys: async () => [...caches.keys()],
      delete: async (nombre) => caches.delete(nombre),
    },
    Response: { error: () => ({ type: 'error', status: 0 }) },
    setTimeout,
    fetch: async (entrada, opciones) => {
      const url = urlDe(entrada);
      llamadas.push({ url, opciones });
      return red(url);
    },
    self: {
      location: { origin: ORIGEN, href: `${BASE}sw.js` },
      registration: { scope: BASE },
      addEventListener: (tipo, fn) => { oyentes[tipo] = fn; },
      skipWaiting: async () => { hechos.saltado = true; },
      clients: { claim: async () => { hechos.reclamado = true; } },
    },
  });
  vm.runInContext(CODIGO_SW, contexto, { filename: 'sw.js' });

  async function emitir(tipo) {
    const pendientes = [];
    oyentes[tipo]({ waitUntil: (p) => pendientes.push(p) });
    await Promise.all(pendientes);
  }
  // Devuelve { interceptada, respuesta } para una peticion.
  function pedir(peticion) {
    let promesa;
    oyentes.fetch({ request: peticion, respondWith: (p) => { promesa = p; }, waitUntil: () => {} });
    return { interceptada: promesa !== undefined, respuesta: promesa };
  }
  const armazon = [...vm.runInContext('ARMAZON', contexto)];
  const propia = () => caches.get(CACHE_PROPIA) ?? new Map();
  return { emitir, pedir, caches, propia, llamadas, hechos, armazon };
}

const sinRed = () => { throw new TypeError('sin red'); };
const conTodo = (prefijo = 'v2') => (url) => respuestaFalsa(`${prefijo} ${url}`);

test('sw.js: sin rutas absolutas', () => {
  const literales = [...CODIGO_SW.matchAll(/(['"`])(\/[^'"`\n]*)\1/g)].map((m) => m[2]);
  // Unica excepcion: el fragmento de ruta de la API falsa que no hay que interceptar.
  assert.deepEqual([...new Set(literales)], ['/fake-api/']);
  assert.doesNotMatch(CODIGO_SW, /https?:\/\//, 'sin URL completas');
});

test('sw.js: ARMAZON declarada al principio con el armazon del contrato', () => {
  const { armazon } = crearEntorno(sinRed);
  const primeraLinea = CODIGO_SW.split(/\r?\n/).find((l) => l.trim() && !l.trim().startsWith('//'));
  assert.match(primeraLinea, /^const ARMAZON = \[/);
  for (const ruta of armazon) assert.match(ruta, /^\.\/[A-Za-z0-9._/-]*$/, `ruta relativa: ${ruta}`);
  assert.equal(new Set(armazon).size, armazon.length, 'sin repetidos');
  const obligatorios = [
    './', './index.html', './css/estilos.css', './manifest.webmanifest',
    './icons/icon-192.png', './icons/icon-512.png', './icons/icon-maskable-512.png',
    './icons/apple-touch-icon.png', './js/app.js', './js/arranque.js',
    ...['fechas', 'planificador', 'validar', 'estado', 'github', 'datos', 'plan-dia'].map((m) => `./js/${m}.js`),
  ];
  for (const ruta of obligatorios) assert.ok(armazon.includes(ruta), `ARMAZON incluye ${ruta}`);
  assert.deepEqual(rutasArmazon(CODIGO_SW), armazon, 'tools/version-sw.mjs lee el mismo armazon');
});

test('sw.js: los archivos del armazon propios de la PWA existen', () => {
  const { armazon } = crearEntorno(sinRed);
  const propios = armazon.filter((r) => r.startsWith('./icons/') || r === './manifest.webmanifest');
  assert.equal(propios.length, 5);
  for (const ruta of propios) assert.ok(existsSync(enRaiz(ruta)), `existe ${ruta}`);
});

test('sw.js: cada archivo de ARMAZON existe en disco',
  { skip: HAY_APP ? false : 'index.html todavia no existe (lo crea el rol UI)' },
  () => {
    const { armazon } = crearEntorno(sinRed);
    for (const ruta of armazon) {
      const archivo = ruta.endsWith('/') ? `${ruta}index.html` : ruta;
      assert.ok(existsSync(enRaiz(archivo)), `existe ${ruta}`);
    }
  });

test('sw.js: VERSION corresponde al contenido actual del armazon (si no: node tools/version-sw.mjs)', () => {
  assert.match(VERSION_SW ?? '', /^[0-9a-f]{12}$/);
  assert.equal(VERSION_SW, calcularVersion(RAIZ), 'sw.js lleva una VERSION que no es la de los archivos: ejecuta node tools/version-sw.mjs');
});

test('version-sw: cambia con cualquier archivo del armazon y con sw.js, pero no con los finales de linea', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'version-sw-'));
  try {
    for (const ruta of [...rutasArmazon(CODIGO_SW).filter((r) => !r.endsWith('/')), './sw.js']) {
      await mkdir(dirname(join(dir, ruta)), { recursive: true });
      await copyFile(enRaiz(ruta), join(dir, ruta));
    }
    const base = calcularVersion(dir);
    assert.equal(base, VERSION_SW);
    const modelo = join(dir, 'js/vistas/modelo.js');
    const original = await readFile(modelo, 'utf8');
    await writeFile(modelo, original.replace(/\r?\n/g, '\r\n'));
    assert.equal(calcularVersion(dir), base, 'CRLF o LF da igual');
    await writeFile(modelo, `${original}\n// cambio\n`);
    assert.notEqual(calcularVersion(dir), base, 'un modulo cambiado cambia la version');
    await writeFile(modelo, original);
    const sw = join(dir, 'sw.js');
    await writeFile(sw, (await readFile(sw, 'utf8')).replace('const PREFIJO', '// cambio\nconst PREFIJO'));
    assert.notEqual(calcularVersion(dir), base, 'cambiar sw.js cambia la version');
    // actualizarVersion la escribe y entonces cuadra
    const { ahora } = actualizarVersion(dir);
    assert.equal(versionDeclarada(await readFile(sw, 'utf8')), ahora);
    assert.equal(calcularVersion(dir), ahora);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('sw.js: la instalacion descarga todo el armazon sin cache HTTP y lo guarda en la cache de su version', async () => {
  const entorno = crearEntorno(conTodo());
  await entorno.emitir('install');
  assert.equal(entorno.hechos.saltado, true, 'skipWaiting');
  assert.ok(entorno.llamadas.every((l) => l.opciones.cache === 'reload'), 'sin pasar por la cache HTTP');
  assert.ok(entorno.llamadas.every((l) => l.url.startsWith(BASE)), 'rutas resueltas bajo el ambito');
  // './' e './index.html' comparten una sola copia
  assert.equal(entorno.llamadas.length, entorno.armazon.length - 1);
  assert.deepEqual([...entorno.caches.keys()], [CACHE_PROPIA]);
  assert.equal(entorno.propia().size, entorno.armazon.length - 1);
  assert.ok(entorno.propia().has(`${BASE}index.html`) && !entorno.propia().has(BASE));
});

test('sw.js: si falta un archivo, la instalacion falla entera y no deja una copia a medias', async () => {
  for (const fallo of ['404', 'red']) {
    const entorno = crearEntorno((url) => {
      if (url.endsWith('/js/vistas/modelo.js')) {
        if (fallo === 'red') throw new TypeError('se corta la red');
        return respuestaFalsa('no esta', 404);
      }
      return respuestaFalsa(`v2 ${url}`);
    });
    entorno.caches.set('plan-estudio:' + BASE + ':anterior', new Map([[`${BASE}js/app.js`, respuestaFalsa('v1 app')]]));
    await assert.rejects(entorno.emitir('install'), fallo);
    assert.equal(entorno.hechos.saltado, false, `${fallo}: no toma el relevo`);
    assert.equal(entorno.caches.has(CACHE_PROPIA) && entorno.propia().size > 0, false, `${fallo}: nada guardado`);
    assert.equal(entorno.caches.get('plan-estudio:' + BASE + ':anterior').size, 1, `${fallo}: la copia anterior sigue entera`);
  }
});

test('sw.js: al activarse borra las copias de otras versiones de esta app, no las de otras apps', async () => {
  const entorno = crearEntorno(conTodo());
  await entorno.emitir('install');
  entorno.caches.set(`plan-estudio:${BASE}:viejo`, new Map());
  entorno.caches.set('plan-estudio', new Map()); // la cache unica de las versiones sin numero
  entorno.caches.set(`plan-estudio:${ORIGEN}/otra-app/:viejo`, new Map());
  entorno.caches.set('otra-cosa', new Map());
  await entorno.emitir('activate');
  assert.deepEqual([...entorno.caches.keys()].sort(), [CACHE_PROPIA, `plan-estudio:${ORIGEN}/otra-app/:viejo`, 'otra-cosa'].sort());
  assert.equal(entorno.hechos.reclamado, true, 'clients.claim');
});

test('sw.js: no intercepta otros origenes, la API falsa, otros metodos ni rutas fuera de su ambito', () => {
  const entorno = crearEntorno(() => respuestaFalsa('x'));
  const ajenas = [
    peticionFalsa('https://api.ejemplo-externo.test/repos/dueno/datos/contents/app.json'),
    peticionFalsa(`${BASE}fake-api/repos/dueno/datos/contents/app.json`),
    peticionFalsa(`${ORIGEN}/fake-api/repos/dueno/datos`),
    peticionFalsa(`${BASE}js/app.js`, { method: 'POST' }),
    peticionFalsa(`${ORIGEN}/otra-app/index.html`),
  ];
  for (const peticion of ajenas) {
    assert.equal(entorno.pedir(peticion).interceptada, false, `${peticion.method} ${peticion.url}`);
  }
  assert.equal(entorno.llamadas.length, 0);
  assert.equal(entorno.pedir(peticionFalsa(`${BASE}js/app.js`)).interceptada, true);
});

test('sw.js: el armazon sale siempre de la copia de su version, sin mezclar con la red', async () => {
  // Version 1 instalada; en el servidor ya esta publicada la 2 y la red va a trompicones.
  let red = conTodo('v1');
  const entorno = crearEntorno((url) => red(url));
  await entorno.emitir('install');
  await entorno.emitir('activate');
  red = (url) => {
    if (url.endsWith('/js/vistas/modelo.js')) return new Promise(() => {}); // atascado
    return respuestaFalsa(`v2 ${url}`);
  };
  const antes = entorno.llamadas.length;
  for (const ruta of ['index.html', 'js/app.js', 'js/vistas/hoy.js', 'js/vistas/modelo.js']) {
    const { respuesta } = entorno.pedir(peticionFalsa(`${BASE}${ruta}`));
    assert.equal((await respuesta).cuerpo, `v1 ${BASE}${ruta}`, ruta);
  }
  assert.equal(entorno.llamadas.length, antes, 'ni siquiera pregunta a la red');
  // Sin red, igual
  red = sinRed;
  assert.equal((await entorno.pedir(peticionFalsa(`${BASE}css/estilos.css`)).respuesta).cuerpo, `v1 ${BASE}css/estilos.css`);
});

test('sw.js: fuera del armazon va a la red; sin red y sin copia devuelve un error de red', async () => {
  const conRed = crearEntorno(() => respuestaFalsa('de la red'));
  assert.equal((await conRed.pedir(peticionFalsa(`${BASE}js/desconocido.js`)).respuesta).cuerpo, 'de la red');
  assert.equal(conRed.propia().size, 0, 'lo de fuera del armazon no se guarda');
  const entorno = crearEntorno(sinRed);
  assert.equal((await entorno.pedir(peticionFalsa(`${BASE}js/desconocido.js`)).respuesta).type, 'error');
});

test('sw.js: navegacion sin red recae en index.html de su version, se pida como se pida', async () => {
  let red = conTodo('v1');
  const entorno = crearEntorno((url) => red(url));
  await entorno.emitir('install');
  red = sinRed;
  for (const url of [BASE, `${BASE}?vista=hoy`, `${BASE}index.html`, `${BASE}index.html?x=1`, `${BASE}otra/ruta`]) {
    const { respuesta } = entorno.pedir(peticionFalsa(url, { mode: 'navigate' }));
    assert.equal((await respuesta).cuerpo, `v1 ${BASE}index.html`, url);
  }
  // Un recurso que no es navegacion no recibe la pagina como recaida.
  assert.equal((await entorno.pedir(peticionFalsa(`${BASE}js/otro.js`)).respuesta).type, 'error');
});

// ---------- Red de seguridad del arranque (js/arranque.js) ----------

test('arranque.js: script clasico que avisa si la app no arranca y la marca de arranque esta en app.js', () => {
  const html = readFileSync(enRaiz('index.html'), 'utf8');
  assert.match(html, /<script src="\.\/js\/arranque\.js" defer><\/script>/);
  const codigo = readFileSync(enRaiz('js/arranque.js'), 'utf8');
  assert.doesNotMatch(codigo, /^\s*(import|export)\s/m, 'sin modulos: tiene que ejecutarse aunque fallen');
  assert.doesNotMatch(codigo, /innerHTML|eval\(|new Function/);
  assert.match(readFileSync(enRaiz('js/app.js'), 'utf8'), /document\.documentElement\.dataset\.arranque = 'ok';/);
});

test('arranque.js: a los 8 s sin arrancar cambia «Cargando…» por un aviso con «Reintentar»', async () => {
  const relojes = [];
  const nodos = [];
  const crear = (etiqueta) => {
    const n = { etiqueta, hijos: [], atributos: {}, oyentes: {}, className: '', textContent: '', type: '', disabled: false,
      appendChild(h) { this.hijos.push(h); }, setAttribute(k, v) { this.atributos[k] = v; },
      addEventListener(t, fn) { this.oyentes[t] = fn; }, replaceChildren(...h) { this.hijos = h; } };
    nodos.push(n);
    return n;
  };
  const vista = crear('main');
  const documento = { documentElement: { dataset: {} }, getElementById: (id) => (id === 'vista' ? vista : null), createElement: crear };
  const borradas = [];
  let recargada = false;
  let desregistrado = false;
  const contexto = vm.createContext({
    document: documento,
    setTimeout: (fn, ms) => { relojes.push({ fn, ms }); return relojes.length; },
    Promise,
    navigator: { serviceWorker: { getRegistration: async () => ({ unregister: async () => { desregistrado = true; return true; } }) } },
    caches: { keys: async () => ['plan-estudio:x:1', 'otra'], delete: async (n) => { borradas.push(n); return true; } },
    location: { reload: () => { recargada = true; } },
  });
  vm.runInContext(readFileSync(enRaiz('js/arranque.js'), 'utf8'), contexto);
  assert.equal(relojes.length, 1);
  assert.equal(relojes[0].ms, 8000);

  // Si la app ha arrancado, no hace nada
  documento.documentElement.dataset.arranque = 'ok';
  relojes[0].fn();
  assert.equal(vista.hijos.length, 0);

  // Si no ha arrancado, aviso y «Reintentar» limpia la copia de la app y recarga
  delete documento.documentElement.dataset.arranque;
  relojes[0].fn();
  const caja = vista.hijos[0];
  assert.equal(caja.atributos.role, 'alert');
  assert.equal(caja.hijos[0].textContent, 'No se ha podido cargar la app');
  const boton = nodos.find((n) => n.etiqueta === 'button');
  assert.equal(boton.textContent, 'Reintentar');
  boton.oyentes.click();
  for (let i = 0; i < 20 && !recargada; i++) await new Promise((r) => setImmediate(r));
  assert.equal(recargada, true);
  assert.equal(desregistrado, true);
  assert.deepEqual(borradas, ['plan-estudio:x:1']);
});
