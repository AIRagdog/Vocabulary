// Sammlung im Arbeitsspeicher: Stapel, Voreinstellungen, Karten, Tageszähler und Lernsitzung.
import * as DB from './db.js';
import { dayStart, nextDayStart, DAY, MIN } from './util.js';
import { State, DEFAULT_PRESET, answer as fsrsAnswer } from './scheduler.js';

export const DEFAULT_SETTINGS = { rollover: 4, learnAheadMin: 20, autoplay: true, showIntervals: true, cardZoom: 100 };

export const col = {
  decks: new Map(),
  presets: new Map(),
  notetypes: new Map(),
  cards: new Map(),
  settings: { ...DEFAULT_SETTINGS },
  today: { start: 0, next: 0, newByDeck: new Map(), revByDeck: new Map(), count: 0, timeMs: 0 },
  tree: null,
};

export async function loadCollection() {
  const [decks, presets, nts, cards, settings] = await Promise.all([
    DB.getAll('decks'), DB.getAll('presets'), DB.getAll('notetypes'), DB.getAll('cards'), DB.getMeta('settings'),
  ]);
  col.decks = new Map(decks.map((d) => [d.id, d]));
  col.presets = new Map(presets.map((p) => [p.id, p]));
  if (!col.presets.has(1)) col.presets.set(1, { ...DEFAULT_PRESET });
  col.notetypes = new Map(nts.map((n) => [n.id, n]));
  col.cards = new Map(cards.map((c) => [c.id, c]));
  col.settings = { ...DEFAULT_SETTINGS, ...(settings || {}) };
  col.tree = null;
  await refreshToday(true);
}

export const hasCards = () => col.cards.size > 0;

// ---------------------------------------------------------------- Tageszähler
export async function refreshToday(force = false) {
  const now = Date.now();
  const start = dayStart(now, col.settings.rollover);
  if (!force && start === col.today.start) return false;
  const t = { start, next: nextDayStart(now, col.settings.rollover), newByDeck: new Map(), revByDeck: new Map(), count: 0, timeMs: 0 };
  for (const e of await DB.getFrom('revlog', start)) {
    if (!(e.ease >= 1)) continue;
    const card = col.cards.get(e.cid);
    t.count++;
    t.timeMs += e.time || 0;
    if (!card) continue;
    if (e.type === 0 && e.lastIvl === 0) t.newByDeck.set(card.did, (t.newByDeck.get(card.did) || 0) + 1);
    else if (e.type === 1) t.revByDeck.set(card.did, (t.revByDeck.get(card.did) || 0) + 1);
  }
  col.today = t;
  return true;
}

// ---------------------------------------------------------------- Stapelbaum
// stabile negative ID für Gruppen, die nur als Pfad existieren (z. B. „Englisch“ bei „Englisch::Kapitel 1“)
const virtualId = (name) => {
  let x = 0;
  for (const ch of name.toLowerCase()) x = (Math.imul(x, 31) + ch.codePointAt(0)) | 0;
  return -(Math.abs(x) + 2);
};

export function deckTree() {
  if (col.tree) return col.tree;
  for (const [id, d] of col.decks) if (d.virtual) col.decks.delete(id);
  const byName = new Map();
  for (const d of col.decks.values()) byName.set(d.name, d);
  // fehlende Elternstapel als reine Gruppe ergänzen (nur im Speicher, nicht in der Datenbank)
  for (const d of [...col.decks.values()]) {
    const parts = d.name.split('::');
    for (let i = 1; i < parts.length; i++) {
      const name = parts.slice(0, i).join('::');
      if (byName.has(name)) continue;
      const v = { id: virtualId(name), name, presetId: d.presetId, desiredRetention: 0, filtered: false, virtual: true };
      byName.set(name, v);
      col.decks.set(v.id, v);
    }
  }
  const children = new Map();
  const roots = [];
  const sorted = [...col.decks.values()].sort((a, b) => a.name.localeCompare(b.name, 'de', { sensitivity: 'base' }));
  for (const d of sorted) {
    const parentName = d.name.split('::').slice(0, -1).join('::');
    const parent = parentName ? byName.get(parentName) : null;
    if (parent) {
      if (!children.has(parent.id)) children.set(parent.id, []);
      children.get(parent.id).push(d);
    } else roots.push(d);
  }
  col.tree = { roots, children };
  return col.tree;
}

export const childrenOf = (id) => deckTree().children.get(id) || [];

export function subtreeIds(id) {
  const out = [id];
  for (const c of childrenOf(id)) out.push(...subtreeIds(c.id));
  return out;
}

export const presetFor = (did) => col.presets.get(col.decks.get(did)?.presetId) || col.presets.get(1);
export const drFor = (did) => col.decks.get(did)?.desiredRetention || presetFor(did).desiredRetention || 0.9;

function doneToday(deckId, kind) {
  const map = kind === 'new' ? col.today.newByDeck : col.today.revByDeck;
  let n = 0;
  for (const id of subtreeIds(deckId)) n += map.get(id) || 0;
  return n;
}

export function limitLeft(deckId, kind) {
  const p = presetFor(deckId);
  const perDay = kind === 'new' ? p.newPerDay : p.revPerDay;
  return Math.max(0, perDay - doneToday(deckId, kind));
}

// stabile Zufallsreihenfolge pro Tag (wie Ankis „Fälligkeit, dann zufällig“)
const hash = (id, seed) => {
  let x = (id ^ seed) >>> 0;
  x = Math.imul(x ^ (x >>> 16), 0x45d9f3b);
  x = Math.imul(x ^ (x >>> 16), 0x45d9f3b);
  return (x ^ (x >>> 16)) >>> 0;
};

/** Karten nach Stapel einsortieren (neu / fällig / Lernen heute). */
export function buckets(now = Date.now()) {
  const next = col.today.next;
  const seed = Math.floor(col.today.start / DAY);
  const b = new Map();
  for (const c of col.cards.values()) {
    if (c.suspended || (c.buriedUntil && c.buriedUntil > now)) continue;
    let x = b.get(c.did);
    if (!x) b.set(c.did, (x = { new: [], rev: [], lrn: [] }));
    const s = c.fsrs.state;
    if (s === State.New) x.new.push(c);
    else if (c.fsrs.dueAt < next) (s === State.Review ? x.rev : x.lrn).push(c);
  }
  const dayOf = (c) => Math.floor((c.fsrs.dueAt - col.today.start) / DAY);
  for (const x of b.values()) {
    x.new.sort((a, b2) => a.newPos - b2.newPos || a.nid - b2.nid || a.ord - b2.ord);
    x.rev.sort((a, b2) => dayOf(a) - dayOf(b2) || hash(a.id, seed) - hash(b2.id, seed));
    x.lrn.sort((a, b2) => a.fsrs.dueAt - b2.fsrs.dueAt);
  }
  return b;
}

function gather(deckId, kind, cap, b) {
  cap = Math.min(cap, kind === 'lrn' ? Infinity : limitLeft(deckId, kind));
  const out = [];
  for (const c of b.get(deckId)?.[kind] || []) {
    if (out.length >= cap) break;
    out.push(c);
  }
  for (const ch of childrenOf(deckId)) {
    if (out.length >= cap) break;
    out.push(...gather(ch.id, kind, cap - out.length, b));
  }
  return out;
}

/** Zahlen wie in Ankis Stapelliste (Neu / Lernen / Fällig), mit Tageslimits. */
export function deckCounts(deckId, b = buckets()) {
  const rev = gather(deckId, 'rev', Infinity, b);
  const lrn = gather(deckId, 'lrn', Infinity, b);
  const newCap = Math.max(0, limitLeft(deckId, 'rev') - rev.length); // Anki: Wiederholungslimit begrenzt auch neue Karten
  const nw = gather(deckId, 'new', newCap, b);
  return { new: nw.length, lrn: lrn.length, rev: rev.length };
}

// ---------------------------------------------------------------- Lernsitzung
let lastRevId = 0;
const nextRevId = () => {
  let id = Date.now();
  if (id <= lastRevId) id = lastRevId + 1;
  lastRevId = id;
  return id;
};

export class Session {
  constructor(deckId) {
    this.deckId = deckId;
    this.undoStack = [];
    this.lastId = null;
    this.sinceNew = 0;
    this.done = 0;
    this.build();
  }

  build() {
    const b = buckets();
    this.ids = new Set(subtreeIds(this.deckId));
    const byDay = (c) => Math.floor((c.fsrs.dueAt - col.today.start) / DAY);
    this.rev = gather(this.deckId, 'rev', Infinity, b).sort((a, c) => byDay(a) - byDay(c));
    this.new = gather(this.deckId, 'new', Math.max(0, limitLeft(this.deckId, 'rev') - this.rev.length), b);
    this.day = col.today.start;
  }

  learning(now = Date.now()) {
    const out = [];
    for (const c of col.cards.values()) {
      const s = c.fsrs.state;
      if ((s === State.Learning || s === State.Relearning) && !c.suspended && this.ids.has(c.did)
        && c.fsrs.dueAt < col.today.next && !(c.buriedUntil > now)) out.push(c);
    }
    return out.sort((a, b) => a.fsrs.dueAt - b.fsrs.dueAt);
  }

  counts(now = Date.now()) {
    const ahead = now + col.settings.learnAheadMin * MIN;
    return { new: this.new.length, lrn: this.learning(now).filter((c) => c.fsrs.dueAt <= ahead).length, rev: this.rev.length };
  }

  async next(now = Date.now()) {
    if (await refreshToday()) this.build();
    const lrn = this.learning(now);
    const avoidRepeat = (list) => list.find((c) => c.id !== this.lastId) || null;
    const dueNow = lrn.filter((c) => c.fsrs.dueAt <= now);
    let c = avoidRepeat(dueNow);
    if (c) return c;
    if (this.rev.length || this.new.length) {
      // neue Karten gleichmäßig zwischen die Wiederholungen mischen
      const useNew = this.new.length && (!this.rev.length || this.sinceNew >= Math.floor(this.rev.length / this.new.length));
      const list = useNew ? this.new : this.rev;
      return avoidRepeat(list) || list[0];
    }
    if (dueNow.length) return dueNow[0];
    const ahead = lrn.filter((x) => x.fsrs.dueAt <= now + col.settings.learnAheadMin * MIN);
    return avoidRepeat(ahead) || ahead[0] || null;
  }

  nextLearningAt(now = Date.now()) {
    return this.learning(now)[0]?.fsrs.dueAt ?? null;
  }

  async answer(card, grade, previewList, takenMs) {
    const before = structuredClone(card);
    const { fsrs, rev } = await fsrsAnswer(card, grade, presetFor(card.did), drFor(card.did), Date.now(), takenMs, previewList);
    rev.id = nextRevId();
    card.fsrs = fsrs;
    card.mod = Date.now(); // Zeitpunkt der letzten Änderung auf dem Handy (für den Abgleich mit Anki)
    const inRev = this.rev.indexOf(card), inNew = this.new.indexOf(card);
    if (inRev >= 0) this.rev.splice(inRev, 1);
    if (inNew >= 0) this.new.splice(inNew, 1);
    const kind = rev.type === 0 && rev.lastIvl === 0 ? 'new' : rev.type === 1 ? 'rev' : null;
    if (kind) bump(card.did, kind, +1);
    col.today.count++;
    col.today.timeMs += rev.time;
    this.undoStack.push({ before, revId: rev.id, inRev, inNew, kind, sinceNew: this.sinceNew, time: rev.time });
    this.sinceNew = before.fsrs.state === State.New ? 0 : this.sinceNew + 1;
    this.lastId = card.id;
    this.done++;
    await DB.batch([{ store: 'cards', put: card }, { store: 'revlog', put: rev }]);
  }

  canUndo() {
    return this.undoStack.length > 0;
  }

  async undo() {
    const u = this.undoStack.pop();
    if (!u) return null;
    const card = col.cards.get(u.before.id);
    Object.assign(card, u.before);
    if (!('mod' in u.before)) delete card.mod;
    if (u.inRev >= 0) this.rev.splice(u.inRev, 0, card);
    if (u.inNew >= 0) this.new.splice(u.inNew, 0, card);
    if (u.kind) bump(card.did, u.kind, -1);
    col.today.count--;
    col.today.timeMs -= u.time;
    this.sinceNew = u.sinceNew;
    this.lastId = null;
    this.done--;
    await DB.batch([{ store: 'cards', put: card }, { store: 'revlog', del: u.revId }]);
    return card;
  }

  async suspend(card) {
    card.suspended = true;
    card.mod = Date.now();
    this.drop(card);
    await DB.put('cards', card);
  }

  async bury(card) {
    card.buriedUntil = col.today.next;
    card.mod = Date.now();
    this.drop(card);
    await DB.put('cards', card);
  }

  drop(card) {
    this.rev = this.rev.filter((c) => c !== card);
    this.new = this.new.filter((c) => c !== card);
    this.undoStack = this.undoStack.filter((u) => u.before.id !== card.id);
    this.lastId = null;
  }
}

function bump(did, kind, d) {
  const map = kind === 'new' ? col.today.newByDeck : col.today.revByDeck;
  map.set(did, Math.max(0, (map.get(did) || 0) + d));
}

// ---------------------------------------------------------------- Statistik für die Stapelübersicht
export function deckStats(deckId) {
  const ids = new Set(subtreeIds(deckId));
  const s = { total: 0, new: 0, learning: 0, young: 0, mature: 0, suspended: 0, forecast: Array(7).fill(0) };
  for (const c of col.cards.values()) {
    if (!ids.has(c.did)) continue;
    s.total++;
    if (c.suspended) { s.suspended++; continue; }
    const st = c.fsrs.state;
    if (st === State.New) s.new++;
    else if (st === State.Review) (c.fsrs.scheduledDays >= 21 ? s.mature++ : s.young++);
    else s.learning++;
    if (st !== State.New) {
      const day = Math.floor((c.fsrs.dueAt - col.today.start) / DAY);
      if (day < 7) s.forecast[Math.max(0, day)]++;
    }
  }
  return s;
}

export async function saveSettings(settings) {
  col.settings = { ...col.settings, ...settings };
  await DB.setMeta('settings', col.settings);
  await refreshToday(true);
}

export async function savePreset(preset) {
  col.presets.set(preset.id, preset);
  await DB.put('presets', preset);
}

export async function saveDeck(deck) {
  col.decks.set(deck.id, deck);
  col.tree = null;
  if (!deck.virtual) await DB.put('decks', deck);
}

// ---------------------------------------------------------------- Stapel umbenennen / gruppieren
const leaf = (name) => name.split('::').pop();

export function normalizeDeckName(name) {
  const parts = String(name).replace(/\s*›\s*/g, '::').split('::').map((p) => p.trim());
  if (!parts.length || parts.some((p) => !p)) throw new Error('Ungültiger Name. Ebenen mit „::“ trennen, z. B. „Englisch::Kapitel 1“.');
  return parts.join('::');
}

/** Benennt einen Stapel samt Unterstapeln um (wie in Anki). Mit „::“ wird er in eine Gruppe verschoben. */
export async function renameDeck(deckId, newName) {
  const deck = col.decks.get(deckId);
  if (!deck) throw new Error('Stapel nicht gefunden.');
  const old = deck.name;
  newName = normalizeDeckName(newName);
  if (newName === old) return;
  if (newName.toLowerCase().startsWith(old.toLowerCase() + '::')) throw new Error('Ein Stapel kann nicht in sich selbst verschoben werden.');
  const affected = [...col.decks.values()].filter((d) => !d.virtual && (d.name === old || d.name.startsWith(old + '::')));
  const ids = new Set(affected.map((d) => d.id));
  const renamed = affected.map((d) => ({ ...d, name: newName + d.name.slice(old.length), renamed: true }));
  for (const r of renamed) {
    const clash = [...col.decks.values()].find((d) => !d.virtual && !ids.has(d.id) && d.name.toLowerCase() === r.name.toLowerCase());
    if (clash) throw new Error(`Es gibt schon einen Stapel „${r.name.replaceAll('::', ' › ')}“.`);
  }
  // eingeklappte Gruppen (virtuelle IDs hängen am Namen) bleiben über die Umbenennung hinweg eingeklappt
  for (const r of renamed) col.decks.set(r.id, r);
  col.tree = null;
  await DB.putMany('decks', renamed);
}

/**
 * Verschiebt mehrere Stapel in eine Gruppe (group = Name, z. B. „Englisch“) oder mit group = '' auf die oberste Ebene.
 * Ausgewählte Unterstapel eines ebenfalls ausgewählten Stapels wandern mit ihm mit.
 */
export async function moveDecks(ids, group) {
  const target = group ? normalizeDeckName(group) : '';
  const chosen = ids.map((id) => col.decks.get(id)).filter(Boolean);
  const top = chosen.filter((d) => !chosen.some((o) => o !== d && d.name.startsWith(o.name + '::')));
  let moved = 0;
  for (const d of top) {
    if (target && (target === d.name || target.toLowerCase().startsWith(d.name.toLowerCase() + '::'))) {
      throw new Error(`„${leaf(d.name)}“ kann nicht in sich selbst verschoben werden.`);
    }
    const name = target ? `${target}::${leaf(d.name)}` : leaf(d.name);
    if (name === d.name) continue;
    await renameDeck(d.id, name);
    moved++;
  }
  return moved;
}
