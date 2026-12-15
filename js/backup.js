// Sicherung, Wiederherstellung und Export der Wiederholungen für Anki.
import * as DB from './db.js';
import { State } from './scheduler.js';
import { mimeFor } from './importer.js';
import { col, presetFor } from './collection.js';

const DATA_STORES = ['meta', 'decks', 'presets', 'notetypes', 'notes', 'cards', 'revlog', 'marked'];

export async function makeBackup({ withMedia = true } = {}, progress = () => {}) {
  const zip = new globalThis.JSZip();
  const data = { format: 'karteikasten-backup', version: 1, createdAt: Date.now() };
  for (const s of DATA_STORES) {
    progress(`Sichere ${s} …`);
    data[s] = await DB.getAll(s);
  }
  zip.file('karteikasten.json', JSON.stringify(data), { compression: 'DEFLATE' });
  if (withMedia) {
    const names = await DB.getAllKeys('media');
    let i = 0;
    for (const name of names) {
      const row = await DB.get('media', name);
      zip.file('media/' + encodeURIComponent(name), row.blob, { compression: 'STORE' });
      if (++i % 50 === 0) progress(`Medien ${i}/${names.length} …`);
    }
  }
  progress('Datei wird erstellt …');
  return zip.generateAsync({ type: 'blob', mimeType: 'application/zip' });
}

export async function restoreBackup(file, progress = () => {}) {
  progress('Sicherung wird gelesen …');
  const zip = await globalThis.JSZip.loadAsync(file);
  const json = zip.file('karteikasten.json');
  if (!json) throw new Error('Das ist keine Karteikasten-Sicherung.');
  const data = JSON.parse(await json.async('string'));
  if (data.format !== 'karteikasten-backup') throw new Error('Unbekanntes Sicherungsformat.');
  progress('Alte Daten werden ersetzt …');
  await DB.clearAll();
  for (const s of DATA_STORES) {
    progress(`Stelle ${s} wieder her …`);
    await DB.putMany(s, data[s] || []);
  }
  const media = zip.folder('media');
  const files = [];
  media.forEach((path, f) => files.push([path, f]));
  for (let i = 0; i < files.length; i += 25) {
    const chunk = [];
    for (const [path, f] of files.slice(i, i + 25)) {
      const name = decodeURIComponent(path);
      chunk.push({ name, blob: new Blob([await f.async('uint8array')], { type: mimeFor(name) }) });
    }
    await DB.putMany('media', chunk);
    progress(`Medien ${Math.min(files.length, i + 25)}/${files.length} …`);
  }
}

/** Wiederholungen vom Handy, die (soweit die App weiß) noch nicht in Anki angekommen sind. */
export async function pendingForAnki() {
  return DB.getByIndex('revlog', 'src', 'app');
}

/**
 * Export für das Anki-Add-on „Karteikasten-Import“ (Format v2):
 * - revlog: alle Wiederholungen vom Handy im Format von Ankis revlog-Tabelle.
 *   Kommt ein Eintrag später mit einem Anki-Import zurück, ersetzt ihn die App durch Ankis Version
 *   (gleiche ID) – damit fällt er aus künftigen Exporten heraus. Doppelte Einträge erkennt das Add-on.
 * - cards: aktueller Stand jeder betroffenen Karte; das Add-on übernimmt ihn nur, wenn die letzte
 *   Wiederholung auf dem Handy neuer ist als die letzte in Anki.
 */
export async function exportForAnki() {
  const entries = (await pendingForAnki()).sort((a, b) => a.id - b.id);
  const lastImport = (await DB.getMeta('lastImport'))?.at || 0;
  const ids = new Set(entries.map((e) => e.cid));
  for (const c of await DB.getAll('cards')) if (c.mod && c.mod > lastImport) ids.add(c.id);
  const cards = [];
  for (const id of ids) {
    const c = col.cards.get(id) || (await DB.get('cards', id));
    if (!c) continue;
    const f = c.fsrs;
    const p = presetFor(c.did);
    const steps = ((f.state === State.Relearning ? p.relearnSteps : p.learnSteps) || []).filter((m) => m > 0);
    cards.push({
      id: c.id,
      state: f.state, // 0 neu, 1 lernend, 2 Wiederholung, 3 wiederlernend
      dueAt: f.dueAt,
      scheduledDays: f.scheduledDays,
      learningStep: f.learningStep,
      remainingSteps: f.state === State.Learning || f.state === State.Relearning ? Math.max(1, steps.length - f.learningStep) : 0,
      reps: f.reps,
      lapses: f.lapses,
      stability: +f.stability.toFixed(4),
      difficulty: +f.difficulty.toFixed(4),
      lastReviewAt: f.lastReviewAt,
      suspended: !!c.suspended,
      mod: c.mod || 0,
    });
  }
  const out = {
    format: 'karteikasten-anki-reviews',
    version: 2,
    exportedAt: Date.now(),
    revlog: entries.map(({ id, cid, ease, ivl, lastIvl, factor, time, type }) => ({ id, cid, ease, ivl, lastIvl, factor, time, type })),
    cards,
  };
  return { blob: new Blob([JSON.stringify(out)], { type: 'application/json' }), count: entries.length, cards: cards.length };
}

/** Datei speichern: auf dem iPhone über das Teilen-Menü („In Dateien sichern“), sonst als Download. */
export async function saveFile(blob, filename) {
  const file = new File([blob], filename, { type: blob.type || 'application/octet-stream' });
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: filename });
      return true;
    } catch (e) {
      if (e.name === 'AbortError') return false;
    }
  }
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement('a'), { href: url, download: filename });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return true;
}
