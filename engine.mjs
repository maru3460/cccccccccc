export const ROUND_SIZE = 10;
export const RECENT_SCORES = 5;
export const ALL_DOMAINS = "all";
export const STORAGE_KEY = "claude-cert-drill:v1";

export const THEMES = ["system", "light", "dark", "nord"];

/**
 * State:  { screen: "home" | "domains" | "settings" | "round" | "exam" | "exam-run" | "exam-list" | "exam-result",
 *           exam: exam id, set: number of the selected mock exam set, theme, records, rounds: { [exam id]: Round }, scores: { [exam id]: Score[] }, mocks }
 * Round:  { domain, mode: "new" | "review", items: Item[], index }
 * Item:   { id, order: choice indexes as displayed, picked: choice indexes, right: null until submitted }
 * Record: { right: result of the latest answer, at: epoch ms }
 * Score:  { right, total } of one finished random round, oldest first
 *
 * `mocks` belongs to mock.mjs, which also reads it back from a save. Here it only decides which screens can open.
 *
 * Each exam keeps its own latest round, so switching exams discards nothing. Where a round stands is read
 * from the round by `phaseOf`, and the wrong questions are read from `records`, so neither can disagree
 * with the saved answers.
 */
export function initialState() {
  return { screen: "home", exam: null, set: 1, theme: "system", records: {}, rounds: {}, scores: {}, mocks: {} };
}

/** The first set of an exam goes by the id of the exam itself, as it did before there was a second. */
export const mockIdOf = (examId, set) => (set === 1 ? examId : `${examId}-${set}`);
export const mockIdsOf = ({ id, mock }) => Array.from({ length: mock.sets }, (_, i) => mockIdOf(id, i + 1));

/** The latest round of the selected exam, finished or not. */
export const currentRound = (state) => state.rounds[state.exam] ?? null;

function roundPhase(round) {
  if (round.index >= round.items.length) return "result";
  return round.items[round.index].right === null ? "answering" : "revealed";
}

/** @returns the screen, or for "round" where the round stands: "answering" | "revealed" | "result" */
export function phaseOf(state) {
  return state.screen === "round" ? roundPhase(currentRound(state)) : state.screen;
}

/** The round that the selected exam can resume, if any. */
export function unfinishedRound(state) {
  const round = currentRound(state);
  return round && roundPhase(round) !== "result" ? round : null;
}

export const requiredPicks = (question) => question.choices.filter((c) => c.correct).length;

const isRight = (question, picked) =>
  picked.length === requiredPicks(question) && picked.every((i) => question.choices[i].correct);

const selectExam = (state, { exam }) => ({ ...state, exam });
const selectSet = (state, { set }) => ({ ...state, set });

const transitions = {
  home: { go, start, selectExam, selectSet },
  domains: { go, start },
  settings: {
    go,
    selectExam,
    selectTheme: (state, { theme }) => ({ ...state, theme }),
  },
  answering: {
    go,
    pick: (state, { picked }) => withCurrentItem(state, { picked }),
    submit: (state, { question, at }) => {
      const round = currentRound(state);
      const { picked } = round.items[round.index];
      if (picked.length !== requiredPicks(question)) return state;
      const right = isRight(question, picked);
      return {
        ...withCurrentItem(state, { right }),
        records: { ...state.records, [question.id]: { right, at } },
      };
    },
  },
  revealed: {
    go,
    next: (state) => {
      const round = currentRound(state);
      const moved = withRound(state, { ...round, index: round.index + 1 });
      return phaseOf(moved) === "result" && isScored(round) ? withScore(moved, scoreOf(round)) : moved;
    },
  },
  result: { go, start },
  exam: { go, selectSet },
  "exam-run": { go },
  "exam-list": { go },
  "exam-result": { go },
};

/** Leaving a round or an exam keeps it. A screen with nothing to show leads to the one it is started from. */
function go(state, { screen }) {
  return { ...state, screen: canOpen(state, screen) ? screen : screen === "round" ? "home" : "exam" };
}

function canOpen(state, screen) {
  const { attempt, last } = state.mocks[mockIdOf(state.exam, state.set)] ?? {};
  if (screen === "round") return Boolean(currentRound(state));
  if (screen === "exam-run" || screen === "exam-list") return Boolean(attempt);
  // An attempt asks the same questions as the last one, so its answers stay closed until the attempt is over.
  if (screen === "exam-result") return Boolean(last && !attempt);
  return true;
}

function start(state, { round }) {
  return round.items.length ? { ...withRound(state, round), screen: "round" } : state;
}

const withRound = (state, round) => ({ ...state, rounds: { ...state.rounds, [state.exam]: round } });

/** Review and single-domain rounds differ in difficulty and size, so only full random rounds are comparable. */
const isScored = ({ domain, mode, items }) =>
  domain === ALL_DOMAINS && mode === "new" && items.length === ROUND_SIZE;

const scoreOf = ({ items }) => ({ right: items.filter((item) => item.right).length, total: items.length });

const withScore = (state, score) => ({
  ...state,
  scores: { ...state.scores, [state.exam]: [...(state.scores[state.exam] ?? []), score] },
});

function withCurrentItem(state, change) {
  const round = currentRound(state);
  const items = round.items.map((item, i) => (i === round.index ? { ...item, ...change } : item));
  return withRound(state, { ...round, items });
}

/** An event that the current phase does not accept leaves the state unchanged. */
export function reduce(state, event) {
  const transition = transitions[phaseOf(state)][event.type];
  return transition ? transition(state, event) : state;
}

export const inDomain = (questions, domain) =>
  domain === ALL_DOMAINS ? questions : questions.filter((q) => q.domain === domain);

export function progressOf(questions, records) {
  const answered = questions.filter((q) => records[q.id]);
  const right = answered.filter((q) => records[q.id].right).length;
  return { total: questions.length, answered: answered.length, right, wrong: answered.length - right };
}

/**
 * How the round on the result screen compares with the ones before it, or null if it has no score of its own.
 * `best` is set when this round beats all the others: "recent" within a full window, "ever" while there are fewer.
 * @returns {null | { scores: { right: number, total: number }[], change: number | null, best: "recent" | "ever" | null }}
 */
export function scoreTrend(state) {
  const all = state.scores[state.exam] ?? [];
  if (phaseOf(state) !== "result" || !isScored(currentRound(state))) return null;
  const { right } = scoreOf(currentRound(state));
  if (all.at(-1)?.right !== right) return null; // The round was finished before scores were kept.
  const scores = all.slice(-RECENT_SCORES);
  const earlier = scores.slice(0, -1);
  const isBest = earlier.length > 0 && earlier.every((score) => score.right < right);
  return {
    scores,
    change: earlier.length > 0 ? right - earlier.at(-1).right : null,
    best: isBest ? (scores.length === RECENT_SCORES ? "recent" : "ever") : null,
  };
}

/** The domain with the lowest share of right answers, or null if no answer is wrong. */
export function weakestDomain({ domains, questions }, records) {
  const share = ({ right, answered }) => right / answered;
  const [weakest] = domains
    .map(({ id, weight }) => ({ id, weight, ...progressOf(inDomain(questions, id), records) }))
    .filter((d) => d.wrong > 0)
    .sort((a, b) => share(a) - share(b) || b.wrong - a.wrong || b.weight - a.weight);
  return weakest?.id ?? null;
}

/**
 * Largest-remainder split of `seats` by weight. Seats a domain cannot fill go to the others, again by weight.
 * @param {{ id: string, weight: number, available: number }[]} domains
 * @returns {Record<string, number>}
 */
export function allocate(domains, seats) {
  const given = Object.fromEntries(domains.map((d) => [d.id, 0]));
  let left = seats;
  for (;;) {
    const open = domains.filter((d) => given[d.id] < d.available);
    if (left <= 0 || open.length === 0) return given;
    const totalWeight = open.reduce((sum, d) => sum + d.weight, 0);
    const shares = open.map((d) => {
      const quota = (left * d.weight) / totalWeight;
      return { d, seats: Math.floor(quota), rest: quota - Math.floor(quota) };
    });
    const extra = left - shares.reduce((sum, s) => sum + s.seats, 0);
    shares
      .toSorted((a, b) => b.rest - a.rest)
      .slice(0, extra)
      .forEach((s) => (s.seats += 1));
    for (const s of shares) {
      const seated = Math.min(s.seats, s.d.available - given[s.d.id]);
      given[s.d.id] += seated;
      left -= seated;
    }
  }
}

export function shuffle(list, random = Math.random) {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

const oldestFirst = (records) => (a, b) => records[a.id].at - records[b.id].at;

function byNeed(questions, records, random) {
  const answered = questions.filter((q) => records[q.id]);
  return [
    ...shuffle(questions.filter((q) => !records[q.id]), random),
    ...answered.filter((q) => !records[q.id].right).sort(oldestFirst(records)),
    ...answered.filter((q) => records[q.id].right).sort(oldestFirst(records)),
  ];
}

export function chooseNew({ exam, questions, domain, records, random = Math.random }) {
  if (domain !== ALL_DOMAINS) {
    return byNeed(inDomain(questions, domain), records, random).slice(0, ROUND_SIZE);
  }
  const seats = allocate(
    exam.domains.map((d) => ({ id: d.id, weight: d.weight, available: inDomain(questions, d.id).length })),
    ROUND_SIZE,
  );
  return exam.domains.flatMap((d) => byNeed(inDomain(questions, d.id), records, random).slice(0, seats[d.id]));
}

export const chooseReview = ({ questions, domain, records }) =>
  inDomain(questions, domain)
    .filter((q) => records[q.id]?.right === false)
    .sort(oldestFirst(records))
    .slice(0, ROUND_SIZE);

export function createRound({ domain, mode, questions, random = Math.random }) {
  return {
    domain,
    mode,
    index: 0,
    items: shuffle(questions, random).map((q) => ({
      id: q.id,
      order: shuffle(q.choices.map((_, i) => i), random),
      picked: [],
      right: null,
    })),
  };
}

export function serialize({ exam, set, theme, records, rounds, scores, mocks }) {
  return JSON.stringify({ exam, set, theme, records, rounds, scores, mocks });
}

/** Reads saved text of any quality. Parts that do not parse fall back to their initial value. */
export function deserialize(text) {
  const state = initialState();
  let saved;
  try {
    saved = JSON.parse(text);
  } catch {
    return state;
  }
  if (!isObject(saved)) return state;
  if (!("rounds" in saved)) saved = fromSingleRound(saved);
  if (typeof saved.exam === "string") state.exam = saved.exam;
  if (Number.isInteger(saved.set) && saved.set > 0) state.set = saved.set;
  if (THEMES.includes(saved.theme)) state.theme = saved.theme;
  if (isObject(saved.records)) {
    state.records = Object.fromEntries(
      Object.entries(saved.records).filter(([, r]) => typeof r?.right === "boolean" && Number.isFinite(r.at)),
    );
  }
  if (isObject(saved.rounds)) {
    state.rounds = Object.fromEntries(Object.entries(saved.rounds).filter(([, round]) => isRound(round)));
  }
  if (isObject(saved.scores)) {
    state.scores = Object.fromEntries(
      Object.entries(saved.scores)
        .map(([exam, list]) => [exam, Array.isArray(list) ? list.filter(isScore) : []])
        .filter(([, list]) => list.length > 0),
    );
  }
  return state;
}

/** Until December 2026 a save held one round, which named its exam, and the exam and domain picked at home. */
function fromSingleRound({ selection, records, round }) {
  const { exam, ...rest } = isObject(round) ? round : {};
  return { exam: selection?.exam, records, rounds: { [exam]: rest } };
}

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

const isScore = (score) =>
  isObject(score) &&
  Number.isInteger(score.right) &&
  Number.isInteger(score.total) &&
  score.right >= 0 &&
  score.right <= score.total &&
  score.total > 0;

function isRound(round) {
  return (
    isObject(round) &&
    typeof round.domain === "string" &&
    (round.mode === "new" || round.mode === "review") &&
    Array.isArray(round.items) &&
    round.items.length > 0 &&
    Number.isInteger(round.index) &&
    round.index >= 0 &&
    round.index <= round.items.length &&
    round.items.every(
      (item, i) =>
        isItem(item) && (i < round.index ? item.right !== null : i === round.index || item.right === null),
    )
  );
}

function isItem(item) {
  return (
    isObject(item) &&
    typeof item.id === "string" &&
    Array.isArray(item.order) &&
    item.order.toSorted((a, b) => a - b).every((n, i) => n === i) &&
    Array.isArray(item.picked) &&
    item.picked.every((n) => item.order.includes(n)) &&
    (item.right === null || typeof item.right === "boolean")
  );
}

/**
 * Fits a saved state to the questions that exist now.
 * @param {{ id: string, domains: { id: string }[], questions: object[] }[]} exams
 */
export function reconcile(state, exams) {
  const rounds = exams.map((exam) => [exam.id, state.rounds[exam.id] && reconcileRound(state.rounds[exam.id], exam)]);
  const exam = exams.find((e) => e.id === state.exam) ?? exams[0];
  return {
    ...state,
    exam: exam.id,
    set: state.set <= (exam.mock?.sets ?? 1) ? state.set : 1,
    rounds: Object.fromEntries(rounds.filter(([, round]) => round)),
  };
}

function reconcileRound(round, exam) {
  const choiceCount = new Map(exam.questions.map((q) => [q.id, q.choices.length]));
  const stillFits = (item) => choiceCount.get(item.id) === item.order.length;
  const items = round.items.filter(stillFits);
  if (items.length === 0) return null;
  const domain = exam.domains.some((d) => d.id === round.domain) ? round.domain : ALL_DOMAINS;
  return { ...round, domain, items, index: round.items.slice(0, round.index).filter(stillFits).length };
}
