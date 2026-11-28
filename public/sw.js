// Subir versión hace que las instalaciones existentes reciban los nuevos scripts.
const NOMBRE_CACHE = "megadeth-v4";

console.log("Service Worker Cargado - Version 4");

self.addEventListener("install", function (evento) {
    console.log("Evento install del Service Worker");
    evento.waitUntil(
        caches.open(NOMBRE_CACHE)
        .then(function (cache) {
            return cache.addAll([
                "/",
                "/index.html",
                "/css/style.css",
                "/js/app.js",
                "/js/db.js",
                "/js/sync.js",
                "/manifest.webmanifest",
                "/img/icons/icon-192.png",
                "/img/icons/icon-512.png"
            ].map(function (ruta) {
                // No reutilizar scripts antiguos de la caché HTTP al actualizar.
                return new Request(ruta, { cache: "reload" });
            }));
        })
        .then(function () {
            return self.skipWaiting();
        })
    );
});

self.addEventListener("activate", function (evento) {
    console.log("Evento activate del Service Worker");
    evento.waitUntil(
        caches.keys()
        .then(function (nombreCaches) {
            return Promise.all(
                nombreCaches.map(function (nombreCache) {
                    if (nombreCache.startsWith("megadeth-v") && nombreCache !== NOMBRE_CACHE) {
                        return caches.delete(nombreCache);
                    }
                })
            );
        })
        .then(function () {
            return self.clients.claim();
        })
    );
});

self.addEventListener("fetch", function (evento) {
    var requestURL = new URL(evento.request.url);
    if (evento.request.method !== "GET" || requestURL.origin !== self.location.origin) return;
    // Las lecturas de la app verifican red real. Sus datos offline viven en IDB,
    // no en una respuesta HTTP antigua que podría pisar modificaciones locales.
    if (evento.request.headers?.get("X-Vault-Network") === "1") return;
    var esAPI = requestURL.pathname.indexOf("/api/") === 0;

    function guardarRespuesta(respuesta) {
        if (respuesta.ok) {
            var copia = respuesta.clone();
            evento.waitUntil(
                caches.open(NOMBRE_CACHE)
                .then(function (cache) {
                    return cache.put(evento.request, copia);
                })
                .catch(function (error) {
                    console.warn("No se pudo actualizar la caché:", error);
                })
            );
        }
        return respuesta;
    }

    // APIs GET: red primero, si no hay red uso la cache (PUT/POST siempre red)
    if (esAPI) {
        if (evento.request.method !== "GET") return;
        console.log("Evento fetch (api): ", evento.request.url);
        evento.respondWith(
            fetch(evento.request)
            .then(guardarRespuesta)
            .catch(function () {
                return caches.match(evento.request).then(function (respuesta) {
                    return respuesta || Response.error();
                });
            })
        );
        return;
    }

    console.log("Evento fetch: ", evento.request.url);

    evento.respondWith(
        caches.match(evento.request).then(function (respuesta) {
            // Si está en cache la devuelvo, si no voy a la red
            return respuesta || fetch(evento.request).then(guardarRespuesta);
        })
    );
});
