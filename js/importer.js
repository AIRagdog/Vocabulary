// Import von Anki-Dateien (.apkg / .colpkg), alt (Schema 11) und neu (Schema 18, zstd).
import * as P from './proto.js';
import * as DB from './db.js';
import { ankiDayToMs, DAY } from './util.js';
import { DEFAULT_PRESET, State, newFsrs, statusFor, replayHistory } from './scheduler.js';

let sqlPromise = null;
function loadSql() {
  sqlPromise ??= globalThis.initSqlJs({ locateFile: (f) => 'lib/' + f });
  return sqlPromise;
}

const isZstd = (u8) => u8.length > 4 && u8[0] === 0x28 && u8[1] === 0xb5 && u8[2] === 0x2f && u8[3] === 0xfd;
const unz = (u8) => (isZstd(u8) ? globalThis.fzstd.decompress(u8) : u8);

const MIME = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml',
  bmp: 'image/bmp', avif: 'image/avif', mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', wav: 'audio/wav',
  ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg', flac: 'audio/flac', mp4: 'video/mp4', webm: 'video/webm',
  mov: 'video/quicktime', ttf: 'font/ttf', otf: 'font/otf', woff: 'font/woff', woff2: 'font/woff2', css: 'text/css',
  js: 'text/javascript', html: 'text/html',
};
export const mimeFor = (name) => MIME[name.split('.').pop().toLowerCase()] || 'application/octet-stream';

function each(db, sql, fn) {
  const st = db.prepare(sql);
  try {
    while (st.step()) fn(st.get());
  } finally {
    st.free();
  }
}

function hasTable(db, name) {
  let found = false;
  each(db, `select 1 from sqlite_master where type='table' and name='${name}'`, () => (found = true));
  return found;
}

const td = new TextDecoder();
const text = (v) => (v instanceof Uint8Array ? td.decode(v) : v == null ? '' : String(v));

/** Liest Voreinstellung aus Protobuf (Schema 18). */
function presetFromProto(id, name, blob) {
  const c = P.decode(blob);
  const p6 = P.floats(c, 6), p5 = P.floats(c, 5), p4 = P.floats(c, 3);
  const params = p6.length ? p6 : p5.length ? p5 : p4;
  const dr = P.float(c, 37, 0);
  return {
    id, name,
    newPerDay: P.num(c, 9, 0),
    revPerDay: P.num(c, 10, 0),
    learnSteps: P.floats(c, 1).map((x) => P.tidy(x)),
    relearnSteps: P.floats(c, 2).map((x) => P.tidy(x)),
    desiredRetention: dr > 0 ? P.tidy(dr, 3) : 0.9,
    maxIvl: P.num(c, 16, 0) || 36500,
    params: params.map((x) => P.tidy(x)),
    fuzz: true,
  };
}

/** Liest Voreinstellung aus JSON (Schema 11). */
function presetFromJson(c) {
  const params = c.fsrsParams6?.length ? c.fsrsParams6 : c.fsrsParams5?.length ? c.fsrsParams5 : c.fsrsWeights || [];
  return {
    id: Number(c.id), name: c.name,
    newPerDay: c.new?.perDay ?? 20,
    revPerDay: c.rev?.perDay ?? 200,
    learnSteps: c.new?.delays ?? [1, 10],
    relearnSteps: c.lapse?.delays ?? [10],
    desiredRetention: c.desiredRetention || 0.9,
    maxIvl: c.rev?.maxIvl || 36500,
    params: params.map((x) => P.tidy(x)),
    fuzz: true,
  };
}

/**
 * Importiert eine Datei. progress(text, anteil 0..1)
 * Karten/Notizen mit gleicher ID werden mit dem Stand aus der Datei überschrieben.
 */
export async function importPackage(file, progress = () => {}) {
  progress('Datei wird entpackt …', 0.02);
  const zip = await globalThis.JSZip.loadAsync(file);
  const pick = ['collection.anki21b', 'collection.anki21', 'collection.anki2'].find((n) => zip.file(n));
  if (!pick) throw new Error('In dieser Datei steckt keine Anki-Sammlung. Bitte eine .apkg- oder .colpkg-Datei wählen.');
  const colBytes = unz(await zip.file(pick).async('uint8array'));

  progress('Datenbank wird geöffnet …', 0.08);
  const SQL = await loadSql();
  let db = new SQL.Database(colBytes);
  // Anki nutzt eine eigene Sortierung „unicase“, die sql.js nicht kennt -> durch „nocase“ ersetzen.
  db.exec("PRAGMA writable_schema=ON; UPDATE sqlite_master SET sql = replace(sql, 'COLLATE unicase', 'COLLATE nocase') WHERE sql LIKE '%unicase%'; PRAGMA writable_schema=OFF;");
  const fixed = db.export();
  db.close();
  db = new SQL.Database(fixed);

  try {
    return await readCollection(db, zip, progress);
  } finally {
    db.close();
  }
}

async function readCollection(db, zip, progress) {
  let crt = 0, colConf = {}, legacy = null;
  each(db, 'select crt, conf, models, decks, dconf from col', (r) => {
    crt = r[0];
    try { colConf = JSON.parse(text(r[1]) || '{}'); } catch { colConf = {}; }
    legacy = { models: text(r[2]), decks: text(r[3]), dconf: text(r[4]) };
  });
  const modern = hasTable(db, 'notetypes');

  const settings = (await DB.getMeta('settings')) || {};
  let rollover = settings.rollover ?? 4;
  if (modern && hasTable(db, 'config')) {
    each(db, "select val from config where key='rollover'", (r) => {
      const v = Number(text(r[0]));
      if (Number.isFinite(v)) rollover = v;
    });
  } else if (Number.isFinite(colConf.rollover)) rollover = colConf.rollover;

  // ---------- Notiztypen, Stapel, Voreinstellungen ----------
  const notetypes = [], decks = [], presets = [];
  if (modern) {
    const nts = new Map();
    each(db, 'select id, name, config from notetypes', (r) => {
      const c = P.decode(r[2]);
      nts.set(r[0], { id: r[0], name: text(r[1]), kind: P.num(c, 1, 0), css: P.str(c, 3), fields: [], templates: [] });
    });
    each(db, 'select ntid, ord, name from fields order by ntid, ord', (r) => nts.get(r[0])?.fields.push(text(r[2])));
    each(db, 'select ntid, ord, name, config from templates order by ntid, ord', (r) => {
      const nt = nts.get(r[0]);
      if (!nt) return;
      const c = P.decode(r[3]);
      nt.templates.push({ ord: r[1], name: text(r[2]), qfmt: P.str(c, 1), afmt: P.str(c, 2) });
    });
    notetypes.push(...nts.values());
    each(db, 'select id, name, kind from decks', (r) => {
      const k = P.decode(r[2]);
      const normal = P.sub(k, 1);
      decks.push({
        id: r[0],
        name: text(r[1]).split('\x1f').join('::'),
        presetId: normal ? P.num(normal, 1, 1) || 1 : 1,
        desiredRetention: normal ? P.tidy(P.float(normal, 10, 0), 3) : 0,
        filtered: !normal,
      });
    });
    each(db, 'select id, name, config from deck_config', (r) => presets.push(presetFromProto(r[0], text(r[1]), r[2])));
  } else {
    const models = JSON.parse(legacy.models || '{}');
    for (const m of Object.values(models)) {
      notetypes.push({
        id: Number(m.id), name: m.name, kind: m.type || 0, css: m.css || '',
        fields: [...m.flds].sort((a, b) => a.ord - b.ord).map((f) => f.name),
        templates: [...m.tmpls].sort((a, b) => a.ord - b.ord).map((t) => ({ ord: t.ord, name: t.name, qfmt: t.qfmt, afmt: t.afmt })),
      });
    }
    for (const d of Object.values(JSON.parse(legacy.decks || '{}'))) {
      decks.push({ id: Number(d.id), name: d.name, presetId: Number(d.conf) || 1, desiredRetention: d.desiredRetention || 0, filtered: !!d.dyn });
    }
    for (const c of Object.values(JSON.parse(legacy.dconf || '{}'))) presets.push(presetFromJson(c));
  }

  // Gefilterte Stapel werden nicht übernommen – ihre Karten kehren in den Ursprungsstapel zurück.
  const realDecks = decks.filter((d) => !d.filtered);
  const existingPresets = new Map((await DB.getAll('presets')).map((p) => [p.id, p]));
  const presetMap = new Map(existingPresets);
  for (const p of presets) presetMap.set(p.id, p);
  if (!presetMap.has(1)) presetMap.set(1, { ...DEFAULT_PRESET });
  const deckMap = new Map((await DB.getAll('decks')).map((d) => [d.id, d]));
  for (const d of realDecks) {
    if (!presetMap.has(d.presetId)) d.presetId = 1;
    // in der App umbenannte/gruppierte Stapel behalten ihren Namen bei einem erneuten Import
    const prev = deckMap.get(d.id);
    if (prev?.renamed) {
      d.name = prev.name;
      d.renamed = true;
    }
    deckMap.set(d.id, d);
  }
  const presetForDeck = (did) => presetMap.get(deckMap.get(did)?.presetId) || presetMap.get(1);
  const drForDeck = (did) => deckMap.get(did)?.desiredRetention || presetForDeck(did).desiredRetention;

  // ---------- Notizen ----------
  progress('Notizen werden gelesen …', 0.15);
  const notes = [];
  each(db, 'select id, mid, tags, flds from notes', (r) => {
    notes.push({ id: r[0], mid: r[1], tags: text(r[2]).trim().split(/\s+/).filter(Boolean), flds: text(r[3]).split('\x1f') });
  });

  // ---------- Wiederholungsverlauf ----------
  progress('Lernverlauf wird gelesen …', 0.22);
  const revlog = [];
  const lastRev = new Map();
  const byCard = new Map();
  each(db, 'select id, cid, ease, ivl, lastIvl, factor, time, type from revlog order by id', (r) => {
    const e = { id: r[0], cid: r[1], ease: r[2], ivl: r[3], lastIvl: r[4], factor: r[5], time: r[6], type: r[7], src: 'anki' };
    revlog.push(e);
    if (e.ease >= 1 && e.type <= 3) lastRev.set(e.cid, e.id);
    if (!byCard.has(e.cid)) byCard.set(e.cid, []);
    byCard.get(e.cid).push(e);
  });

  // ---------- Karten ----------
  progress('Karten werden umgerechnet …', 0.3);
  const cards = [];
  const needReplay = [];
  each(db, 'select id, nid, did, ord, type, queue, due, ivl, reps, lapses, left, odue, odid, flags, data, mod from cards', (r) => {
    const [id, nid, did0, ord, type, queue, due0, ivl, reps, lapses, left, odue, odid, flags, dataRaw, ankiMod] = r;
    let data = {};
    try { data = JSON.parse(text(dataRaw) || '{}'); } catch { data = {}; }
    const did = odid ? odid : did0;
    const due = odid ? odue : due0;
    if (!deckMap.has(did)) deckMap.set(did, { id: did, name: `Stapel ${did}`, presetId: 1, desiredRetention: 0, filtered: false });
    const preset = presetForDeck(did);
    const card = { id, nid, did, ord, flags: flags & 7, suspended: queue === -1, newPos: 0, fsrs: newFsrs(), ankiMod };
    if (type === 0) {
      card.newPos = due;
      cards.push(card);
      return;
    }
    const state = type === 1 ? State.Learning : type === 2 ? State.Review : State.Relearning;
    let dueAt;
    if (type === 2) dueAt = ankiDayToMs(crt, due, rollover);
    else if (queue === 3 || due < 1e9) dueAt = ankiDayToMs(crt, due, rollover); // Lernkarte mit Tagesschritt
    else dueAt = due * 1000;
    const steps = ((state === State.Learning ? preset.learnSteps : preset.relearnSteps) || []).filter((m) => m > 0);
    let step = 0;
    if (state !== State.Review && steps.length) step = Math.min(steps.length - 1, Math.max(0, steps.length - (left % 1000)));
    let lastReviewAt = data.lrt ? data.lrt * 1000 : lastRev.get(id) ?? null;
    if (!lastReviewAt && type === 2) lastReviewAt = dueAt - Math.max(1, ivl) * DAY;
    card.newPos = data.pos ?? 0;
    card.fsrs = {
      stability: data.s ?? 0,
      difficulty: data.d ?? 0,
      state,
      scheduleStatus: statusFor(state),
      dueAt,
      lastReviewAt,
      reps,
      lapses,
      scheduledDays: type === 2 ? Math.max(1, ivl) : 0,
      learningStep: step,
    };
    if (!(data.s > 0 && data.d > 0)) needReplay.push(card);
    cards.push(card);
  });

  // Karten ohne FSRS-Zustand (Sammlung lief mit SM-2): aus dem Verlauf berechnen.
  for (let i = 0; i < needReplay.length; i++) {
    const card = needReplay[i];
    if (i % 200 === 0) progress(`FSRS-Werte aus Verlauf berechnen (${i}/${needReplay.length}) …`, 0.35 + 0.15 * (i / needReplay.length));
    const hist = byCard.get(card.id);
    const res = hist ? await replayHistory(hist, presetForDeck(card.did), drForDeck(card.did)) : null;
    if (res) {
      card.fsrs.stability = res.stability;
      card.fsrs.difficulty = res.difficulty;
      card.fsrs.lastReviewAt ??= res.lastReviewAt;
    } else {
      card.fsrs.stability = Math.max(0.5, card.fsrs.scheduledDays || 1);
      card.fsrs.difficulty = 5;
    }
  }

  // ---------- Abgleich mit dem Lernstand auf diesem Gerät ----------
  // Pro Karte gewinnt die neuere letzte Wiederholung. So gehen Fortschritte vom Handy bei einem
  // erneuten Import aus Anki nicht verloren, und was in Anki neuer ist, kommt aufs Handy.
  progress('Abgleich mit dem Lernstand auf diesem Gerät …', 0.5);
  const local = new Map((await DB.getAll('cards')).map((c) => [c.id, c]));
  let keptLocal = 0, fromAnki = 0, added = 0;
  for (let i = 0; i < cards.length; i++) {
    const card = cards[i];
    const loc = local.get(card.id);
    if (!loc) { added++; continue; }
    const fileLast = card.fsrs.lastReviewAt || 0;
    const locLast = loc.fsrs.lastReviewAt || 0;
    if (locLast > fileLast + 2000) {
      // auf dem Handy zuletzt gelernt -> Handy-Stand behalten (Notiz, Stapel usw. kommen trotzdem aus Anki)
      cards[i] = { ...card, fsrs: loc.fsrs, suspended: loc.suspended, buriedUntil: loc.buriedUntil, mod: loc.mod };
      keptLocal++;
    } else {
      // in Anki neuer oder gleich -> Anki-Stand. Sperren/Zurückstellen auf dem Handy, das jünger ist
      // als Ankis letzte Änderung an der Karte, bleibt erhalten.
      if (loc.mod && loc.mod > (card.ankiMod || 0) * 1000) {
        card.suspended = loc.suspended;
        card.buriedUntil = loc.buriedUntil;
        card.mod = loc.mod;
      }
      fromAnki++;
    }
  }

  // ---------- Medien ----------
  progress('Medien werden gelesen …', 0.5);
  const mediaEntries = []; // [zipName, realName]
  const mf = zip.file('media');
  if (mf) {
    const raw = await mf.async('uint8array');
    if (isZstd(raw)) {
      const msg = P.decode(unz(raw));
      P.subs(msg, 1).forEach((e, i) => {
        const legacyName = e.get(255) ? String(P.num(e, 255)) : null;
        mediaEntries.push([legacyName ?? String(i), P.str(e, 1)]);
      });
    } else {
      const map = JSON.parse(td.decode(raw) || '{}');
      for (const [k, v] of Object.entries(map)) mediaEntries.push([k, v]);
    }
  }

  // ---------- Speichern ----------
  progress('Wird gespeichert …', 0.55);
  await DB.putMany('presets', [...presetMap.values()]);
  await DB.putMany('decks', [...deckMap.values()]);
  await DB.putMany('notetypes', notetypes);
  await DB.putMany('notes', notes, 2000, (n, t) => progress(`Notizen speichern (${n}/${t}) …`, 0.55 + 0.1 * (n / t)));
  await DB.putMany('cards', cards, 2000, (n, t) => progress(`Karten speichern (${n}/${t}) …`, 0.65 + 0.1 * (n / t)));
  await DB.putMany('revlog', revlog, 5000, (n, t) => progress(`Verlauf speichern (${n}/${t}) …`, 0.75 + 0.05 * (n / t)));

  let mediaCount = 0, mediaBytes = 0;
  for (let i = 0; i < mediaEntries.length; i += 25) {
    const chunk = [];
    for (const [zipName, name] of mediaEntries.slice(i, i + 25)) {
      const f = zip.file(zipName);
      if (!f || !name) continue;
      const bytes = unz(await f.async('uint8array'));
      mediaBytes += bytes.length;
      chunk.push({ name: name.normalize('NFC'), blob: new Blob([bytes], { type: mimeFor(name) }) });
    }
    await DB.putMany('media', chunk);
    mediaCount += chunk.length;
    progress(`Medien speichern (${mediaCount}/${mediaEntries.length}) …`, 0.8 + 0.18 * (mediaCount / Math.max(1, mediaEntries.length)));
  }

  await DB.setMeta('settings', { ...settings, rollover });
  await DB.setMeta('lastImport', { at: Date.now(), crt, cards: cards.length });
  if (!(await DB.getMeta('crt'))) await DB.setMeta('crt', crt);
  progress('Fertig', 1);
  return {
    notes: notes.length,
    cards: cards.length,
    decks: realDecks.filter((d) => d.id !== 1 || cards.some((c) => c.did === 1)).length,
    media: mediaCount,
    mediaBytes,
    revlog: revlog.length,
    replayed: needReplay.length,
    keptLocal,
    fromAnki,
    added,
    presets: presets.length,
  };
}
