const NOMBRE_CACHE = "megadeth-v3";

console.log("Service Worker Cargado - Version 3");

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
                "/manifest.webmanifest",
                "/img/icons/icon-192.png",
                "/img/icons/icon-512.png",
                "/api/albums",
                "/api/ratings",
                "/api/setlist"
            ]);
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
