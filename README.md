# Vic's Vault — PWA Megadeth

Fan vault de Megadeth: discografía de 16 álbumes, rating por canción (con calaveras), y tu setlist ideal. Es una **PWA** (Progressive Web App): funciona con `http://localhost:3000`. El Service Worker permite abrirla offline; **IndexedDB guarda calificaciones sin conexión y las sincroniza con el backend real**.

## Cómo ejecutar

Requisito: **Node.js 22 o posterior** y un navegador moderno (Chrome/Edge).
No hay dependencias de ejecución, credenciales ni un servidor de base de datos
que instalar: Node sirve el frontend, la API y el archivo `data/db.json`.

```bash
node .\server.js
```

Abrir **http://localhost:3000** (nunca con doble clic al archivo: los Service Workers no funcionan en `file://`).

> El servidor utiliza `new URL()` (API WHATWG), sin la función obsoleta `url.parse()`.
> Si sale `EADDRINUSE`, cierra tu otra instancia o usa otro puerto (`$env:PORT=3001` en PowerShell). No cierres procesos ajenos.
> Mantén el mismo origen (host y puerto): IndexedDB y Service Workers se separan por origen.

---

## Estructura del proyecto

```
megadeth/
├── server.js              # Servidor HTTP + API (Node.js puro, sin frameworks)
├── data/
│   └── db.json            # JSON real: albums, ratings, setlist, syncReceipts
└── public/                # Todo lo que se sirve al navegador
    ├── index.html         # Única página (SPA)
    ├── sw.js              # Service Worker (caché + offline)
    ├── manifest.webmanifest # Manifiesto PWA (nombre, iconos, colores)
    ├── css/style.css      # Estilos
    ├── js/app.js          # Interfaz y acciones existentes
    ├── js/db.js           # IndexedDB y transacciones locales
    ├── js/sync.js         # Envíos, confirmaciones y reintentos
    └── img/
        ├── albums/        # Portadas (jpg)
        └── icons/         # Iconos 192 y 512 px (png)
```

---

## 1. `server.js` — Servidor y API

Node.js puro con `http`, `fs` y `path`. Sin Express.

### Flujo principal (`http.createServer`)

```
Request
  ├─ path empieza con /api/  → handleAPI()   (API JSON)
  └─ cualquier otro path      → serveStatic() (archivos de public/)
```

### Helpers

| Función | Qué hace |
|---|---|
| `loadDB()` | Lee `data/db.json` y lo devuelve como objeto JS |
| `saveDB(db)` | Escribe un temporal y lo renombra a `data/db.json`; datos y recibos se guardan juntos |
| `sendJSON(res, status, data)` | Responde con JSON: setea `Content-Type`, calcula `Content-Length` y cierra la respuesta |
| `readBody(req)` | Lee el body de la request y lo parsea a JSON. Rechaza si supera 1 MB o si el JSON es inválido. Devuelve una **Promise** |
| `findSong(db, songId)` | Busca una canción recorriendo todos los álbumes. Devuelve `{ album, song }` o `null` |

### Endpoints (API)

| Método | Ruta | Qué hace | Éxito | Errores |
|---|---|---|---|---|
| `GET` | `/api/albums` | Devuelve todos los álbumes con sus canciones | 200 | — |
| `GET` | `/api/ratings` | Devuelve `{ songId: score }` | 200 | — |
| `PUT` | `/api/ratings/:songId` | Crea/actualiza score (0 = borra). Body: `{ score: 0..5, operationId?: UUID }` | 200 | 400 (datos inválidos), 404 (canción inexistente), 409 (UUID reutilizado con otros datos) |
| `GET` | `/api/setlist` | Devuelve el setlist **enriquecido**: por cada songId agrega título, duración, álbum, año y cover | 200 | — |
| `POST` | `/api/setlist` | Agrega una canción. Body: `{ songId }` | 201 | 400 (songId inválido), 409 (ya está en el setlist) |
| `PUT` | `/api/setlist` | Reordena o vacía. Body: `{ order: [songId, ...] }` o `{ clear: true }` | 200 | 400 (IDs inválidos o duplicados) |
| `DELETE` | `/api/setlist/:songId` | Quita una canción del setlist | 200 | 404 (no está en el setlist) |

Cualquier otra ruta `/api/...` → 404 `{ error: 'Ruta API no encontrada' }`.

### `serveStatic` — Archivos estáticos

1. `/` se convierte en `/index.html`.
2. **Protección path traversal**: usa `path.relative` para bloquear cualquier ruta fuera de `public`, incluso directorios con prefijo parecido (responde 403).
3. Elige el `Content-Type` según la extensión con el mapa `MIME`.
4. **Cache-Control**:
   - `.html` → `no-cache` (siempre versión fresca, así se entera de que hay un SW nuevo)
   - el resto → `public, max-age=3600`

---

## 2. `public/index.html` — Estructura de la página

```
<head>
  <meta viewport, description, theme-color>
  <link rel="stylesheet" href="/css/style.css">
  <link rel="manifest" href="/manifest.webmanifest">   ← clave para PWA
</head>
<body>
  <header>  logo + botones de tabs (Discografía / Mi Setlist)
  <main>
    <section id="tab-discografia">  grid de álbumes (#albums-grid)
    <section id="tab-setlist">      lista del setlist (#setlist-list) [hidden por defecto]
  </main>
  <dialog id="album-modal">         modal con tracks del álbum
  <div id="toast">                  notificaciones flotantes
  <script src="/js/app.js">
  <script>  ← REGISTRO DEL SERVICE WORKER
    navigator.serviceWorker.register('/sw.js')
</body>
```

El registro del SW va **al final del body** (después de cargar `app.js`) para que no bloquee el render.

---

## 3. `public/js/app.js` — Lógica del front

### Estado global

```js
const state = {
  albums: [],        // todos los álbumes de /api/albums
  songs: new Map(),  // songId → { song, album }  (búsqueda O(1))
  ratings: {},       // songId → score (0..5)
  setlist: [],       // [songId, ...] en orden
  currentAlbum: null // álbum abierto en el modal
};
```

### Helpers

| Función | Qué hace |
|---|---|
| `api(path, opts)` | Wrapper de `fetch`: agrega `Content-Type: application/json`, parsea la respuesta, y si `!res.ok` lanza `Error(data.error)` |
| `esc(s)` | Escapa HTML (`& < > " '`) para evitar inyección de código al usar `innerHTML` |
| `fmtTime(ms)` | Convierte milisegundos a `h:mm:ss` o `mm:ss` |
| `toast(msg)` | Muestra el div `#toast` 2.6 segundos (con `clearTimeout` para reiniciar el timer) |
| `coverImg(album)` | Devuelve `<img>` de la portada, o un fallback con las 2 primeras letras del título si no hay cover o falla el `onerror` |

### Ciclo de datos

```
loadAll()
  ├─ refreshLocal() → lee IndexedDB y muestra datos sin esperar al servidor
  ├─ Promise.all([ /api/albums, /api/ratings, /api/setlist ])
  ├─ mergeRemote() → actualiza copias limpias, preserva cambios locales
  └─ refreshLocal() → refresca tarjetas, setlist y estados
VaultSync.start() → intenta enviar pendientes y registra eventos de conexión
```

### Render

- **`renderAlbums()`**: pinta las tarjetas en `#albums-grid` con `innerHTML` + `.join('')`.
- **`openAlbum(albumId)`**: busca el álbum, llena el modal (`#modal-title`, `#modal-meta`, `#modal-cover`) y llama a `showModal()` del `<dialog>`.
- **`renderTracks()`**: pinta las canciones del álbum abierto: número, título, duración, 5 calaveras (`SKULL_SVG`) y botón `+`/`−`.
- **`renderSetlist()`**: pinta `#setlist-list`, actualiza contador, total de canciones y duración acumulada, y muestra/oculta el botón "Vaciar" y el mensaje vacío.

### Acciones (todas `async`)

| Función | Endpoint | Detalle |
|---|---|---|
| `rate(songId, score)` | IndexedDB → luego `PUT /api/ratings/:songId` | Guarda primero localmente; la misma calavera guarda `0`. El motor confirma el envío sin sobrescribir ediciones más recientes |
| `toggleSetlist(songId)` | `DELETE` o `POST` | Alterna: si ya está la quita, si no la agrega. Toast en cada caso |
| `moveSetlist(index, delta)` | `PUT /api/setlist {order}` | Intercambia la posición `index` con `index+delta` (arriba/abajo) |
| `removeFromSetlist(songId)` | `DELETE /api/setlist/:songId` | Quita una canción |
| `clearSetlist()` | `PUT /api/setlist {clear:true}` | Vacía todo |

Los errores del setlist se muestran con `toast(e.message)`; sus cambios siguen siendo online y su última copia se conserva para consulta offline. Las calificaciones muestran errores persistentes por canción y un resumen con botón de reintento.

### Delegación de eventos (un solo listener)

```js
document.addEventListener('click', (e) => {
  e.target.closest('.tab-btn')      → switchTab()
  e.target.closest('.album-card')   → openAlbum()
  e.target.closest('.skull')        → rate()
  e.target.closest('[data-add]')    → toggleSetlist()
  e.target.closest('[data-move]')   → moveSetlist()
  e.target.closest('[data-remove]') → removeFromSetlist()
});
```

Como todo se genera con `innerHTML`, los elementos no existían al cargar el script: por eso se usa **delegación** en `document` con `closest()` (que sube desde el elemento clickeado hasta encontrar la clase/data-attribute). Los botones estáticos (`#modal-close`, `#btn-clear`) sí se registran directamente.

### Arranque

```js
loadAll().catch((e) => {
  // si falla (ej: offline sin cache), muestra el error en #albums-grid
});
```

---

## 4. `public/sw.js` — Service Worker (offline)

El SW es un archivo aparte que corre en su propio hilo, entre el navegador y la red. Intercepta **todas** las peticiones del scope (`/`).

### Ciclo de vida

```
instalación (install)
  ├─ caches.open("megadeth-v4")
  ├─ cache.addAll([...])  ← precachea app shell, incluidos db.js y sync.js
  └─ self.skipWaiting()   ← se activa sin esperar a cerrar pestañas

activación (activate)
  ├─ borra solo megadeth-v* anteriores; conserva cachés ajenas
  └─ clients.claim()      ← toma el control de las páginas ya abiertas

peticiones (fetch) → ver abajo
```

### Estrategias de caché (evento `fetch`)

| Tipo de petición | Estrategia | Por qué |
|---|---|---|
| **Peticiones de la app** (`X-Vault-Network: 1`) | Red real, sin intervención del SW | La alternativa offline está en IndexedDB, nunca se confirma una sincronización con una copia HTTP |
| **Otros API GET** (`/api/*`) | Red primero; solo respuestas exitosas se cachean | Respaldo para consumidores que no envían el encabezado |
| **API PUT/POST/DELETE** | No se intercepta (`return` sin `respondWith`) | Escribir en offline no tiene sentido: falla en red como siempre |
| **Estáticos** (HTML, CSS, JS, imágenes) | **Cache primero, red como respaldo**: `caches.match()` → si no está, `fetch()` | Carga instantánea y funcionamiento offline |

Notas del precache en `install`:
- Se guardan archivos estáticos, no las APIs. El catálogo y los datos se guardan en IndexedDB durante la primera carga online.
- `NOMBRE_CACHE = "megadeth-v4"`: al actualizar archivos se incrementa la versión. La instalación solicita archivos frescos, sin reutilizar scripts antiguos de la caché HTTP.
- Estáticos descargados después, como portadas, se agregan a la caché solo si la respuesta es exitosa.

### Verificación (F12)

1. **Application → Service Workers**: debe decir `activated and is running`.
2. **Application → Cache Storage**: verás `megadeth-v4` con los archivos.
3. **Network → Offline → recargar**: la página debe seguir cargando.

---

## 5. `manifest.webmanifest` — Manifiesto PWA

| Campo | Valor | Sirve para |
|---|---|---|
| `name` / `short_name` | "MEGADETH IS LIFE" / "MEGADETH" | Nombre al instalar la app |
| `start_url` / `scope` | `./` | Página inicial y alcance del SW |
| `display` | `standalone` | Se abre como app (sin barra del navegador) |
| `theme_color` / `background_color` | `#c1000e` / `#0b0b0d` | Color de la barra y del splash |
| `icons` | 192px y 512px | Icono del home / instalación |

---

## 6. `data/db.json` — Base de datos

JSON plano con catálogo, calificaciones, setlist y recibos de sincronización.
`syncReceipts` se crea automáticamente al recibir la primera operación con UUID:

```json
{
  "albums": [
    { "id": "rust-in-peace", "title": "...", "year": 1990, "cover": "/img/albums/....jpg",
      "songs": [ { "id": "rust-in-peace-hangar-18", "title": "Hangar 18", "length": 314000 } ] }
  ],
  "ratings": { "songId": 5, "...": 4 },
  "setlist": ["songId1", "songId2"],
  "syncReceipts": {
    "UUID-de-operacion": { "songId": "songId1", "score": 5 }
  }
}
```

- `length` está en **milisegundos** (lo formatea `fmtTime`).
- Cada `PUT`/`POST`/`DELETE` sobre ratings o setlist hace `saveDB()` → se reescribe el archivo.

---

## Conceptos clave para estudiar

1. **Cliente-servidor**: el navegador hace `fetch` a rutas `/api/*`; el server responde JSON; el front actualiza `state` y vuelve a renderizar.
2. **JSON plano como DB**: sin base de datos real; `fs.readFileSync` / `writeFileSync` por request. Simple y suficiente para un proyecto chico.
3. **PWA**: `manifest` + `service worker` = instalable y offline.
4. **Estrategias de cache**: *cache-first* para estáticos (velocidad), *network-first* para datos (frescura con respaldo offline).
5. **Delegación de eventos**: un listener en `document` + `closest()` para elementos generados dinámicamente.
6. **Seguridad básica**: `esc()` contra XSS en el front, validación de bodies y de IDs en el server, y bloqueo de path traversal en `serveStatic`.

---

## 7. IndexedDB y sincronización offline-first

### Qué se crea y qué se actualiza

No se añadieron canciones, formularios ni otro módulo al proyecto:

- **CREATE:** asignar una calificación a una canción que no la tenía.
- **UPDATE:** cambiar el score de esa misma canción.
- Ambos usan el endpoint existente `PUT /api/ratings/:songId` (upsert).
  CREATE/UPDATE describen el cambio de datos, no necesariamente POST/PUT.
- Pulsar la misma calavera conserva el comportamiento original: guardar `0`
  localmente y quitar la calificación en el servidor al sincronizar.
- El setlist sigue modificándose con conexión y se conserva localmente para
  consulta sin red. No tiene cola de modificaciones offline.

### Almacenamiento y estados

En DevTools → Application → IndexedDB → **VicsVaultDB** (versión 1):

| Almacén | Clave | Contenido |
|---|---|---|
| `snapshots` | `albums` / `setlist` | Catálogo y última copia del setlist |
| `ratings` | `songId` | Valor local, estado, versión y envío pendiente |

Cada calificación conserva `score`, `version`, `confirmedScore`, `status`,
`error` y, si empezó un envío, `operation`.

- `pending`: modificación local todavía no confirmada.
- `synced`: el backend confirmó la versión enviada, o se importó del servidor.
- `error`: falló el envío; se conservan valor y operación para reintentar.
- `operation` incluye UUID v4, score, versión y tipo CREATE/UPDATE. El UUID
  identifica un envío; **songId identifica el registro estable** local/remoto.

Una transacción solo se considera guardada en su evento `oncomplete`, no cuando
termina una petición individual. Si IndexedDB falla no se anuncia éxito local.

### Flujo paso a paso

1. Se abre IndexedDB y se muestran los datos locales sin esperar al servidor.
2. Si hay red se descargan catálogo, ratings y setlist. La fusión preserva
   pendientes/errores y no aplica respuestas antiguas sobre ediciones recientes.
3. Al calificar, una transacción modifica la misma fila y la marca `pending`.
4. Antes del envío se guarda una fotografía de la operación con UUID estable.
5. El motor manda score y UUID al endpoint real con un timeout de 10 segundos.
6. El servidor valida, carga la última base y guarda score y recibo juntos:
   escribe `db.json.tmp` y lo renombra a `db.json`.
7. Solo un ACK válido con `ok`, `songId`, `operationId` y score correctos permite
   marcar `synced`. Una conexión recuperada no es una confirmación.
8. Si se editó durante el envío, el ACK confirma la fotografía anterior:
   la edición más reciente permanece `pending` y se manda a continuación.

Editar varias veces antes del primer envío conserva un solo registro con el
valor más reciente. Si un envío ya empezó, su fotografía no cambia: primero se
confirma esa operación y después se envía el UPDATE. Así, los reintentos de un
CREATE incierto no pierden la modificación posterior.

### Errores, reintentos y duplicados

- Sin red conocida, los cambios permanecen `pending`. Con red aparente pero
  backend apagado, error HTTP, respuesta inválida o timeout, quedan en `error`.
- Se muestra el problema en la interfaz; el detalle por fila está en su tooltip.
- El botón **Sincronizar / Reintentar** permite iniciar otro ciclo.
- Se intenta al abrir, al recibir `online` y al volver a la pestaña.
- Se programan hasta cinco reintentos automáticos con esperas progresivas
  (2, 4, 8, 16 y 30 segundos). También se comprueban pendientes cada 30 segundos
  mientras no se haya agotado ese límite. Un nuevo ciclo manual reinicia el límite.
- Un backend local puede estar apagado aunque `navigator.onLine` sea true:
  únicamente el resultado de la petición confirma conectividad con el servidor.
- Hay un único ciclo por pestaña; Web Locks coordina las pestañas del mismo
  origen cuando el navegador lo admite.
- Un reenvío conserva UUID y contenido. `syncReceipts` reconoce operaciones ya
  aplicadas: devuelve ACK sin insertar copias ni revertir un UPDATE posterior.
- Reutilizar un UUID con otros datos devuelve HTTP 409.
- Los recibos persisten entre reinicios del servidor. No deben eliminarse mientras
  existan clientes que puedan reenviar esas operaciones.

**Límites:** solución educativa de un usuario, una instancia Node y base JSON.
No incluye resolución avanzada de conflictos entre dispositivos, compactación de
recibos ni sincronización con la app cerrada. En conflictos entre dispositivos
prevalece la última operación nueva que procese el servidor. Sin Web Locks no
hay garantía de orden entre pestañas, aunque los UUID siguen evitando duplicados.
IndexedDB persiste al cerrar/recargar; borrar datos del sitio, usar otra URL o
eliminar un perfil borra o separa los datos. No borres IndexedDB con pendientes.

### Cómo demostrar las ocho pruebas obligatorias

Preparación: abre la aplicación con Node activo, espera al Service Worker
activado y al catálogo guardado. Para una instalación antigua, recarga después
de que se active `megadeth-v4`, sin borrar IndexedDB.

| Prueba | Acción | Evidencia esperada |
|---|---|---|
| 1. Persistencia | Desconecta red en DevTools, califica y recarga | Misma fila y score en `ratings` de IndexedDB |
| 2. CREATE offline | Califica una canción que no tenía score | Visible en la app y `pending` local |
| 3. Sincronizar CREATE | Restablece conexión y pulsa Sincronizar | `synced`; clave y valor en `data/db.json` |
| 4. UPDATE offline | Desconecta y cambia ese score | Misma clave, nuevo valor local, `pending` |
| 5. Sincronizar UPDATE | Restablece y sincroniza | Misma clave remota con score actualizado |
| 6. CREATE + UPDATE | Califica otra canción y edítala antes de reconectar | Una sola fila con el último score |
| 7. Falla/reintento | Detén Node sin desactivar red, califica, reinicia y reintenta | `error` conservado → `synced` tras ACK |
| 8. Sin duplicados | Pulsa Sincronizar repetidamente; ejecuta además la prueba de respuesta perdida | Ninguna copia extra; UUID reconocido por backend |

Apaga Node con Ctrl+C para mostrar un backend inaccesible; DevTools → Network →
Offline permite demostrar además ausencia real de red. Para inspeccionar valores
actuales, actualiza la vista de IndexedDB en DevTools. Guarda capturas de la
calificación, su estado, IndexedDB y `data/db.json`, sin inventar resultados.

## 8. Pruebas automatizadas

Estas dependencias son **solo de desarrollo**; no hacen falta para `node server.js`.

```powershell
npm ci
npm test
npm run test:browser
```

- `tests/regression.test.js`: API, validación, concurrencia, recibos y Service Worker.
- `tests/offline.test.js`: transacciones con `fake-indexeddb`, persistencia,
  CREATE/UPDATE, errores, reenvíos, ACK inválido y edición durante sincronización.
- `tests/browser.cjs`: Chrome real, IndexedDB real y una copia temporal del
  backend con su `db.json` real. Detiene/reinicia Node y simula una respuesta
  perdida **después de que el servidor guardó**; reintenta sin duplicados.

La prueba de navegador requiere Google Chrome instalado. Para otro ejecutable
compatible configura `$env:VAULT_BROWSER_PATH="ruta\al\navegador.exe"`.
No modifica `data/db.json` del proyecto. Al terminar imprime la ruta de su base
temporal para inspección. Las pruebas no sustituyen las evidencias, el video de
5–8 minutos ni la demostración individual de 10–15 minutos.

## 9. Material de entrega y evidencias reproducibles

**Repositorio:** https://github.com/ccabrera-dev8/megadeth

**Video de demostración:** https://drive.google.com/drive/folders/1g8-0BHQ8_tMMHows_cp8poqVilHDZlIG?usp=sharing

Abre **[entrega/index.html](entrega/index.html)** en el navegador para recorrer
las capturas y los archivos que las respaldan.

- [Documento técnico PDF](entrega/documento-tecnico.pdf): cinco páginas.
- [Fuente HTML editable](entrega/documento-tecnico.html): completar el nombre
  del estudiante antes de entregar.
- [Guía de video y defensa](entrega/guia-demostracion.md): guion de unos siete
  minutos, ocho pruebas en vivo, preguntas técnicas y lista de pendientes.
- `entrega/evidencias/`: siete fases con captura directa de la app, visor de
  exportaciones reales, IndexedDB exportado y `db.json` de la copia temporal.
- `entrega/pruebas-unitarias.txt` y `entrega/prueba-navegador.txt`: salida real
  de las ejecuciones, no resultados escritos manualmente.
- `entrega/evidencias/manifest.json`: fecha, versiones, hashes de fuentes y
  verificación de que la base original no se modificó.

Para regenerar TODO (requiere `npm ci` y Chrome):

```powershell
node scripts/preparar-entrega.cjs
```

Después de completar tu nombre o corregir el texto, puedes regenerar solo el PDF
sin repetir las pruebas:

```powershell
node scripts/preparar-entrega.cjs --pdf-only
```

El generador comprueba que el PDF tenga cinco páginas. Los `*-datos.png` son
visores técnicos de exportaciones directas, **no el panel DevTools**; la guía
explica cómo añadir capturas nativas de ese panel en tu propia sesión.
El video y la presentación individual siguen correspondiendo al estudiante.

### Guía para entender el proyecto

La [guía de carpetas y archivos](entrega/guia-proyecto.html) explica el proyecto
paso a paso, sus funciones principales, recorridos de datos y una ruta de estudio.
También está disponible en [PDF](entrega/guia-proyecto.pdf).
Es material de aprendizaje separado del informe técnico de cinco páginas.
Para regenerarla: `node scripts/exportar-guia.cjs`.
