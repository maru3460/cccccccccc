import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

const root = new URL("../", import.meta.url);
export const readJson = async (path) => JSON.parse(await readFile(new URL(path, root), "utf8"));
export const loadExams = () => readJson("data/exams.json");
export const loadQuestions = (examId) => readJson(`data/questions/${examId}.json`);
export const loadReviews = (examId) => readJson(`data/reviews/${examId}.json`);

export const hashQuestion = (q) =>
  createHash("sha256").update(JSON.stringify(q)).digest("hex").slice(0, 16);

export const correctIndexes = (q) => q.choices.flatMap((c, i) => (c.correct ? [i] : []));
