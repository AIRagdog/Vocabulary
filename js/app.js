// Karteikasten – Oberfläche
import * as DB from './db.js';
import {
  col, loadCollection, hasCards, deckTree, childrenOf, buckets, deckCounts, Session, deckStats,
  presetFor, drFor, saveSettings, savePreset, saveDeck, refreshToday, subtreeIds, renameDeck, moveDecks,
} from './collection.js';
import { importPackage } from './importer.js';
import { renderCard, mount, setZoom } from './render.js';
import { preview, retrievability, Rating, State, modelVersion } from './scheduler.js';
import { makeBackup, restoreBackup, exportForAnki, pendingForAnki, saveFile } from './backup.js';
import {
  DEFAULT_PROMPT, getMarked, countMarked, listMarked, mark, saveMarked, unmark, removeMarked, markSent, buildExport,
} from './claude.js';
import { fmtInterval, fmtTime, fmtDate, escapeHtml as h, plural, fmtBytes, parseSteps, stepsToText, MIN, DAY } from './util.js';

export const APP_VERSION = '1.3.1';

const $ = (sel, root = document) => root.querySelector(sel);
const view = $('#view');
const ui = { tab: 'decks', collapsed: new Set(), session: null, study: null, timer: null, editDecks: false, selected: new Set(), pendingReload: false };
const dark = () => matchMedia('(prefers-color-scheme: dark)').matches;
const ZOOM_MIN = 60, ZOOM_MAX = 300;

/** Gemeinsame Optionen fürs Anzeigen einer Kartenseite. */
const cardOpts = (nt, card, extra = {}) => ({ css: nt.css, ord: card.ord, dark: dark(), mediaUrl, zoom: col.settings.cardZoom, ...extra });

async function changeZoom(delta) {
  const z = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, (col.settings.cardZoom || 100) + delta));
  await saveSettings({ cardZoom: z });
  setZoom($('#cardhost')?.shadowRoot?.querySelector('#qa'), z);
  toast(`Kartengröße ${z} %`, 1500);
}

const ICONS = {
  undo: '<svg viewBox="0 0 24 24"><path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/></svg>',
  more: '<svg viewBox="0 0 24 24"><circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/></svg>',
  close: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg>',
  replay: '<svg viewBox="0 0 24 24"><path d="M11 5 6 9H3v6h3l5 4z"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M18.5 5.5a9 9 0 0 1 0 13"/></svg>',
  chevron: '<svg viewBox="0 0 24 24"><path d="m9 6 6 6-6 6"/></svg>',
  ask: '<svg viewBox="0 0 24 24"><path d="M20.5 12a8.5 8.5 0 0 1-12.3 7.6L3.5 20.5l1-4.3A8.5 8.5 0 1 1 20.5 12z"/><path d="M9.6 9.6a2.4 2.4 0 1 1 3.3 2.2c-.5.2-.9.7-.9 1.2v.4"/><path d="M12 16.4h.01"/></svg>',
  check: '<svg viewBox="0 0 24 24"><path d="m5 12 5 5 9-10"/></svg>',
};

// ================================================================ Allgemeines
const clip = (s, n) => (s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s);

function toast(msg, ms = 2600) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(t._timer);
  t._timer = setTimeout(() => t.classList.remove('show'), ms);
}

function setHeader(title, { back = null, actions = '' } = {}) {
  $('#title').textContent = title;
  const b = $('#back');
  b.hidden = !back;
  b.onclick = back;
  $('#actions').innerHTML = actions;
}

function setTab(tab) {
  ui.tab = tab;
  for (const b of document.querySelectorAll('#tabbar button')) b.classList.toggle('active', b.dataset.tab === tab);
}

function stopTimer() {
  clearInterval(ui.timer);
  ui.timer = null;
}

function leaveStudy() {
  if (ui.pendingReload) {
    // Ein Update wurde während des Lernens installiert – jetzt, außerhalb der Sitzung, neu laden
    ui.pendingReload = false;
    location.reload();
  }
  stopAudio();
  stopTimer();
  ui.session = null;
  ui.study = null;
  document.body.classList.remove('studying');
  document.onkeydown = null;
}

// ================================================================ Medien & Audio
const mediaCache = new Map();
async function mediaUrl(name) {
  const cands = [name];
  try { cands.push(decodeURIComponent(name)); } catch { /* ignorieren */ }
  for (const c of [...cands]) cands.push(c.normalize('NFC'));
  for (const k of cands) {
    if (mediaCache.has(k)) return mediaCache.get(k);
    const row = await DB.get('media', k);
    if (row) {
      const u = URL.createObjectURL(row.blob);
      mediaCache.set(k, u);
      return u;
    }
  }
  return null;
}

const player = new Audio();
player.preload = 'auto';
let audioQueue = [];
let audioUnlocked = false;
const SILENT = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAZGF0YQAAAAA=';

function unlockAudio() {
  if (audioUnlocked) return;
  audioUnlocked = true;
  player.src = SILENT;
  player.play().catch(() => {});
}

function stopAudio() {
  audioQueue = [];
  player.onended = null;
  player.pause();
  globalThis.speechSynthesis?.cancel();
}

function playItems(items) {
  stopAudio();
  audioQueue = [...items];
  playNext();
}

async function playNext() {
  const it = audioQueue.shift();
  if (!it) return;
  if (it.tts !== undefined) {
    if (!globalThis.speechSynthesis) return playNext();
    const u = new SpeechSynthesisUtterance(it.text);
    if (it.tts) u.lang = it.tts;
    u.onend = playNext;
    speechSynthesis.speak(u);
    return;
  }
  const url = await mediaUrl(it.sound);
  if (!url) return playNext();
  player.src = url;
  player.onended = playNext;
  player.play().catch(() => playNext());
}

function soundItems(root, { skipFront = false } = {}) {
  return [...root.querySelectorAll('.replay-btn')]
    .filter((b) => !(skipFront && b.dataset.front))
    .map((b) => (b.dataset.sound ? { sound: b.dataset.sound } : { tts: b.dataset.tts || '', text: b.dataset.text || '' }));
}

// ================================================================ Stapelliste
async function showDecks() {
  leaveStudy();
  setTab('decks');
  await refreshToday();
  const minutes = Math.round(col.today.timeMs / MIN);
  if (!hasCards()) {
    setHeader('Stapel');
    view.innerHTML = `
      <div class="empty">
        <div class="empty-icon">🗂️</div>
        <h2>Noch keine Karten</h2>
        <p>Exportiere in Anki am PC einen Stapel als <b>.apkg</b> (mit Lernfortschritt und Medien), lege die Datei z. B. in iCloud Drive und importiere sie hier.</p>
        <button class="primary" id="goImport">Stapel importieren</button>
      </div>`;
    $('#goImport').onclick = showData;
    return;
  }
  const b = buckets();
  const { roots } = deckTree();
  const editing = ui.editDecks;
  const visible = (d) => !(d.id === 1 && !subtreeIds(1).some((id) => b.has(id)) && !childrenOf(1).length);
  const groups = [...col.decks.values()].filter((d) => visible(d) && childrenOf(d.id).length);
  const allClosed = groups.length > 0 && groups.every((d) => ui.collapsed.has(d.id));
  setHeader('Stapel', {
    actions: `${groups.length && !editing ? `<button class="text-btn" id="toggleAll">${allClosed ? 'Alle auf' : 'Alle zu'}</button>` : ''}
      <button class="text-btn" id="editDecks">${editing ? 'Fertig' : 'Bearbeiten'}</button>`,
  });
  const rows = [];
  const walk = (d, depth) => {
    if (!visible(d)) return;
    const kids = childrenOf(d.id);
    const c = deckCounts(d.id, b);
    const open = !ui.collapsed.has(d.id);
    const sel = ui.selected.has(d.id);
    rows.push(`
      <div class="deck-row ${sel ? 'selected' : ''}" data-deck="${d.id}" style="--depth:${depth}">
        ${editing ? '<span class="sel" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="m5 12 5 5 9-10"/></svg></span>' : ''}
        ${kids.length ? `<button class="twisty ${open ? 'open' : ''}" data-toggle="${d.id}" aria-label="Unterstapel ein-/ausklappen">${ICONS.chevron}</button>` : '<span class="twisty-space"></span>'}
        <span class="deck-name">${h(d.name.split('::').pop())}${kids.length && !open ? ` <small class="muted">(${kids.length})</small>` : ''}</span>
        <span class="cnt new ${c.new ? '' : 'zero'}">${c.new}</span>
        <span class="cnt lrn ${c.lrn ? '' : 'zero'}">${c.lrn}</span>
        <span class="cnt rev ${c.rev ? '' : 'zero'}">${c.rev}</span>
      </div>`);
    if (open) kids.forEach((k) => walk(k, depth + 1));
  };
  roots.forEach((d) => walk(d, 0));
  const nSel = ui.selected.size;
  const anyNested = [...ui.selected].some((id) => col.decks.get(id)?.name.includes('::'));
  const nMarked = editing ? 0 : await countMarked();
  view.innerHTML = `
    ${editing
      ? '<div class="today">Stapel antippen, um sie auszuwählen. Dann unten <b>In Gruppe</b> tippen, um sie unter einem gemeinsamen Namen zusammenzufassen.</div>'
      : `<div class="today">Heute gelernt: <b>${plural(col.today.count, 'Karte', 'Karten')}</b> in ${minutes} Min</div>`}
    ${nMarked ? `<button class="folder-row" id="openMarked">${ICONS.ask}<span class="folder-name">Für Claude</span><span class="badge">${nMarked}</span>${ICONS.chevron}</button>` : ''}
    <div class="deck-list ${editing ? 'editing' : ''}">
      <div class="deck-head"><span></span><span>Neu</span><span>Lernen</span><span>Fällig</span></div>
      ${rows.join('')}
    </div>
    ${editing ? `
    <div class="edit-bar">
      <button data-edit="group" ${nSel ? '' : 'disabled'}>In Gruppe</button>
      <button data-edit="rename" ${nSel === 1 ? '' : 'disabled'}>Umbenennen</button>
      <button data-edit="ungroup" ${anyNested ? '' : 'disabled'}>Herauslösen</button>
    </div>` : ''}`;

  $('#openMarked')?.addEventListener('click', () => showMarked());
  $('#editDecks').onclick = () => {
    ui.editDecks = !ui.editDecks;
    ui.selected.clear();
    showDecks();
  };
  $('#toggleAll')?.addEventListener('click', async () => {
    if (allClosed) ui.collapsed.clear();
    else groups.forEach((d) => ui.collapsed.add(d.id));
    await DB.setMeta('collapsed', [...ui.collapsed]);
    showDecks();
  });
  view.querySelector('.deck-list').onclick = async (e) => {
    const tg = e.target.closest('[data-toggle]');
    if (tg) {
      const id = +tg.dataset.toggle;
      ui.collapsed.has(id) ? ui.collapsed.delete(id) : ui.collapsed.add(id);
      await DB.setMeta('collapsed', [...ui.collapsed]);
      return showDecks();
    }
    const row = e.target.closest('[data-deck]');
    if (!row) return;
    const id = +row.dataset.deck;
    if (!editing) return showOverview(id);
    ui.selected.has(id) ? ui.selected.delete(id) : ui.selected.add(id);
    showDecks();
  };
  view.querySelector('.edit-bar')?.addEventListener('click', async (e) => {
    const act = e.target.closest('[data-edit]')?.dataset.edit;
    if (!act) return;
    const ids = [...ui.selected];
    try {
      if (act === 'group') {
        const existing = [...new Set([...col.decks.values()].filter((d) => childrenOf(d.id).length).map((d) => d.name))];
        const name = prompt(
          `Name der Gruppe für ${plural(ids.length, 'Stapel', 'Stapel')}:` +
          (existing.length ? `\n(vorhanden: ${existing.slice(0, 6).map((n) => n.replaceAll('::', ' › ')).join(', ')})` : ''),
          existing.length === 1 ? existing[0].replaceAll('::', ' › ') : '');
        if (name == null || !name.trim()) return;
        const n = await moveDecks(ids, name);
        toast(`${plural(n, 'Stapel', 'Stapel')} in „${name.trim()}“ verschoben`);
      } else if (act === 'rename') {
        const d = col.decks.get(ids[0]);
        const name = prompt('Neuer Name (Ebenen mit › oder :: trennen):', d.name.replaceAll('::', ' › '));
        if (name == null || !name.trim()) return;
        await renameDeck(d.id, name);
        toast('Umbenannt');
      } else if (act === 'ungroup') {
        const n = await moveDecks(ids.filter((id) => col.decks.get(id)?.name.includes('::')), '');
        toast(`${plural(n, 'Stapel', 'Stapel')} auf die oberste Ebene verschoben`);
      }
      ui.selected.clear();
      showDecks();
    } catch (err) {
      toast(err.message, 4500);
    }
  });
}

// ================================================================ Stapelübersicht
async function showOverview(deckId) {
  leaveStudy();
  await refreshToday();
  const deck = col.decks.get(deckId);
  const c = deckCounts(deckId);
  const s = deckStats(deckId);
  const p = presetFor(deckId);
  const total = c.new + c.lrn + c.rev;
  const nextLearn = new Session(deckId).nextLearningAt();
  const maxF = Math.max(1, ...s.forecast);
  const dayNames = ['Heute', 'Morgen', ...Array.from({ length: 5 }, (_, i) =>
    new Date(Date.now() + (i + 2) * DAY).toLocaleDateString('de-DE', { weekday: 'short' }))];
  setHeader(deck.name.split('::').pop(), { back: showDecks });
  view.innerHTML = `
    <section class="overview">
      ${deck.name.includes('::') ? `<div class="path">${h(deck.name.split('::').slice(0, -1).join(' › '))}</div>` : ''}
      <div class="big-counts">
        <div><span class="n new">${c.new}</span><span>Neu</span></div>
        <div><span class="n lrn">${c.lrn}</span><span>Lernen</span></div>
        <div><span class="n rev">${c.rev}</span><span>Fällig</span></div>
      </div>
      ${total
        ? '<button class="primary big" id="study">Jetzt lernen</button>'
        : `<div class="congrats"><b>Für heute fertig 🎉</b><br>${nextLearn ? `Nächste Lernkarte um ${fmtTime(nextLearn)}.` : 'Morgen geht es weiter.'}</div>`}
      <div class="group">
        <div class="group-title">Prognose (fällige Karten)</div>
        <div class="forecast">${s.forecast.map((n, i) => `
          <div class="fc"><div class="fc-bar" style="height:${Math.round((n / maxF) * 100)}%"></div><div class="fc-n">${n}</div><div class="fc-l">${dayNames[i]}</div></div>`).join('')}
        </div>
      </div>
      <div class="group">
        <div class="group-title">Karten</div>
        <dl class="stats">
          <dt>Gesamt</dt><dd>${s.total}</dd>
          <dt>Neu</dt><dd>${s.new}</dd>
          <dt>Lernend</dt><dd>${s.learning}</dd>
          <dt>Jung (&lt; 21 Tage)</dt><dd>${s.young}</dd>
          <dt>Ausgereift</dt><dd>${s.mature}</dd>
          <dt>Gesperrt</dt><dd>${s.suspended}</dd>
        </dl>
      </div>
      <div class="group">
        <div class="group-title">Voreinstellung „${h(p.name)}“</div>
        <dl class="stats">
          <dt>Neue Karten/Tag</dt><dd>${p.newPerDay}</dd>
          <dt>Wiederholungen/Tag</dt><dd>${p.revPerDay}</dd>
          <dt>Behaltensrate</dt><dd>${Math.round(drFor(deckId) * 100)} %</dd>
          <dt>Algorithmus</dt><dd>${modelVersion(p.params)}${[17, 19, 21].includes(p.params?.length) ? ' (eigene Parameter)' : ' (Standardwerte)'}</dd>
        </dl>
      </div>
    </section>`;
  $('#study')?.addEventListener('click', () => showStudy(deckId));
}

// ================================================================ Lernen
async function showStudy(deckId) {
  unlockAudio();
  leaveStudy();
  ui.session = new Session(deckId);
  document.body.classList.add('studying');
  view.innerHTML = `
    <div class="study">
      <div class="study-top">
        <button class="icon-btn" data-act="close" aria-label="Beenden">${ICONS.close}</button>
        <div class="counts"><span class="new"></span><span class="lrn"></span><span class="rev"></span></div>
        <button class="icon-btn" data-act="replay" aria-label="Audio wiederholen" hidden>${ICONS.replay}</button>
        <button class="icon-btn" data-act="undo" aria-label="Rückgängig" disabled>${ICONS.undo}</button>
        <button class="icon-btn" data-act="more" aria-label="Mehr">${ICONS.more}</button>
      </div>
      <div class="card-scroll"><div id="cardhost"></div></div>
      <div class="answer-bar"></div>
    </div>`;
  const root = view.querySelector('.study');
  root.querySelector('.study-top').onclick = (e) => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'close') showOverview(deckId);
    if (act === 'undo') undo();
    if (act === 'replay') replay();
    if (act === 'more') moreMenu();
  };
  $('#cardhost').addEventListener('click', (e) => {
    const path = e.composedPath();
    const btn = path.find((el) => el.classList?.contains('replay-btn'));
    if (btn) {
      e.preventDefault();
      playItems(soundItems({ querySelectorAll: () => [btn] }));
      return;
    }
    if (path.some((el) => ['INPUT', 'TEXTAREA', 'BUTTON', 'A', 'SUMMARY', 'DETAILS', 'AUDIO', 'VIDEO', 'SELECT'].includes(el.tagName))) return;
    if (ui.study && !ui.study.revealed) reveal();
  });
  root.querySelector('.answer-bar').onclick = (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.grade) rate(+b.dataset.grade);
    else if (b.dataset.act === 'show') reveal();
    else if (b.dataset.act === 'continue') nextCard();
    else if (b.dataset.act === 'mark') toggleMark();
  };
  document.onkeydown = (e) => {
    if (!ui.study || document.querySelector('.sheet-backdrop')) return;
    const typing = e.composedPath().some((el) => el.tagName === 'INPUT' || el.tagName === 'TEXTAREA');
    if (e.key === 'Enter' || (e.key === ' ' && !typing)) {
      e.preventDefault();
      ui.study.revealed ? rate(Rating.Good) : reveal();
    } else if (!typing && ui.study.revealed && ['1', '2', '3', '4'].includes(e.key)) rate(+e.key);
    else if (!typing && ui.study.revealed && e.key === 'm') { e.preventDefault(); toggleMark(); }
    else if (!typing && (e.key === 'z' || e.key === 'u')) undo();
    else if (!typing && e.key === 'r') replay();
    else if (e.key === 'Escape') showOverview(deckId);
  };
  await nextCard();
}

function updateCounts(current) {
  const s = ui.session;
  if (!s) return;
  const c = s.counts();
  const el = view.querySelector('.study .counts');
  if (!el) return;
  const kind = !current ? '' : current.fsrs.state === State.New ? 'new' : current.fsrs.state === State.Review ? 'rev' : 'lrn';
  for (const k of ['new', 'lrn', 'rev']) {
    const span = el.querySelector('.' + k);
    span.textContent = c[k];
    span.classList.toggle('current', k === kind);
  }
  const u = view.querySelector('[data-act="undo"]');
  if (u) u.disabled = !s.canUndo();
}

async function nextCard() {
  const s = ui.session;
  if (!s) return;
  stopAudio();
  stopTimer();
  const card = await s.next();
  if (!card) return showFinished();
  const token = {};
  const note = await DB.get('notes', card.nid);
  const nt = note && col.notetypes.get(note.mid);
  ui.study = { card, note, nt, token, revealed: false, preview: null, shownAt: Date.now(), busy: false };
  updateCounts(card);
  const host = $('#cardhost');
  const bar = view.querySelector('.answer-bar');
  if (!note || !nt) {
    host.innerHTML = '';
    host.shadowRoot && (host.shadowRoot.innerHTML = '<p style="padding:2em;text-align:center">Diese Karte ist beschädigt (Notiz oder Notiztyp fehlt).</p>');
    bar.innerHTML = '<button class="show-answer" data-act="continue">Überspringen</button>';
    await s.bury(card);
    return;
  }
  const deckName = col.decks.get(card.did)?.name || '';
  const { q } = renderCard(card, note, nt, deckName);
  const [{ wrap }, marked] = await Promise.all([mount(host, q, cardOpts(nt, card)), getMarked(card.id)]);
  if (ui.study?.token !== token) return;
  ui.study.marked = marked || null;
  view.querySelector('.card-scroll').scrollTop = 0;
  bar.innerHTML = '<button class="show-answer" data-act="show">Antwort zeigen</button>';
  ui.study.previewPromise = preview(card, presetFor(card.did), drFor(card.did));
  const sounds = soundItems(wrap);
  view.querySelector('[data-act="replay"]').hidden = !sounds.length;
  if (sounds.length && col.settings.autoplay) playItems(sounds);
  const input = wrap.querySelector('#typeans');
  if (input && !('ontouchstart' in window)) input.focus();
}

async function reveal() {
  const st = ui.study;
  if (!st || st.revealed) return;
  st.revealed = true;
  const host = $('#cardhost');
  const typed = host.shadowRoot?.querySelector('#typeans')?.value ?? '';
  const deckName = col.decks.get(st.card.did)?.name || '';
  const { a } = renderCard(st.card, st.note, st.nt, deckName, typed);
  const { wrap } = await mount(host, a, cardOpts(st.nt, st.card, { isAnswer: true }));
  if (ui.study !== st) return;
  const answerAnchor = wrap.querySelector('#answer');
  const scroller = view.querySelector('.card-scroll');
  if (answerAnchor && answerAnchor.offsetTop > scroller.clientHeight * 0.6) scroller.scrollTop = answerAnchor.offsetTop - 40;
  const sounds = soundItems(wrap, { skipFront: true });
  view.querySelector('[data-act="replay"]').hidden = !soundItems(wrap).length;
  if (sounds.length && col.settings.autoplay) playItems(sounds);
  st.preview = await st.previewPromise;
  if (ui.study !== st) return;
  const labels = { 1: 'Nochmal', 2: 'Schwer', 3: 'Gut', 4: 'Einfach' };
  view.querySelector('.answer-bar').innerHTML = `<div class="mark-row">${markButton(st)}</div>
    <div class="grades">${st.preview.map((p) => `
    <button class="grade g${p.grade}" data-grade="${p.grade}">
      ${col.settings.showIntervals ? `<span class="ivl">${fmtInterval(p.ms)}</span>` : ''}
      <span class="lbl">${labels[p.grade]}</span>
    </button>`).join('')}</div>`;
}

// ---------------------------------------------------------------- Für Claude merken
function markButton(st) {
  const m = st.marked;
  if (!m) return `<button class="mark-btn" data-act="mark">${ICONS.ask}<span>Für Claude merken</span></button>`;
  return `<button class="mark-btn on" data-act="mark">${ICONS.check}<span>Für Claude gemerkt · ${m.memo ? 'Frage bearbeiten' : 'Frage notieren'}</span></button>`;
}

function refreshMarkButton() {
  const row = view.querySelector('.answer-bar .mark-row');
  if (row && ui.study) row.innerHTML = markButton(ui.study);
}

/** Erstes Antippen merkt die Karte sofort; danach öffnet es das Notizfeld (Frage notieren / entfernen). */
async function toggleMark() {
  const st = ui.study;
  if (!st?.revealed || st.marking || st.busy) return;
  if (st.marked) {
    const r = await memoSheet(st.marked);
    if (ui.study !== st || !r) return;
    if (r.remove) {
      await unmark(st.card.id);
      st.marked = null;
      toast('Nicht mehr für Claude gemerkt');
    } else {
      st.marked = await saveMarked({ ...st.marked, memo: r.memo });
      toast(r.memo ? 'Frage gespeichert' : 'Notiz entfernt');
    }
    refreshMarkButton();
    return;
  }
  st.marking = true;
  try {
    st.marked = await mark(st.card, st.note, st.nt, col.decks.get(st.card.did)?.name || '');
    toast('Für Claude gemerkt', 1800);
  } catch (e) {
    console.error(e);
    toast('Merken fehlgeschlagen: ' + e.message, 4500);
  } finally {
    st.marking = false;
  }
  refreshMarkButton();
}

/** Blatt mit Textfeld: Was ist an der Karte unklar? -> {memo} | {remove:true} | null */
function memoSheet(entry, { allowRemove = true } = {}) {
  return new Promise((resolve) => {
    const d = document.createElement('div');
    d.className = 'sheet-backdrop';
    d.innerHTML = `<div class="sheet memo">
      <div class="sheet-title">Was ist an dieser Karte unklar?</div>
      <div class="memo-card">${h(clip(entry.kind === 'cloze' ? entry.a : entry.q, 220))}</div>
      <textarea rows="3" placeholder="z. B. Was bedeutet …? Warum …? (optional)">${h(entry.memo || '')}</textarea>
      <button class="save">Speichern</button>
      ${allowRemove ? '<button class="danger remove">Nicht mehr für Claude merken</button>' : ''}
      <button class="cancel">Abbrechen</button></div>`;
    const ta = d.querySelector('textarea');
    d.onclick = (e) => {
      const b = e.target.closest('button');
      if (!b && e.target !== d) return;
      d.remove();
      if (!b || b.classList.contains('cancel')) resolve(null);
      else if (b.classList.contains('remove')) resolve({ remove: true });
      else resolve({ memo: ta.value.trim() });
    };
    document.body.append(d);
    ta.focus();
  });
}

async function rate(grade) {
  const st = ui.study;
  if (!st || !st.revealed || st.busy || !st.preview) return;
  st.busy = true;
  stopAudio();
  try {
    await ui.session.answer(st.card, grade, st.preview, Date.now() - st.shownAt);
  } catch (e) {
    console.error(e);
    toast('Fehler beim Speichern: ' + e.message, 5000);
    st.busy = false;
    return;
  }
  await nextCard();
}

async function undo() {
  const s = ui.session;
  if (!s?.canUndo()) return;
  const card = await s.undo();
  if (!card) return;
  toast('Rückgängig gemacht');
  // Karte sofort wieder vorlegen
  stopAudio();
  const note = await DB.get('notes', card.nid);
  const nt = col.notetypes.get(note?.mid);
  const token = {};
  ui.study = { card, note, nt, token, revealed: false, preview: null, shownAt: Date.now(), busy: false };
  updateCounts(card);
  const { q } = renderCard(card, note, nt, col.decks.get(card.did)?.name || '');
  const [, marked] = await Promise.all([mount($('#cardhost'), q, cardOpts(nt, card)), getMarked(card.id)]);
  if (ui.study?.token !== token) return;
  ui.study.marked = marked || null;
  ui.study.previewPromise = preview(card, presetFor(card.did), drFor(card.did));
  view.querySelector('.answer-bar').innerHTML = '<button class="show-answer" data-act="show">Antwort zeigen</button>';
}

function replay() {
  const root = $('#cardhost').shadowRoot;
  if (root) playItems(soundItems(root));
}

function sheet(title, items) {
  return new Promise((resolve) => {
    const d = document.createElement('div');
    d.className = 'sheet-backdrop';
    d.innerHTML = `<div class="sheet">${title ? `<div class="sheet-title">${title}</div>` : ''}
      ${items.map((it, i) => `<button data-i="${i}" class="${it.danger ? 'danger' : ''}">${h(it.label)}</button>`).join('')}
      <button class="cancel" data-i="-1">Abbrechen</button></div>`;
    d.onclick = (e) => {
      const b = e.target.closest('button');
      if (!b && e.target !== d) return;
      d.remove();
      resolve(b ? items[+b.dataset.i]?.value ?? null : null);
    };
    document.body.append(d);
  });
}

async function moreMenu() {
  const st = ui.study;
  if (!st) return;
  const z = col.settings.cardZoom || 100;
  const act = await sheet('', [
    { label: `Karte größer (${Math.min(ZOOM_MAX, z + 10)} %)`, value: 'zoomIn' },
    { label: `Karte kleiner (${Math.max(ZOOM_MIN, z - 10)} %)`, value: 'zoomOut' },
    { label: 'Karteninfo', value: 'info' },
    { label: 'Karte bis morgen zurückstellen', value: 'bury' },
    { label: 'Karte sperren', value: 'suspend', danger: true },
  ]);
  if (act === 'zoomIn') return changeZoom(+10);
  if (act === 'zoomOut') return changeZoom(-10);
  if (act === 'bury') { await ui.session.bury(st.card); toast('Zurückgestellt'); nextCard(); }
  if (act === 'suspend') { await ui.session.suspend(st.card); toast('Karte gesperrt'); nextCard(); }
  if (act === 'info') cardInfo(st.card);
}

async function cardInfo(card) {
  const f = card.fsrs;
  const states = ['Neu', 'Lernend', 'Wiederholung', 'Wiederlernend'];
  const r = await retrievability(card, presetFor(card.did), drFor(card.did));
  const revs = (await DB.getByIndex('revlog', 'cid', card.id)).filter((e) => e.ease >= 1).slice(-8).reverse();
  const names = { 1: 'Nochmal', 2: 'Schwer', 3: 'Gut', 4: 'Einfach' };
  const d = document.createElement('div');
  d.className = 'sheet-backdrop';
  d.innerHTML = `<div class="sheet info"><div class="sheet-title">Karteninfo</div>
    <dl class="stats">
      <dt>Stapel</dt><dd>${h(col.decks.get(card.did)?.name || '')}</dd>
      <dt>Status</dt><dd>${states[f.state]}</dd>
      ${f.state !== State.New ? `<dt>Fällig</dt><dd>${fmtDate(f.dueAt)} ${f.state !== State.Review ? fmtTime(f.dueAt) : ''}</dd>
      <dt>Stabilität</dt><dd>${f.stability.toFixed(2)} Tage</dd>
      <dt>Schwierigkeit</dt><dd>${Math.round(((f.difficulty - 1) / 9) * 100)} %</dd>
      ${r != null ? `<dt>Abrufwahrscheinlichkeit</dt><dd>${Math.round(r * 100)} %</dd>` : ''}
      <dt>Wiederholungen</dt><dd>${f.reps}</dd><dt>Fehler</dt><dd>${f.lapses}</dd>` : ''}
    </dl>
    ${revs.length ? `<div class="group-title">Letzte Bewertungen</div><dl class="stats">${revs.map((e) => `<dt>${fmtDate(e.id)} ${fmtTime(e.id)}</dt><dd>${names[e.ease]}</dd>`).join('')}</dl>` : ''}
    <button class="cancel">Schließen</button></div>`;
  d.onclick = (e) => { if (e.target === d || e.target.closest('.cancel')) d.remove(); };
  document.body.append(d);
}

function showFinished() {
  const s = ui.session;
  ui.study = null;
  updateCounts(null);
  const next = s.nextLearningAt();
  const host = $('#cardhost');
  host.shadowRoot?.replaceChildren();
  view.querySelector('[data-act="replay"]').hidden = true;
  const minutes = Math.round(col.today.timeMs / MIN);
  view.querySelector('.card-scroll').scrollTop = 0;
  const msg = document.createElement('div');
  msg.className = 'finished';
  msg.innerHTML = `
    <div class="big">🎉</div>
    <h2>Geschafft!</h2>
    <p>Heute: ${plural(col.today.count, 'Karte', 'Karten')} in ${minutes} Min.</p>
    ${next ? `<p>Die nächste Lernkarte ist um <b>${fmtTime(next)}</b> fällig.</p>` : '<p>Für heute ist dieser Stapel erledigt.</p>'}`;
  (host.shadowRoot || host.attachShadow({ mode: 'open' })).replaceChildren(Object.assign(document.createElement('style'), {
    textContent: `.finished{text-align:center;padding:48px 20px;font-family:-apple-system,system-ui,sans-serif;color:${dark() ? '#f2f2f7' : '#1c1c1e'}}.big{font-size:56px}h2{margin:.3em 0}`,
  }), msg);
  view.querySelector('.answer-bar').innerHTML = `
    ${next ? '<button class="show-answer secondary" data-act="continue">Erneut prüfen</button>' : ''}
    <button class="show-answer" id="finishBack">Zur Übersicht</button>`;
  $('#finishBack').onclick = () => showOverview(s.deckId);
  if (next) {
    ui.timer = setInterval(async () => {
      if (ui.session !== s) return stopTimer();
      if (s.nextLearningAt() && s.nextLearningAt() <= Date.now() + col.settings.learnAheadMin * MIN) {
        stopTimer();
        nextCard();
      }
    }, 15_000);
  }
}

// ================================================================ Ordner „Für Claude“
const md = (s) => h(s).replace(/\*\*(.+?)\*\*/gs, '<b>$1</b>');
const stamp = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}-${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}`;

/** In die Zwischenablage – muss direkt im Klick-Ereignis starten (Safari), daher kein await davor. */
function copyText(text) {
  if (navigator.clipboard?.writeText) return navigator.clipboard.writeText(text).then(() => true, () => legacyCopy(text));
  return Promise.resolve(legacyCopy(text));
}
function legacyCopy(text) {
  const ta = Object.assign(document.createElement('textarea'), { value: text, readOnly: true });
  ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
  document.body.append(ta);
  ta.select();
  ta.setSelectionRange(0, text.length);
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { /* ignorieren */ }
  ta.remove();
  return ok;
}

async function showMarked() {
  leaveStudy();
  setTab('decks');
  setHeader('Für Claude', { back: showDecks });
  const all = await listMarked();
  if (!all.length) {
    view.innerHTML = `
      <div class="empty">
        <div class="empty-icon">💬</div>
        <h2>Keine Karten gemerkt</h2>
        <p>Beim Lernen nach dem Aufdecken <b>Für Claude merken</b> tippen. Die Karte landet hier und lässt sich mit anderen zusammen an Claude geben.</p>
      </div>`;
    return;
  }
  const st = (ui.marked ||= { scope: 'new', deck: '' });
  const decks = [...new Set(all.map((e) => e.deck || ''))].sort((a, b) => a.localeCompare(b, 'de'));
  if (st.deck && !decks.includes(st.deck)) st.deck = '';
  const here = all.filter((e) => !st.deck || e.deck === st.deck);
  const fresh = here.filter((e) => !e.sentAt);
  // „Offen“ ist der Normalfall; ist hier nichts offen, vorübergehend „Alle“ zeigen
  const scope = st.scope === 'all' || !fresh.length ? 'all' : 'new';
  const sel = (scope === 'all' ? here : fresh).slice().reverse();
  const prompt = col.settings.claudePrompt || DEFAULT_PROMPT;
  const text = sel.length ? buildExport(sel, prompt) : '';
  const sent = here.filter((e) => e.sentAt);

  view.innerHTML = `
    <section class="marked">
      <p class="lead">Karten, bei denen etwas offen geblieben ist. Gib sie gesammelt an Claude: als Text zum Einfügen oder als Datei über das Teilen-Menü.</p>
      <div class="group">
        <div class="seg">
          <button data-scope="new" class="${scope === 'new' ? 'on' : ''}" ${fresh.length ? '' : 'disabled'}>Offen (${fresh.length})</button>
          <button data-scope="all" class="${scope === 'all' ? 'on' : ''}">Alle (${here.length})</button>
        </div>
        ${decks.length > 1 ? `<label class="field"><span>Stapel</span>
          <select id="markedDeck"><option value="">Alle Stapel</option>${decks.map((d) => `<option value="${h(d)}" ${d === st.deck ? 'selected' : ''}>${h(d.replaceAll('::', ' › ') || 'Ohne Stapel')}</option>`).join('')}</select></label>` : ''}
        <div class="row">
          <button class="primary" id="copyMarked" ${sel.length ? '' : 'disabled'}>Kopieren</button>
          <button id="shareMarked" ${sel.length ? '' : 'disabled'}>Teilen …</button>
        </div>
        <p class="muted">${plural(sel.length, 'Karte', 'Karten')} · ${text.length.toLocaleString('de-DE')} Zeichen. Danach in der Claude-App einen neuen Chat öffnen und einfügen – oder bei „Teilen“ direkt Claude wählen.</p>
        <details class="howto">
          <summary>Anweisung an Claude bearbeiten</summary>
          <textarea id="claudePrompt" rows="10">${h(prompt)}</textarea>
          <div class="row">
            <button id="savePrompt">Speichern</button>
            <button id="resetPrompt" ${col.settings.claudePrompt ? '' : 'disabled'}>Standard</button>
          </div>
        </details>
      </div>
      <div class="group-title list-title">${scope === 'new' ? 'Noch nicht an Claude gegeben' : 'Alle gemerkten Karten'}${st.deck ? ' · ' + h(st.deck.split('::').pop()) : ''}</div>
      <div class="marked-list">${sel.map((e) => `
        <button class="marked-item" data-cid="${e.cid}">
          <span class="mi-meta">${h((e.deck || '').replaceAll('::', ' › '))}${e.sentAt ? ` <span class="tag">gegeben ${fmtDate(e.sentAt)}</span>` : ''}${e.images ? ' <span class="tag">Bild</span>' : ''}</span>
          <span class="mi-q">${md(e.kind === 'cloze' ? e.a : e.q) || '–'}</span>
          ${e.kind === 'cloze' ? '' : `<span class="mi-a">${md(e.a) || '–'}</span>`}
          ${e.memo ? `<span class="mi-memo">Unklar: ${h(e.memo)}</span>` : ''}
        </button>`).join('')}
      </div>
      <div class="row bottom-actions">
        ${sent.length ? `<button id="clearSent">Gegebene entfernen (${sent.length})</button>` : ''}
        <button class="danger-text" id="clearAll">${st.deck ? `Alle aus diesem Stapel entfernen (${here.length})` : 'Alle entfernen'}</button>
      </div>
    </section>`;

  view.querySelector('.seg').onclick = (e) => {
    const b = e.target.closest('[data-scope]');
    if (!b || b.disabled) return;
    st.scope = b.dataset.scope;
    showMarked();
  };
  $('#markedDeck')?.addEventListener('change', (e) => { st.deck = e.target.value; showMarked(); });

  const given = async (msg) => {
    await markSent(sel);
    toast(msg, 4500);
    showMarked();
  };
  $('#copyMarked').onclick = async () => {
    if (!(await copyText(text))) return toast('Kopieren hat nicht geklappt – „Teilen“ versuchen.', 4500);
    given(`${plural(sel.length, 'Karte', 'Karten')} kopiert – jetzt in Claude einfügen`);
  };
  $('#shareMarked').onclick = async () => {
    const ok = await saveFile(new Blob([text], { type: 'text/plain' }), `karteikasten-fuer-claude-${stamp()}.txt`);
    if (ok) given(`${plural(sel.length, 'Karte', 'Karten')} weitergegeben`);
  };
  $('#savePrompt').onclick = async () => {
    const v = $('#claudePrompt').value.trim();
    await saveSettings({ claudePrompt: v && v !== DEFAULT_PROMPT.trim() ? v : '' });
    toast('Anweisung gespeichert');
    showMarked();
  };
  $('#resetPrompt').onclick = async () => {
    await saveSettings({ claudePrompt: '' });
    toast('Standard-Anweisung wiederhergestellt');
    showMarked();
  };
  view.querySelector('.marked-list').onclick = async (e) => {
    const b = e.target.closest('[data-cid]');
    if (!b) return;
    const entry = all.find((x) => x.cid === +b.dataset.cid);
    const r = entry && (await memoSheet(entry, { allowRemove: true }));
    if (!r) return;
    if (r.remove) {
      await unmark(entry.cid);
      toast('Entfernt');
    } else {
      await saveMarked({ ...entry, memo: r.memo });
      toast('Gespeichert');
    }
    showMarked();
  };
  $('#clearSent')?.addEventListener('click', async () => {
    if (!confirm(`${plural(sent.length, 'Karte', 'Karten')}, die schon an Claude gegeben wurden, aus diesem Ordner entfernen? Die Karten selbst bleiben in ihren Stapeln.`)) return;
    await removeMarked(sent.map((e) => e.cid));
    toast('Entfernt');
    showMarked();
  });
  $('#clearAll').onclick = async () => {
    if (!confirm(`${plural(here.length, 'gemerkte Karte', 'gemerkte Karten')} aus diesem Ordner entfernen? Die Karten selbst bleiben in ihren Stapeln.`)) return;
    await removeMarked(here.map((e) => e.cid));
    toast('Entfernt');
    if (here.length === all.length) showDecks();
    else showMarked();
  };
}

// ================================================================ Daten
async function showData() {
  leaveStudy();
  setTab('data');
  setHeader('Daten');
  const standalone = navigator.standalone || matchMedia('(display-mode: standalone)').matches;
  const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const est = await navigator.storage?.estimate?.().catch(() => null);
  const persisted = await navigator.storage?.persisted?.().catch(() => false);
  const pending = (await pendingForAnki()).length;
  const addonUrl = new URL('anki-addon/karteikasten-import.ankiaddon', location.href).href;
  const lastImport = await DB.getMeta('lastImport');
  view.innerHTML = `
    <section class="data">
      ${isIOS && !standalone ? `<div class="hint">Tipp: In Safari auf <b>Teilen</b> → <b>Zum Home-Bildschirm</b> tippen. Dann startet die App im Vollbild und funktioniert offline.</div>` : ''}
      <div class="group">
        <div class="group-title">Anki-Stapel importieren</div>
        <p>Wähle eine <b>.apkg</b>- oder <b>.colpkg</b>-Datei aus Anki. Karten, Lernstand, FSRS-Parameter und Medien werden übernommen.</p>
        <p class="muted">Pro Karte gilt der neuere Lernstand: Was du zuletzt auf dem Handy gelernt hast, bleibt erhalten, was in Anki neuer ist, wird übernommen.</p>
        <input type="file" id="importFile" hidden>
        <button class="primary" id="importBtn">Datei auswählen …</button>
        <div class="progress" id="importProgress" hidden><div class="bar"></div><div class="txt"></div></div>
        ${lastImport ? `<p class="muted">Letzter Import: ${fmtDate(lastImport.at)} ${fmtTime(lastImport.at)}</p>` : ''}
      </div>
      <div class="group">
        <div class="group-title">Zurück zu Anki</div>
        <p>${pending ? `<b>${plural(pending, 'Wiederholung', 'Wiederholungen')}</b> vom Handy ${pending === 1 ? 'ist' : 'sind'} noch nicht aus Anki zurückgekommen.` : 'Alle Wiederholungen vom Handy sind in Anki angekommen.'}</p>
        <button id="ankiExport" ${col.cards.size ? '' : 'disabled'}>Für Anki exportieren</button>
        <details class="howto">
          <summary>So kommen die Wiederholungen in Anki</summary>
          <ol>
            <li><b>Einmalig</b> auf dem Laptop das Add-on laden:<br><a href="${h(addonUrl)}" download>karteikasten-import.ankiaddon</a><br>und doppelt anklicken (oder in Anki <b>Extras → Add-ons/Erweiterungen → Aus Datei installieren …</b>), dann Anki neu starten.</li>
            <li>Hier <b>Für Anki exportieren</b> tippen und die Datei z. B. in iCloud Drive sichern.</li>
            <li>In Anki <b>Extras → Karteikasten: Wiederholungen vom Handy einspielen …</b> und die Datei wählen.</li>
          </ol>
          <p class="muted">Pro Karte gilt der neuere Lernstand. Doppelt einspielen schadet nicht. Nach dem nächsten Import aus Anki zählt die App die Wiederholungen hier als angekommen.</p>
        </details>
      </div>
      <div class="group">
        <div class="group-title">Sicherung</div>
        <p>Sichert alles (Karten, Lernstand, Verlauf, Einstellungen) in eine Datei, z. B. in iCloud Drive.</p>
        <label class="check"><input type="checkbox" id="withMedia" checked> Medien einschließen</label>
        <div class="row">
          <button id="backupBtn">Sicherung erstellen</button>
          <button id="restoreBtn">Wiederherstellen …</button>
        </div>
        <input type="file" id="restoreFile" hidden>
        <div class="progress" id="backupProgress" hidden><div class="bar indeterminate"></div><div class="txt"></div></div>
      </div>
      <div class="group">
        <div class="group-title">Speicher</div>
        <dl class="stats">
          <dt>Karten</dt><dd>${col.cards.size}</dd>
          <dt>Belegt</dt><dd>${est?.usage != null ? fmtBytes(est.usage) : '–'}</dd>
          <dt>Dauerhaft gespeichert</dt><dd>${persisted ? 'ja' : 'nein'}</dd>
        </dl>
        ${persisted ? '' : '<button id="persistBtn">Dauerhaften Speicher anfragen</button>'}
      </div>
      <div class="group danger-zone">
        <div class="group-title">Alles löschen</div>
        <p>Entfernt alle Karten, Medien und den Lernstand aus dieser App.</p>
        <button class="danger" id="wipeBtn">Alle Daten löschen</button>
      </div>
    </section>`;

  const prog = (id) => {
    const el = $(id);
    el.hidden = false;
    return (text, frac) => {
      el.querySelector('.txt').textContent = text;
      if (frac != null) el.querySelector('.bar').style.width = Math.round(frac * 100) + '%';
    };
  };

  $('#importBtn').onclick = () => $('#importFile').click();
  $('#importFile').onchange = async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    if (!/\.(apkg|colpkg|zip)$/i.test(file.name)) {
      if (!confirm(`„${file.name}“ sieht nicht wie ein Anki-Export aus. Trotzdem versuchen?`)) return;
    }
    const btn = $('#importBtn');
    btn.disabled = true;
    const p = prog('#importProgress');
    try {
      const r = await importPackage(file, p);
      await navigator.storage?.persist?.().catch(() => {});
      await loadCollection();
      p(`Importiert: ${plural(r.cards, 'Karte', 'Karten')} (${r.added} neu, ${r.fromAnki} mit Stand aus Anki${r.keptLocal ? `, ${r.keptLocal} mit neuerem Handy-Stand behalten` : ''}), ${r.media} Medien (${fmtBytes(r.mediaBytes)}), ${r.revlog} Verlaufseinträge${r.replayed ? `, ${r.replayed} Karten aus Verlauf berechnet` : ''}.`, 1);
      toast('Import abgeschlossen');
    } catch (err) {
      console.error(err);
      p('Fehler: ' + err.message, 0);
      toast('Import fehlgeschlagen', 4000);
    } finally {
      btn.disabled = false;
    }
  };

  $('#ankiExport').onclick = async () => {
    const r = await exportForAnki();
    const d = new Date();
    const stamp = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}-${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}`;
    const ok = await saveFile(r.blob, `karteikasten-fuer-anki-${stamp}.json`);
    if (ok) toast(`${plural(r.count, 'Wiederholung', 'Wiederholungen')} und ${plural(r.cards, 'Karte', 'Karten')} exportiert – jetzt in Anki einspielen`, 4500);
  };

  $('#backupBtn').onclick = async () => {
    const p = prog('#backupProgress');
    try {
      const blob = await makeBackup({ withMedia: $('#withMedia').checked }, (t) => p(t));
      p(`Fertig (${fmtBytes(blob.size)})`);
      await saveFile(blob, `karteikasten-sicherung-${new Date().toISOString().slice(0, 10)}.zip`);
    } catch (err) {
      p('Fehler: ' + err.message);
    }
  };
  $('#restoreBtn').onclick = () => $('#restoreFile').click();
  $('#restoreFile').onchange = async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file || !confirm('Alle aktuellen Daten werden durch die Sicherung ersetzt. Fortfahren?')) return;
    const p = prog('#backupProgress');
    try {
      await restoreBackup(file, (t) => p(t));
      await loadCollection();
      p('Wiederhergestellt.');
      toast('Sicherung wiederhergestellt');
    } catch (err) {
      p('Fehler: ' + err.message);
    }
  };
  $('#persistBtn')?.addEventListener('click', async () => {
    const ok = await navigator.storage?.persist?.();
    toast(ok ? 'Speicher ist jetzt dauerhaft' : 'Vom Browser abgelehnt – als Home-Bildschirm-App ist der Speicher trotzdem geschützt.', 4000);
    showData();
  });
  $('#wipeBtn').onclick = async () => {
    if (!confirm('Wirklich ALLE Karten, Medien und den Lernstand löschen? Das kann nicht rückgängig gemacht werden.')) return;
    await DB.clearAll();
    await loadCollection();
    toast('Alle Daten gelöscht');
    showDecks();
  };
}

// ================================================================ Einstellungen
async function showSettings(presetId = null) {
  leaveStudy();
  setTab('settings');
  setHeader('Einstellungen');
  const s = col.settings;
  const presets = [...col.presets.values()].sort((a, b) => a.id - b.id);
  const p = col.presets.get(presetId) || presetFor([...col.decks.keys()].find((id) => id !== 1) ?? 1) || presets[0];
  const decks = [...col.decks.values()].filter((d) => !d.virtual && (d.id !== 1 || subtreeIds(1).length > 1 || [...col.cards.values()].some((c) => c.did === 1)))
    .sort((a, b) => a.name.localeCompare(b.name, 'de'));
  const zoom = s.cardZoom || 100;
  view.innerHTML = `
    <section class="settings">
      <div class="group">
        <div class="group-title">Darstellung</div>
        <label class="field col"><span>Kartengröße <b id="zoomVal">${zoom} %</b></span>
          <input id="cardZoom" type="range" min="${ZOOM_MIN}" max="${ZOOM_MAX}" step="10" value="${zoom}"></label>
        <div class="zoom-preview"><div id="zoomSample" style="zoom:${zoom / 100}">Beispielkarte<br><small>So groß erscheinen Text und Bilder beim Lernen.</small></div></div>
        <p class="muted">Gilt für alle Karten. Beim Lernen geht es auch schnell über ⋯ → „Karte größer/kleiner“.</p>
      </div>

      <form id="presetForm" class="group">
        <div class="group-title">Voreinstellung</div>
        <label class="field"><span>Voreinstellung</span>
          <select name="pid">${presets.map((x) => `<option value="${x.id}" ${x.id === p.id ? 'selected' : ''}>${h(x.name)}</option>`).join('')}</select></label>
        <label class="field"><span>Neue Karten pro Tag</span><input name="newPerDay" type="number" min="0" inputmode="numeric" value="${p.newPerDay}"></label>
        <label class="field"><span>Wiederholungen pro Tag</span><input name="revPerDay" type="number" min="0" inputmode="numeric" value="${p.revPerDay}"></label>
        <label class="field"><span>Lernschritte</span><input name="learnSteps" value="${h(stepsToText(p.learnSteps || []))}" placeholder="1m 10m"></label>
        <label class="field"><span>Wiederlernschritte</span><input name="relearnSteps" value="${h(stepsToText(p.relearnSteps || []))}" placeholder="10m"></label>
        <label class="field"><span>Gewünschte Behaltensrate</span><input name="desiredRetention" type="number" step="0.01" min="0.7" max="0.99" inputmode="decimal" value="${p.desiredRetention}"></label>
        <label class="field"><span>Maximales Intervall (Tage)</span><input name="maxIvl" type="number" min="1" inputmode="numeric" value="${p.maxIvl}"></label>
        <label class="field check-field"><span>Zufallsstreuung (Fuzz)</span><input name="fuzz" type="checkbox" ${p.fuzz !== false ? 'checked' : ''}></label>
        <label class="field col"><span>FSRS-Parameter <small class="muted" id="paramInfo"></small></span>
          <textarea name="params" rows="3" placeholder="leer = Standardwerte von FSRS-6">${h((p.params || []).join(', '))}</textarea>
          <small class="muted">In Anki: Stapeloptionen → FSRS → Parameter kopieren und hier einfügen. Werden beim Import automatisch übernommen.</small></label>
        <button class="primary" type="submit">Voreinstellung speichern</button>
      </form>

      ${decks.length > 1 && presets.length > 1 ? `
      <div class="group">
        <div class="group-title">Stapel → Voreinstellung</div>
        ${decks.map((d) => `<label class="field"><span>${h(d.name.replaceAll('::', ' › '))}</span>
          <select data-deckpreset="${d.id}">${presets.map((x) => `<option value="${x.id}" ${x.id === d.presetId ? 'selected' : ''}>${h(x.name)}</option>`).join('')}</select></label>`).join('')}
      </div>` : ''}

      <form id="globalForm" class="group">
        <div class="group-title">Allgemein</div>
        <label class="field"><span>Neuer Tag beginnt um (Uhr)</span><input name="rollover" type="number" min="0" max="23" inputmode="numeric" value="${s.rollover}"></label>
        <label class="field"><span>Vorauslernen bis (Minuten)</span><input name="learnAheadMin" type="number" min="0" max="120" inputmode="numeric" value="${s.learnAheadMin}"></label>
        <label class="field check-field"><span>Audio automatisch abspielen</span><input name="autoplay" type="checkbox" ${s.autoplay ? 'checked' : ''}></label>
        <label class="field check-field"><span>Intervalle über den Knöpfen zeigen</span><input name="showIntervals" type="checkbox" ${s.showIntervals ? 'checked' : ''}></label>
        <button type="submit">Speichern</button>
      </form>

      <div class="group about">
        <div class="group-title">Über</div>
        <p>Karteikasten ${APP_VERSION} · Planung mit FSRS (ts-fsrs), wie in Anki. Alle Daten bleiben auf diesem Gerät.</p>
        <p class="muted">Tastatur: Leertaste/Enter = aufdecken bzw. „Gut“, 1–4 = bewerten, Z = rückgängig, R = Audio.</p>
      </div>
    </section>`;

  const zoomInput = $('#cardZoom');
  zoomInput.oninput = () => {
    $('#zoomVal').textContent = zoomInput.value + ' %';
    $('#zoomSample').style.zoom = String(zoomInput.value / 100);
  };
  zoomInput.onchange = () => saveSettings({ cardZoom: +zoomInput.value });

  const form = $('#presetForm');
  const info = () => {
    const n = form.params.value.split(/[\s,;]+/).filter(Boolean).length;
    $('#paramInfo').textContent = n ? `(${n} Werte → ${[17, 19, 21].includes(n) ? modelVersion(Array(n)) : 'ungültig'})` : '(Standardwerte)';
  };
  info();
  form.params.oninput = info;
  form.pid.onchange = () => showSettings(+form.pid.value);
  form.onsubmit = async (e) => {
    e.preventDefault();
    try {
      const params = form.params.value.split(/[\s,;]+/).filter(Boolean).map((x) => {
        const v = parseFloat(x);
        if (!Number.isFinite(v)) throw new Error(`„${x}“ ist keine Zahl`);
        return v;
      });
      if (params.length && ![17, 19, 21].includes(params.length)) throw new Error('FSRS braucht 17, 19 oder 21 Parameter (oder leer lassen).');
      const dr = parseFloat(String(form.desiredRetention.value).replace(',', '.'));
      if (!(dr >= 0.7 && dr <= 0.99)) throw new Error('Behaltensrate muss zwischen 0,70 und 0,99 liegen.');
      const next = {
        ...p,
        newPerDay: Math.max(0, parseInt(form.newPerDay.value, 10) || 0),
        revPerDay: Math.max(0, parseInt(form.revPerDay.value, 10) || 0),
        learnSteps: parseSteps(form.learnSteps.value),
        relearnSteps: parseSteps(form.relearnSteps.value),
        desiredRetention: dr,
        maxIvl: Math.max(1, parseInt(form.maxIvl.value, 10) || 36500),
        fuzz: form.fuzz.checked,
        params,
      };
      await savePreset(next);
      toast('Gespeichert');
    } catch (err) {
      toast(err.message, 4000);
    }
  };
  for (const sel of view.querySelectorAll('[data-deckpreset]')) {
    sel.onchange = async () => {
      const d = col.decks.get(+sel.dataset.deckpreset);
      await saveDeck({ ...d, presetId: +sel.value });
      toast('Zuordnung gespeichert');
    };
  }
  $('#globalForm').onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target;
    await saveSettings({
      rollover: Math.min(23, Math.max(0, parseInt(f.rollover.value, 10) || 0)),
      learnAheadMin: Math.min(120, Math.max(0, parseInt(f.learnAheadMin.value, 10) || 0)),
      autoplay: f.autoplay.checked,
      showIntervals: f.showIntervals.checked,
    });
    toast('Gespeichert');
  };
}

// ================================================================ Start
async function start() {
  for (const b of document.querySelectorAll('#tabbar button')) {
    b.onclick = () => ({ decks: showDecks, data: showData, settings: showSettings }[b.dataset.tab]());
  }
  try {
    await loadCollection();
    ui.collapsed = new Set((await DB.getMeta('collapsed')) || []);
  } catch (e) {
    view.innerHTML = `<div class="empty"><h2>Speicher nicht verfügbar</h2><p>${h(e.message)}</p><p>Im privaten Modus von Safari kann die App keine Daten speichern.</p></div>`;
    return;
  }
  showDecks();
  document.addEventListener('visibilitychange', async () => {
    if (document.visibilityState === 'visible' && !ui.session && ui.tab === 'decks' && (await refreshToday())) showDecks();
  });
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || local)) {
    // Neue Version installiert -> neu laden (beim Lernen erst nach dem Verlassen der Sitzung)
    const hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController) return;
      if (ui.session) ui.pendingReload = true;
      else location.reload();
    });
    try {
      const reg = await navigator.serviceWorker.register('sw.js');
      // Home-Bildschirm-Apps werden oft nur fortgesetzt, nicht neu geladen: dabei nach Updates schauen
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') reg.update().catch(() => {});
      });
    } catch (e) {
      console.warn('Service Worker:', e);
    }
  }
}

start();
