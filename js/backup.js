// Sicherung, Wiederherstellung und Export der Wiederholungen für Anki.
import * as DB from './db.js';
import { msToAnkiDay } from './util.js';
import { State } from './scheduler.js';
import { mimeFor } from './importer.js';

const DATA_STORES = ['meta', 'decks', 'presets', 'notetypes', 'notes', 'cards', 'revlog'];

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

/**
 * Wiederholungen seit dem letzten Export als JSON – im Format von Ankis revlog,
 * plus aktueller Kartenzustand (für ein späteres Zurückspielen in Anki).
 */
export async function exportForAnki() {
  const since = (await DB.getMeta('ankiExportedUntil')) || 0;
  const entries = (await DB.getFrom('revlog', since + 1)).filter((e) => e.src === 'app');
  const crt = (await DB.getMeta('crt')) || 0;
  const settings = (await DB.getMeta('settings')) || {};
  const rollover = settings.rollover ?? 4;
  const cardIds = [...new Set(entries.map((e) => e.cid))];
  const cards = [];
  for (const id of cardIds) {
    const c = await DB.get('cards', id);
    if (!c) continue;
    const f = c.fsrs;
    const type = f.state === State.New ? 0 : f.state === State.Learning ? 1 : f.state === State.Review ? 2 : 3;
    cards.push({
      id: c.id,
      type,
      dueAt: f.dueAt,
      ankiDue: type === 2 && crt ? msToAnkiDay(crt, f.dueAt, rollover) : type === 1 || type === 3 ? Math.floor(f.dueAt / 1000) : null,
      ivl: type === 2 ? Math.round(f.scheduledDays) : 0,
      reps: f.reps,
      lapses: f.lapses,
      learningStep: f.learningStep,
      suspended: !!c.suspended,
      data: { s: +f.stability.toFixed(4), d: +f.difficulty.toFixed(3), lrt: f.lastReviewAt ? Math.floor(f.lastReviewAt / 1000) : undefined },
    });
  }
  const out = {
    format: 'karteikasten-anki-reviews',
    version: 1,
    exportedAt: Date.now(),
    collectionCrt: crt,
    rollover,
    revlog: entries.map(({ id, cid, ease, ivl, lastIvl, factor, time, type }) => ({ id, cid, ease, ivl, lastIvl, factor, time, type })),
    cards,
  };
  const until = entries.length ? entries.at(-1).id : since;
  return { blob: new Blob([JSON.stringify(out, null, 1)], { type: 'application/json' }), count: entries.length, cards: cards.length, until };
}

export async function markAnkiExported(until) {
  await DB.setMeta('ankiExportedUntil', until);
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
