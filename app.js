import {
  ALL_DOMAINS,
  ROUND_SIZE,
  STORAGE_KEY,
  chooseNew,
  chooseReview,
  createRound,
  deserialize,
  inDomain,
  initialState,
  phaseOf,
  progressOf,
  reconcile,
  reduce,
  requiredPicks,
  serialize,
  unfinishedRound,
  wrongPool,
} from "./engine.mjs";

const SITE_TITLE = "Claude認定試験の練習問題";
const DOUBLE_TAP_MS = 350;

const app = document.querySelector("#app");
const bar = document.querySelector("#bar");
const live = document.querySelector("#live");

let exams = [];
let state = initialState();
let storageWorks = true;
let shownAt = 0;

/* DOM helpers. Text only ever enters the page as text nodes. */

function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === false) continue;
    if (key.startsWith("on")) el.addEventListener(key.slice(2), value);
    else el.setAttribute(key, value === true ? "" : value);
  }
  el.append(...children.flat().filter((child) => child !== null && child !== undefined));
  return el;
}

const hidden = (text) => h("span", { class: "visually-hidden" }, text);

const rich = (text) => text.split(/`([^`]+)`/).map((part, i) => (i % 2 ? h("code", {}, part) : part));

const MARKS = {
  right: "M12 4.5a7.5 7.5 0 1 0 0 15a7.5 7.5 0 1 0 0-15",
  wrong: "M5.5 5.5l13 13M18.5 5.5l-13 13",
};

function mark(right) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", `mark ${right ? "is-right" : "is-wrong"}`);
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", right ? MARKS.right : MARKS.wrong);
  svg.append(path);
  return svg;
}

/* Storage */

function readSaved() {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    storageWorks = false;
    return null;
  }
}

function save() {
  try {
    localStorage.setItem(STORAGE_KEY, serialize(state));
    storageWorks = true;
  } catch {
    storageWorks = false;
  }
}

/* Lookups */

const examById = (id) => exams.find((e) => e.id === id);
const domainName = (exam, id) => (id === ALL_DOMAINS ? "全分野" : exam.domains.find((d) => d.id === id).name);
const questionById = (exam, id) => exam.questions.find((q) => q.id === id);

/* State changes and history. `#round` in the URL means that a round is open. */

function send(event) {
  state = reduce(state, event);
  save();
}

function openRound(event) {
  send(event);
  if (phaseOf(state) === "home") return;
  if (location.hash !== "#round") history.pushState({ fromHome: true }, "", "#round");
  render();
}

function startRound(exam, domain, mode, questions) {
  openRound({ type: "start", round: createRound({ exam: exam.id, domain, mode, questions }) });
}

function startNew(exam, domain) {
  startRound(exam, domain, "new", chooseNew({ exam, questions: exam.questions, domain, records: state.records }));
}

function goHome() {
  if (history.state?.fromHome) {
    history.back();
    return;
  }
  clearHash();
  syncWithUrl();
}

const clearHash = () => history.replaceState(null, "", location.pathname + location.search);

function syncWithUrl() {
  send({ type: location.hash === "#round" ? "resume" : "leave" });
  if (phaseOf(state) === "home" && location.hash) clearHash();
  render();
}

/* Rendering */

const screens = { home: homeScreen, answering: answeringScreen, revealed: revealedScreen, result: resultScreen };

function show({ title, content, actions, focus }) {
  document.title = title ? `${title} | ${SITE_TITLE}` : SITE_TITLE;
  app.replaceChildren(...content.filter(Boolean));
  bar.replaceChildren(...actions);
  bar.hidden = actions.length === 0;
  shownAt = performance.now();
  live.textContent = "";
  if (!focus) return;
  focus.focus({ preventScroll: true });
}

function render() {
  const phase = phaseOf(state);
  show(screens[phase]());
  if (phase === "revealed") app.querySelector(".verdict").scrollIntoView({ block: "start" });
  else window.scrollTo(0, 0);
}

/** The bottom button keeps its place between screens, so the second tap of a double tap must not count. */
const action = (label, onclick, { kind = "primary", disabled = false } = {}) =>
  h(
    "button",
    {
      type: "button",
      class: `button ${kind}`,
      disabled,
      onclick: () => {
        if (performance.now() - shownAt > DOUBLE_TAP_MS) onclick();
      },
    },
    label,
  );

function homeScreen() {
  const exam = examById(state.selection.exam);
  const { domain } = state.selection;
  const scope = inDomain(exam.questions, domain);
  const heading = h("h1", { tabindex: "-1" }, SITE_TITLE);
  const size = Math.min(ROUND_SIZE, scope.length);
  const unfinished = unfinishedRound(state);

  return {
    focus: heading,
    content: [
      heading,
      !storageWorks &&
        h("p", { class: "notice" }, "このブラウザーでは記録を保存できません。ページを閉じると、回答の記録は消えます。"),
      unfinished && resumeSection(unfinished),
      examPicker(exam),
      domainPicker(exam, domain),
      reviewSection(exam, domain, wrongPool(scope, state.records).length),
      h("section", { class: "guide" }, h("h2", {}, "出題範囲"), guideLink(exam)),
    ],
    actions: [
      size === 0 ? h("p", { class: "bar-note" }, "この範囲の問題はまだありません。") : null,
      action(size === 0 ? "問題を解く" : `${size}問を解く`, () => startNew(exam, domain), { disabled: size === 0 }),
    ].filter(Boolean),
  };
}

function resumeSection(round) {
  const exam = examById(round.exam);
  const kind = round.mode === "review" ? "、間違えた問題の復習" : "";
  return h(
    "section",
    { class: "resume" },
    h("h2", {}, "解きかけの問題があります"),
    h("p", {}, `${exam.code}、${domainName(exam, round.domain)}${kind}の${round.items.length}問中${round.index + 1}問目です。`),
    h("button", { type: "button", class: "button secondary", onclick: () => openRound({ type: "resume" }) }, "続きから"),
    h("p", { class: "small" }, "新しく解き始めると、この続きは消えます。回答の記録は残ります。"),
  );
}

function examPicker(selected) {
  return h(
    "fieldset",
    { class: "exams" },
    h("legend", {}, "試験"),
    h(
      "div",
      { class: "exam-options" },
      exams.map((exam) =>
        h(
          "label",
          { class: "exam" },
          homeRadio("exam", exam.id, exam === selected, { type: "selectExam", exam: exam.id }),
          h("span", {}, h("span", { class: "exam-code" }, exam.code), h("span", { class: "small" }, exam.short)),
        ),
      ),
    ),
  );
}

function domainPicker(exam, selected) {
  const row = (id, name, weight, questions) => {
    const { total, answered, right } = progressOf(questions, state.records);
    return h(
      "label",
      { class: "row" },
      homeRadio("domain", id, id === selected, { type: "selectDomain", domain: id }),
      h(
        "span",
        { class: "row-body" },
        h("span", { class: "row-name" }, name),
        h(
          "span",
          { class: "stats" },
          [weight, `全${total}問`, `回答${answered}`, `正解${right}`].map((text) => h("span", {}, text, " ")),
        ),
      ),
    );
  };
  return h(
    "fieldset",
    { class: "domains" },
    h("legend", {}, "分野"),
    h(
      "div",
      { class: "sheet" },
      row(ALL_DOMAINS, "全分野", "配点100%", exam.questions),
      exam.domains.map((d) => row(d.id, d.name, `配点${d.weight}%`, inDomain(exam.questions, d.id))),
    ),
  );
}

function homeRadio(name, value, checked, event) {
  const id = `${name}-${value}`;
  const onchange = () => {
    send(event);
    show({ ...homeScreen(), focus: null });
    document.getElementById(id).focus({ preventScroll: true });
  };
  return h("input", { type: "radio", class: "circle", name, id, value, checked, onchange });
}

function reviewSection(exam, domain, count) {
  const size = Math.min(ROUND_SIZE, count);
  const start = () =>
    startRound(exam, domain, "review", chooseReview({ questions: exam.questions, domain, records: state.records }));
  return h(
    "section",
    { class: "review" },
    h("h2", {}, `間違えた問題を復習（${count}問）`),
    h("p", {}, "間違えた問題はここに入り、次に正解すると外れます。"),
    h(
      "button",
      { type: "button", class: "button secondary", disabled: count === 0, onclick: start },
      count === 0 ? "復習する" : `${size}問を復習する`,
    ),
    count === 0 ? h("p", { class: "small" }, "選んだ範囲に、間違えた問題はありません。") : null,
  );
}

function guideLink(exam) {
  const [year, month, day] = exam.guideEffective.split("-").map(Number);
  return [
    h("p", {}, `${exam.name}（${exam.code}）`),
    externalLink(exam.guideUrl, "公式の試験ガイド（PDF）"),
    h("p", { class: "small" }, `バージョン${exam.guideVersion}、${year}年${month}月${day}日発効`),
  ];
}

const externalLink = (href, label, context = "") =>
  h("a", { href, target: "_blank", rel: "noopener", class: "link" }, label, hidden(`${context}（新しいタブで開く）`));

function roundHeader(count) {
  return h(
    "div",
    { class: "round-header" },
    h("button", { type: "button", class: "link", onclick: goHome }, "ホームへ"),
    count,
  );
}

function strip(round) {
  const cell = (item, i) => {
    if (item.right !== null) return h("li", { class: item.right ? "is-right" : "is-wrong" }, mark(item.right));
    return h("li", { class: i === round.index ? "is-current" : "" });
  };
  return h("ol", { class: "strip", "aria-hidden": "true" }, round.items.map(cell));
}

function currentQuestion() {
  const { round } = state;
  const exam = examById(round.exam);
  const item = round.items[round.index];
  const question = questionById(exam, item.id);
  const number = round.index + 1;
  const heading = h("h1", { tabindex: "-1", class: "question-heading" }, `問${number}`, hidden(`（全${round.items.length}問）`));
  const intro = [
    roundHeader(h("span", { class: "count" }, `${number} / ${round.items.length}`)),
    strip(round),
    h("div", { class: "question-title" }, heading, h("p", { class: "domain" }, domainName(exam, question.domain))),
    h("p", { class: "stem", id: "stem" }, rich(question.stem)),
  ];
  return { question, item, heading, intro, title: `問${number}` };
}

function answeringScreen() {
  const { question, item, heading, intro, title } = currentQuestion();
  const required = requiredPicks(question);
  const several = required > 1;
  const submit = action("回答する", () => {
    send({ type: "submit", question, at: Date.now() });
    render();
    live.textContent = `${state.round.items[state.round.index].right ? "正解" : "不正解"}です。`;
  });
  const hint = h("p", { class: "hint", id: "hint" });

  const refresh = (picked) => {
    submit.disabled = picked.length !== required;
    hint.textContent = several ? `${required}つ選択（今は${picked.length}つ）` : "1つ選択";
  };
  const onchange = () => {
    const picked = [...fieldset.querySelectorAll("input:checked")].map((input) => Number(input.value));
    send({ type: "pick", picked });
    refresh(picked);
  };
  const fieldset = h(
    "fieldset",
    { class: "choices", "aria-labelledby": "stem", "aria-describedby": "hint" },
    h(
      "div",
      { class: "sheet" },
      item.order.map((i) =>
        h(
          "label",
          { class: "row" },
          h("input", {
            type: several ? "checkbox" : "radio",
            class: "circle",
            name: "choice",
            value: i,
            checked: item.picked.includes(i),
            onchange,
          }),
          h("span", { class: "row-body" }, rich(question.choices[i].text)),
        ),
      ),
    ),
  );
  refresh(item.picked);
  return { title, focus: heading, content: [...intro, hint, fieldset], actions: [submit] };
}

function revealedScreen() {
  const { question, item, intro, title } = currentQuestion();
  const { round } = state;
  const last = round.index === round.items.length - 1;
  const verdict = h(
    "h2",
    { tabindex: "-1", class: `verdict ${item.right ? "is-right" : "is-wrong"}` },
    mark(item.right),
    item.right ? "正解" : "不正解",
  );
  return {
    title,
    focus: verdict,
    content: [...intro, verdict, ...review(question, item, "h3")],
    actions: [
      action(last ? "結果を見る" : "次へ", () => {
        send({ type: "next" });
        render();
      }),
    ],
  };
}

function review(question, item, headingTag) {
  return [
    h("p", { class: "explanation" }, rich(question.explanation)),
    h(headingTag, {}, "選択肢ごとの理由"),
    h(
      "ul",
      { class: "sheet answers" },
      item.order.map((i) => answer(question.choices[i], item.picked.includes(i))),
    ),
    h(headingTag, {}, "出典"),
    h("ul", { class: "sources" }, question.sources.map(source)),
  ];
}

function answer(choice, picked) {
  const tag = [choice.correct ? "正解の選択肢" : "誤りの選択肢", picked ? "あなたの回答" : null].filter(Boolean).join("、");
  return h(
    "li",
    { class: `row ${choice.correct ? "is-right" : "is-wrong"} ${picked ? "is-picked" : ""}` },
    mark(choice.correct),
    h(
      "div",
      { class: "row-body" },
      h("p", { class: "tag" }, tag),
      h("p", { class: "choice-text" }, rich(choice.text)),
      h("p", { class: "why" }, rich(choice.why)),
    ),
  );
}

function source({ title, url, urlJa, quoteJa }) {
  return h(
    "li",
    {},
    h("p", { class: "source-title" }, title),
    h("blockquote", { cite: urlJa ?? url }, h("p", {}, rich(quoteJa))),
    urlJa
      ? externalLink(urlJa, "公式ドキュメントを開く", `：${title}`)
      : h("p", { class: "small" }, "日本語版のないページなので、引用は当サイトで訳しました。"),
    urlJa ? null : externalLink(url, "公式ページを開く（英語）", `：${title}`),
  );
}

function resultScreen() {
  const { round } = state;
  const exam = examById(round.exam);
  const wrong = round.items.filter((item) => !item.right).map((item) => questionById(exam, item.id));
  const heading = h(
    "h1",
    { tabindex: "-1", class: "score" },
    `${round.items.length}問中${round.items.length - wrong.length}問正解`,
  );
  const nextSize = Math.min(ROUND_SIZE, inDomain(exam.questions, round.domain).length);

  return {
    title: "結果",
    focus: heading,
    content: [
      roundHeader(null),
      heading,
      h("p", { class: "domain" }, `${exam.code}、${domainName(exam, round.domain)}`),
      strip(round),
      h("h2", {}, "解いた問題"),
      h("ol", { class: "sheet solved" }, round.items.map((item, i) => solved(exam, item, i + 1))),
    ],
    actions: [
      wrong.length > 0
        ? action("間違えた問題だけもう一度", () => startRound(exam, round.domain, "review", wrong), { kind: "secondary" })
        : null,
      action(`次の${nextSize}問`, () => startNew(exam, round.domain)),
    ].filter(Boolean),
  };
}

function solved(exam, item, number) {
  const question = questionById(exam, item.id);
  return h(
    "li",
    {},
    h(
      "details",
      {},
      h(
        "summary",
        {},
        mark(item.right),
        h(
          "span",
          { class: "row-body" },
          h("span", { class: "tag" }, `問${number} ${item.right ? "正解" : "不正解"}`),
          h("span", { class: "clamp" }, rich(question.stem)),
        ),
      ),
      h(
        "div",
        { class: "solved-body" },
        h("p", { class: "domain" }, domainName(exam, question.domain)),
        review(question, item, "h3"),
      ),
    ),
  );
}

/* Loading */

async function fetchJson(path) {
  const response = await fetch(path, { cache: "no-cache" });
  if (!response.ok) throw new Error(`${path}: ${response.status}`);
  return response.json();
}

async function load() {
  const list = await fetchJson("data/exams.json");
  return Promise.all(list.map(async (exam) => ({ ...exam, questions: await fetchJson(`data/questions/${exam.id}.json`) })));
}

function showFailure() {
  const heading = h("h1", { tabindex: "-1" }, "問題を読み込めませんでした");
  show({
    title: "読み込みエラー",
    focus: heading,
    content: [heading, h("p", {}, "通信の状態を確かめてから、もう一度読み込んでください。回答の記録は消えていません。")],
    actions: [
      action("もう一度読み込む", () => {
        show({ content: [h("p", { class: "notice" }, "読み込んでいます。")], actions: [] });
        boot();
      }),
    ],
  });
}

async function boot() {
  try {
    exams = await load();
  } catch {
    showFailure();
    return;
  }
  state = reconcile(deserialize(readSaved()), exams);
  history.scrollRestoration = "manual";
  window.addEventListener("popstate", syncWithUrl);
  syncWithUrl();
}

boot();
