// Kleine IndexedDB-Hülle. Alle Daten bleiben lokal auf dem Gerät.
const DB_NAME = 'karteikasten';
// 2: Index „src“ im Verlauf (Wiederholungen vom Handy schnell finden)
// 3: „marked“ – für Claude gemerkte Karten (Textfassung, unabhängig vom Anki-Import)
const DB_VERSION = 3;
export const STORES = ['meta', 'decks', 'presets', 'notetypes', 'notes', 'cards', 'revlog', 'media', 'marked'];

let dbPromise = null;

export function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      const mk = (name, keyPath, indexes = []) => {
        if (db.objectStoreNames.contains(name)) return;
        const s = db.createObjectStore(name, { keyPath });
        for (const [idx, path] of indexes) s.createIndex(idx, path);
      };
      mk('meta', 'key');
      mk('decks', 'id');
      mk('presets', 'id');
      mk('notetypes', 'id');
      mk('notes', 'id');
      mk('cards', 'id', [['nid', 'nid']]);
      mk('revlog', 'id', [['cid', 'cid'], ['src', 'src']]);
      mk('media', 'name');
      mk('marked', 'cid');
      // bestehende Datenbank aus Version 1 nachrüsten
      const rev = req.transaction.objectStore('revlog');
      if (!rev.indexNames.contains('src')) rev.createIndex('src', 'src');
    };
    req.onsuccess = () => {
      const db = req.result;
      // Eine neuere App-Version (anderer Tab) will die Datenbank erweitern: freigeben und neu laden
      db.onversionchange = () => { db.close(); location.reload(); };
      resolve(db);
    };
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('Datenbank ist blockiert – bitte andere Tabs der App schließen.'));
  });
  return dbPromise;
}

function done(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('Transaktion abgebrochen'));
  });
}

function wrap(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function get(store, key) {
  const db = await openDB();
  return wrap(db.transaction(store).objectStore(store).get(key));
}

export async function getAll(store) {
  const db = await openDB();
  return wrap(db.transaction(store).objectStore(store).getAll());
}

export async function getAllKeys(store) {
  const db = await openDB();
  return wrap(db.transaction(store).objectStore(store).getAllKeys());
}

export async function count(store) {
  const db = await openDB();
  return wrap(db.transaction(store).objectStore(store).count());
}

export async function getByIndex(store, index, value) {
  const db = await openDB();
  return wrap(db.transaction(store).objectStore(store).index(index).getAll(value));
}

/** Alle Einträge ab einem Schlüssel (z. B. Wiederholungen seit Tagesbeginn). */
export async function getFrom(store, lowerKey) {
  const db = await openDB();
  return wrap(db.transaction(store).objectStore(store).getAll(IDBKeyRange.lowerBound(lowerKey)));
}

export async function put(store, value) {
  const db = await openDB();
  const tx = db.transaction(store, 'readwrite');
  tx.objectStore(store).put(value);
  return done(tx);
}

/** Schreibt viele Einträge in Blöcken, damit Safari nicht an einer Riesen-Transaktion erstickt. */
export async function putMany(store, values, chunk = 2000, onProgress) {
  const db = await openDB();
  for (let i = 0; i < values.length; i += chunk) {
    const tx = db.transaction(store, 'readwrite');
    const s = tx.objectStore(store);
    for (const v of values.slice(i, i + chunk)) s.put(v);
    await done(tx);
    onProgress?.(Math.min(values.length, i + chunk), values.length);
  }
}

export async function del(store, key) {
  const db = await openDB();
  const tx = db.transaction(store, 'readwrite');
  tx.objectStore(store).delete(key);
  return done(tx);
}

/** Mehrere Änderungen atomar: ops = [{store, put?: value, del?: key}] */
export async function batch(ops) {
  const db = await openDB();
  const names = [...new Set(ops.map((o) => o.store))];
  const tx = db.transaction(names, 'readwrite');
  for (const o of ops) {
    const s = tx.objectStore(o.store);
    if ('put' in o) s.put(o.put);
    else if ('del' in o) s.delete(o.del);
  }
  return done(tx);
}

export async function clearAll() {
  const db = await openDB();
  const tx = db.transaction(STORES, 'readwrite');
  for (const s of STORES) tx.objectStore(s).clear();
  return done(tx);
}

export async function getMeta(key, fallback = null) {
  const row = await get('meta', key);
  return row ? row.value : fallback;
}

export async function setMeta(key, value) {
  return put('meta', { key, value });
}
