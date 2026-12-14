// FSRS-Anbindung über ts-fsrs (gleiches Modell wie Anki: FSRS-6, bzw. 5/4.5 bei älteren Parametern).
import { MIN, DAY, minutesToStep } from './util.js';

const { DefaultScheduler, Rating, State } = globalThis.FSRS;
export { Rating, State };

// ts-fsrs nutzt crypto.randomUUID – auf http-Seiten (z. B. Test im WLAN) fehlt es.
if (globalThis.crypto && !crypto.randomUUID) {
  crypto.randomUUID = () => '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, (c) =>
    (c ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (c / 4)))).toString(16));
}

export const DEFAULT_PRESET = {
  id: 1,
  name: 'Standard',
  newPerDay: 20,
  revPerDay: 200,
  learnSteps: [1, 10],
  relearnSteps: [10],
  desiredRetention: 0.9,
  maxIvl: 36500,
  params: [], // leer = FSRS-6-Standardwerte
  fuzz: true,
};

export function modelVersion(params) {
  if (params?.length === 21) return 'FSRS-6';
  if (params?.length === 19) return 'FSRS-5';
  if (params?.length === 17) return 'FSRS-4.5';
  return 'FSRS-6';
}

const cache = new Map();

/** Liefert (gecacht) einen Scheduler für Voreinstellung + gewünschte Behaltensrate. */
export async function getScheduler(preset, desiredRetention) {
  const params = Array.isArray(preset.params) ? preset.params : [];
  const valid = [17, 19, 21].includes(params.length);
  const opts = {
    version: modelVersion(valid ? params : []),
    desiredRetention: desiredRetention || preset.desiredRetention || 0.9,
    enableShortTerm: true,
    learningSteps: (preset.learnSteps || []).filter((m) => m > 0).map(minutesToStep),
    relearningSteps: (preset.relearnSteps || []).filter((m) => m > 0).map(minutesToStep),
    allowModelOverride: false,
    enableFuzz: preset.fuzz !== false,
    maximumInterval: preset.maxIvl || 36500,
  };
  if (valid) opts.weights = params;
  const key = JSON.stringify(opts);
  if (!cache.has(key)) cache.set(key, DefaultScheduler(opts));
  return cache.get(key);
}

export function newFsrs() {
  return { stability: 0, difficulty: 0, state: State.New, scheduleStatus: 'new', dueAt: 0, lastReviewAt: null, reps: 0, lapses: 0, scheduledDays: 0, learningStep: 0 };
}

export function statusFor(state) {
  return state === State.New ? 'new' : state === State.Review ? 'review' : 'learning';
}

function toTs(card, now) {
  const f = card.fsrs;
  return {
    stability: f.stability,
    difficulty: f.difficulty,
    state: f.state,
    scheduleStatus: statusFor(f.state),
    dueAt: new Date(f.state === State.New ? now : f.dueAt),
    lastReviewAt: f.lastReviewAt ? new Date(f.lastReviewAt) : null,
    reps: f.reps,
    lapses: f.lapses,
    scheduledDays: f.scheduledDays,
    learningStep: f.learningStep,
    cardId: String(card.id),
  };
}

function fromTs(c) {
  return {
    stability: c.stability,
    difficulty: c.difficulty,
    state: c.state,
    scheduleStatus: statusFor(c.state),
    dueAt: c.dueAt.getTime(),
    lastReviewAt: c.lastReviewAt ? c.lastReviewAt.getTime() : null,
    reps: c.reps,
    lapses: c.lapses,
    scheduledDays: c.scheduledDays,
    learningStep: c.learningStep,
  };
}

/**
 * Anki wiederholt bei „Schwer“ ab dem zweiten Lernschritt den aktuellen Schritt;
 * ts-fsrs nimmt immer den Mittelwert der ersten beiden Schritte. Hier angleichen.
 */
function ankiHard(prev, next, grade, preset, now) {
  if (grade !== Rating.Hard) return next;
  if (prev.state !== State.Learning && prev.state !== State.Relearning) return next;
  if (next.state !== prev.state) return next;
  const steps = ((prev.state === State.Learning ? preset.learnSteps : preset.relearnSteps) || []).filter((m) => m > 0);
  const idx = prev.learningStep;
  if (idx > 0 && idx < steps.length) {
    next.dueAt = now + steps[idx] * MIN;
    next.scheduledDays = 0;
  }
  return next;
}

/** Vorschau aller vier Bewertungen: [{grade, fsrs, ms}] */
export async function preview(card, preset, dr, now = Date.now()) {
  const sch = await getScheduler(preset, dr);
  const res = [];
  for (const item of sch.preview({ card: toTs(card, now), now: new Date(now) })) {
    const f = ankiHard(card.fsrs, fromTs(item.card), item.grade, preset, now);
    res.push({ grade: item.grade, fsrs: f, ms: f.dueAt - now, at: now });
  }
  return res;
}

/**
 * Bewertet eine Karte; liefert neuen FSRS-Zustand + Anki-kompatiblen Revlog-Eintrag.
 * Wird die beim Aufdecken berechnete Vorschau übergeben, gilt exakt das angezeigte Intervall
 * (wie in Anki; sonst könnte die Zufallsstreuung ein anderes Intervall ergeben).
 */
export async function answer(card, grade, preset, dr, now = Date.now(), takenMs = 0, previewList = null) {
  const prev = card.fsrs;
  let next;
  const shown = previewList?.find((p) => p.grade === grade);
  if (shown) {
    next = { ...shown.fsrs };
    now = shown.at ?? now;
  } else {
    const sch = await getScheduler(preset, dr);
    const r = sch.review({ card: toTs(card, now), grade, now: new Date(now) });
    next = ankiHard(prev, fromTs(r.card), grade, preset, now);
  }
  const rev = {
    cid: card.id,
    ease: grade,
    type: prev.state === State.Review ? 1 : prev.state === State.Relearning ? 2 : 0,
    ivl: next.state === State.Review ? Math.max(1, Math.round(next.scheduledDays)) : -Math.round((next.dueAt - now) / 1000),
    lastIvl: prev.state === State.Review ? Math.round(prev.scheduledDays)
      : prev.state === State.New ? 0
      : -Math.max(0, Math.round(((prev.dueAt || now) - (prev.lastReviewAt || now)) / 1000)),
    factor: Math.round(((next.difficulty - 1) / 9) * 1000 + 100),
    time: Math.min(60_000, Math.max(0, Math.round(takenMs))),
    src: 'app',
    after: next,
  };
  return { fsrs: next, rev };
}

/**
 * Berechnet Stabilität/Schwierigkeit aus dem Wiederholungsverlauf (wie Anki beim Einschalten von FSRS).
 * entries: [{id (ms), ease, type, factor}] aufsteigend sortiert.
 */
export async function replayHistory(entries, preset, dr) {
  const sch = await getScheduler({ ...preset, fuzz: false }, dr);
  let card = null;
  for (const e of entries) {
    if (e.type === 4 && e.factor === 0) { card = null; continue; } // „Vergessen“ setzt den Verlauf zurück
    if (e.type > 3 || e.ease < 1 || e.ease > 4) continue;
    const now = new Date(e.id);
    if (!card) card = sch.newCard({ now });
    try {
      card = sch.review({ card, grade: e.ease, now }).card;
    } catch {
      /* fehlerhafte Einträge überspringen */
    }
  }
  if (!card || card.state === State.New) return null;
  return { stability: card.stability, difficulty: card.difficulty, lastReviewAt: card.lastReviewAt?.getTime() ?? null };
}

/** Abrufwahrscheinlichkeit jetzt (für Statistik). */
export async function retrievability(card, preset, dr, now = Date.now()) {
  if (card.fsrs.state === State.New || !card.fsrs.lastReviewAt) return null;
  const sch = await getScheduler(preset, dr);
  const days = Math.max(0, (now - card.fsrs.lastReviewAt) / DAY);
  return sch.model.forgettingCurve({ stability: card.fsrs.stability, difficulty: card.fsrs.difficulty }, days);
}
