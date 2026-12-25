import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ALL_DOMAINS,
  allocate,
  chooseNew,
  chooseReview,
  createRound,
  currentRound,
  deserialize,
  initialState,
  mockIdOf,
  phaseOf,
  progressOf,
  reconcile,
  reduce,
  scoreTrend,
  serialize,
  unfinishedRound,
  weakestDomain,
} from "../engine.mjs";

const choices = (...correct) => correct.map((c, i) => ({ text: `選択肢${i}`, correct: c, why: "理由" }));
const single = (id, domain = "a") => ({ id, domain, choices: choices(false, true, false, false) });
const double = (id, domain = "a") => ({ id, domain, choices: choices(true, false, true, false, false) });
const many = (domain, count) => Array.from({ length: count }, (_, i) => single(`${domain}${i}`, domain));
const exam = {
  id: "x",
  domains: [
    { id: "a", weight: 50 },
    { id: "b", weight: 30 },
    { id: "c", weight: 20 },
  ],
};
const ids = (questions) => questions.map((q) => q.id);
const perDomain = (questions) =>
  Object.fromEntries(exam.domains.map((d) => [d.id, questions.filter((q) => q.domain === d.id).length]));

const initial = () => ({ ...initialState(), exam: "x" });
const start = (questions, state = initial(), mode = "new") =>
  reduce(state, { type: "start", round: createRound({ domain: ALL_DOMAINS, mode, questions }) });
const go = (state, screen) => reduce(state, { type: "go", screen });

/** Answers the question on screen, right or wrong, and returns the revealed state. */
function answer(state, questions, right, at = 1) {
  const round = currentRound(state);
  const question = questions.find((q) => q.id === round.items[round.index].id);
  const correct = question.choices.flatMap((c, i) => (c.correct ? [i] : []));
  const wrong = question.choices.flatMap((c, i) => (c.correct ? [] : [i])).slice(0, correct.length);
  const picked = reduce(state, { type: "pick", picked: right ? correct : wrong });
  return reduce(picked, { type: "submit", question, at });
}

test("an all-domain round follows the weights", () => {
  const questions = [...many("a", 20), ...many("b", 20), ...many("c", 20)];
  const chosen = chooseNew({ exam, questions, domain: ALL_DOMAINS, records: {} });
  assert.deepEqual(perDomain(chosen), { a: 5, b: 3, c: 2 });
  assert.equal(new Set(ids(chosen)).size, 10);
});

test("leftover seats go to the largest remainders", () => {
  const weights = { d1: 17, d2: 20, d3: 8, d4: 10, d5: 12, d6: 15, d7: 8, d8: 10 };
  const domains = Object.entries(weights).map(([id, weight]) => ({ id, weight, available: 9 }));
  assert.deepEqual(allocate(domains, 10), { d1: 2, d2: 2, d3: 1, d4: 1, d5: 1, d6: 1, d7: 1, d8: 1 });
});

test("a short domain gives its seats to the others", () => {
  const questions = [...many("a", 1), ...many("b", 20), ...many("c", 20)];
  const chosen = chooseNew({ exam, questions, domain: ALL_DOMAINS, records: {} });
  assert.deepEqual(perDomain(chosen), { a: 1, b: 5, c: 4 });
});

test("a pool under 10 is used in full, and an empty one opens no round", () => {
  const questions = [...many("a", 1), ...many("b", 2)];
  assert.equal(chooseNew({ exam, questions, domain: ALL_DOMAINS, records: {} }).length, 3);
  assert.deepEqual(ids(chooseNew({ exam, questions, domain: "a", records: {} })), ["a0"]);
  assert.equal(phaseOf(start(chooseNew({ exam, questions, domain: "c", records: {} }))), "home");
});

test("a domain round takes unanswered, then wrong, then the oldest right answers", () => {
  const questions = many("a", 13);
  const records = Object.fromEntries(
    questions.slice(0, 11).map((q, i) => [q.id, { right: i !== 10, at: i === 10 ? 999 : 100 - i }]),
  );
  const chosen = ids(chooseNew({ exam, questions, domain: "a", records }));
  assert.deepEqual(new Set(chosen.slice(0, 2)), new Set(["a11", "a12"]));
  assert.deepEqual(chosen.slice(2), ["a10", "a9", "a8", "a7", "a6", "a5", "a4", "a3"]);
});

test("a round goes from answering to revealed to result", () => {
  const questions = many("a", 2);
  let state = start(questions);
  assert.equal(phaseOf(state), "answering");
  state = answer(state, questions, true);
  assert.equal(phaseOf(state), "revealed");
  state = reduce(state, { type: "next" });
  assert.equal(phaseOf(state), "answering");
  state = reduce(answer(state, questions, false), { type: "next" });
  assert.equal(phaseOf(state), "result");
  assert.deepEqual(currentRound(state).items.map((i) => i.right), [true, false]);
  assert.deepEqual(progressOf(questions, state.records), { total: 2, answered: 2, right: 1, wrong: 1 });
});

test("a two-answer question is accepted only with exactly two picks, both correct to be right", () => {
  const question = double("a0");
  const submit = (picked) =>
    reduce(reduce(start([question]), { type: "pick", picked }), { type: "submit", question, at: 1 });
  assert.equal(phaseOf(submit([])), "answering");
  assert.equal(phaseOf(submit([0])), "answering");
  assert.equal(phaseOf(submit([0, 1, 2])), "answering");
  assert.equal(submit([2, 0]).records.a0.right, true);
  assert.equal(submit([0, 1]).records.a0.right, false);
});

test("a submitted answer cannot be changed or submitted again", () => {
  const questions = many("a", 1);
  const revealed = answer(start(questions), questions, false, 5);
  assert.deepEqual(answer(revealed, questions, true, 6), revealed);
});

test("a question enters the review pool on a wrong answer and leaves on a later right one", () => {
  const questions = many("a", 2);
  let state = answer(start([questions[0]]), questions, false, 1);
  assert.equal(progressOf(questions, state.records).wrong, 1);
  assert.deepEqual(ids(chooseReview({ questions, domain: "a", records: state.records })), ["a0"]);
  assert.deepEqual(ids(chooseReview({ questions, domain: ALL_DOMAINS, records: state.records })), ["a0"]);
  assert.deepEqual(chooseReview({ questions, domain: "b", records: state.records }), []);

  state = go(reduce(state, { type: "next" }), "home");
  state = answer(start([questions[0]], state, "review"), questions, true, 2);
  assert.deepEqual(chooseReview({ questions, domain: ALL_DOMAINS, records: state.records }), []);
});

test("a round survives leaving, saving and loading, with its unsent picks", () => {
  const questions = many("a", 3);
  let state = reduce(answer(start(questions), questions, true), { type: "next" });
  state = reduce(state, { type: "pick", picked: [3] });
  const before = currentRound(state);
  state = go(state, "settings");
  assert.equal(phaseOf(state), "settings");

  const loaded = reconcile(deserialize(serialize(state)), [{ ...exam, questions }]);
  assert.equal(phaseOf(loaded), "home");
  assert.deepEqual(unfinishedRound(loaded), before);
  const resumed = go(loaded, "round");
  assert.equal(phaseOf(resumed), "answering");
  assert.equal(currentRound(resumed).index, 1);
});

test("the round screen without a round goes home", () => {
  assert.equal(phaseOf(go(initial(), "round")), "home");
});

test("a finished round keeps its result but is not offered as unfinished", () => {
  const questions = many("a", 1);
  const result = reduce(answer(start(questions), questions, true), { type: "next" });
  const loaded = deserialize(serialize(go(result, "home")));
  assert.equal(unfinishedRound(loaded), null);
  assert.equal(phaseOf(go(loaded, "round")), "result");
});

test("each exam keeps its own round when the exam is switched", () => {
  const first = start(many("a", 3));
  const other = reduce(go(first, "settings"), { type: "selectExam", exam: "y" });
  assert.equal(unfinishedRound(other), null);
  const both = go(start(many("b", 2), go(other, "home")), "settings");
  const back = reduce(both, { type: "selectExam", exam: "x" });
  assert.deepEqual(unfinishedRound(back), currentRound(first));
  assert.equal(both.rounds.y.items.length, 2);
});

test("the theme is saved, and an unknown one falls back to the system's", () => {
  const nord = reduce(go(initial(), "settings"), { type: "selectTheme", theme: "nord" });
  assert.equal(deserialize(serialize(nord)).theme, "nord");
  assert.equal(deserialize('{"rounds":{},"theme":"pink"}').theme, "system");
});

/** Written by the version that was live until December 2026, with exam y picked and a round of exam x open. */
const SINGLE_ROUND_SAVE =
  '{"selection":{"exam":"y","domain":"b"},"records":{"a1":{"right":true,"at":1766300000000}},"round":{"exam":"x","domain":"a","mode":"new","index":1,"items":[{"id":"a1","order":[0,2,1,3],"picked":[1],"right":true},{"id":"a2","order":[2,1,3,0],"picked":[3],"right":null},{"id":"a0","order":[1,0,3,2],"picked":[],"right":null}]}}';

test("a save from before the settings screen keeps its records, exam and round", () => {
  const exams = [
    { ...exam, questions: many("a", 3) },
    { ...exam, id: "y", questions: many("b", 3) },
  ];
  const loaded = reconcile(deserialize(SINGLE_ROUND_SAVE), exams);
  assert.equal(loaded.exam, "y");
  assert.equal(loaded.theme, "system");
  assert.deepEqual(loaded.records, { a1: { right: true, at: 1766300000000 } });
  const { exam: _, ...round } = JSON.parse(SINGLE_ROUND_SAVE).round;
  assert.deepEqual(loaded.rounds, { x: round });

  const resumed = go(reduce(go(loaded, "settings"), { type: "selectExam", exam: "x" }), "round");
  assert.equal(phaseOf(resumed), "answering");
  assert.deepEqual(reconcile(deserialize(serialize(resumed)), exams).rounds, { x: round });
});

test("unreadable storage falls back without losing the parts that are fine", () => {
  for (const text of [null, "", "{", "null", "[]", "3", '{"records":[],"round":{},"selection":7}', '{"rounds":{"x":{}},"exam":7}']) {
    assert.deepEqual(deserialize(text), initialState(), String(text));
  }
  const item = { id: "a0", order: [0, 1, 2, 3], picked: [], right: null };
  const round = { domain: "all", mode: "new", index: 0, items: [item] };
  const records = { a0: { right: true, at: 1 }, a1: { right: "yes" }, a2: null };
  const withRound = (change) => deserialize(JSON.stringify({ records, rounds: { x: { ...round, ...change } } }));
  assert.deepEqual(withRound({}).rounds, { x: round });
  assert.deepEqual(withRound({}).records, { a0: { right: true, at: 1 } });
  for (const broken of [
    { index: 5 },
    { index: 1 },
    { items: [] },
    { items: [{ ...item, order: [0, 0, 1, 2] }] },
    { items: [{ ...item, picked: [9] }] },
  ]) {
    assert.deepEqual(withRound(broken).rounds, {}, JSON.stringify(broken));
  }
});

test("questions and choices that no longer exist drop out of a saved state", () => {
  const questions = many("a", 4);
  const state = reduce(answer(start(questions), questions, true), { type: "next" });
  const [first, second, third, fourth] = currentRound(state).items.map((i) => i.id);

  const reshaped = double(fourth);
  const left = [...questions.filter((q) => q.id === second || q.id === third), reshaped];
  const loaded = reconcile(state, [{ ...exam, questions: left }]);
  assert.deepEqual(currentRound(loaded).items.map((i) => i.id), [second, third]);
  assert.equal(currentRound(loaded).index, 0);
  assert.deepEqual(progressOf(left, loaded.records), { total: 3, answered: 0, right: 0, wrong: 0 });
  assert.ok(first in loaded.records);

  assert.deepEqual(reconcile(state, [{ ...exam, questions: [] }]).rounds, {});
  const renamed = reconcile(state, [{ ...exam, id: "z", questions }]);
  assert.deepEqual([renamed.exam, renamed.rounds], ["z", {}]);
});

/** Plays a whole round on the given questions, the first `rightCount` of them right, up to its result. */
function finish(questions, rightCount, state = initial(), options = {}) {
  const { mode = "new", domain = ALL_DOMAINS } = options;
  let s = reduce(state, { type: "start", round: createRound({ domain, mode, questions }) });
  questions.forEach((_, i) => {
    s = reduce(answer(s, questions, i < rightCount), { type: "next" });
  });
  return s;
}
const ten = many("a", 10);

test("only a finished random round of ten is scored, and once", () => {
  const done = finish(ten, 7);
  assert.deepEqual(done.scores, { x: [{ right: 7, total: 10 }] });
  assert.deepEqual(reduce(done, { type: "next" }).scores, done.scores);
  assert.deepEqual(go(go(done, "home"), "round").scores, done.scores);
  assert.deepEqual(finish(ten, 7, initial(), { mode: "review" }).scores, {});
  assert.deepEqual(finish(ten, 7, initial(), { domain: "a" }).scores, {});
  assert.deepEqual(finish(ten.slice(1), 7).scores, {});
});

test("the trend compares this round with the ones before it", () => {
  const after = (...rights) => scoreTrend(rights.reduce((s, r) => finish(ten, r, s), initial()));
  assert.deepEqual(after(4), { scores: [{ right: 4, total: 10 }], change: null, best: null });
  assert.equal(after(4, 6).change, 2);
  assert.equal(after(4, 6).best, "ever");
  assert.equal(after(6, 4).change, -2);
  assert.equal(after(6, 4).best, null);
  assert.equal(after(6, 6).change, 0);
  assert.equal(after(6, 6).best, null);
  const long = after(9, 4, 5, 6, 5, 7);
  assert.deepEqual(long.scores.map((s) => s.right), [4, 5, 6, 5, 7]);
  assert.equal(long.best, "recent");
});

test("a round without a score of its own has no trend", () => {
  assert.equal(scoreTrend(initial()), null);
  assert.equal(scoreTrend(start(ten)), null);
  const scored = finish(ten, 7);
  assert.equal(scoreTrend(finish(ten, 7, scored, { mode: "review" })), null);
  assert.equal(scoreTrend({ ...scored, scores: {} }), null); // finished before scores were kept
});

test("scores are saved per exam, and broken ones are dropped alone", () => {
  const done = finish(ten, 7);
  const loaded = reconcile(deserialize(serialize(done)), [{ ...exam, questions: ten }]);
  assert.deepEqual(loaded.scores, done.scores);
  assert.equal(scoreTrend(go(loaded, "round")).scores.length, 1);
  const read = (scores) => deserialize(JSON.stringify({ rounds: {}, scores })).scores;
  assert.deepEqual(read({ x: [{ right: 7, total: 10 }, { right: 11, total: 10 }, null, { right: "1", total: 10 }], y: 3 }), {
    x: [{ right: 7, total: 10 }],
  });
  assert.deepEqual(read([]), {});
  assert.deepEqual(deserialize(SINGLE_ROUND_SAVE).scores, {});
});

test("the weakest domain has the lowest share of right answers among answered ones", () => {
  const questions = [...many("a", 4), ...many("b", 4), ...many("c", 4)];
  const weakest = (marks) => {
    const records = Object.fromEntries(Object.entries(marks).map(([id, right]) => [id, { right, at: 1 }]));
    return weakestDomain({ ...exam, questions }, records);
  };
  assert.equal(weakest({}), null);
  assert.equal(weakest({ a0: true, b0: true }), null);
  assert.equal(weakest({ a0: true, a1: false, b0: false, b1: false, b2: true }), "b");
  assert.equal(weakest({ a0: false, b0: false, b1: false }), "b"); // same share: more wrong answers
  assert.equal(weakest({ b0: false, c0: false }), "b"); // same again: greater weight
});

const examState = (mock = {}) => ({
  ...initialState(),
  exam: "x",
  mocks: { x: { attempt: null, last: null, history: [], ...mock } },
});
const visit = (state, screen) => phaseOf(reduce(state, { type: "go", screen }));

test("mock exams are part of the save", () => {
  const state = examState({ attempt: { number: 1 } });
  assert.deepEqual(JSON.parse(serialize(state)).mocks, state.mocks);
  assert.deepEqual(initialState().mocks, {});
});

test("the exam screens that need an attempt lead to the start screen without one", () => {
  assert.equal(visit(examState(), "exam"), "exam");
  assert.equal(visit({ ...initialState(), exam: "x" }, "exam-run"), "exam");
  for (const screen of ["exam-run", "exam-list"]) {
    assert.equal(visit(examState(), screen), "exam");
    assert.equal(visit(examState({ attempt: {} }), screen), screen);
  }
});

test("the exam result opens only when there is one and no attempt is running", () => {
  assert.equal(visit(examState(), "exam-result"), "exam");
  assert.equal(visit(examState({ last: {} }), "exam-result"), "exam-result");
  assert.equal(visit(examState({ last: {}, attempt: {} }), "exam-result"), "exam");
});

test("every exam screen can be left, and practice stays untouched", () => {
  for (const [screen, mock] of [["exam", {}], ["exam-run", { attempt: {} }], ["exam-list", { attempt: {} }], ["exam-result", { last: {} }]]) {
    const before = examState(mock);
    const after = reduce(reduce(before, { type: "go", screen }), { type: "go", screen: "home" });
    assert.equal(phaseOf(after), "home");
    for (const part of ["records", "rounds", "scores"]) assert.equal(after[part], before[part]);
  }
});

test("the exam can be selected at home, for returning to an attempt at another exam", () => {
  assert.equal(reduce(examState(), { type: "selectExam", exam: "y" }).exam, "y");
});

test("each set of an exam has results and an attempt of its own", () => {
  const attempt = { index: 0, items: [] };
  const base = { ...initialState(), exam: "x", mocks: { x: { attempt, last: null, history: [] } } };
  const second = reduce({ ...base, screen: "exam" }, { type: "selectSet", set: 2 });
  assert.equal(reduce({ ...base, screen: "exam" }, { type: "go", screen: "exam-run" }).screen, "exam-run");
  assert.equal(reduce(second, { type: "go", screen: "exam-run" }).screen, "exam");
  assert.deepEqual([1, 2].map((set) => mockIdOf("x", set)), ["x", "x-2"]);
});

test("the selected set is saved, and falls back when it no longer exists", () => {
  const list = (sets) => [{ id: "x", domains: [], questions: [], mock: { sets } }];
  const saved = serialize({ ...initialState(), exam: "x", set: 2 });
  assert.equal(reconcile(deserialize(saved), list(2)).set, 2);
  assert.equal(reconcile(deserialize(saved), list(1)).set, 1);
  assert.equal(deserialize('{"rounds":{},"set":"two"}').set, 1);
});
