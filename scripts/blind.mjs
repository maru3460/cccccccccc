// 正解と解説を伏せて問題を表示する。--reveal を付けると全項目とハッシュを、--mock を付けると試験用の問題を表示する。
import { hashQuestion, loadMock, loadQuestions } from "./lib.mjs";

const [examId, ...rest] = process.argv.slice(2);
const reveal = rest.includes("--reveal");
const ids = rest.filter((a) => !a.startsWith("--"));
const { scenarios, questions: all } = rest.includes("--mock")
  ? await loadMock(examId)
  : { scenarios: [], questions: await loadQuestions(examId) };
const scenarioOf = (q) => scenarios.find((s) => s.id === q.scenario);
const questions = all.filter((q) => !ids.length || ids.includes(q.id));

const view = (q) =>
  reveal
    ? { hash: hashQuestion(q, scenarioOf(q)), scenarioText: scenarioOf(q)?.text, ...q }
    : {
        id: q.id,
        scenarioText: scenarioOf(q)?.text,
        stem: q.stem,
        select: q.choices.filter((c) => c.correct).length,
        choices: q.choices.map((c, i) => `${i}: ${c.text}`),
        sourceUrls: q.sources.map((s) => s.url),
      };
console.log(JSON.stringify(questions.map(view), null, 2));
