'use strict';

/*
 * Persistencia local de Vic's Vault (IndexedDB nativo, sin dependencias).
 * snapshots conserva catálogo y setlist; ratings conserva una fila por songId.
 * No usamos localStorage ni la caché HTTP para almacenar cambios pendientes.
 */
window.VaultDB = (() => {
  let connection;

  function open() {
    if (!connection) {
      connection = new Promise((resolve, reject) => {
        const request = indexedDB.open('VicsVaultDB', 1);
        request.onupgradeneeded = () => {
          const db = request.result;
          db.createObjectStore('snapshots');
          const ratings = db.createObjectStore('ratings', { keyPath: 'songId' });
          ratings.createIndex('status', 'status');
        };
        request.onsuccess = () => {
          const db = request.result;
          // Otra pestaña podrá actualizar el esquema sin quedar bloqueada.
          db.onversionchange = () => { db.close(); connection = undefined; };
          resolve(db);
        };
        request.onerror = () => { connection = undefined; reject(request.error); };
        request.onblocked = () => {
          reject(new Error('Cierra las otras pestañas para actualizar IndexedDB'));
        };
      });
    }
    return connection;
  }

  /*
   * Una petición put exitosa NO significa que la transacción esté confirmada.
   * Solo resolvemos en oncomplete: ante abort/error no anunciamos un guardado.
   * work y sus callbacks son síncronos para no dejar inactiva la transacción.
   */
  async function transaction(names, mode, work) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(names, mode);
      let result;
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(tx.error || new Error('No se pudo guardar en IndexedDB'));
      tx.onerror = () => {}; // El error aborta y se comunica mediante onabort.
      try {
        work(tx, (value) => { result = value; });
      } catch (error) {
        tx.abort();
        reject(error);
      }
    });
  }

  // Leemos primero los datos locales: el servidor puede estar apagado.
  function read() {
    return transaction(['snapshots', 'ratings'], 'readonly', (tx, done) => {
      const result = { albums: [], setlist: [], records: [] };
      const snapshots = tx.objectStore('snapshots');
      snapshots.get('albums').onsuccess = (e) => { result.albums = e.target.result || []; };
      snapshots.get('setlist').onsuccess = (e) => { result.setlist = e.target.result || []; };
      tx.objectStore('ratings').getAll().onsuccess = (e) => { result.records = e.target.result; };
      done(result);
    });
  }

  /*
   * Una descarga del servidor nunca pisa una edición pendiente/error.
   * Si se borró una calificación remotamente, quitamos solo su copia synced.
   * La lectura/comparación/escritura ocurre en la misma transacción.
   */
  function mergeRemote(albums, ratings, setlist, baseline) {
    return transaction(['snapshots', 'ratings'], 'readwrite', (tx) => {
      const snapshots = tx.objectStore('snapshots');
      snapshots.put(albums, 'albums');
      snapshots.get('setlist').onsuccess = (e) => {
        // Un GET iniciado antes de una acción online no debe revertirla.
        if (!baseline || JSON.stringify(e.target.result || []) === JSON.stringify(baseline.setlist)) {
          snapshots.put(setlist, 'setlist');
        }
      };
      const store = tx.objectStore('ratings');
      store.getAll().onsuccess = (e) => {
        const local = new Map(e.target.result.map((record) => [record.songId, record]));
        const before = new Map((baseline?.records || []).map((record) => [record.songId, record]));
        const unchanged = (songId) => !baseline ||
          (local.get(songId)?.version === before.get(songId)?.version &&
           (!before.has(songId) || before.get(songId).status === 'synced'));
        for (const record of local.values()) {
          if (record.status === 'synced' && unchanged(record.songId) && !Object.hasOwn(ratings, record.songId)) {
            store.delete(record.songId);
          }
        }
        for (const [songId, score] of Object.entries(ratings)) {
          const record = local.get(songId);
          if ((!record || record.status === 'synced') && unchanged(songId)) {
            store.put({ songId, score, status: 'synced', version: record?.version || 0, confirmedScore: score });
          }
        }
      };
    });
  }

  // El setlist mantiene su API online; esta copia permite consultarlo offline.
  function saveSetlist(ids) {
    return transaction(['snapshots'], 'readwrite', (tx) => {
      tx.objectStore('snapshots').put(ids, 'setlist');
    });
  }

  /*
   * CREATE y UPDATE comparten clave estable songId. Editar varias veces antes
   * del primer envío reemplaza el valor, no crea filas ni operaciones extra.
   * El toggle se calcula dentro de la transacción, incluso con clics rápidos.
   */
  function rate(songId, selectedScore) {
    return transaction(['ratings'], 'readwrite', (tx, done) => {
      const store = tx.objectStore('ratings');
      store.get(songId).onsuccess = (e) => {
        const previous = e.target.result;
        const score = previous?.score === selectedScore ? 0 : selectedScore;
        const record = {
          ...previous,
          songId,
          score,
          version: (previous?.version || 0) + 1,
          confirmedScore: previous?.confirmedScore || 0,
          status: 'pending',
          error: '',
          updatedAt: Date.now(),
        };
        // Si ya existe un envío incierto, no cambiamos su ID ni su contenido.
        // Primero confirmaremos ese envío y después mandaremos esta edición.
        store.put(record);
        done(record);
      };
    });
  }

  /*
   * Antes de tocar la red persistimos una fotografía inmutable del envío.
   * Después de cerrar la pestaña o perder una respuesta se reenvía EXACTAMENTE
   * la misma operación. Un UUID identifica el envío; songId identifica la fila.
   */
  function prepare(songId) {
    return transaction(['ratings'], 'readwrite', (tx, done) => {
      const store = tx.objectStore('ratings');
      store.get(songId).onsuccess = (e) => {
        const record = e.target.result;
        if (!record || record.status === 'synced') return;
        if (!record.operation) {
          record.operation = {
            id: crypto.randomUUID(),
            version: record.version,
            score: record.score,
            type: record.confirmedScore ? 'UPDATE' : 'CREATE',
          };
          store.put(record);
        }
        done({ songId, ...record.operation });
      };
    });
  }

  /*
   * Solo confirmamos la versión que el servidor reconoció. Si hubo una edición
   * durante fetch, conservamos su valor y sigue pending para el próximo envío.
   * Un fallo conserva la fotografía y permite reintentar sin duplicados.
   */
  function settle(songId, operation, error) {
    return transaction(['ratings'], 'readwrite', (tx) => {
      const store = tx.objectStore('ratings');
      store.get(songId).onsuccess = (e) => {
        const record = e.target.result;
        if (!record || record.operation?.id !== operation.id) return;
        if (error) {
          record.status = 'error';
          record.error = error;
        } else {
          record.confirmedScore = operation.score;
          delete record.operation;
          record.status = record.version === operation.version ? 'synced' : 'pending';
          record.error = '';
        }
        store.put(record);
      };
    });
  }

  return { open, read, mergeRemote, saveSetlist, rate, prepare, settle };
})();
