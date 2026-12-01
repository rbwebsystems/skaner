// IndexedDB-də səhifələri saxlamaq (səhifə yenilənəndə itməsin)

const DB = 'scanner-db', STORE = 'pages';
let dbp;

function db() {
  if (!dbp) {
    dbp = new Promise((res, rej) => {
      const r = indexedDB.open(DB, 1);
      r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: 'id' });
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
  }
  return dbp;
}

async function tx(mode, fn) {
  const d = await db();
  return new Promise((res, rej) => {
    const t = d.transaction(STORE, mode);
    const out = fn(t.objectStore(STORE));
    t.oncomplete = () => res(out && 'result' in out ? out.result : undefined);
    t.onerror = () => rej(t.error);
  });
}

export const store = {
  all: () => tx('readonly', s => s.getAll()),
  put: (p) => tx('readwrite', s => s.put(p)),
  del: (id) => tx('readwrite', s => s.delete(id)),
  clear: () => tx('readwrite', s => s.clear()),
};
