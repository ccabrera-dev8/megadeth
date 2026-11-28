'use strict';

/*
 * Sincronización mientras la app está abierta. No requiere Background Sync.
 * navigator.onLine es solo una pista: un backend apagado también es un error.
 */
window.VaultSync = (() => {
  let running;
  let timer;
  let attempts = 0;
  let message = 'Datos locales';

  // El evento desacopla IndexedDB/red de la interfaz y permite actualizar estados.
  function notify() {
    window.dispatchEvent(new CustomEvent('vault-sync', {
      detail: { running: Boolean(running), message },
    }));
  }

  // Abortamos peticiones colgadas; no marcamos synced por un simple evento online.
  async function send(operation) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    try {
      const response = await fetch(`/api/ratings/${encodeURIComponent(operation.songId)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'X-Vault-Network': '1' },
        cache: 'no-store',
        signal: controller.signal,
        body: JSON.stringify({ score: operation.score, operationId: operation.id }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
      // Una página HTML, un JSON incompleto o una respuesta ajena no son un ACK.
      if (!data.ok || data.operationId !== operation.id ||
          data.songId !== operation.songId || data.score !== operation.score) {
        throw new Error('Confirmación del servidor inválida');
      }
    } finally {
      clearTimeout(timeout);
    }
  }

  async function process() {
    // Web Locks evita que dos pestañas envíen versiones distintas a la vez.
    // Sin esta API, el bloqueo running y la idempotencia aún evitan duplicados.
    const work = async () => {
      let failed = false;
      let completed = 0;
      const { records } = await VaultDB.read();
      for (const record of records.filter((item) => item.status !== 'synced')) {
        // Procesamos también una edición hecha mientras se esperaba el ACK.
        // Un límite evita acaparar el hilo si el usuario edita continuamente.
        for (let turn = 0; turn < 10; turn++) {
          const operation = await VaultDB.prepare(record.songId);
          if (!operation) break;
          try {
            await send(operation);
          } catch (error) {
            failed = true;
            const reason = error.name === 'AbortError' ? 'Tiempo de espera agotado' : error.message;
            await VaultDB.settle(record.songId, operation, reason);
            message = `No se pudo sincronizar: ${reason}. Tus cambios siguen guardados.`;
            notify();
            break;
          }
          // Si falla IndexedDB al confirmar, la operación permanece reenviable.
          await VaultDB.settle(record.songId, operation);
          completed++;
          notify();
        }
      }
      const remaining = (await VaultDB.read()).records.filter((item) => item.status !== 'synced').length;
      if (!failed) {
        message = remaining ? `${remaining} cambios pendientes` :
          completed ? 'Sincronización confirmada por el servidor' : 'Sin cambios pendientes';
      }
      return remaining;
    };
    return navigator.locks
      ? navigator.locks.request('vics-vault-sync', work)
      : work();
  }

  /*
   * Solo hay un ciclo por pestaña. Los reintentos esperan 2, 4, 8... hasta 30 s,
   * con un máximo de cinco automáticos. El botón siempre permite otro intento.
   */
  function sync(manual = false) {
    if (running) return running;
    clearTimeout(timer);
    if (manual) attempts = 0;
    // Sin red conocida, conservar pending es suficiente; online disparará el envío.
    // Cuando onLine es true de todas formas verificamos la respuesta del backend.
    if (navigator.onLine === false) {
      message = 'Sin conexión. Los cambios siguen pendientes en este navegador.';
      notify();
      return Promise.resolve();
    }
    message = 'Sincronizando…';
    running = Promise.resolve().then(process).catch((error) => {
      message = `Error local: ${error.message}. Reintenta la sincronización.`;
      return 1;
    }).then((remaining) => {
      if (remaining && attempts < 5) {
        timer = setTimeout(() => sync(), Math.min(2000 * (2 ** attempts++), 30000));
      } else if (!remaining) {
        attempts = 0;
      }
    }).finally(() => {
      running = undefined;
      notify();
    });
    notify();
    return running;
  }

  // Volver a la pestaña también detecta un servidor reiniciado sin evento online.
  function start() {
    window.addEventListener('online', () => sync(true));
    window.addEventListener('offline', () => {
      message = 'Sin conexión. Los cambios se guardan en este navegador.';
      notify();
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') sync(true);
    });
    // La señal online no cambia al apagar/encender localhost: revisamos pendientes.
    setInterval(() => {
      VaultDB.read().then(({ records }) => {
        if (attempts < 5 && records.some((record) => record.status !== 'synced')) sync();
      }).catch(() => {});
    }, 30000);
    return sync();
  }

  return { sync, start };
})();
