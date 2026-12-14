// Hilfsfunktionen: Tagesgrenzen, Formatierung, Schritte.

export const MIN = 60_000;
export const HOUR = 60 * MIN;
export const DAY = 24 * HOUR;

/** Beginn des aktuellen Lerntages (Anki: „Nächster Tag beginnt um“ – Standard 4 Uhr). */
export function dayStart(now = Date.now(), rollover = 4) {
  const d = new Date(now);
  const s = new Date(d.getFullYear(), d.getMonth(), d.getDate(), rollover);
  if (s.getTime() > now) s.setDate(s.getDate() - 1);
  return s.getTime();
}

export function nextDayStart(now = Date.now(), rollover = 4) {
  const s = new Date(dayStart(now, rollover));
  s.setDate(s.getDate() + 1);
  return s.getTime();
}

/** Anki-Tagesnummer (relativ zur Sammlungserstellung crt, in Sekunden) -> Zeitstempel in ms. */
export function ankiDayToMs(crtSec, day, rollover = 4) {
  const base = new Date(crtSec * 1000 + 6 * HOUR); // +6h: robust gegen kleine Zeitzonen-Verschiebungen
  return new Date(base.getFullYear(), base.getMonth(), base.getDate() + day, rollover).getTime();
}

/** Zeitstempel -> Anki-Tagesnummer (für den Export zurück nach Anki). */
export function msToAnkiDay(crtSec, ms, rollover = 4) {
  const base = new Date(crtSec * 1000 + 6 * HOUR);
  const day0 = new Date(base.getFullYear(), base.getMonth(), base.getDate(), rollover);
  const start = new Date(dayStart(ms, rollover));
  return Math.round((start - day0) / DAY);
}

const nf1 = new Intl.NumberFormat('de-DE', { maximumFractionDigits: 1 });

/** Intervall-Beschriftung wie bei Anki („10 Min“, „4 T“, „2,1 Mon“). */
export function fmtInterval(ms) {
  if (ms < MIN) return '<1 Min';
  if (ms < HOUR) return Math.round(ms / MIN) + ' Min';
  if (ms < DAY) return nf1.format(ms / HOUR) + ' Std';
  const days = ms / DAY;
  if (days < 30) return Math.round(days) + ' T';
  if (days < 365) return nf1.format(days / 30) + ' Mon';
  return nf1.format(days / 365) + ' J';
}

export function fmtTime(ms) {
  return new Date(ms).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
}

export function fmtDate(ms) {
  return new Date(ms).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' });
}

/** Minuten -> Schritt-Text für ts-fsrs („1m“, „1h“, „2d“). */
export function minutesToStep(m) {
  if (m >= 1440 && m % 1440 === 0) return m / 1440 + 'd';
  if (m >= 60 && m % 60 === 0) return m / 60 + 'h';
  return +m.toFixed(4) + 'm';
}

/** Benutzer-Eingabe „1m 10m 1h 2d“ (oder „1 10“) -> Minuten. */
export function parseSteps(text) {
  const out = [];
  for (const part of String(text).trim().split(/[\s,;]+/).filter(Boolean)) {
    const m = part.match(/^(\d+(?:[.,]\d+)?)\s*([smhd]?)$/i);
    if (!m) throw new Error(`Ungültiger Schritt: „${part}“`);
    const v = parseFloat(m[1].replace(',', '.'));
    const unit = m[2].toLowerCase() || 'm';
    out.push(unit === 's' ? v / 60 : unit === 'h' ? v * 60 : unit === 'd' ? v * 1440 : v);
  }
  return out;
}

export function stepsToText(steps) {
  return steps.map(minutesToStep).join(' ');
}

export function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

const scratch = typeof document !== 'undefined' ? document.createElement('div') : null;
export function stripHtml(html) {
  if (!scratch) return String(html).replace(/<[^>]*>/g, '');
  const doc = new DOMParser().parseFromString(String(html), 'text/html');
  return doc.body.textContent || '';
}

export function plural(n, one, many) {
  return `${n} ${n === 1 ? one : many}`;
}

export function fmtBytes(b) {
  if (b < 1024) return b + ' B';
  if (b < 1024 ** 2) return nf1.format(b / 1024) + ' KB';
  if (b < 1024 ** 3) return nf1.format(b / 1024 ** 2) + ' MB';
  return nf1.format(b / 1024 ** 3) + ' GB';
}

export const nextFrame = () => new Promise((r) => requestAnimationFrame(() => r()));
