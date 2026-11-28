# Guía de video y defensa — Vic's Vault

Esta guía acompaña al proyecto; no sustituye tu explicación individual.
Revisa el código, ejecuta tú mismo las pruebas y adapta las frases a tu forma de
hablar. Completa tu nombre real en el documento técnico antes de entregar.

## 1. Preparación

1. En la terminal de `megadeth`, ejecuta `node server.js`.
2. Abre **http://localhost:3000**, espera el catálogo y la activación del Service
   Worker. Siempre usa el mismo host y puerto; cambiarlo abre otra IndexedDB.
3. Ten visibles la app, el editor con `data/db.json` y DevTools → Application →
   IndexedDB → **VicsVaultDB** → **ratings**. Actualiza esa tabla al consultar.
4. Escoge una canción SIN calificación para CREATE y conserva su `songId`.
   En las evidencias automatizadas se usó una copia temporal limpia, no se borró
   tu base original. En tu demostración no borres datos con cambios pendientes.
5. En DevTools → Network usa **Offline** para cortar red. Para probar backend
   inaccesible con red disponible, deja **No throttling** y detén Node con Ctrl+C.
6. Antes de editar otra vez, espera que el estado esperado se muestre.
   Pulsar la misma calavera quita la calificación; para UPDATE elige otro número.
7. Ten a mano el README y los comandos `npm test` / `npm run test:browser`.

## 2. Guion del video — aproximadamente 7 minutos

| Tiempo | Qué mostrar | Qué explicar con tus palabras |
|---|---|---|
| 0:00–0:40 | App de Megadeth y terminal con Node | El proyecto original tiene discografía, calificaciones y setlist. La integración permite crear y modificar calificaciones sin backend. |
| 0:40–1:15 | IndexedDB, almacenes `snapshots` y `ratings` | El Service Worker guarda archivos; IndexedDB guarda datos y cambios. `songId` es la identidad estable. |
| 1:15–2:10 | Activar Offline, calificar una canción sin score con 3, cambiar a 5, recargar | CREATE y UPDATE antes del primer envío conservan una sola fila con el valor más reciente y estado pending. |
| 2:10–2:50 | Restablecer conexión y observar synced; mostrar `db.json` | Solo una confirmación del backend permite marcar synced. La persistencia remota es real, no una simulación. |
| 2:50–3:40 | Desconectar, cambiar de 5 a 2 y reconectar | UPDATE conserva el mismo songId; el servidor cambia el valor sin insertar otro registro. |
| 3:40–4:30 | Detener Node sin cortar red, cambiar score, observar error; reiniciar Node y reintentar | Tener Internet no significa que el backend responda. Un fallo conserva el valor y su operación. |
| 4:30–5:20 | `operationId`, recibos del servidor y botón de sincronización repetido | El UUID identifica el envío. Repetirlo con los mismos datos no duplica ni vuelve a aplicar una operación antigua. |
| 5:20–6:20 | Ejecutar `npm run test:browser` y abrir evidencia de respuesta perdida | Esta prueba deja que el servidor guarde y corta el ACK. El cliente reintenta con el mismo UUID y termina synced, sin copias. |
| 6:20–7:00 | Código de `prepare`, `settle` y conclusión | Una edición durante fetch queda pendiente hasta confirmar su propia versión. El setlist conserva sus funciones online; no hay Background Sync con la app cerrada. |

No leas el guion como si fueran resultados todavía no ejecutados. Muestra las
claves y scores de tu sesión real. Si la sincronización ocurre automáticamente
al reconectar, explícalo; no necesitas que el botón sea quien la dispare.

## 3. Secuencia para las ocho pruebas en vivo

1. **Persistencia:** sin red, crear una calificación y recargar; comprobar la fila.
   Cerrar/reabrir el navegador con el mismo perfil y origen también debe conservarla.
2. **CREATE offline:** canción sin score → asignar 3; la app y la fila lo muestran
   pendiente, mientras el servidor todavía no contiene esa calificación.
3. **Sincronizar CREATE:** volver a la red; esperar synced y revisar la clave en
   `data/db.json`.
4. **UPDATE offline:** desconectar y asignar un score distinto a ese mismo songId.
5. **Sincronizar UPDATE:** reconectar; verificar el nuevo score en la misma clave.
6. **CREATE + UPDATE:** otra canción sin score → crear 3 y editar a 5 offline;
   al reconectar se persiste una sola calificación con 5.
7. **Falla/reintento:** con red activa, detener Node, editar y comprobar error.
   Reiniciar y pulsar Sincronizar / Reintentar.
8. **No duplicados:** repetir sincronización; comparar cantidad de calificaciones.
   Para la respuesta perdida, ejecutar la integración real y revisar las fases
   06/07 en `entrega/evidencias/`.

**Importante:** repetir el botón cuando ya no hay pendientes demuestra que no se
crean copias innecesarias, pero por sí solo NO prueba el caso de respuesta perdida.
Ese caso se prueba enviando realmente la operación y abortando su respuesta,
como hace `tests/browser.cjs` mediante `route.fetch()` seguido de `route.abort()`.

## 4. Preguntas técnicas que debes poder responder

**¿Por qué IndexedDB y no solo el Service Worker?**  
El Service Worker permite abrir los archivos de la app offline. IndexedDB almacena
registros editables, estados y operaciones con transacciones.

**¿Cuál es la diferencia entre songId y operationId?**  
`songId` identifica la calificación de una canción; `operationId` identifica un
envío concreto. Un UPDATE usa la misma canción, pero una nueva operación.

**¿Dónde se hace CREATE si la API usa PUT?**  
El endpoint es un upsert: si la clave no existe, la crea; si existe, actualiza su
valor. CREATE/UPDATE son cambios de persistencia, no nombres obligatorios de
métodos HTTP. No se están creando canciones nuevas.

**¿Cuándo puedes marcar synced?**  
Cuando el backend confirma `ok`, songId, score y UUID correctos, y la versión
enviada coincide con la local. Recuperar conexión no basta.

**¿Qué pasa si creas y editas antes de enviar?**  
Se actualiza la misma fila y se prepara una sola operación con el último valor.
Si el envío ya empezó, primero se confirma su fotografía y luego se manda el UPDATE.

**¿Qué pasa si el servidor guardó y no llega la respuesta?**  
La operación local sigue en error. Se reenvía el mismo UUID y el servidor usa su
recibo persistente para responder sin volver a aplicar el cambio.

**¿Por qué no generar un UUID nuevo en cada reintento?**  
Porque el servidor no podría reconocerlo como el mismo envío.

**¿Qué pasa si editas durante fetch?**  
La versión aumenta. El ACK anterior confirma solo su versión, no marca como
sincronizado el valor nuevo; este se envía después.

**¿Por qué esperar oncomplete de IndexedDB?**  
Una petición put exitosa todavía puede pertenecer a una transacción que termine
abortada. `oncomplete` confirma el guardado de la transacción.

**¿Qué ocurre si Node está apagado pero hay Internet?**  
`navigator.onLine` puede ser true. El fetch falla, se conserva el cambio y se
muestra error; luego puede reintentarse.

**¿Qué limita esta solución?**  
Una instancia Node, uso educativo de un usuario y JSON como almacenamiento remoto.
No resuelve conflictos avanzados entre dispositivos ni sincroniza con la app
cerrada. Sin Web Locks no se garantiza el orden entre pestañas. Borrar datos del
sitio elimina IndexedDB, por eso no se debe hacer con pendientes.

## 5. Evidencias y procedencia

Abre `entrega/index.html` para recorrer las capturas.

- `*-app.png`: captura directa de la app ejecutándose en Chrome.
- `*-datos.png`: captura de un visor técnico de exportaciones reales de IndexedDB
  y del archivo del backend. **No es DevTools ni una pantalla nueva del proyecto.**
- `*-indexeddb.json`: lectura real de `VaultDB.read()` en cada fase.
- `*-servidor.json`: archivo real completo de la copia temporal del backend.
- `manifest.json`: fecha, entorno, hashes, origen y comprobación de que tu base
  original permaneció intacta.

Para añadir una captura del panel nativo de IndexedDB en tu propia sesión:

1. Abre F12 → Application → IndexedDB → VicsVaultDB → ratings.
2. Actualiza la tabla después de cada cambio.
3. Expande la fila para mostrar songId, score, status y operation cuando exista.
4. Captura un pendiente y un sincronizado con los valores reales de esa sesión.
5. No presentes el visor de exportaciones como si fuera el panel DevTools.

## 6. Lista final de entrega

- [ ] Completar nombre y revisar personalmente el documento técnico.
- [ ] Regenerar PDF con `node scripts/preparar-entrega.cjs` después de editarlo.
- [ ] Revisar que `validacion-documento.json` indique cinco páginas.
- [ ] Revisar capturas, JSON, manifest y salidas de pruebas.
- [ ] Añadir capturas nativas de DevTools si el docente las solicita.
- [ ] Grabar el video individual de 5 a 8 minutos con tu voz y tu ejecución.
- [ ] Publicar el repositorio accesible o preparar ZIP con código, README y entrega.
- [ ] No incluir `node_modules`, perfiles de Chrome temporales ni credenciales.
- [ ] Probar la ejecución desde otra carpeta/instalación limpia.
- [ ] Practicar las ocho pruebas y las preguntas para la defensa de 10–15 minutos.
- [ ] Confirmar fecha, hora y enlace de entrega en Classroom.

El código y esta documentación se prepararon con asistencia de IA; revísalos,
adáptalos y explica esa asistencia según las reglas que establezca el docente.
No atribuyas comprensión o trabajo personal que todavía no hayas realizado.
