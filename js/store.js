// IndexedDB: sənədlər (docs) və səhifələr (pages). Hər səhifə bir sənədə aiddir (docId).

const DB = 'scanner-db', VERSION = 2;
let dbp;

function db() {
  if (!dbp) {
    dbp = new Promise((res, rej) => {
      const r = indexedDB.open(DB, VERSION);
      r.onupgradeneeded = () => {
        const d = r.result;
        if (!d.objectStoreNames.contains('pages')) d.createObjectStore('pages', { keyPath: 'id' });
        if (!d.objectStoreNames.contains('docs')) d.createObjectStore('docs', { keyPath: 'id' });
      };
      r.onsuccess = () => {
        const d = r.result;
        // Başqa açıq nüsxə (köhnə versiya) bazanı yeniləmək istəsə — bağla ki, onu bloklamasın
        d.onversionchange = () => { d.close(); location.reload(); };
        res(d);
      };
      r.onerror = () => rej(r.error);
      // Köhnə versiya hələ açıqdırsa (məs. başqa pəncərədə) — istifadəçiyə de, sonsuz gözləmə olmasın
      r.onblocked = () => alert('Tətbiqin köhnə versiyası başqa pəncərədə açıqdır. Onu bağlayıb yenidən açın.');
    });
  }
  return dbp;
}

async function tx(name, mode, fn) {
  const d = await db();
  return new Promise((res, rej) => {
    const t = d.transaction(name, mode);
    const out = fn(t.objectStore(name));
    t.oncomplete = () => res(out && 'result' in out ? out.result : undefined);
    t.onerror = () => rej(t.error);
  });
}

export const store = {
  all: () => tx('pages', 'readonly', s => s.getAll()),
  put: (p) => tx('pages', 'readwrite', s => s.put(p)),
  del: (id) => tx('pages', 'readwrite', s => s.delete(id)),
  clear: () => tx('pages', 'readwrite', s => s.clear()),
  docs: () => tx('docs', 'readonly', s => s.getAll()),
  putDoc: (d) => tx('docs', 'readwrite', s => s.put(d)),
  delDoc: (id) => tx('docs', 'readwrite', s => s.delete(id)),
};
