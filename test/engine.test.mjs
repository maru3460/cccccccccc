import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ALL_DOMAINS,
  allocate,
  chooseNew,
  chooseReview,
  createRound,
  deserialize,
  initialState,
  phaseOf,
  progressOf,
  reconcile,
  reduce,
  serialize,
  unfinishedRound,
  wrongPool,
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

const start = (questions, state = initialState(), mode = "new") =>
  reduce(state, { type: "start", round: createRound({ exam: "x", domain: ALL_DOMAINS, mode, questions }) });

/** Answers the question on screen, right or wrong, and returns the revealed state. */
function answer(state, questions, right, at = 1) {
  const question = questions.find((q) => q.id === state.round.items[state.round.index].id);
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
  assert.deepEqual(state.round.items.map((i) => i.right), [true, false]);
  assert.deepEqual(progressOf(questions, state.records), { total: 2, answered: 2, right: 1 });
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

test("a question enters the wrong pool on a wrong answer and leaves on a later right one", () => {
  const questions = many("a", 2);
  let state = answer(start([questions[0]]), questions, false, 1);
  assert.deepEqual(ids(wrongPool(questions, state.records)), ["a0"]);
  assert.deepEqual(ids(chooseReview({ questions, domain: "a", records: state.records })), ["a0"]);
  assert.deepEqual(chooseReview({ questions, domain: "b", records: state.records }), []);

  state = reduce(reduce(state, { type: "next" }), { type: "leave" });
  state = answer(start([questions[0]], state, "review"), questions, true, 2);
  assert.deepEqual(wrongPool(questions, state.records), []);
});

test("a round survives leaving, saving and loading, with its unsent picks", () => {
  const questions = many("a", 3);
  let state = reduce(answer(start(questions), questions, true), { type: "next" });
  state = reduce(state, { type: "pick", picked: [3] });
  const before = state.round;
  state = reduce(state, { type: "leave" });
  assert.equal(phaseOf(state), "home");

  const loaded = reconcile(deserialize(serialize(state)), [{ ...exam, questions }]);
  assert.deepEqual(unfinishedRound(loaded), before);
  const resumed = reduce(loaded, { type: "resume" });
  assert.equal(phaseOf(resumed), "answering");
  assert.equal(resumed.round.index, 1);
});

test("a finished round is not offered again", () => {
  const questions = many("a", 1);
  const result = reduce(answer(start(questions), questions, true), { type: "next" });
  assert.equal(unfinishedRound(deserialize(serialize(result))), null);
  assert.equal(reduce(result, { type: "leave" }).round, null);
});

test("unreadable storage falls back without losing the parts that are fine", () => {
  for (const text of [null, "", "{", "null", "[]", "3", '{"records":[],"round":{},"selection":7}']) {
    assert.deepEqual(deserialize(text), initialState(), String(text));
  }
  const item = { id: "a0", order: [0, 1, 2, 3], picked: [], right: null };
  const round = { exam: "x", domain: "all", mode: "new", index: 0, items: [item] };
  const records = { a0: { right: true, at: 1 }, a1: { right: "yes" }, a2: null };
  const withRound = (change) => deserialize(JSON.stringify({ records, round: { ...round, ...change } }));
  assert.deepEqual(withRound({}).round, round);
  assert.deepEqual(withRound({}).records, { a0: { right: true, at: 1 } });
  for (const broken of [
    { index: 5 },
    { index: 1 },
    { items: [] },
    { items: [{ ...item, order: [0, 0, 1, 2] }] },
    { items: [{ ...item, picked: [9] }] },
  ]) {
    assert.equal(withRound(broken).round, null, JSON.stringify(broken));
  }
});

test("questions and choices that no longer exist drop out of a saved state", () => {
  const questions = many("a", 4);
  let state = answer(start(questions), questions, true);
  state = reduce(state, { type: "next" });
  state = { ...reduce(state, { type: "leave" }), selection: { exam: "gone", domain: "zz" } };
  const [first, second, third, fourth] = state.round.items.map((i) => i.id);

  const reshaped = double(fourth);
  const left = [...questions.filter((q) => q.id === second || q.id === third), reshaped];
  const loaded = reconcile(state, [{ ...exam, questions: left }]);
  assert.deepEqual(loaded.round.items.map((i) => i.id), [second, third]);
  assert.equal(loaded.round.index, 0);
  assert.deepEqual(loaded.selection, { exam: "x", domain: ALL_DOMAINS });
  assert.deepEqual(progressOf(left, loaded.records), { total: 3, answered: 0, right: 0 });
  assert.ok(first in loaded.records);

  assert.equal(reconcile(state, [{ ...exam, questions: [] }]).round, null);
});
