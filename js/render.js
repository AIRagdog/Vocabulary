// Kartendarstellung: Anki-Vorlagen ({{Feld}}, {{#Feld}}, {{cloze:Text}}, {{type:…}}, {{hint:…}} …),
// Lückentexte inkl. Bildverdeckung, Medien und Audio.
import { escapeHtml, stripHtml } from './util.js';

// ---------------------------------------------------------------- Vorlagen-Parser
function parseTemplate(src) {
  const root = { children: [] };
  const stack = [root];
  const re = /\{\{(.+?)\}\}/gs;
  let last = 0, m;
  while ((m = re.exec(src))) {
    if (m.index > last) stack.at(-1).children.push(src.slice(last, m.index));
    last = re.lastIndex;
    const tag = m[1].trim();
    if (tag[0] === '#' || tag[0] === '^') {
      const node = { cond: tag.slice(1).trim(), neg: tag[0] === '^', children: [] };
      stack.at(-1).children.push(node);
      stack.push(node);
    } else if (tag[0] === '/') {
      const name = tag.slice(1).trim();
      // passenden offenen Block schließen (tolerant bei Fehlern)
      for (let i = stack.length - 1; i > 0; i--) {
        if (stack[i].cond === name) { stack.length = i; break; }
      }
    } else {
      stack.at(-1).children.push({ repl: tag });
    }
  }
  if (last < src.length) stack.at(-1).children.push(src.slice(last));
  return root.children;
}

const nonEmpty = (v) => v != null && stripHtml(String(v)).replace(/\s|&nbsp;/g, '') !== '' || /<img|\[sound:/i.test(String(v ?? ''));

// ---------------------------------------------------------------- Lückentexte
function parseCloze(s) {
  const root = [];
  const stack = [{ children: root }];
  let buf = '', i = 0;
  const flush = () => { if (buf) { stack.at(-1).children.push(buf); buf = ''; } };
  const open = /\{\{c(\d+)::/y;
  while (i < s.length) {
    open.lastIndex = i;
    const m = open.exec(s);
    if (m) {
      flush();
      const node = { n: +m[1], children: [] };
      stack.at(-1).children.push(node);
      stack.push(node);
      i = open.lastIndex;
      continue;
    }
    if (s.startsWith('}}', i) && stack.length > 1) {
      flush();
      const node = stack.pop();
      splitHint(node);
      i += 2;
      continue;
    }
    buf += s[i++];
  }
  flush();
  // nicht geschlossene Lücken: als Text behandeln
  while (stack.length > 1) {
    const node = stack.pop();
    const parent = stack.at(-1).children;
    parent.splice(parent.indexOf(node), 1, `{{c${node.n}::`, ...node.children);
  }
  return root;
}

function splitHint(node) {
  const lastIdx = node.children.length - 1;
  const last = node.children[lastIdx];
  if (typeof last === 'string') {
    const k = last.lastIndexOf('::');
    if (k >= 0) {
      node.hint = last.slice(k + 2);
      node.children[lastIdx] = last.slice(0, k);
    }
  }
}

function clozeText(nodes) {
  return nodes.map((n) => (typeof n === 'string' ? n : clozeText(n.children))).join('');
}

function renderClozeNodes(nodes, active, side) {
  let out = '';
  for (const n of nodes) {
    if (typeof n === 'string') { out += n; continue; }
    const raw = clozeText(n.children);
    if (raw.startsWith('image-occlusion:')) { out += ioShape(raw, n.n, n.n === active); continue; }
    if (n.n === active) {
      out += side === 'q'
        ? `<span class="cloze" data-cloze="${escapeHtml(raw)}" data-ordinal="${n.n}">[${n.hint ? n.hint : '...'}]</span>`
        : `<span class="cloze" data-ordinal="${n.n}">${renderClozeNodes(n.children, active, side)}</span>`;
    } else {
      out += `<span class="cloze-inactive" data-ordinal="${n.n}">${renderClozeNodes(n.children, active, side)}</span>`;
    }
  }
  return out;
}

function clozeOnly(nodes, active) {
  const res = [];
  const walk = (ns) => ns.forEach((n) => {
    if (typeof n === 'string') return;
    if (n.n === active) res.push(clozeText(n.children));
    else walk(n.children);
  });
  walk(nodes);
  return res.join(', ');
}

// Bildverdeckung (Image Occlusion): Form als Daten-Element, wird nach dem Einfügen gezeichnet.
function ioShape(raw, n, active) {
  const parts = raw.split(':');
  const shape = parts[1] || 'rect';
  const props = {};
  for (const p of parts.slice(2)) {
    const k = p.indexOf('=');
    if (k > 0) props[p.slice(0, k)] = p.slice(k + 1);
  }
  const attrs = Object.entries(props).map(([k, v]) => `data-${k.replace(/[^a-z0-9_-]/gi, '')}="${escapeHtml(v)}"`).join(' ');
  return `<div class="cloze io-shape" data-shape="${escapeHtml(shape)}" data-ordinal="${n}" data-active="${active ? 1 : 0}" ${attrs}></div>`;
}

// ---------------------------------------------------------------- Filter
function furigana(s, mode) {
  return s.replace(/ ?([^ >]+?)\[(.+?)\]/g, (_, base, reading) =>
    mode === 'kana' ? reading : mode === 'kanji' ? base : `<ruby><rb>${base}</rb><rt>${reading}</rt></ruby>`);
}

function applyFilters(value, filters, ctx, fieldName) {
  let v = value ?? '';
  // Anki wendet Filter von rechts nach links an
  for (const f of [...filters].reverse()) {
    const name = f.split(' ')[0];
    switch (name) {
      case 'text': v = escapeHtml(stripHtml(v)); break;
      case 'cloze': v = renderClozeNodes(parseCloze(v), ctx.card.ord + 1, ctx.side); break;
      case 'cloze-only': v = clozeOnly(parseCloze(v), ctx.card.ord + 1); break;
      case 'hint':
        v = nonEmpty(v) ? `<details class="hint"><summary>${escapeHtml(fieldName)}</summary>${v}</details>` : '';
        break;
      case 'furigana': case 'kana': case 'kanji': v = furigana(v, name); break;
      case 'type': {
        const expected = filters.includes('cloze') ? clozeOnly(parseCloze(value), ctx.card.ord + 1) : value;
        v = typeBox(stripHtml(expected), ctx);
        return v; // „type“ ist immer der äußerste Filter
      }
      case 'tts': {
        const lang = (f.split(' ')[1] || '').replace(/_/g, '-');
        v = `<button class="replay-btn" data-tts="${escapeHtml(lang)}" data-text="${escapeHtml(stripHtml(v))}" aria-label="Vorlesen">🔊</button>`;
        break;
      }
      default: break; // unbekannte Filter (z. B. nc:) -> Wert unverändert
    }
  }
  return v;
}

function typeBox(expected, ctx) {
  if (ctx.side === 'q') return ctx.stripType ? '' : '<input class="typeans" id="typeans" type="text" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" placeholder="Antwort eingeben …">';
  const typed = (ctx.typed ?? '').trim();
  const exp = expected.trim();
  const ok = typed.toLowerCase() === exp.toLowerCase();
  if (!typed) return `<div class="typeans-result"><span class="typeans-expected">${escapeHtml(exp)}</span></div>`;
  return `<div class="typeans-result ${ok ? 'ok' : 'bad'}">${ok
    ? `<span class="typeans-good">✓ ${escapeHtml(exp)}</span>`
    : `<span class="typeans-wrong">${escapeHtml(typed)}</span><span class="typeans-arrow">↓</span><span class="typeans-expected">${escapeHtml(exp)}</span>`}</div>`;
}

// ---------------------------------------------------------------- Vorlage rendern
function renderNodes(nodes, ctx) {
  let out = '';
  for (const n of nodes) {
    if (typeof n === 'string') { out += n; continue; }
    if (n.cond !== undefined) {
      const val = lookup(n.cond, ctx);
      const show = n.neg ? !nonEmpty(val) : nonEmpty(val);
      if (show) out += renderNodes(n.children, ctx);
      continue;
    }
    const parts = n.repl.split(':');
    const field = parts.pop().trim();
    const filters = parts.map((p) => p.trim());
    const val = lookup(field, ctx);
    if (val === undefined) {
      out += `<span class="missing-field">{{${escapeHtml(n.repl)}}}</span>`;
      continue;
    }
    out += filters.length ? applyFilters(val, filters, ctx, field) : val;
  }
  return out;
}

function lookup(name, ctx) {
  if (name in ctx.fields) return ctx.fields[name];
  switch (name) {
    case 'FrontSide': return ctx.frontSide ?? '';
    case 'Tags': return escapeHtml(ctx.note.tags.join(' '));
    case 'Type': return escapeHtml(ctx.nt.name);
    case 'Deck': return escapeHtml(ctx.deckName);
    case 'Subdeck': return escapeHtml(ctx.deckName.split('::').pop());
    case 'Card': return escapeHtml(ctx.template.name);
    case 'CardFlag': return ctx.card.flags ? `flag${ctx.card.flags}` : '';
    case 'CardID': return String(ctx.card.id);
    default: {
      // {{#c1}} bei Lückentext-Notizen
      const m = /^c(\d+)$/.exec(name);
      if (m && ctx.nt.kind === 1) return ctx.card.ord + 1 === +m[1] ? '1' : '';
      return undefined;
    }
  }
}

/** Liefert {q, a} als HTML-Text. typed = eingetippte Antwort (für {{type:…}}). */
export function renderCard(card, note, nt, deckName, typed = '') {
  const template = nt.kind === 1 ? nt.templates[0] : nt.templates.find((t) => t.ord === card.ord) || nt.templates[0];
  const fields = {};
  nt.fields.forEach((f, i) => (fields[f] = note.flds[i] ?? ''));
  const base = { card, note, nt, deckName, template, fields };
  const q = renderNodes(parseTemplate(template.qfmt), { ...base, side: 'q' });
  const frontForBack = renderNodes(parseTemplate(template.qfmt), { ...base, side: 'q', stripType: true });
  const a = renderNodes(parseTemplate(template.afmt), {
    ...base, side: 'a', typed, frontSide: `<div class="front-side">${frontForBack}</div>`,
  });
  return { q, a };
}

// ---------------------------------------------------------------- Einfügen ins Dokument
const BASE_CSS = `
:host { display: block; height: 100%; }
.card { font-family: -apple-system, system-ui, sans-serif; font-size: 20px; line-height: 1.5; text-align: center;
  color: #1c1c1e; background-color: transparent; padding: 18px 16px 32px; min-height: 100%; box-sizing: border-box;
  overflow-wrap: anywhere; }
.card.nightMode.night_mode { color: #f2f2f7; background-color: #1c1c1e; }
img { max-width: 100%; height: auto; }
video { max-width: 100%; }
hr#answer { border: 0; border-top: 1px solid rgba(127,127,127,.35); margin: 18px 0; }
.cloze { font-weight: bold; color: #0a58ca; }
.nightMode .cloze { color: #7ab8ff; }
.missing-field { color: #c00; font-size: .7em; }
.replay-btn { font: inherit; font-size: .8em; border: 0; border-radius: 999px; width: 2.2em; height: 2.2em; margin: 0 .2em;
  background: rgba(10,132,255,.14); color: #0a84ff; cursor: pointer; vertical-align: middle; }
.typeans { display: block; margin: 12px auto 0; font: inherit; font-size: .9em; width: min(100%, 22em); padding: .4em .6em; border-radius: 10px;
  border: 1px solid rgba(127,127,127,.5); background: rgba(127,127,127,.08); color: inherit; text-align: center; }
.typeans-result { display: inline-flex; flex-direction: column; gap: .2em; font-family: ui-monospace, Menlo, monospace; }
.typeans-good { color: #1a9b4b; } .typeans-wrong { color: #d33; text-decoration: line-through; }
.typeans-expected { color: #1a9b4b; } .typeans-arrow { opacity: .5; }
details.hint summary { cursor: pointer; color: #0a84ff; }
ruby rt { font-size: .55em; }
#image-occlusion-container { position: relative; display: inline-block; max-width: 100%; }
#image-occlusion-container img { display: block; }
#image-occlusion-container canvas { display: none; }
.io-overlay { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; }
.io-shape { display: none; }
`;

function sanitize(html) {
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html');
  doc.querySelectorAll('script, iframe, object, embed, base, meta, link[rel="import"]').forEach((el) => el.remove());
  for (const el of doc.body.querySelectorAll('*')) {
    for (const attr of [...el.attributes]) {
      const n = attr.name.toLowerCase();
      if (n.startsWith('on')) el.removeAttribute(attr.name);
      else if ((n === 'href' || n === 'src' || n === 'xlink:href') && /^\s*javascript:/i.test(attr.value)) el.removeAttribute(attr.name);
    }
  }
  return doc.body;
}

function soundTags(html) {
  return html.replace(/\[sound:(.+?)\]/g, (_, f) =>
    `<button class="replay-btn" data-sound="${escapeHtml(f)}" aria-label="Abspielen">▶</button>`)
    .replace(/\[anki:tts([^\]]*)\]([\s\S]*?)\[\/anki:tts\]/g, (_, args, t) => {
      const lang = (/lang=([\w-]+)/.exec(args)?.[1] || '').replace(/_/g, '-');
      return `<button class="replay-btn" data-tts="${escapeHtml(lang)}" data-text="${escapeHtml(stripHtml(t))}" aria-label="Vorlesen">🔊</button>`;
    });
}

const isExternal = (s) => /^(https?:|data:|blob:|\/\/)/i.test(s);

async function resolveCssUrls(css, mediaUrl) {
  const names = [...css.matchAll(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g)].map((m) => m[2]).filter((n) => !isExternal(n));
  for (const n of new Set(names)) {
    const u = await mediaUrl(n);
    if (u) css = css.split(n).join(u);
  }
  return css;
}

/**
 * Kartengröße: skaliert den gesamten Karteninhalt (auch Vorlagen mit festen px-Schriftgrößen und Bilder).
 * „zoom“ verteilt den Inhalt neu auf die verfügbare Breite, es entsteht kein seitliches Scrollen.
 */
export function setZoom(wrap, percent) {
  if (!wrap) return;
  wrap.style.zoom = percent && percent !== 100 ? String(percent / 100) : '';
}

/**
 * Zeigt HTML im Schatten-DOM des Hosts an (Karten-CSS bleibt von der App getrennt).
 * mediaUrl(name) -> Promise<blobUrl|null>. Liefert {root, sounds}.
 */
export async function mount(host, html, { css = '', ord = 0, dark = false, mediaUrl, isAnswer = false, zoom = 100 }) {
  const root = host.shadowRoot || host.attachShadow({ mode: 'open' });
  const body = sanitize(soundTags(html, false));
  // Audio der Vorderseite (über {{FrontSide}}) wird beim Aufdecken nicht automatisch erneut abgespielt
  if (isAnswer) body.querySelectorAll('.front-side [data-sound], .front-side [data-tts]').forEach((b) => (b.dataset.front = '1'));

  // Medien (img/audio/video/source und style-Attribute)
  for (const el of body.querySelectorAll('[src]')) {
    const s = el.getAttribute('src');
    if (!s || isExternal(s)) continue;
    const u = await mediaUrl(s);
    if (u) el.setAttribute('src', u);
    else if (el.tagName === 'IMG') el.setAttribute('alt', `[Bild fehlt: ${s}]`);
  }
  for (const el of body.querySelectorAll('[style*="url("]')) el.setAttribute('style', await resolveCssUrls(el.getAttribute('style'), mediaUrl));
  for (const st of body.querySelectorAll('style')) st.textContent = await resolveCssUrls(st.textContent, mediaUrl);

  const style = document.createElement('style');
  style.textContent = BASE_CSS + '\n' + (await resolveCssUrls(css, mediaUrl));
  const wrap = document.createElement('div');
  wrap.id = 'qa';
  wrap.className = `card card${ord + 1}${dark ? ' nightMode night_mode' : ''}`;
  setZoom(wrap, zoom);
  wrap.append(...body.childNodes);
  root.replaceChildren(style, wrap);

  drawImageOcclusion(wrap, isAnswer);
  return { root, wrap };
}

// ---------------------------------------------------------------- Bildverdeckung zeichnen
function drawImageOcclusion(wrap, isAnswer) {
  const shapes = [...wrap.querySelectorAll('.io-shape')];
  if (!shapes.length) return;
  let container = wrap.querySelector('#image-occlusion-container');
  const img = (container || wrap).querySelector('img');
  if (!img) return;
  if (!container) {
    container = document.createElement('div');
    container.id = 'image-occlusion-container';
    img.replaceWith(container);
    container.append(img);
  }
  const NS = 'http://www.w3.org/2000/svg';
  const draw = () => {
    container.querySelector('.io-overlay')?.remove();
    const W = img.naturalWidth || 1, H = img.naturalHeight || 1;
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('class', 'io-overlay');
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.setAttribute('preserveAspectRatio', 'none');
    // neuere Anki-Versionen speichern Anteile (0..1), ältere Pixel
    const vals = shapes.flatMap((s) => ['left', 'top', 'width', 'height', 'rx', 'ry'].map((k) => parseFloat(s.dataset[k])).filter(Number.isFinite));
    const normalized = vals.length && vals.every((v) => v <= 1.001);
    const sx = (v) => (normalized ? v * W : v), sy = (v) => (normalized ? v * H : v);
    for (const s of shapes) {
      const active = s.dataset.active === '1';
      const occludeInactive = s.dataset.oi === '1';
      if (!active && !occludeInactive) continue;
      let fill, stroke;
      if (active) { fill = isAnswer ? 'rgba(255,142,142,0)' : '#ff8e8e'; stroke = isAnswer ? '#ff4d4d' : '#212121'; }
      else { fill = '#ffeba2'; stroke = '#212121'; }
      const d = s.dataset;
      let el;
      if (d.shape === 'ellipse') {
        el = document.createElementNS(NS, 'ellipse');
        const rx = sx(+d.rx || 0), ry = sy(+d.ry || 0);
        el.setAttribute('cx', sx(+d.left || 0) + rx); el.setAttribute('cy', sy(+d.top || 0) + ry);
        el.setAttribute('rx', rx); el.setAttribute('ry', ry);
      } else if (d.shape === 'polygon') {
        el = document.createElementNS(NS, 'polygon');
        const pts = (d.points || '').trim().split(/\s+/).map((p) => p.split(',').map(Number));
        el.setAttribute('points', pts.map(([x, y]) => `${sx(x)},${sy(y)}`).join(' '));
      } else if (d.shape === 'text') {
        continue;
      } else {
        el = document.createElementNS(NS, 'rect');
        el.setAttribute('x', sx(+d.left || 0)); el.setAttribute('y', sy(+d.top || 0));
        el.setAttribute('width', sx(+d.width || 0)); el.setAttribute('height', sy(+d.height || 0));
      }
      el.setAttribute('fill', fill);
      el.setAttribute('stroke', stroke);
      el.setAttribute('stroke-width', Math.max(1, W / 400));
      el.setAttribute('vector-effect', 'non-scaling-stroke');
      svg.append(el);
    }
    container.append(svg);
  };
  // „Toggle Masks“-Knopf der Anki-Vorlage (dessen Skript läuft hier nicht) selbst verdrahten
  wrap.querySelector('#toggle')?.addEventListener('click', (e) => {
    e.preventDefault();
    const svg = container.querySelector('.io-overlay');
    if (svg) svg.style.visibility = svg.style.visibility === 'hidden' ? '' : 'hidden';
  });
  if (img.complete && img.naturalWidth) draw();
  else img.addEventListener('load', draw, { once: true });
}
