// 正解と解説を伏せて問題を表示する。--reveal を付けると全項目とハッシュを表示する。
import { hashQuestion, loadQuestions } from "./lib.mjs";

const [examId, ...rest] = process.argv.slice(2);
const reveal = rest.includes("--reveal");
const ids = rest.filter((a) => !a.startsWith("--"));
const questions = (await loadQuestions(examId)).filter((q) => !ids.length || ids.includes(q.id));

const view = (q) =>
  reveal
    ? { hash: hashQuestion(q), ...q }
    : {
        id: q.id,
        stem: q.stem,
        select: q.choices.filter((c) => c.correct).length,
        choices: q.choices.map((c, i) => `${i}: ${c.text}`),
        sourceUrls: q.sources.map((s) => s.url),
      };
console.log(JSON.stringify(questions.map(view), null, 2));
