import assert from "node:assert/strict";
import { test } from "node:test";
import {
  attemptSummary,
  createAttempt,
  deserializeMocks,
  isExpired,
  reconcileMocks,
  reduceMocks as reduce,
  replaceSaved,
} from "../mock.mjs";

/** Events name the attempt that the reader was looking at. Here that is the saved one unless a test says otherwise. */
const reduceMocks = (mocks, event) => reduce(mocks, { startedAt: mocks.x?.attempt?.startedAt, ...event });

const choices = (...correct) => correct.map((c, i) => ({ text: `選択肢${i}`, correct: c, why: "理由" }));
const single = (id, domain = "a", more = {}) => ({ id, domain, choices: choices(false, true, false, false), ...more });
const double = (id, domain = "a") => ({ id, domain, choices: choices(true, false, true, false, false) });
const HOUR = 3_600_000;
const NOW = 1_000;
const plain = { scenarios: [], questions: [single("q1"), single("q2"), single("q3", "b"), double("q4", "b"), double("q5", "b")] };

/** A repeatable stand-in for Math.random. */
function seeded(seed = 7) {
  let value = seed;
  return () => (value = (value * 16807) % 2147483647) / 2147483647;
}
const attemptOf = (mock, number = 1) => createAttempt({ mock, number, minutes: 120, now: NOW, random: seeded() });
const started = (mock = plain) => reduceMocks({}, { type: "start", exam: "x", attempt: attemptOf(mock) });

/** Moves to the question and picks. Answering by id keeps the tests independent of the shuffled order. */
function pick(mocks, id, picked, now = NOW) {
  const index = mocks.x.attempt.items.findIndex((item) => item.id === id);
  return reduceMocks(reduceMocks(mocks, { type: "move", exam: "x", index }), { type: "pick", exam: "x", picked, now });
}
const itemOf = (round, id) => round.items.find((item) => item.id === id);
const grade = (mocks, now = NOW + 60_000, mock = plain) => reduceMocks(mocks, { type: "grade", exam: "x", mock, now });

function answered() {
  let mocks = started();
  mocks = pick(mocks, "q1", [1]);
  mocks = pick(mocks, "q2", [0]);
  mocks = pick(mocks, "q4", [0]);
  return pick(mocks, "q5", [0, 2]);
}

test("questions never cross from one scenario into another", () => {
  const inScenario = (scenario) => [1, 2, 3].map((n) => single(`${scenario}${n}`, "a", { scenario }));
  const mock = { scenarios: [{ id: "s1" }, { id: "s2" }], questions: [...inScenario("s1"), ...inScenario("s2")] };
  for (let seed = 1; seed <= 20; seed++) {
    const { items } = createAttempt({ mock, number: 1, minutes: 120, now: NOW, random: seeded(seed) });
    const changes = items.filter((item, i) => i > 0 && item.scenario !== items[i - 1].scenario);
    assert.equal(changes.length, 1);
    assert.deepEqual(items.map((item) => item.id).sort(), ["s11", "s12", "s13", "s21", "s22", "s23"]);
  }
});

test("an exam without scenarios gets all questions, unanswered, and the full time", () => {
  const attempt = attemptOf(plain);
  assert.equal(attempt.endsAt - attempt.startedAt, 7_200_000);
  assert.equal(attempt.index, 0);
  assert.equal(attempt.items.length, 5);
  for (const item of attempt.items) {
    assert.equal(item.scenario, null);
    assert.deepEqual(item.picked, []);
    assert.equal(item.flagged, false);
  }
  assert.deepEqual(itemOf(attempt, "q4").order.toSorted(), [0, 1, 2, 3, 4]);
});

test("the time is up exactly at the end time", () => {
  const attempt = attemptOf(plain);
  assert.equal(isExpired(attempt, attempt.endsAt - 1), false);
  assert.equal(isExpired(attempt, attempt.endsAt), true);
});

test("an answer can be changed until grading", () => {
  let mocks = pick(started(), "q1", [0]);
  mocks = pick(mocks, "q2", [1]);
  mocks = pick(mocks, "q1", [1]);
  assert.deepEqual(itemOf(mocks.x.attempt, "q1").picked, [1]);
  assert.deepEqual(itemOf(mocks.x.attempt, "q2").picked, [1]);
});

test("a question can be flagged and unflagged", () => {
  const flagged = reduceMocks(started(), { type: "flag", exam: "x", flagged: true, now: NOW });
  assert.equal(flagged.x.attempt.items[0].flagged, true);
  const cleared = reduceMocks(flagged, { type: "flag", exam: "x", flagged: false, now: NOW });
  assert.equal(cleared.x.attempt.items[0].flagged, false);
});

test("answers and flags after the time is up are ignored", () => {
  const mocks = started();
  const now = mocks.x.attempt.endsAt;
  assert.equal(reduceMocks(mocks, { type: "pick", exam: "x", picked: [1], now }), mocks);
  assert.equal(reduceMocks(mocks, { type: "flag", exam: "x", flagged: true, now }), mocks);
});

test("moving outside the exam is ignored", () => {
  const mocks = started();
  assert.equal(reduceMocks(mocks, { type: "move", exam: "x", index: -1 }), mocks);
  assert.equal(reduceMocks(mocks, { type: "move", exam: "x", index: 5 }), mocks);
});

test("grading counts unanswered and half-answered questions as wrong", () => {
  const { attempt, last, history } = grade(answered()).x;
  assert.equal(attempt, null);
  assert.equal(last.seen, false);
  assert.deepEqual(last.items.filter((item) => item.right).map((item) => item.id).sort(), ["q1", "q5"]);
  assert.equal(history.length, 1);
  assert.deepEqual(history[0], {
    number: 1,
    at: NOW + 60_000,
    right: 2,
    total: 5,
    seconds: 60,
    byDomain: { a: { right: 1, total: 2 }, b: { right: 1, total: 3 } },
  });
});

test("grading late ends the attempt at its end time", () => {
  const mocks = started();
  const { endsAt } = mocks.x.attempt;
  const { last, history } = grade(mocks, endsAt + HOUR).x;
  assert.equal(last.finishedAt, endsAt);
  assert.equal(history[0].seconds, 7200);
});

test("starting and quitting keep the earlier result, and grading replaces it", () => {
  const first = grade(answered());
  const second = reduceMocks(first, { type: "start", exam: "x", attempt: attemptOf(plain, 2) });
  assert.equal(second.x.last, first.x.last);
  const quit = reduceMocks(second, { type: "quit", exam: "x", now: NOW });
  assert.equal(quit.x.attempt, null);
  assert.equal(quit.x.last, first.x.last);
  assert.equal(quit.x.history, first.x.history);
  const graded = grade(second).x;
  assert.equal(graded.last.number, 2);
  assert.deepEqual(graded.history.map((s) => s.number), [1, 2]);
});

test("starting again during an attempt is ignored", () => {
  const mocks = pick(started(), "q1", [1]);
  assert.equal(reduceMocks(mocks, { type: "start", exam: "x", attempt: attemptOf(plain, 2) }), mocks);
});

test("events for an exam without an attempt are ignored", () => {
  const mocks = {};
  for (const type of ["pick", "flag", "move", "quit", "grade", "seen"]) {
    assert.equal(reduceMocks(mocks, { type, exam: "x", picked: [0], index: 0, mock: plain, now: NOW }), mocks);
  }
});

test("opening the result marks it as seen", () => {
  assert.equal(reduceMocks(grade(answered()), { type: "seen", exam: "x" }).x.last.seen, true);
});

test("the summary counts a half-answered question as unanswered", () => {
  let mocks = answered();
  mocks = reduceMocks(mocks, { type: "flag", exam: "x", flagged: true, now: NOW });
  assert.deepEqual(attemptSummary(mocks.x.attempt, plain), { answered: 3, unanswered: 2, flagged: 1 });
});

test("a save reads back unchanged", () => {
  const mocks = reduceMocks(grade(answered()), { type: "start", exam: "x", attempt: attemptOf(plain, 2) });
  assert.deepEqual(deserializeMocks(JSON.stringify({ mocks })), mocks);
});

test("broken exam data reads as none", () => {
  for (const text of ['{"mocks":[]}', '{"mocks":{"x":3}}']) assert.deepEqual(deserializeMocks(text), {});
});

test("only the broken part of a save is dropped", () => {
  const { x } = reduceMocks(grade(answered()), { type: "start", exam: "x", attempt: attemptOf(plain, 2) });
  const broken = [
    { ...x.attempt, index: 9 },
    { ...x.attempt, endsAt: "soon" },
    { ...x.attempt, items: [] },
    { ...x.attempt, items: [{ ...x.attempt.items[0], picked: [7] }] },
    { ...x.attempt, items: [{ ...x.attempt.items[0], order: [0, 0, 1, 2] }] },
  ];
  for (const attempt of broken) {
    assert.deepEqual(deserializeMocks(JSON.stringify({ mocks: { x: { ...x, attempt } } })).x, { ...x, attempt: null });
  }
  const badLast = deserializeMocks(JSON.stringify({ mocks: { x: { ...x, last: { items: 3 } } } })).x;
  assert.deepEqual(badLast, { ...x, last: null });
  const badHistory = deserializeMocks(JSON.stringify({ mocks: { x: { ...x, history: [{ right: 9, total: 1 }, ...x.history] } } })).x;
  assert.deepEqual(badHistory, x);
});

test("questions that changed or disappeared leave the attempt but not the results", () => {
  const mocks = reduceMocks(grade(answered()), { type: "start", exam: "x", attempt: attemptOf(plain, 2) });
  const { items } = mocks.x.attempt;
  const atLast = reduceMocks(mocks, { type: "move", exam: "x", index: 4 });
  const gone = items[4].id;
  const remaining = { ...plain, questions: plain.questions.filter((q) => q.id !== gone) };
  const fitted = reconcileMocks(atLast, "x", remaining).x;
  assert.deepEqual(fitted.attempt.items.map((i) => i.id), items.slice(0, 4).map((i) => i.id));
  assert.equal(fitted.attempt.index, 3);
  assert.equal(fitted.last, mocks.x.last);
  assert.equal(fitted.history, mocks.x.history);
  const changed = { ...plain, questions: plain.questions.map((q) => (q.id === "q1" ? double("q1") : q)) };
  assert.equal(itemOf(reconcileMocks(mocks, "x", changed).x.attempt, "q1"), undefined);
  assert.equal(reconcileMocks(mocks, "x", { scenarios: [], questions: [] }).x.attempt, null);
});

test("fitting keeps the open question open when an earlier one disappears", () => {
  const mocks = reduceMocks(started(), { type: "move", exam: "x", index: 3 });
  const { items } = mocks.x.attempt;
  const remaining = { ...plain, questions: plain.questions.filter((q) => q.id !== items[0].id) };
  const { attempt } = reconcileMocks(mocks, "x", remaining).x;
  assert.equal(attempt.items[attempt.index].id, items[3].id);
});

test("events for another attempt than the running one are ignored", () => {
  const mocks = started();
  const event = { exam: "x", startedAt: NOW - HOUR, picked: [1], flagged: true, index: 2, mock: plain, now: NOW + 1 };
  for (const type of ["pick", "flag", "move", "quit", "grade"]) {
    assert.equal(reduceMocks(mocks, { ...event, type }), mocks, type);
  }
});

test("an attempt whose time is up cannot be quit, so that it gets graded", () => {
  const mocks = started();
  assert.equal(reduceMocks(mocks, { type: "quit", exam: "x", now: mocks.x.attempt.endsAt }), mocks);
});

test("a save without exam data is told apart from a save with no exams taken", () => {
  for (const text of [null, "{", "null", '{"records":{}}']) assert.equal(deserializeMocks(text), null);
  assert.deepEqual(deserializeMocks('{"mocks":{}}'), {});
});

test("replacing the exam data in a save keeps everything else in it", () => {
  const text = replaceSaved('{"records":{"q":1},"mocks":{"old":1}}', { mocks: { x: 2 } });
  assert.deepEqual(JSON.parse(text), { records: { q: 1 }, mocks: { x: 2 } });
  assert.equal(replaceSaved(null, {}), null);
  assert.equal(replaceSaved("broken", {}), null);
});
