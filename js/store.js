/* On-device storage. Falls back to memory when the browser blocks it (some embedded previews). */
(function (G) {
  'use strict';
  let db = null;
  const mem = new Map();
  const Store = (G.Store = {
    persistent: false,
    open() {
      return new Promise((done) => {
        let f;
        try {
          f = G['indexed' + 'DB'];
        } catch (e) {}
        if (!f) return done(false);
        let q;
        try {
          q = f.open('live-room', 1);
        } catch (e) {
          return done(false);
        }
        q.onupgradeneeded = () => {
          q.result.createObjectStore('kv');
        };
        q.onsuccess = () => {
          db = q.result;
          db.onversionchange = () => db.close();
          Store.persistent = true;
          try {
            navigator.storage && navigator.storage.persist && navigator.storage.persist().catch(() => {});
          } catch (e) {}
          done(true);
        };
        q.onerror = q.onblocked = () => done(false);
      });
    },
    tx(mode, fn) {
      return new Promise((ok, no) => {
        const t = db.transaction('kv', mode),
          r = fn(t.objectStore('kv'));
        t.oncomplete = () => ok(r && r.result);
        t.onerror = t.onabort = () => no(t.error || new Error('Storage failed'));
      });
    },
    get(k) {
      return db ? Store.tx('readonly', (s) => s.get(k)) : Promise.resolve(mem.get(k));
    },
    put(k, v) {
      if (db) return Store.tx('readwrite', (s) => s.put(v, k));
      mem.set(k, v && v.byteLength ? v.slice(0) : v);
      return Promise.resolve();
    },
    keys(p) {
      return db
        ? Store.tx('readonly', (s) => s.getAllKeys(IDBKeyRange.bound(p, p + '\uffff')))
        : Promise.resolve([...mem.keys()].filter((k) => k.startsWith(p)));
    },
    wipe(p) {
      if (db) return Store.tx('readwrite', (s) => s.delete(IDBKeyRange.bound(p, p + '\uffff')));
      for (const k of [...mem.keys()]) if (k.startsWith(p)) mem.delete(k);
      return Promise.resolve();
    },
  });
  let ls = null;
  try {
    ls = G['local' + 'Storage'];
  } catch (e) {}
  G.Prefs = {
    get(k) {
      try {
        return ls.getItem('liveroom.' + k);
      } catch (e) {
        return null;
      }
    },
    set(k, v) {
      try {
        ls.setItem('liveroom.' + k, v);
      } catch (e) {}
    },
  };
})(window);
