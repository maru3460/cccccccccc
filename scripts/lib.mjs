import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

const root = new URL("../", import.meta.url);
export const readJson = async (path) => JSON.parse(await readFile(new URL(path, root), "utf8"));
export const loadExams = () => readJson("data/exams.json");
export const loadQuestions = (examId) => readJson(`data/questions/${examId}.json`);
export const loadReviews = (examId) => readJson(`data/reviews/${examId}.json`);

/** 設定文が変わると問題の意味も変わるので、シナリオがあればハッシュに含める。 */
export const hashQuestion = (q, scenario) =>
  createHash("sha256").update(JSON.stringify(scenario ? { q, scenario } : q)).digest("hex").slice(0, 16);

export const correctIndexes = (q) => q.choices.flatMap((c, i) => (c.correct ? [i] : []));
export const loadMock = (examId) => readJson(`data/mock/${examId}.json`);
export const loadMockReviews = (examId) => readJson(`data/mock/reviews/${examId}.json`);

const countBy = (list, key) => list.reduce((counts, item) => ({ ...counts, [item[key]]: (counts[item[key]] ?? 0) + 1 }), {});
const repeated = (list) => [...new Set(list.filter((v, i) => list.indexOf(v) !== i))];

/** 試験用の問題に固有の検査。1問ごとの中身は check.mjs が練習と同じ基準で見る。 */
export function checkMockShape(exam, { scenarios, questions }, practice) {
  const errors = [];
  const expected = exam.mock;
  const idPattern = new RegExp(`^${exam.id}-m\\d{2}$`);
  for (const q of questions) if (!idPattern.test(q.id)) errors.push(`${q.id}: id の形式が違う`);
  for (const id of repeated(questions.map((q) => q.id))) errors.push(`${id}: id が重複`);

  const perDomain = countBy(questions, "domain");
  const wrongDomains = exam.domains.filter((d) => (perDomain[d.id] ?? 0) !== expected.byDomain[d.id]);
  if (wrongDomains.length)
    errors.push(`${exam.id}: 分野ごとの数が違う（${wrongDomains.map((d) => `${d.id} は ${perDomain[d.id] ?? 0}、正しくは ${expected.byDomain[d.id]}`).join("、")}）`);
  for (const d of exam.domains)
    for (const skill of d.skills)
      if (!questions.some((q) => q.domain === d.id && q.skill === skill)) errors.push(`${exam.id}: 問題のないスキル: ${skill}`);

  const twoPicks = questions.filter((q) => q.choices.filter((c) => c.correct).length === 2).length;
  if (twoPicks < 7 || twoPicks > 9) errors.push(`${exam.id}: 2つ選ぶ問題は 7〜9 問（今は ${twoPicks} 問）`);

  const asked = new Map(practice.map((q) => [q.stem, q.id]));
  for (const q of questions) if (asked.has(q.stem)) errors.push(`${q.id}: 練習の ${asked.get(q.stem)} と問題文が同じ`);

  if (!expected.scenarios) {
    if (scenarios.length || questions.some((q) => q.scenario !== undefined)) errors.push(`${exam.id}: シナリオのない試験にシナリオがある`);
    return errors;
  }
  if (scenarios.length !== expected.scenarios) errors.push(`${exam.id}: シナリオの数は ${expected.scenarios}（今は ${scenarios.length}）`);
  const each = expected.questions / expected.scenarios;
  const perScenario = countBy(questions, "scenario");
  for (const s of scenarios) {
    if (![s.id, s.title, s.text].every((v) => typeof v === "string" && v.trim())) errors.push(`${exam.id}: シナリオの項目が欠けている: ${s.id}`);
    if (perScenario[s.id] !== each) errors.push(`${exam.id}: シナリオ ${s.id}: ${perScenario[s.id] ?? 0} 問（正しくは ${each}）`);
  }
  for (const q of questions) if (!scenarios.some((s) => s.id === q.scenario)) errors.push(`${q.id}: 存在しないシナリオ: ${q.scenario}`);
  return errors;
}
