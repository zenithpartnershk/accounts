// Tiny IndexedDB wrapper. Two stores: whole company documents, and small
// key/value settings (sync state, last opened company).

let dbp;

function db() {
  dbp ||= new Promise((resolve, reject) => {
    const req = indexedDB.open('ledger', 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore('companies', { keyPath: 'id' });
      req.result.createObjectStore('meta');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbp;
}

async function run(store, mode, fn) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const tx = d.transaction(store, mode);
    const req = fn(tx.objectStore(store));
    tx.oncomplete = () => resolve(req?.result);
    tx.onerror = tx.onabort = () => reject(tx.error);
  });
}

export const listCompanies = async () =>
  (await run('companies', 'readonly', (s) => s.getAll())).map(({ id, name, updatedAt, settings }) => ({ id, name, updatedAt, baseCurrency: settings.baseCurrency }));
export const getCompany = (id) => run('companies', 'readonly', (s) => s.get(id));
export const putCompany = (doc) => run('companies', 'readwrite', (s) => s.put(doc));
export const deleteCompany = (id) => run('companies', 'readwrite', (s) => s.delete(id));
export const getMeta = (key) => run('meta', 'readonly', (s) => s.get(key));
export const setMeta = (key, value) => run('meta', 'readwrite', (s) => s.put(value, key));
export const deleteMeta = (key) => run('meta', 'readwrite', (s) => s.delete(key));
