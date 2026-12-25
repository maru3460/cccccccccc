import {
  ALL_DOMAINS,
  ROUND_SIZE,
  STORAGE_KEY,
  THEMES,
  chooseNew,
  chooseReview,
  createRound,
  currentRound,
  deserialize,
  inDomain,
  initialState,
  phaseOf,
  progressOf,
  reconcile,
  reduce,
  requiredPicks,
  scoreTrend,
  serialize,
  unfinishedRound,
  weakestDomain,
} from "./engine.mjs?v=8";
import { createExamScreens } from "./exam-screens.mjs?v=8";
import { deserializeMocks, reconcileMocks, reduceMocks, replaceSaved } from "./mock.mjs?v=8";
import { choiceList, domainShare, externalLink, h, hidden, mark, review, rich, solved } from "./ui.mjs?v=8";

// On a change to any script or to style.css, raise every ?v= in all of them so no browser mixes cached versions.

const SITE_TITLE = "Claude認定試験の練習問題";
const DOUBLE_TAP_MS = 350;

const app = document.querySelector("#app");
const topBody = document.querySelector("#top");
const tabs = document.querySelector("#tabs");
const bar = document.querySelector("#bar");
const live = document.querySelector("#live");

let exams = [];
let state = initialState();
let storageWorks = true;
let shownAt = 0;
let shownScreen = null;
let goingBack = false;
const loadedMocks = new Map();

/* Storage */

function readSaved() {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    storageWorks = false;
    return null;
  }
}

function save(text = serialize(state)) {
  try {
    localStorage.setItem(STORAGE_KEY, text);
    storageWorks = true;
  } catch {
    storageWorks = false;
  }
}

/** Saves the exams and the named parts. Practice stays as saved, because another tab may have practiced since. */
function saveParts(...names) {
  const parts = Object.fromEntries(["mocks", ...names].map((name) => [name, state[name]]));
  save(replaceSaved(storageWorks ? readSaved() : null, parts) ?? undefined);
}

/* Lookups */

const selectedExam = () => exams.find((e) => e.id === state.exam);
const domainName = (exam, id) => exam.domains.find((d) => d.id === id).name;
const questionById = (exam, id) => exam.questions.find((q) => q.id === id);

const domainStats = (exam) =>
  exam.domains.map((d) => ({ ...d, ...progressOf(inDomain(exam.questions, d.id), state.records) }));

/** Names a round with its size, so that the size of the question pool is never taken for it. */
function roundName(exam, { domain, mode, items }) {
  const size = `${items.length}問`;
  if (domain === ALL_DOMAINS) return mode === "review" ? `復習${size}` : `ランダム${size}`;
  return `${domainName(exam, domain)}${mode === "review" ? "の復習" : ""}（${size}）`;
}

/* State changes */

/** What an event that does not touch practice changes. */
const PARTS_CHANGED = {
  go: ["exam", "set"],
  selectExam: ["exam", "set"],
  selectSet: ["exam", "set"],
  selectTheme: ["theme"],
};

function send(event) {
  readMocks();
  state = reduce(state, event);
  const parts = PARTS_CHANGED[event.type];
  if (parts) saveParts(...parts);
  else save();
}

/** Mock exams run on a clock, so another tab may have answered or graded since. The save is always the latest. */
function readMocks() {
  const mocks = storageWorks ? deserializeMocks(readSaved()) : null;
  if (mocks) adoptMocks(mocks);
}

function adoptMocks(mocks) {
  for (const [mockId, mock] of loadedMocks) mocks = reconcileMocks(mocks, mockId, mock);
  state = { ...state, mocks };
}

function sendMock(...events) {
  readMocks();
  const mocks = events.reduce(reduceMocks, state.mocks);
  if (mocks === state.mocks) return; // Saving without a change would make two open tabs answer each other forever.
  state = { ...state, mocks };
  saveParts();
}

function startRound(domain, mode, questions) {
  send({ type: "start", round: createRound({ domain, mode, questions }) });
  if (shownScreen === "round") render();
  else go("round");
}

function startNew(domain) {
  const exam = selectedExam();
  startRound(domain, "new", chooseNew({ exam, questions: exam.questions, domain, records: state.records }));
}

function startReview(domain) {
  startRound(domain, "review", chooseReview({ questions: selectedExam().questions, domain, records: state.records }));
}

/* Navigation. The URL hash says which screen is open. Each history entry's state is { from: the screen one step back }. */

const SCREENS = ["domains", "settings", "round", "exam", "exam-run", "exam-list", "exam-result"];
const WITHOUT_TABS = ["round", "exam-run", "exam-list", "exam-result"];
const screenInUrl = () => SCREENS.find((screen) => location.hash === `#${screen}`) ?? "home";
const urlOf = (screen) => (screen === "home" ? location.pathname + location.search : `#${screen}`);

/** Going back takes effect later, on popstate. A second tap before that must not go back twice. */
function go(screen) {
  if (goingBack || screen === shownScreen) return;
  if (screen === history.state?.from) {
    goingBack = true;
    history.back();
  } else {
    history.pushState({ from: shownScreen }, "", urlOf(screen));
    syncWithUrl();
  }
}

/** Puts another screen in the place of this one, so that going back does not lead here. */
function replaceWith(screen) {
  history.replaceState(history.state, "", urlOf(screen));
  shownScreen = null;
  syncWithUrl();
}

function syncWithUrl() {
  send({ type: "go", screen: screenInUrl() });
  if (location.hash !== (state.screen === "home" ? "" : `#${state.screen}`)) {
    history.replaceState(history.state, "", urlOf(state.screen));
  }
  if (state.screen !== shownScreen) render();
}

function connectNavigation() {
  history.scrollRestoration = "manual";
  window.addEventListener("popstate", () => {
    goingBack = false;
    syncWithUrl();
  });
  tabs.addEventListener("click", (event) => {
    const link = event.target.closest("a");
    if (!link) return;
    event.preventDefault();
    if (!isDoubleTap()) go(link.dataset.screen);
  });
}

/** A round and an exam have no tabs: they are left through the link at the top. */
function showTabs() {
  tabs.hidden = WITHOUT_TABS.includes(shownScreen);
  for (const link of tabs.querySelectorAll("a")) {
    if (link.dataset.screen === shownScreen) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
}

/* Rendering */

const screens = {
  home: homeScreen,
  domains: domainsScreen,
  settings: settingsScreen,
  answering: answeringScreen,
  revealed: revealedScreen,
  result: resultScreen,
};

const examScreens = createExamScreens({
  getState: () => state,
  getExams: () => exams,
  getExam: selectedExam,
  getMock: (mockId) => loadedMocks.get(mockId),
  loadMock,
  selectSet: (set) => send({ type: "selectSet", set }),
  selectExam: (exam) => send({ type: "selectExam", exam }),
  sendMock,
  go,
  replaceWith,
  render,
  action: (...args) => action(...args),
  homeLink,
  storageNotice,
  radioRow: (...args) => radioRow(...args),
  announce: (text) => (live.textContent = text),
});
Object.assign(screens, examScreens.screens);

function show({ title, top, content, actions = [], focus }) {
  document.title = title ? `${title} | ${SITE_TITLE}` : SITE_TITLE;
  topBody.replaceChildren(...top.filter(Boolean));
  app.replaceChildren(...content.filter(Boolean));
  bar.replaceChildren(...actions.filter(Boolean));
  bar.hidden = actions.length === 0;
  delete document.body.dataset.phase;
  shownAt = performance.now();
  live.textContent = "";
  focus?.focus({ preventScroll: true });
}

function render() {
  const phase = phaseOf(state);
  shownScreen = state.screen;
  showTabs();
  show(screens[phase]());
  document.body.dataset.phase = phase; // The result screen colors the top bar too, and the browser's bar follows it.
  applyTheme(state.theme);
  if (phase === "revealed") app.querySelector(".verdict").scrollIntoView({ block: "start" });
  else window.scrollTo(0, 0);
}

const screenHeading = (text) => h("h1", { tabindex: "-1" }, text);

/** Buttons and tabs at the bottom replace each other between screens, so the second tap of a double tap must not count. */
const isDoubleTap = () => performance.now() - shownAt <= DOUBLE_TAP_MS;

const action = (label, onclick, { kind = "primary", disabled = false } = {}) =>
  h(
    "button",
    {
      type: "button",
      class: `button ${kind}`,
      disabled,
      onclick: () => {
        if (!isDoubleTap()) onclick();
      },
    },
    label,
  );

const roundSize = (poolSize) => Math.min(ROUND_SIZE, poolSize);

const reviewLabel = (wrong) =>
  wrong > ROUND_SIZE ? `間違えた${wrong}問から${ROUND_SIZE}問を復習` : `間違えた${wrong}問を復習`;

function homeHeading(total, right) {
  if (right === 0) return [`${total}問、`, h("wbr"), "これから塗っていきます"];
  if (right === total) return [`${total}問`, h("wbr"), "すべて塗れました"];
  return [`${total}問中${right}問、`, h("wbr"), "塗れました"];
}

function storageNotice() {
  return storageWorks
    ? null
    : h("p", { class: "notice" }, "このブラウザーでは記録を保存できません。ページを閉じると、回答の記録は消えます。");
}

function homeScreen() {
  const exam = selectedExam();
  const { total, right, wrong } = progressOf(exam.questions, state.records);
  const stats = domainStats(exam);
  const weakest = weakestDomain(exam, state.records);
  const heading = h("h1", { tabindex: "-1", class: "home-heading" }, homeHeading(total, right));

  return {
    focus: heading,
    top: [h("span", { class: "exam-code" }, exam.code)],
    content: [
      storageNotice(),
      examScreens.homeNotices(),
      heading,
      nextStep(exam, stats.find((d) => d.id === weakest)),
      h("ul", { class: "sheet progress" }, stats.map((d) => domainProgress(d, d.id === weakest))),
      h(
        "p",
        { class: "legend small", "aria-hidden": "true" },
        [["is-right", "正解"], ["is-wrong", "間違い"], ["", "未回答"]].map(([kind, label]) => h("span", {}, dot(kind), label)),
      ),
      examScreens.homeEntry(),
    ],
    actions: [
      action(`${roundSize(total)}問を解く`, () => startNew(ALL_DOMAINS), { disabled: total === 0 }),
      wrong > 0 ? action(reviewLabel(wrong), () => startReview(ALL_DOMAINS), { kind: "secondary" }) : null,
    ],
  };
}

/** The one thing suggested above the sheet: the round left open, or else the weakest domain. */
function nextStep(exam, weakest) {
  const unfinished = unfinishedRound(state);
  if (unfinished) {
    return h(
      "section",
      { class: "next" },
      h("h2", {}, "解きかけの問題があります"),
      h(
        "p",
        { class: "small" },
        `${roundName(exam, unfinished)}の${unfinished.index + 1}問目から再開できます。新しく解き始めると、この続きは消えます。`,
      ),
      nextButton("続きから", () => go("round")),
    );
  }
  if (!weakest) return null;
  const { id, name, answered, right } = weakest;
  return h(
    "section",
    { class: "next" },
    h("h2", {}, h("span", { class: "small" }, "次はここ"), hidden("："), h("span", { class: "next-name" }, name)),
    h("p", { class: "small" }, `解いた${answered}問中${right}問正解`),
    nextButton("この分野を解く", () => startNew(id)),
  );
}

const nextButton = (label, onclick) => h("button", { type: "button", class: "button next-button", onclick }, label);

const dot = (kind) => h("span", { class: `dot ${kind}` });

function domainProgress({ name, total, answered, right, wrong }, isWeakest) {
  const dots = [
    ...Array(right).fill("is-right"),
    ...Array(wrong).fill("is-wrong"),
    ...Array(total - answered).fill(""),
  ].map(dot);
  return h(
    "li",
    {},
    h("p", { class: "progress-head" }, h("span", { class: "domain-name" }, name), isWeakest && h("span", { class: "weak" }, "苦手")),
    h(
      "div",
      { class: "domain-dots" },
      hidden(`${total}問中${right}問正解、間違い${wrong}問、未回答${total - answered}問`),
      h("div", { class: "dots", "aria-hidden": "true" }, dots),
    ),
  );
}

function domainsScreen() {
  const exam = selectedExam();
  const heading = screenHeading("分野別に解く");
  const startButton = action("解く", () => startNew(selected));
  const reviewButton = action("間違えた問題を復習", () => startReview(selected), { kind: "secondary" });
  let selected;

  const select = (id) => {
    selected = id;
    const { total, wrong } = progressOf(inDomain(exam.questions, id), state.records);
    startButton.disabled = total === 0;
    startButton.textContent = total > ROUND_SIZE ? `${total}問の中から${ROUND_SIZE}問を解く` : `${total}問を解く`;
    reviewButton.disabled = wrong === 0;
    reviewButton.textContent = reviewLabel(wrong);
  };
  const latest = currentRound(state)?.domain ?? ALL_DOMAINS;
  if (latest === ALL_DOMAINS) startButton.disabled = reviewButton.disabled = true;
  else select(latest);

  const row = ({ id, name, weight }) => {
    const { total, answered, right, wrong } = progressOf(inDomain(exam.questions, id), state.records);
    const figures = [`${total}問中${answered}問に回答`, `正解${right}`, `間違い${wrong}`];
    return radioRow(
      { name: "domain", value: id, checked: id === latest, onchange: () => select(id) },
      h("span", { class: "row-name" }, h("span", {}, name), h("span", { class: "small" }, `配点${weight}%`)),
      h("span", { class: "stats" }, figures.map((text) => h("span", {}, text, " "))),
    );
  };

  return {
    title: "分野別に解く",
    focus: heading,
    top: [heading],
    content: [
      unfinishedRound(state) &&
        h("p", { class: "notice" }, "解きかけの問題があります。ここで解き始めると、その続きは消えます。"),
      h(
        "fieldset",
        {},
        h("legend", {}, `${exam.code}の分野を1つ選んでください`),
        h("div", { class: "sheet" }, exam.domains.map(row)),
      ),
    ],
    actions: [reviewButton, startButton],
  };
}

const THEME_NAMES = { system: "端末に合わせる", light: "ライト", dark: "ダーク", nord: "Nord" };

function settingsScreen() {
  const heading = screenHeading("設定");
  const guide = h("section", {});
  const showGuide = () => guide.replaceChildren(h("h2", {}, "公式の試験ガイド"), ...guideLink(selectedExam()));
  showGuide();

  return {
    title: "設定",
    focus: heading,
    top: [heading],
    content: [
      h(
        "fieldset",
        { "aria-describedby": "exam-note" },
        h("legend", {}, "試験"),
        h(
          "div",
          { class: "sheet" },
          exams.map((exam) => {
            const onchange = () => {
              send({ type: "selectExam", exam: exam.id });
              showGuide();
            };
            return radioRow(
              { name: "exam", value: exam.id, checked: exam.id === state.exam, onchange },
              h("span", { class: "exam-code" }, exam.code),
              h("span", { class: "small" }, exam.name),
            );
          }),
        ),
        h("p", { class: "small", id: "exam-note" }, "試験を切り替えても、回答の記録と解きかけの問題は試験ごとに残ります。"),
      ),
      h(
        "fieldset",
        {},
        h("legend", {}, "テーマ"),
        h(
          "div",
          { class: "sheet" },
          THEMES.map((theme) => {
            const onchange = () => {
              send({ type: "selectTheme", theme });
              applyTheme(theme);
            };
            return radioRow({ name: "theme", value: theme, checked: theme === state.theme, onchange }, THEME_NAMES[theme]);
          }),
        ),
      ),
      guide,
    ],
  };
}

const radioRow = (input, ...body) =>
  h(
    "label",
    { class: "row" },
    h("input", { type: "radio", class: "circle", ...input }),
    h("span", { class: "row-body" }, body),
  );

function guideLink(exam) {
  const [year, month, day] = exam.guideEffective.split("-").map(Number);
  return [
    externalLink(exam.guideUrl, `${exam.code}の試験ガイドを開く（PDF）`),
    h("p", { class: "small" }, `バージョン${exam.guideVersion}、${year}年${month}月${day ? `${day}日` : ""}発効`),
  ];
}

function homeLink() {
  return h("button", { type: "button", class: "link home-link", onclick: () => go("home") }, "ホームへ");
}

function strip(round) {
  const cell = (item, i) => {
    if (item.right !== null) return h("li", { class: item.right ? "is-right" : "is-wrong" });
    return h("li", { class: i === round.index ? "is-current" : "" });
  };
  return h("ol", { class: "strip", "aria-hidden": "true" }, round.items.map(cell));
}

function currentQuestion() {
  const round = currentRound(state);
  const exam = selectedExam();
  const item = round.items[round.index];
  const question = questionById(exam, item.id);
  const number = round.index + 1;
  const heading = h("h1", { tabindex: "-1", class: "visually-hidden" }, `問${number}`, hidden(`（全${round.items.length}問）`));
  const top = [homeLink(), h("span", { class: "count" }, `${number}問目 / ${round.items.length}問`)];
  const intro = [
    strip(round),
    heading,
    h("p", { class: "domain" }, domainName(exam, question.domain)),
    h("p", { class: "stem", id: "stem" }, rich(question.stem)),
  ];
  return { question, item, heading, top, intro, title: `問${number}` };
}

function answeringScreen() {
  const { question, item, heading, top, intro, title } = currentQuestion();
  const submit = action("回答する", () => {
    send({ type: "submit", question, at: Date.now() });
    render();
    const round = currentRound(state);
    live.textContent = `${round.items[round.index].right ? "正解" : "不正解"}です。`;
  });
  const refresh = (picked) => (submit.disabled = picked.length !== requiredPicks(question));
  const onpick = (picked) => {
    send({ type: "pick", picked });
    refresh(picked);
  };
  refresh(item.picked);
  return { title, top, focus: heading, content: [...intro, ...choiceList({ question, item, onpick })], actions: [submit] };
}

function revealedScreen() {
  const { question, item, top, intro, title } = currentQuestion();
  const round = currentRound(state);
  const last = round.index === round.items.length - 1;
  const verdict = h(
    "h2",
    { tabindex: "-1", class: `verdict ${item.right ? "is-right" : "is-wrong"}` },
    mark(item.right),
    item.right ? "正解" : "不正解",
  );
  return {
    title,
    top,
    focus: verdict,
    content: [...intro, verdict, ...review(question, item)],
    actions: [
      action(last ? "結果を見る" : "次へ", () => {
        send({ type: "next" });
        render();
      }),
    ],
  };
}

function resultScreen() {
  const round = currentRound(state);
  const exam = selectedExam();
  const total = round.items.length;
  const wrong = round.items.filter((item) => !item.right).map((item) => questionById(exam, item.id));
  const right = total - wrong.length;
  const heading = h(
    "h1",
    { tabindex: "-1", class: "score" },
    hidden(`${total}問中${right}問正解`),
    h("span", { class: "score-number", "aria-hidden": "true" }, right),
    h("span", { "aria-hidden": "true" }, `/ ${total}問正解`),
  );
  const nextSize = roundSize(inDomain(exam.questions, round.domain).length);
  const nextLabel = round.domain === ALL_DOMAINS ? `次のランダム${nextSize}問` : `この分野の${nextSize}問を解く`;

  return {
    title: "結果",
    top: [homeLink()],
    focus: heading,
    content: [
      h(
        "section",
        { class: "hero" },
        heading,
        h("p", { class: "round-name" }, `${exam.code}、${roundName(exam, round)}`),
        trendParts(scoreTrend(state)),
      ),
      h("h2", {}, `分野ごとの正解（全${exam.questions.length}問のうち）`),
      h("ul", { class: "shares" }, domainStats(exam).sort((a, b) => a.right / a.total - b.right / b.total).map((d) => domainShare(d))),
      h("h2", {}, "解いた問題"),
      h("ol", { class: "sheet solved" }, round.items.map((item, i) => {
        const question = questionById(exam, item.id);
        return solved({ question, item, number: i + 1, domain: domainName(exam, question.domain) });
      })),
    ],
    actions: [
      wrong.length > 0
        ? action(`間違えた${wrong.length}問をもう一度`, () => startRound(round.domain, "review", wrong))
        : action(nextLabel, () => startNew(round.domain)),
      action("ホームへ", () => go("home"), { kind: "secondary" }),
    ],
  };
}

const BAR_HEIGHT = 96;
const BEST_TEXT = { recent: "最近5回でいちばん高い点です", ever: "これまででいちばん高い点です" };

function changeText(change) {
  if (change === 0) return "前回と同じ";
  return `前回より ${change > 0 ? "+" : "−"}${Math.abs(change)}`;
}

function trendParts(trend) {
  if (!trend) return [];
  const { scores, change, best } = trend;
  const bar = ({ right, total }, i) => {
    const fill = h("span", { class: "bar-fill" });
    fill.style.height = `${(right / total) * BAR_HEIGHT}px`;
    return h("li", { class: i === scores.length - 1 ? "is-now" : "" }, h("span", {}, right), fill);
  };
  return [
    change === null ? null : h("p", { class: "change" }, changeText(change)),
    best && h("p", { class: "best" }, BEST_TEXT[best]),
    h("ol", { class: "bars", "aria-label": "最近の正解数、古い順" }, scores.map(bar)),
  ];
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

/** The questions of a mock exam are fetched when first needed. A failure is not kept, so the next call tries again. */
const mockRequests = new Map();
function loadMock(mockId) {
  if (!mockRequests.has(mockId)) {
    const request = fetchJson(`data/mock/${mockId}.json`).then((mock) => {
      loadedMocks.set(mockId, mock);
      adoptMocks(state.mocks);
      return mock;
    });
    request.catch(() => mockRequests.delete(mockId));
    mockRequests.set(mockId, request);
  }
  return mockRequests.get(mockId);
}

function showFailure() {
  const heading = screenHeading("問題を読み込めませんでした");
  show({
    title: "読み込みエラー",
    focus: heading,
    top: [heading],
    content: [h("p", {}, "通信の状態を確かめてから、もう一度読み込んでください。回答の記録は消えていません。")],
    actions: [
      action("もう一度読み込む", () => {
        show({ top: [], content: [h("p", {}, "読み込んでいます。")] });
        boot();
      }),
    ],
  });
}

async function boot() {
  const saved = readSaved();
  state = { ...deserialize(saved), mocks: deserializeMocks(saved) ?? {} };
  try {
    exams = await load();
  } catch {
    showFailure();
    return;
  }
  state = reconcile(state, exams);
  connectNavigation();
  syncWithUrl();
  keepExamTime();
}

function keepExamTime() {
  examScreens.tick();
  setInterval(examScreens.tick, 1000);
  window.addEventListener("online", examScreens.retry);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) examScreens.retry();
  });
  window.addEventListener("storage", (event) => {
    if (event.key !== STORAGE_KEY) return;
    const mocks = deserializeMocks(event.newValue);
    if (mocks) {
      adoptMocks(mocks);
      examScreens.refresh();
    } else if (event.newValue) {
      saveParts(); // A tab still on the version before mock exams saved without them.
    }
  });
}

matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => applyTheme(state.theme));
boot();
