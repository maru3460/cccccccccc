export const ROUND_SIZE = 10;
export const ALL_DOMAINS = "all";
export const STORAGE_KEY = "claude-cert-drill:v1";

/**
 * State:  { screen: "home" | "round", selection: { exam, domain }, records, round: Round | null }
 * Round:  { exam, domain, mode: "new" | "review", items: Item[], index }
 * Item:   { id, order: choice indexes as displayed, picked: choice indexes, right: null until submitted }
 * Record: { right: result of the latest answer, at: epoch ms }
 *
 * Only `screen` says whether a round is open. Where a round stands is read from the round by `phaseOf`,
 * and the wrong-question pool is read from `records`, so neither can disagree with the saved answers.
 */
export function initialState() {
  return { screen: "home", selection: { exam: null, domain: ALL_DOMAINS }, records: {}, round: null };
}

function roundPhase(round) {
  if (round.index >= round.items.length) return "result";
  return round.items[round.index].right === null ? "answering" : "revealed";
}

/** @returns {"home" | "answering" | "revealed" | "result"} */
export function phaseOf(state) {
  return state.screen === "home" ? "home" : roundPhase(state.round);
}

/** The unfinished round to offer on the home screen, if any. */
export const unfinishedRound = ({ round }) => (round && roundPhase(round) !== "result" ? round : null);

export const requiredPicks = (question) => question.choices.filter((c) => c.correct).length;

const isRight = (question, picked) =>
  picked.length === requiredPicks(question) && picked.every((i) => question.choices[i].correct);

const transitions = {
  home: {
    selectExam: (state, { exam }) => ({ ...state, selection: { exam, domain: ALL_DOMAINS } }),
    selectDomain: (state, { domain }) => ({ ...state, selection: { ...state.selection, domain } }),
    start: open,
    resume: (state) => (state.round ? { ...state, screen: "round" } : state),
  },
  answering: {
    pick: (state, { picked }) => withCurrentItem(state, { picked }),
    submit: (state, { question, at }) => {
      const { picked } = state.round.items[state.round.index];
      if (picked.length !== requiredPicks(question)) return state;
      const right = isRight(question, picked);
      return {
        ...withCurrentItem(state, { right }),
        records: { ...state.records, [question.id]: { right, at } },
      };
    },
    leave: (state) => ({ ...state, screen: "home" }),
  },
  revealed: {
    next: (state) => ({ ...state, round: { ...state.round, index: state.round.index + 1 } }),
    leave: (state) => ({ ...state, screen: "home" }),
  },
  result: {
    start: open,
    leave: (state) => ({ ...state, screen: "home", round: null }),
  },
};

function open(state, { round }) {
  return round.items.length ? { ...state, screen: "round", round } : state;
}

function withCurrentItem(state, change) {
  const { round } = state;
  const items = round.items.map((item, i) => (i === round.index ? { ...item, ...change } : item));
  return { ...state, round: { ...round, items } };
}

/** An event that the current phase does not accept leaves the state unchanged. */
export function reduce(state, event) {
  const transition = transitions[phaseOf(state)][event.type];
  return transition ? transition(state, event) : state;
}

export const inDomain = (questions, domain) =>
  domain === ALL_DOMAINS ? questions : questions.filter((q) => q.domain === domain);

export const wrongPool = (questions, records) => questions.filter((q) => records[q.id]?.right === false);

export function progressOf(questions, records) {
  const answered = questions.filter((q) => records[q.id]);
  return {
    total: questions.length,
    answered: answered.length,
    right: answered.filter((q) => records[q.id].right).length,
  };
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
  wrongPool(inDomain(questions, domain), records).sort(oldestFirst(records)).slice(0, ROUND_SIZE);

export function createRound({ exam, domain, mode, questions, random = Math.random }) {
  return {
    exam,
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

export function serialize({ selection, records, round }) {
  return JSON.stringify({ selection, records, round });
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
  if (typeof saved.selection?.exam === "string" && typeof saved.selection.domain === "string") {
    state.selection = { exam: saved.selection.exam, domain: saved.selection.domain };
  }
  if (isObject(saved.records)) {
    state.records = Object.fromEntries(
      Object.entries(saved.records).filter(([, r]) => typeof r?.right === "boolean" && Number.isFinite(r.at)),
    );
  }
  if (isRound(saved.round)) state.round = saved.round;
  return state;
}

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

function isRound(round) {
  return (
    isObject(round) &&
    typeof round.exam === "string" &&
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
  const exam = exams.find((e) => e.id === state.selection.exam) ?? exams[0];
  const known = exam.domains.some((d) => d.id === state.selection.domain);
  return {
    ...state,
    selection: { exam: exam.id, domain: known ? state.selection.domain : ALL_DOMAINS },
    round: state.round && reconcileRound(state.round, exams),
  };
}

function reconcileRound(round, exams) {
  const exam = exams.find((e) => e.id === round.exam);
  if (!exam) return null;
  const choiceCount = new Map(exam.questions.map((q) => [q.id, q.choices.length]));
  const stillFits = (item) => choiceCount.get(item.id) === item.order.length;
  const items = round.items.filter(stillFits);
  if (items.length === 0) return null;
  const domain = exam.domains.some((d) => d.id === round.domain) ? round.domain : ALL_DOMAINS;
  return { ...round, domain, items, index: round.items.slice(0, round.index).filter(stillFits).length };
}
