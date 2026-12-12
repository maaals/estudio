# Plan de estudio

Aplicación web instalable (PWA) que reparte por días el estudio de varias asignaturas hasta sus
exámenes y lo recoloca según lo que vas haciendo: si te adelantas, si te atrasas o si un día no
puedes estudiar.

No tiene servidor propio ni dependencias: es JavaScript con módulos ES que GitHub Pages sirve tal
cual. **Tus datos no están en este repositorio**: viven en otro repositorio tuyo, privado, que la
app lee y escribe con la API de GitHub.

## Cómo funciona

- De cada asignatura hay un **plan**: una lista ordenada de tareas con las horas que se calculan
  para cada una, sin fechas. Lo escribe quien haga de profesor (una persona o un asistente).
- **La app decide cuándo**: reparte las tareas de todas las asignaturas por días según la fecha de
  cada examen y las horas que estudias al día, y rehace el reparto cuando marcas lo que has hecho.
- Son tres piezas:
  1. **La app** (este repositorio), publicada con GitHub Pages.
  2. **El repositorio de datos**, privado y tuyo: `app.json` (configuración y progreso) y
     `planes/<ID>.json` (un plan por asignatura).
  3. **El sincronizador del PC** (`tools/sync.mjs`), opcional: lleva los `plan.json` de las carpetas
     de tus asignaturas al repositorio de datos y deja en cada carpeta un `progreso.json`.

## Puesta en marcha

### 1. Publica la app

1. Haz un *fork* de este repositorio (o crea uno nuevo con su contenido).
2. En el repositorio: **Settings → Pages → Build and deployment → Deploy from a branch**, rama
   `main`, carpeta `/ (root)`.
3. Al cabo de un minuto la app está en `https://<tu-usuario>.github.io/<repositorio>/`.

### 2. Crea el repositorio de datos

Crea un repositorio **privado** (por ejemplo `estudio-datos`) y marca «Add a README file» para que
no esté vacío. No hace falta nada más: la app o el sincronizador crean los archivos.

### 3. Crea el token de acceso

La app necesita un token para leer y escribir **solo** en el repositorio de datos.

1. En GitHub: **Settings → Developer settings → Personal access tokens → Fine-grained tokens →
   Generate new token**.
2. Ponle un nombre y una caducidad **posterior a tu último examen** (cuando caduque, la app te
   pedirá uno nuevo en Ajustes → Conexión → Cambiar token; lo que marques entretanto se queda
   guardado en el dispositivo).
3. **Repository access → Only select repositories** y elige únicamente tu repositorio de datos.
4. **Permissions → Repository permissions → Contents → Read and write**. («Metadata: Read-only» se
   añade solo.) Ningún otro permiso.
5. Genera el token y cópialo: GitHub solo lo enseña una vez.

### 4. Conecta la app

1. Abre la dirección de la app en el móvil.
   - **iPhone o iPad: instálala primero** (en Safari, Compartir → «Añadir a pantalla de inicio») y
     conecta desde la app ya instalada. En iOS la app instalada no comparte almacenamiento con
     Safari: si pegas el token en Safari y luego instalas, tendrás que pegarlo otra vez.
   - **Android**: puedes conectar y después instalar (menú del navegador → «Instalar aplicación»).
2. Escribe el repositorio de datos (`<tu-usuario>/<repositorio-de-datos>`) y pega el token.
3. La primera vez la app te pide las asignaturas (un identificador corto, por ejemplo `AAA`, y la
   fecha del examen) y cuántas horas estudias al día. Todo se puede cambiar luego en Ajustes.

Repite el paso 4 en cada dispositivo. Los datos se sincronizan a través del repositorio: lo que
cambies en dos dispositivos sin conexión se junta al sincronizar (las horas apuntadas de un mismo
bloque no se cuentan dos veces, y los cambios de Ajustes se juntan campo a campo).

Cuando se publica una versión nueva de la app, la que tienes abierta sigue funcionando entera con la
anterior y muestra «Hay una versión nueva de la app» con un botón **Actualizar**. Sin conexión
siempre abre la última versión que se descargó completa.

## Seguridad y privacidad

- El token se guarda en el almacenamiento local del navegador de ese dispositivo y solo viaja a
  `api.github.com`. La app no carga nada de terceros y no hay ningún servidor intermedio.
- **Todas las páginas de `https://<tu-usuario>.github.io/` comparten ese almacenamiento**, sea cual
  sea el repositorio del que salgan. Si publicas con GitHub Pages otros proyectos en la misma
  cuenta (por ejemplo, un *fork* de código ajeno), ese código podría leer el token. Si no quieres
  ese riesgo, publica la app desde una cuenta (o una *organization* de GitHub) que no tenga otros
  sitios de Pages, o ponle un dominio propio. Por eso el token debe ser de grano fino y limitado al
  repositorio de datos: lo peor que puede pasar con él es que alguien lea o cambie ese repositorio.
- Mantén **privado** el repositorio de datos. La app avisa si es público y el sincronizador se
  niega a subir nada a un repositorio público.
- En un dispositivo que no sea tuyo, usa **Ajustes → Conexión → Desconectar** al terminar: borra el
  token y la copia local de los datos. Si pierdes un dispositivo, revoca el token en GitHub.
- No pongas datos personales en este repositorio. La carpeta `local/` (configuración del
  sincronizador, registros y datos de prueba) está en `.gitignore`: déjala ahí.

## Sincronizador del PC (opcional)

Sirve para que quien escribe los planes trabaje con archivos en tu PC:

```
<carpeta de la asignatura>/planificacion/plan.json        lo escribe el profesor
<carpeta de la asignatura>/planificacion/progreso.json    lo deja el sincronizador: cómo vas
<carpeta de la asignatura>/planificacion/plan.ERROR.txt   si el plan tiene errores (no se sube)
<carpeta de la asignatura>/planificacion/plan.AVISOS.txt  si el plan es válido pero se ha ignorado algo
```

Cuando el profesor marca una tarea como `"estado": "hecha"`, el sincronizador apunta en `hechas.json`
(en la raíz del repositorio de datos) el día en que la vio hecha por primera vez. La app cuenta esa
tarea como estudiada ese día, con sus horas previstas, y la enseña en «Lo que llevas estudiado» (pestaña
Plan). Las tareas que ya venían hechas en el primer plan no tienen fecha y no cuentan como tiempo.

Necesita [Node.js](https://nodejs.org) 22 o posterior.

1. Crea `local/sync.config.json` (la carpeta `local/` no se sube nunca):

   ```json
   {
     "repo": "<tu-usuario>/<repositorio-de-datos>",
     "horasMin": 5,
     "horasMax": 8,
     "horasDiaExamen": 3,
     "asignaturas": [
       { "id": "AAA", "carpeta": "C:\\ruta\\a\\AAA", "examen": "2030-01-24" },
       { "id": "BBB", "carpeta": "C:\\ruta\\a\\BBB", "examen": "2030-01-29" }
     ]
   }
   ```

   Cada asignatura necesita su propia carpeta, y conviene que esté **fuera** de la carpeta de este
   proyecto. Las fechas de examen y las horas solo se usan la primera vez, para crear `app.json`;
   después mandan las de la app (Ajustes).

2. Dale un token. Dos formas:
   - [GitHub CLI](https://cli.github.com): `gh auth login` una vez; el sincronizador usa esa sesión.
   - O la variable de entorno `GH_TOKEN` con un token de grano fino como el del paso 3 (es la opción
     con menos permisos).

   Si el repositorio de datos es público, el sincronizador no sube nada salvo que la configuración
   lleve `"permitirRepoPublico": true` (no lo recomiendo).

3. Ejecútalo desde la carpeta del proyecto:

   ```
   node tools/sync.mjs --dry-run --verbose    # no escribe nada: dice lo que haría
   node tools/sync.mjs                        # sincroniza; el registro queda en local/sync.log
   node tools/sync.mjs --help
   ```

   Códigos de salida: `0` bien (o sin conexión: se reintentará), `1` hay algo que revisar, `2` no
   hay token.

4. Para que se ejecute solo cada 15 minutos en Windows (registra la tarea programada
   «PlanEstudioSync» del usuario, sin ventanas y sin permisos de administrador):

   ```
   powershell -NoProfile -ExecutionPolicy Bypass -File tools\registrar-tarea.ps1
   powershell -NoProfile -ExecutionPolicy Bypass -File tools\registrar-tarea.ps1 -Minutos 10
   powershell -NoProfile -ExecutionPolicy Bypass -File tools\registrar-tarea.ps1 -Quitar
   ```

   Vuelve a ejecutarlo si mueves la carpeta del proyecto o actualizas Node o GitHub CLI.

### Formato de `plan.json`

```json
{
  "version": 1,
  "asignatura": "AAA",
  "nombre": "Nombre completo de la asignatura",
  "actualizado": "2030-01-02T18:30:00",
  "notas": "Mensaje opcional para el alumno",
  "tareas": [
    { "id": "t1-teoria", "titulo": "Tema 1: teoría", "tema": "Tema 1", "tipo": "teoria", "horas": 2,
      "estado": "pendiente", "ventana_final_dias": null, "notas": "Opcional" }
  ]
}
```

- El orden de la lista es el orden de estudio. No se ponen fechas.
- `id` de cada tarea: minúsculas sin tilde, números y guiones; único y **estable** (el progreso se
  apunta con ese id).
- `horas`: mayor que 0 y como máximo 40.
- Opcionales: `tipo` (`teoria`, `practica`, `repaso`, `simulacro`, `entrega`, `otro`), `estado`
  (`pendiente` o `hecha`), `ventana_final_dias` (la tarea se reserva para los últimos N días antes
  del examen) y `notas`. Las tareas de tipo `simulacro` (exámenes de práctica) se intentan hacer de
  una vez, sin partirlas en varios días.

También puedes prescindir del sincronizador y subir a mano cada plan al repositorio de datos como
`planes/<ID>.json`.

## Desarrollo

Sin instalación de paquetes: solo Node.js 22 o posterior.

```
npm test                      # node --test "tests/*.test.mjs"
node tools/datos-prueba.mjs   # crea datos inventados en local/datos-prueba/
npm run dev                   # http://127.0.0.1:5173/  (otro puerto: variable PORT)
```

El servidor de desarrollo solo escucha en `127.0.0.1` e incluye una imitación local de la API de
GitHub (`/fake-api`), así que en local no se toca ningún repositorio real y vale cualquier token
(los que empiezan por `invalido` se rechazan y los que empiezan por `solo-lectura` no pueden
escribir).

| Ruta | Qué hay |
| --- | --- |
| `index.html`, `css/`, `js/` | La app. `js/app.js` arranca la interfaz y `js/vistas/` la pinta; el resto es lógica sin DOM. |
| `sw.js`, `manifest.webmanifest`, `icons/` | PWA: uso sin conexión e instalación. |
| `tools/` | Servidor de desarrollo, sincronizador, datos de prueba, generador de iconos y versión del service worker. |
| `tests/` | Tests con `node:test`. |

Para probar a mano: `node tools/datos-prueba.mjs`, `npm run dev` y, en la pantalla de conexión, el
repositorio que ya viene puesto (`pruebas/estudio-datos`) con cualquier token.

### Versiones de la app (service worker)

Cada versión de la app se guarda entera en el dispositivo (una caché por versión) y se sirve
siempre de esa copia, sin mezclar archivos de dos versiones. El nombre de la versión es la constante
`VERSION` de `sw.js`, un resumen del contenido de todos los archivos de la app:

- Al añadir un archivo a la app, apúntalo en la lista `ARMAZON` de `sw.js`.
- **Antes de publicar cualquier cambio**, ejecuta `node tools/version-sw.mjs` (escribe la
  `VERSION` nueva en `sw.js`). Si se te olvida, `npm test` falla y lo dice. Con
  `node tools/version-sw.mjs --comprobar` solo se comprueba.
- El servidor de desarrollo sirve `sw.js` con la versión ya calculada, así que en local cada cambio
  llega como una versión nueva (la app ofrece «Actualizar»).

GitHub Pages distingue mayúsculas de minúsculas en las rutas (el servidor de desarrollo también).
