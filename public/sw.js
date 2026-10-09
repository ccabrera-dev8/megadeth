console.log("Service Worker Cargado - Version 2");

self.addEventListener("install", function (evento) {

    /*
    Para qué se utilizará más adelante:

    - Preparar recursos de la nueva versión,
    - por ejemplo, parchear archivos
    */
    console.log("Evento install del Service Worker");

});


self.addEventListener("activate", (evento) => {

    /*
    Limpiar y ajustar recursos de versiones anteriores,
    por ejemplo, eliminar caches antiguas
    */
    console.log("Evento activate del Service Worker");

});


self.addEventListener("fetch", (evento) => {

    /**
     * El service worker observa las solicitudes mediante
     * el evento fetch que están en su ámbito,
     * pero todavía no modifica la respuesta hasta que maneje el cache storage
     *
     * Evento fetch vs Función Fetch
     * El primero escucha solicitudes dentro del service worker.
     * El segundo es una función de JavaScript para realizar solicitudes HTTP.
     *
     * Service Worker activo vs página controlada
     */
    console.log("Evento fetch: ", evento.request.url);

});
