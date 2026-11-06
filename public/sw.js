console.log("Service Worker Cargado - Version 1");

self.addEventListener("install", function (evento) {
    console.log("Evento install del Service Worker");
    self.skipWaiting();
});

self.addEventListener("activate", (evento) => {
    console.log("Evento activate del Service Worker");
    evento.waitUntil(self.clients.claim());
});

self.addEventListener("fetch", (evento) => {
    // Passthrough simple para que quede registrado
    evento.respondWith(fetch(evento.request));
});
