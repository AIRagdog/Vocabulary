// „Für Claude“: Karten, bei denen Begriffe oder Zusammenhänge offen bleiben, merken und gesammelt
// als knappen Markdown-Text an Claude (oder eine andere KI) geben.
//
// Gespeichert wird je Karte nur eine Textfassung (Vorderseite, Rückseite, Stapel, eigene Frage) im
// IndexedDB-Speicher „marked“. Die Karte selbst bleibt in ihrem Stapel und wird normal weitergelernt;
// ein Import aus Anki ändert an der Sammlung nichts.
import * as DB from './db.js';
import { renderCard } from './render.js';

export const DEFAULT_PROMPT = `Ich lerne mit Karteikarten. Bei den Karten unten bleiben für mich Begriffe oder Zusammenhänge offen.

Erkläre bitte zu jeder Karte (Nummern beibehalten):
- die Begriffe und Konzepte, die die Karte voraussetzt, aber nicht erklärt,
- warum die Antwort stimmt und wie sie ins größere Thema passt,
- falls hilfreich: ein Beispiel oder eine Eselsbrücke.
Steht bei einer Karte „Unklar:“, beantworte diese Frage zuerst. Bleib knapp und verständlich. Ist eine Karte fachlich falsch oder missverständlich, sag es.`;

// Feste Legende – bleibt auch bei geänderter Anweisung erhalten, damit das Format verständlich ist.
const LEGEND = 'Format: F = Vorderseite, A = Rückseite, Lückentext = gesuchter Teil **fett**, Unklar = meine Frage dazu, [Bild] = Bild auf der Karte (nicht mitgeschickt).';

// ---------------------------------------------------------------- Karte -> Text
const BLOCK = new Set(['div', 'p', 'li', 'ul', 'ol', 'tr', 'table', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'pre',
  'section', 'article', 'header', 'footer', 'dl', 'dt', 'dd', 'figure', 'figcaption']);
const SKIP = new Set(['script', 'style', 'input', 'textarea', 'select', 'canvas', 'audio', 'video', 'template', 'svg', 'object', 'iframe', 'rp']);

function walk(node, opt) {
  let s = '';
  for (const n of node.childNodes) {
    if (n.nodeType === 3) { s += n.nodeValue.replace(/\s+/g, ' '); continue; }
    if (n.nodeType !== 1) continue;
    const tag = n.localName;
    if (SKIP.has(tag) || n.classList.contains('missing-field') || n.classList.contains('io-shape')) continue;
    if (tag === 'br') { s += '\n'; continue; }
    if (tag === 'hr') { s += '\n'; continue; }
    if (tag === 'img') { opt.images++; s += ' [Bild] '; continue; }
    if (tag === 'button') { if (n.dataset.text) s += ` ${n.dataset.text} `; continue; } // {{tts:…}}
    if (tag === 'rt') { s += `(${n.textContent.trim()})`; continue; }
    if (tag === 'summary') { s += n.textContent.trim() + ': '; continue; }
    let inner = walk(n, opt);
    if (opt.bold && n.classList.contains('cloze') && inner.trim()) inner = inner.replace(/^(\s*)([\s\S]*?)(\s*)$/, '$1**$2**$3');
    if (tag === 'li') inner = '- ' + inner.trim();
    if ((tag === 'td' || tag === 'th') && n.previousElementSibling) inner = ' | ' + inner;
    if (tag === 'details') inner = ` (${inner.trim()}) `;
    s += BLOCK.has(tag) ? `\n${inner}\n` : inner;
  }
  return s;
}

/**
 * Anki-HTML -> knapper Klartext. answer: Vorderseite ({{FrontSide}} bzw. alles vor <hr id=answer>) weglassen,
 * Lücken **fett**. Liefert {text, images}.
 */
export function htmlToText(html, { answer = false } = {}) {
  const src = String(html)
    .replace(/\[sound:[^\]]*\]/g, ' ')
    .replace(/\[anki:tts[^\]]*\]([\s\S]*?)\[\/anki:tts\]/g, ' $1 ');
  const doc = new DOMParser().parseFromString(`<body>${src}</body>`, 'text/html');
  if (answer) {
    doc.querySelectorAll('.front-side').forEach((el) => el.remove());
    const hr = doc.querySelector('hr#answer');
    if (hr && doc.body.firstChild) {
      const r = doc.createRange();
      r.setStartBefore(doc.body.firstChild);
      r.setEndBefore(hr);
      r.deleteContents();
      hr.remove();
    }
  }
  const opt = { bold: answer, images: 0 };
  const text = walk(doc.body, opt)
    .replace(/ /g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{2,}/g, '\n')
    .trim();
  return { text, images: opt.images };
}

/** Textfassung einer Karte, wie sie im Ordner „Für Claude“ gespeichert wird. */
export function cardToText(card, note, nt, deckName) {
  const { q, a } = renderCard(card, note, nt, deckName);
  const cloze = nt.kind === 1;
  const qt = htmlToText(q);
  const at = htmlToText(a, { answer: true });
  return {
    kind: cloze ? 'cloze' : 'basic',
    q: cloze ? '' : qt.text,
    a: at.text,
    images: cloze ? at.images : qt.images + at.images,
  };
}

// ---------------------------------------------------------------- Speicher
export const getMarked = (cid) => DB.get('marked', cid);
export const countMarked = () => DB.count('marked');

export async function listMarked() {
  return (await DB.getAll('marked')).sort((x, y) => x.at - y.at);
}

export async function mark(card, note, nt, deckName) {
  const entry = {
    cid: card.id,
    nid: card.nid,
    did: card.did,
    deck: deckName,
    ...cardToText(card, note, nt, deckName),
    memo: '',
    at: Date.now(),
    sentAt: 0,
  };
  await DB.put('marked', entry);
  return entry;
}

export async function saveMarked(entry) {
  await DB.put('marked', entry);
  return entry;
}

export const unmark = (cid) => DB.del('marked', cid);

export async function removeMarked(cids) {
  await DB.batch(cids.map((cid) => ({ store: 'marked', del: cid })));
}

export async function markSent(entries, at = Date.now()) {
  await DB.batch(entries.map((e) => ({ store: 'marked', put: { ...e, sentAt: at } })));
}

// ---------------------------------------------------------------- Export
const indent = (s) => String(s).replace(/\n/g, '\n   ');

/**
 * Baut den Text für Claude: Anweisung, Legende, dann die Karten nach Stapel gruppiert und
 * durchnummeriert. Bewusst knapp (wenige Zeichen pro Karte, kein HTML, Stapelname nur einmal).
 */
export function buildExport(entries, prompt = DEFAULT_PROMPT) {
  const byDeck = new Map();
  for (const e of [...entries].sort((x, y) => (x.deck || '').localeCompare(y.deck || '', 'de') || x.at - y.at)) {
    const k = e.deck || 'Ohne Stapel';
    if (!byDeck.has(k)) byDeck.set(k, []);
    byDeck.get(k).push(e);
  }
  const out = [(prompt || DEFAULT_PROMPT).trim(), '', LEGEND, ''];
  let n = 0;
  for (const [deck, list] of byDeck) {
    out.push(`## ${deck.replaceAll('::', ' › ')}`, '');
    for (const e of list) {
      const lines = e.kind === 'cloze'
        ? [`Lückentext: ${indent(e.a || '–')}`]
        : [`F: ${indent(e.q || '–')}`, `A: ${indent(e.a || '–')}`];
      if (e.memo?.trim()) lines.push(`Unklar: ${indent(e.memo.trim())}`);
      out.push(`${++n}. ${lines.join('\n   ')}`);
    }
    out.push('');
  }
  return out.join('\n').trim() + '\n';
}
