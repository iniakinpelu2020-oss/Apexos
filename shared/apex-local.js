/* ApexOS shared offline layer.
 *
 * IndexedDB is the local-first copy of every suite collection. Each app keeps
 * its own object store, so one app can never stomp another's cache.
 *
 * The outbox holds writes made while the server was unreachable. A flush
 * replays them in order once the server answers; each replay gets a stable
 * `client_id` value so a repeated flush cannot create the same row twice.
 */
(function (global) {
  'use strict';

  var DB_NAME = 'apex-suite';
  var DB_VERSION = 1;
  var STORES = ['rooms', 'messages', 'posts', 'comments', 'transactions', 'files', 'users', 'outbox', 'kv'];
  var openPromise = null;

  function open() {
    if (openPromise) return openPromise;
    openPromise = new Promise(function (resolve, reject) {
      var request = global.indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = function () {
        var db = request.result;
        STORES.forEach(function (name) {
          if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, { keyPath: 'id' });
        });
      };
      request.onsuccess = function () { resolve(request.result); };
      request.onerror = function () { reject(request.error); };
    });
    return openPromise;
  }

  function run(store, mode, work) {
    return open().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(store, mode);
        var object = tx.objectStore(store);
        var result = work(object);
        tx.oncomplete = function () { resolve(result && result.result !== undefined ? result.result : result); };
        tx.onerror = function () { reject(tx.error); };
        tx.onabort = function () { reject(tx.error); };
      });
    });
  }

  function uid() {
    if (global.crypto && typeof global.crypto.randomUUID === 'function') return global.crypto.randomUUID();
    return 'local-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  }

  var Local = {
    uid: uid,

    put: function (store, record) {
      if (!record || !record.id) return Promise.resolve(null);
      return run(store, 'readwrite', function (object) { return object.put(record); }).then(function () { return record; });
    },

    putMany: function (store, records) {
      var list = Array.isArray(records) ? records : [];
      if (!list.length) return Promise.resolve([]);
      return run(store, 'readwrite', function (object) {
        list.forEach(function (record) { if (record && record.id) object.put(record); });
      }).then(function () { return list; });
    },

    all: function (store) {
      return run(store, 'readonly', function (object) { return object.getAll(); }).then(function (rows) {
        return Array.isArray(rows) ? rows : [];
      });
    },

    get: function (store, id) {
      return run(store, 'readonly', function (object) { return object.get(id); });
    },

    remove: function (store, id) {
      return run(store, 'readwrite', function (object) { return object.delete(id); });
    },

    clear: function (store) {
      return run(store, 'readwrite', function (object) { return object.clear(); });
    },

    kvGet: function (key, fallback) {
      return run('kv', 'readonly', function (object) { return object.get(key); }).then(function (row) {
        return row && row.value !== undefined ? row.value : fallback;
      });
    },

    kvSet: function (key, value) {
      return run('kv', 'readwrite', function (object) { return object.put({ id: key, value: value }); });
    },

    /* ---------- outbox ---------- */

    queue: function (operation) {
      var entry = {
        id: uid(),
        collection: operation.collection,
        method: operation.method || 'create',
        data: operation.data || {},
        client_id: operation.client_id || uid(),
        at: new Date().toISOString()
      };
      return run('outbox', 'readwrite', function (object) { return object.put(entry); }).then(function () { return entry; });
    },

    outbox: function () {
      return Local.all('outbox').then(function (rows) {
        return rows.sort(function (a, b) { return String(a.at).localeCompare(String(b.at)); });
      });
    },

    dequeue: function (id) {
      return run('outbox', 'readwrite', function (object) { return object.delete(id); });
    },

    /* Replay queued writes. Unreachable server leaves the queue untouched. */
    flush: function (send) {
      return Local.outbox().then(function (rows) {
        if (!rows.length) return { sent: 0, left: 0 };
        var chain = Promise.resolve();
        var sent = 0;
        rows.forEach(function (row) {
          chain = chain.then(function () {
            return send(row).then(function () {
              sent += 1;
              return Local.dequeue(row.id);
            }).catch(function (err) {
              if (err && err.offline) throw err;
              /* A rejected row (rule or validation) must not block the queue
                 for ever; drop it and let the app report the failure. */
              return Local.dequeue(row.id).then(function () {
                global.dispatchEvent(new CustomEvent('apex-outbox-rejected', { detail: { row: row, error: err } }));
              });
            });
          });
        });
        return chain.then(function () {
          return Local.outbox().then(function (left) { return { sent: sent, left: left.length }; });
        });
      }).catch(function (err) {
        return { sent: 0, left: 0, offline: true, error: err };
      });
    }
  };

  global.ApexLocal = Local;
})(typeof globalThis !== 'undefined' ? globalThis : window);
