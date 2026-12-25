import assert from "node:assert/strict";
import { test } from "node:test";
import { checkMockShape, hashQuestion, loadExams, loadQuestions, loadReviews } from "../scripts/lib.mjs";

const choices = (count) => Array.from({ length: count }, (_, i) => ({ text: `選択肢${i}`, correct: i < count - 3, why: "" }));
const question = (exam, n, domain, more = {}) => ({
  id: `${exam}-m${String(n).padStart(2, "0")}`,
  domain,
  skill: `${domain}の${n % 2 ? "一" : "二"}`,
  stem: `問題${n}`,
  choices: choices(n <= 8 ? 5 : 4),
  ...more,
});
const domains = ["d1", "d2"].map((id) => ({ id, skills: [`${id}の一`, `${id}の二`] }));

const plainExam = { id: "p", domains, mock: { questions: 20, minutes: 120, byDomain: { d1: 12, d2: 8 } } };
const plain = () => ({
  scenarios: [],
  questions: Array.from({ length: 20 }, (_, i) => question("p", i + 1, i < 12 ? "d1" : "d2")),
});

const scenarioExam = { id: "s", domains, mock: { questions: 60, minutes: 120, scenarios: 4, byDomain: { d1: 30, d2: 30 } } };
const withScenarios = () => ({
  scenarios: ["s1", "s2", "s3", "s4"].map((id) => ({ id, title: "題", text: "設定" })),
  questions: Array.from({ length: 60 }, (_, i) =>
    question("s", i + 1, i < 30 ? "d1" : "d2", { scenario: `s${Math.floor(i / 15) + 1}` }),
  ),
});

function errorsAfter(change, [exam, build] = [plainExam, plain], practice = []) {
  const mock = build();
  change(mock);
  return checkMockShape(exam, mock, practice);
}
const scenarios = [scenarioExam, withScenarios];

test("a well-formed mock exam has no errors", () => {
  assert.deepEqual(errorsAfter(() => {}), []);
  assert.deepEqual(errorsAfter(() => {}, scenarios), []);
});

test("each kind of malformed mock exam is reported", () => {
  const cases = [
    [/分野ごとの数/, (m) => Object.assign(m.questions[0], { domain: "d2", skill: "d2の一" })],
    [/id の形式/, (m) => (m.questions[0].id = "p-001")],
    [/id が重複/, (m) => (m.questions[0].id = "p-m02")],
    [/2つ選ぶ問題/, (m) => m.questions.slice(0, 2).forEach((q) => (q.choices = choices(4)))],
    [/シナリオのない試験/, (m) => (m.questions[0].scenario = "s1")],
    [/問題のないスキル/, (m) => m.questions.forEach((q) => (q.skill = q.skill.replace("d2の二", "d2の一")))],
    [/シナリオの数/, (m) => m.scenarios.push({ id: "s5", title: "題", text: "設定" }), scenarios],
    [/シナリオの項目/, (m) => (m.scenarios[0].text = ""), scenarios],
    [/s1: 14 問/, (m) => (m.questions[0].scenario = "s2"), scenarios],
    [/存在しないシナリオ/, (m) => (m.questions[0].scenario = "s9"), scenarios],
  ];
  for (const [pattern, change, target] of cases) {
    const errors = errorsAfter(change, target);
    assert.ok(errors.some((e) => pattern.test(e)), `${pattern}: ${JSON.stringify(errors)}`);
  }
});

test("the second set has ids of its own", () => {
  const second = plain();
  assert.match(checkMockShape(plainExam, second, [], "p-2")[0], /id の形式/);
  for (const q of second.questions) q.id = q.id.replace("p-m", "p-2-m");
  assert.deepEqual(checkMockShape(plainExam, second, [], "p-2"), []);
});

test("a question that practice already asks is reported", () => {
  const errors = errorsAfter(() => {}, undefined, [{ id: "p-001", stem: "問題3" }]);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /p-m03.*p-001/);
});

test("the real mock settings add up", async () => {
  const exams = await loadExams();
  assert.equal(new Set(exams.map((e) => e.mock.sets)).size, 1, "switching exams keeps the selected set, so all need the same number");
  for (const { mock, domains } of exams) {
    assert.equal(Object.values(mock.byDomain).reduce((a, b) => a + b), mock.questions);
    assert.deepEqual(Object.keys(mock.byDomain), domains.map((d) => d.id));
    assert.equal(domains.reduce((sum, d) => sum + d.weight, 0), 100);
    assert.equal(mock.minutes, 120);
    assert.ok(mock.sets >= 1);
  }
});

test("the hash covers the scenario, and practice hashes stay as reviewed", async () => {
  const [[first], reviews] = await Promise.all([loadQuestions("ccar-f"), loadReviews("ccar-f")]);
  assert.equal(hashQuestion(first), reviews[first.id].hash);
  const scenario = { id: "s1", title: "題", text: "設定" };
  assert.notEqual(hashQuestion(first, scenario), hashQuestion(first));
  assert.notEqual(hashQuestion(first, scenario), hashQuestion(first, { ...scenario, text: "別の設定" }));
});
