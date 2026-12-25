import { requiredPicks, shuffle } from "./engine.mjs?v=7";

/**
 * Mock exams: one timed attempt at a full set of questions, graded at the end. Practice records are never touched.
 *
 * Mock:     { scenarios: { id, title, text }[], questions }  A question names its scenario only when the exam has them.
 * Mocks:    { [mock id]: { attempt: Attempt | null, last: Finished | null, history: Summary[] } }, history oldest first
 * Attempt:  { number, startedAt, endsAt, index, items: { id, scenario, order, picked, flagged }[] }
 * Finished: { number, startedAt, endsAt, finishedAt, seen, items } with `right` on every item
 * Summary:  { number, at, right, total, seconds, byDomain: { [domain id]: { right, total } } }
 */
/** The first set of an exam goes by the id of the exam itself, as it did before there was a second. */
export const mockIdOf = (examId, set) => (set === 1 ? examId : `${examId}-${set}`);
export const mockIdsOf = ({ id, mock }) => Array.from({ length: mock.sets }, (_, i) => mockIdOf(id, i + 1));

const NONE = { attempt: null, last: null, history: [] };

/** Scenarios are shuffled, and questions within them, but no question leaves its scenario. */
export function createAttempt({ mock, number, minutes, now, random = Math.random }) {
  const groups = mock.scenarios.length ? shuffle(mock.scenarios, random).map((s) => s.id) : [undefined];
  const questions = groups.flatMap((id) => shuffle(mock.questions.filter((q) => q.scenario === id), random));
  return {
    number,
    startedAt: now,
    endsAt: now + minutes * 60_000,
    index: 0,
    items: questions.map((q) => ({
      id: q.id,
      scenario: q.scenario ?? null,
      order: shuffle(q.choices.map((_, i) => i), random),
      picked: [],
      flagged: false,
    })),
  };
}

export const isExpired = (attempt, now) => now >= attempt.endsAt;

const byId = (mock) => new Map(mock.questions.map((q) => [q.id, q]));

const isComplete = (item, question) => item.picked.length === requiredPicks(question);

export function attemptSummary({ items }, mock) {
  const questions = byId(mock);
  const answered = items.filter((item) => isComplete(item, questions.get(item.id))).length;
  return { answered, unanswered: items.length - answered, flagged: items.filter((item) => item.flagged).length };
}

const withCurrentItem = (attempt, change) => ({
  ...attempt,
  items: attempt.items.map((item, i) => (i === attempt.index ? { ...item, ...change } : item)),
});

function graded({ history }, { index, ...attempt }, { mock, now }) {
  const questions = byId(mock);
  const finishedAt = Math.min(now, attempt.endsAt);
  const byDomain = {};
  const items = attempt.items.map((item) => {
    const question = questions.get(item.id);
    const right = isComplete(item, question) && item.picked.every((i) => question.choices[i].correct);
    const domain = (byDomain[question.domain] ??= { right: 0, total: 0 });
    domain.total += 1;
    if (right) domain.right += 1;
    return { ...item, right };
  });
  const summary = {
    number: attempt.number,
    at: finishedAt,
    right: items.filter((item) => item.right).length,
    total: items.length,
    seconds: Math.round((finishedAt - attempt.startedAt) / 1000),
    byDomain,
  };
  return { attempt: null, last: { ...attempt, finishedAt, seen: false, items }, history: [...history, summary] };
}

/**
 * What each event does to one exam. A null means that the event does not apply.
 * Events on a running attempt carry its `startedAt`, because another tab may have graded it and started the next one.
 */
const changes = {
  start: (entry, { attempt }) => (entry.attempt ? null : { ...entry, attempt }),
  pick: (entry, { picked, now }) => whileRunning(entry, now, { picked }),
  flag: (entry, { flagged, now }) => whileRunning(entry, now, { flagged }),
  move: (entry, { index }) =>
    entry.attempt.items[index] ? { ...entry, attempt: { ...entry.attempt, index } } : null,
  quit: (entry, { now }) => (isExpired(entry.attempt, now) ? null : { ...entry, attempt: null }),
  grade: (entry, event) => graded(entry, entry.attempt, event),
  seen: (entry) => (entry.last && !entry.last.seen ? { ...entry, last: { ...entry.last, seen: true } } : null),
};

const whileRunning = (entry, now, change) =>
  isExpired(entry.attempt, now) ? null : { ...entry, attempt: withCurrentItem(entry.attempt, change) };

const NEEDS_ATTEMPT = ["pick", "flag", "move", "quit", "grade"];

/** An event that does not apply returns the same object. */
export function reduceMocks(mocks, event) {
  const before = mocks[event.exam] ?? NONE;
  const isMeant = before.attempt !== null && before.attempt.startedAt === event.startedAt;
  if (NEEDS_ATTEMPT.includes(event.type) && !isMeant) return mocks;
  const entry = changes[event.type](before, event);
  return entry ? { ...mocks, [event.exam]: entry } : mocks;
}

/** Puts exam data into saved text and leaves the rest of the save as it is. A null means that there is no save to keep. */
export function replaceMocks(text, mocks) {
  const saved = parsed(text);
  return isObject(saved) ? JSON.stringify({ ...saved, mocks }) : null;
}

function parsed(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * Reads saved text of any quality. Only the parts that do not parse are dropped.
 * A null means that the save says nothing about mock exams, as saves of the version before them do.
 */
export function deserializeMocks(text) {
  const saved = parsed(text)?.mocks;
  if (saved === undefined) return null;
  if (!isObject(saved)) return {};
  return Object.fromEntries(
    Object.entries(saved)
      .filter(([, entry]) => isObject(entry))
      .map(([exam, { attempt, last, history }]) => [
        exam,
        {
          attempt: isAttempt(attempt) ? attempt : null,
          last: isFinished(last) ? last : null,
          history: Array.isArray(history) ? history.filter(isSummary) : [],
        },
      ]),
  );
}

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const isCount = (value) => Number.isInteger(value) && value >= 0;
const isShare = (value) => isObject(value) && isCount(value.right) && isCount(value.total) && value.right <= value.total;

const isItem = (item) =>
  isObject(item) &&
  typeof item.id === "string" &&
  (item.scenario === null || typeof item.scenario === "string") &&
  Array.isArray(item.order) &&
  item.order.toSorted((a, b) => a - b).every((n, i) => n === i) &&
  Array.isArray(item.picked) &&
  item.picked.every((n) => item.order.includes(n)) &&
  typeof item.flagged === "boolean";

const isTaken = (round) =>
  isObject(round) &&
  isCount(round.number) &&
  Number.isFinite(round.startedAt) &&
  Number.isFinite(round.endsAt) &&
  Array.isArray(round.items) &&
  round.items.length > 0 &&
  round.items.every(isItem);

const isAttempt = (round) => isTaken(round) && isCount(round.index) && round.index < round.items.length;

const isFinished = (round) =>
  isTaken(round) &&
  Number.isFinite(round.finishedAt) &&
  typeof round.seen === "boolean" &&
  round.items.every((item) => typeof item.right === "boolean");

const isSummary = (summary) =>
  isShare(summary) &&
  isCount(summary.number) &&
  Number.isFinite(summary.at) &&
  isCount(summary.seconds) &&
  isObject(summary.byDomain) &&
  Object.values(summary.byDomain).every(isShare);

/** Fits an attempt to the questions that exist now. Results stay as they were graded. */
export function reconcileMocks(mocks, exam, mock) {
  const entry = mocks[exam];
  if (!entry?.attempt) return mocks;
  const questions = byId(mock);
  const stillFits = (item) => questions.get(item.id)?.choices.length === item.order.length;
  const { attempt } = entry;
  const items = attempt.items.filter(stillFits);
  if (items.length === attempt.items.length) return mocks;
  const before = attempt.items.slice(0, attempt.index).filter(stillFits).length;
  const fitted = items.length ? { ...attempt, items, index: Math.min(before, items.length - 1) } : null;
  return { ...mocks, [exam]: { ...entry, attempt: fitted } };
}
