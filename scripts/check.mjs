// 問題データの検査。--offline は出典の取得を、--draft は別エージェントの確認記録の検査を省く。
// 引数に試験IDを渡すと、その試験だけを検査する。
// 公開中の試験用の問題も検査する。--mock は試験用の問題だけを検査し、回のID（ccar-f-2 など）を渡せば公開前でもその回を見る。
import { checkMockShape, correctIndexes, hashQuestion, loadExams, loadMock, loadMockReviews, loadQuestions, loadReviews } from "./lib.mjs";
import { mockIdsOf } from "../engine.mjs";

const args = process.argv.slice(2);
const offline = args.includes("--offline");
const draft = args.includes("--draft");
const mockOnly = args.includes("--mock");
const only = args.filter((a) => !a.startsWith("--"));
const HOSTS = [
  "platform.claude.com", "code.claude.com", "modelcontextprotocol.io", "www.anthropic.com",
  "anthropic.com", "claude.com", "support.claude.com", "privacy.claude.com", "trust.anthropic.com",
  "genai.owasp.org", "www.nist.gov", "airc.nist.gov", // CCDV-P のガイドが名指しする基準
];
const examIdOf = (id) => id.replace(/-\d$/, "");
const errors = [];
const fail = (id, message) => errors.push(`${id}: ${message}`);
const text = (v) => typeof v === "string" && v.trim().length > 0;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const checkSource = (q, s) => {
  if (!text(s.title)) fail(q.id, "出典の title がない");
  if (!text(s.quote) || s.quote.length < 30) fail(q.id, "出典の quote が短すぎる");
  if (!text(s.quoteJa) || s.quoteJa.length < 15 || !/[ぁ-ん]/.test(s.quoteJa)) fail(q.id, "出典の quoteJa がない");
  if (/\*\*|\]\(|^[-#|]/.test(s.quoteJa ?? "")) fail(q.id, "quoteJa に Markdown の記号が残っている（画面にそのまま出る）");
  if (!/[ぁ-んァ-ヶ一-龠]/.test(s.title ?? "")) fail(q.id, `出典の title が日本語ではない: ${s.title}`);
  for (const url of [s.url, s.urlJa].filter((u) => u !== undefined)) {
    const u = URL.canParse(url) ? new URL(url) : null;
    if (u?.protocol !== "https:" || !HOSTS.includes(u.hostname)) fail(q.id, `公式の URL ではない: ${url}`);
  }
};

const checkQuestion = (exam, q) => {
  const domain = exam.domains.find((d) => d.id === q.domain);
  if (!domain) fail(q.id, `未知の分野: ${q.domain}`);
  else if (!domain.skills.includes(q.skill)) fail(q.id, `分野にないスキル: ${q.skill}`);
  if (!text(q.stem)) fail(q.id, "stem がない");
  if (!text(q.explanation)) fail(q.id, "explanation がない");
  if ([q.explanation, ...q.choices.map((c) => c.why)].some((t) => !/(です|ます|ません|ました|でした|ください|でしょう)[。]?$/.test(t ?? "")))
    fail(q.id, "解説か理由の文末が「です・ます」ではない");
  const correct = q.choices.filter((c) => c.correct === true).length;
  if (!(q.choices.length === 4 && correct === 1) && !(q.choices.length === 5 && correct === 2))
    fail(q.id, "選択肢は 4 つで正解 1 つ、または 5 つで正解 2 つ");
  if (new Set(q.choices.map((c) => c.text)).size !== q.choices.length) fail(q.id, "選択肢が重複");
  for (const c of q.choices) {
    if (!text(c.text) || !text(c.why) || typeof c.correct !== "boolean") fail(q.id, "選択肢の項目が欠けている");
  }
  if ([q.explanation, ...q.choices.map((c) => c.why)].some((t) => /選択肢\s*[A-EＡ-Ｅ1-5]|[（(][A-E][）)]/.test(t)))
    fail(q.id, "解説が選択肢を記号で参照している（表示順は毎回変わる）");
  if (!q.sources?.length) fail(q.id, "出典がない");
  for (const s of q.sources ?? []) checkSource(q, s);
};

const checkReview = (q, r, scenario) => {
  if (!r) return fail(q.id, "別エージェントの確認記録がない");
  if (r.hash !== hashQuestion(q, scenario)) fail(q.id, "確認後に問題が変更されている");
  if (r.verdict !== "ok") fail(q.id, `確認結果が ok ではない: ${r.verdict}`);
  if (!same(r.blindAnswer, correctIndexes(q))) fail(q.id, "確認者が解いた答えが正解と一致しない");
  if (!text(r.evidence)) fail(q.id, "確認の根拠がない");
};

const plain = (s) =>
  s
    .replace(/<(script|style)[\s\S]*?<\/\1>/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;|&#39;|&rsquo;|&lsquo;|[‘’]/g, "'")
    .replace(/&quot;|&ldquo;|&rdquo;|[“”]/g, '"')
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&").replace(/&nbsp;/g, " ")
    .replace(/[*_`\\]/g, "")
    .replace(/\s+/g, "");

const get = async (url) => {
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(15000), headers: { "user-agent": "Mozilla/5.0" } });
      if (res.status < 500 && res.status !== 429) return { status: res.status, body: await res.text() };
      if (attempt === 2) return { status: res.status, body: "" };
    } catch (e) {
      if (attempt === 2) return { status: String(e.message), body: "" };
    }
    await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
  }
};

// platform.claude.com は存在しないページにも HTTP 200 を返す。.md 版は 404 になるので、そちらで存在を確かめる。
const getPage = async (page) => {
  const hasMarkdown = /^(platform\.claude|code\.claude|modelcontextprotocol)/.test(new URL(page).hostname);
  const [html, md] = await Promise.all([get(page), hasMarkdown ? get(`${page}.md`) : null]);
  const status = html.status !== 200 ? html.status : (md?.status ?? 200);
  return { status, body: plain(html.body) + plain(md?.body ?? "") };
};

const checkPages = async (questions) => {
  const pages = new Map();
  const want = (id, url, quote, japanese) => {
    const page = url.split("#")[0];
    const entry = pages.get(page) ?? { japanese, quotes: [] };
    entry.quotes.push({ id, quote });
    pages.set(page, entry);
  };
  for (const q of questions)
    for (const s of q.sources ?? []) {
      want(q.id, s.url, s.quote, false);
      if (s.urlJa) want(q.id, s.urlJa, s.quoteJa ?? "", true);
    }
  const jobs = [...pages].map(([page, { japanese, quotes }]) => async () => {
    const { status, body } = await getPage(page);
    if (status !== 200) return fail(page, `HTTP ${status}`);
    if (japanese && !/[ぁ-ん]/.test(body)) return fail(page, "日本語のページではない");
    for (const { id, quote } of quotes) if (!body.includes(plain(quote))) fail(id, `引用が出典に見つからない: ${page}`);
  });
  const next = async () => { for (let job; (job = jobs.shift()); ) await job(); };
  await Promise.all(Array.from({ length: 8 }, next));
  return pages.size;
};

const exams = (await loadExams()).filter((e) => !only.length || only.some((id) => examIdOf(id) === e.id));
const all = [];
const checkMock = async (exam, mockId, others) => {
  const mock = await loadMock(mockId);
  const reviews = draft ? {} : await loadMockReviews(mockId);
  errors.push(...checkMockShape(exam, mock, others, mockId));
  for (const q of mock.questions) {
    checkQuestion(exam, q);
    if (!draft) checkReview(q, reviews[q.id], mock.scenarios.find((s) => s.id === q.scenario));
  }
  console.log(`${mockId} 試験用: ${mock.questions.length} 問`);
  all.push(...mock.questions);
  return mock.questions;
};
const checkMocks = async (exam, practice) => {
  const named = only.filter((id) => examIdOf(id) === exam.id);
  const ids = mockOnly && named.length ? named : exam.mock.ready ? mockIdsOf(exam) : [];
  let others = practice;
  for (const id of ids) others = [...others, ...(await checkMock(exam, id, others))];
};
for (const exam of exams) {
  const [questions, reviews] = await Promise.all([loadQuestions(exam.id), loadReviews(exam.id)]);
  if (mockOnly) {
    await checkMocks(exam, questions);
    continue;
  }
  if (new Set(questions.map((q) => q.id)).size !== questions.length) fail(exam.id, "id が重複");
  for (const q of questions) {
    if (!q.id?.match(new RegExp(`^${exam.id}-\\d{3}$`))) fail(q.id, "id の形式が違う");
    checkQuestion(exam, q);
    if (!draft) checkReview(q, reviews[q.id]);
  }
  const counts = exam.domains.map((d) => `${d.id}=${questions.filter((q) => q.domain === d.id).length}`);
  console.log(`${exam.code}: ${questions.length} 問 (${counts.join(" ")})`);
  if (!questions.length) fail(exam.id, "問題がない");
  all.push(...questions);
  await checkMocks(exam, questions);
}
if (!offline) console.log(`出典ページ: ${await checkPages(all)} 件を取得`);
if (errors.length) {
  console.error(errors.map((e) => `NG ${e}`).join("\n"));
  process.exit(1);
}
console.log("すべて合格");
