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
} from "./engine.mjs?v=3"; // On a change here or in engine.mjs or style.css, raise every ?v= so no browser mixes cached versions.

const SITE_TITLE = "Claude認定試験の練習問題";
const DOUBLE_TAP_MS = 350;

const app = document.querySelector("#app");
const topBody = document.querySelector("#top");
const menu = document.querySelector("#menu");
const menuButton = document.querySelector("#menu-open");
const bar = document.querySelector("#bar");
const live = document.querySelector("#live");

let exams = [];
let state = initialState();
let storageWorks = true;
let shownAt = 0;
let shownScreen = null;
let goingBack = false;

/* DOM helpers. Text only ever enters the page as text nodes. */

function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === false) continue;
    if (key.startsWith("on")) el.addEventListener(key.slice(2), value);
    else el.setAttribute(key, value === true ? "" : value);
  }
  el.append(...children.flat().filter((child) => child !== null && child !== undefined && child !== false));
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

function send(event) {
  state = reduce(state, event);
  save();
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

/*
 * Navigation. The URL hash says which screen is open. The open menu is a history entry of its own, so the back
 * gesture closes it. Each entry's state is { from: the screen one step back, menu: whether the menu is open }.
 */

const SCREENS = ["domains", "settings", "round"];
const screenInUrl = () => SCREENS.find((screen) => location.hash === `#${screen}`) ?? "home";
const urlOf = (screen) => (screen === "home" ? location.pathname + location.search : `#${screen}`);

/** Going back takes effect later, on popstate. A second tap before that must not go back twice. */
function goBack(steps = 1) {
  if (goingBack) return;
  goingBack = true;
  history.go(-steps);
}

function go(screen) {
  if (goingBack) return;
  const { from, menu: inMenu } = history.state ?? {};
  if (screen === shownScreen) {
    if (inMenu) goBack();
  } else if (screen === from) {
    goBack(inMenu ? 2 : 1);
  } else {
    history[inMenu ? "replaceState" : "pushState"]({ from: shownScreen }, "", urlOf(screen));
    syncWithUrl();
  }
}

function openMenu() {
  if (goingBack) return;
  history.pushState({ from: history.state?.from, menu: true }, "");
  syncWithUrl();
}

function syncWithUrl() {
  const inMenu = Boolean(history.state?.menu);
  if (!inMenu) menu.close();
  send({ type: "go", screen: screenInUrl() });
  if (location.hash !== (state.screen === "home" ? "" : `#${state.screen}`)) {
    history.replaceState(history.state, "", urlOf(state.screen));
  }
  if (state.screen !== shownScreen) render();
  if (inMenu && !menu.open) {
    for (const link of menu.querySelectorAll("a")) {
      if (link.dataset.screen === state.screen) link.setAttribute("aria-current", "page");
      else link.removeAttribute("aria-current");
    }
    menuButton.focus({ preventScroll: true }); // Safari does not focus a tapped button, and closing returns focus here.
    menu.showModal();
  }
}

function connectNavigation() {
  history.scrollRestoration = "manual";
  window.addEventListener("popstate", () => {
    goingBack = false;
    syncWithUrl();
  });
  menuButton.addEventListener("click", openMenu);
  menuButton.hidden = false;
  document.querySelector("#menu-close").addEventListener("click", () => menu.close());
  menu.addEventListener("click", (event) => {
    if (event.target === menu) menu.close();
    const link = event.target.closest("a");
    if (!link) return;
    event.preventDefault();
    go(link.dataset.screen);
  });
  // Esc, the close button and the backdrop end here, with the menu's history entry still to be left.
  menu.addEventListener("close", () => {
    if (history.state?.menu) goBack();
  });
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
  show(screens[phase]());
  document.body.dataset.phase = phase; // The result screen colors the top bar too, and the browser's bar follows it.
  applyTheme(state.theme);
  if (phase === "revealed") app.querySelector(".verdict").scrollIntoView({ block: "start" });
  else window.scrollTo(0, 0);
}

const screenHeading = (text) => h("h1", { tabindex: "-1" }, text);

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

const roundSize = (poolSize) => Math.min(ROUND_SIZE, poolSize);

const reviewLabel = (wrong) =>
  wrong > ROUND_SIZE ? `間違えた${wrong}問から${ROUND_SIZE}問を復習` : `間違えた${wrong}問を復習`;

function homeHeading(total, right) {
  if (right === 0) return [`${total}問、`, h("wbr"), "これから塗っていきます"];
  if (right === total) return [`${total}問`, h("wbr"), "すべて塗れました"];
  return [`${total}問中${right}問、`, h("wbr"), "塗れました"];
}

function homeScreen() {
  const exam = selectedExam();
  const { total, right, wrong } = progressOf(exam.questions, state.records);
  const stats = domainStats(exam);
  const weakest = weakestDomain(exam, state.records);
  const heading = h("h1", { tabindex: "-1", class: "home-heading" }, homeHeading(total, right));

  return {
    focus: heading,
    top: [
      h("span", { class: "exam-code" }, exam.code),
      h("button", { type: "button", class: "link", onclick: () => go("settings") }, "変更", hidden("（試験）")),
    ],
    content: [
      !storageWorks &&
        h("p", { class: "notice" }, "このブラウザーでは記録を保存できません。ページを閉じると、回答の記録は消えます。"),
      heading,
      nextStep(exam, stats.find((d) => d.id === weakest)),
      h("ul", { class: "sheet progress" }, stats.map((d) => domainProgress(d, d.id === weakest))),
      h(
        "p",
        { class: "legend small", "aria-hidden": "true" },
        [["is-right", "正解"], ["is-wrong", "間違い"], ["", "未回答"]].map(([kind, label]) => h("span", {}, dot(kind), label)),
      ),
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
    h("p", { class: "small" }, `バージョン${exam.guideVersion}、${year}年${month}月${day}日発効`),
  ];
}

const externalLink = (href, label, context = "") =>
  h("a", { href, target: "_blank", rel: "noopener", class: "link" }, label, hidden(`${context}（新しいタブで開く）`));

const homeLink = () => h("button", { type: "button", class: "link", onclick: () => go("home") }, "ホームへ");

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
  const required = requiredPicks(question);
  const several = required > 1;
  const submit = action("回答する", () => {
    send({ type: "submit", question, at: Date.now() });
    render();
    const round = currentRound(state);
    live.textContent = `${round.items[round.index].right ? "正解" : "不正解"}です。`;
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
  return { title, top, focus: heading, content: [...intro, hint, fieldset], actions: [submit] };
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

/** The right choices and the reader's own mistakes come first. Everything else is folded. */
function review(question, item) {
  const shown = item.order.map((i) => ({ ...question.choices[i], picked: item.picked.includes(i) }));
  const right = shown.filter((choice) => choice.correct);
  const mistakes = shown.filter((choice) => !choice.correct && choice.picked);
  const others = shown.filter((choice) => !choice.correct && !choice.picked);
  return [
    h("ul", { class: "answers lead-answers" }, [...right, ...mistakes].map(answer)),
    fold("くわしい解説", h("p", { class: "explanation" }, rich(question.explanation))),
    others.length > 0 && fold("ほかの選択肢が違う理由", h("ul", { class: "answers" }, others.map(answer))),
    fold("出典", h("ul", { class: "sources" }, question.sources.map(source))),
  ].filter(Boolean);
}

const fold = (label, ...body) => h("details", { class: "review-fold" }, h("summary", {}, label), h("div", { class: "fold-body" }, body));

function answer({ text, why, correct, picked }) {
  const tag = [correct ? "正解" : null, picked ? "あなたの回答" : null].filter(Boolean).join("、");
  return h(
    "li",
    { class: correct ? "is-right" : picked ? "is-wrong" : "" },
    tag && h("p", { class: "tag" }, tag),
    h("p", { class: "choice-text" }, rich(text)),
    h("p", { class: "why" }, rich(why)),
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
      h("ul", { class: "shares" }, domainStats(exam).sort((a, b) => a.right / a.total - b.right / b.total).map(domainShare)),
      h("h2", {}, "解いた問題"),
      h("ol", { class: "sheet solved" }, round.items.map((item, i) => solved(exam, item, i + 1))),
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

function domainShare({ name, total, right }) {
  const fill = h("span", { class: "share-fill" });
  fill.style.width = `${(right / total) * 100}%`;
  return h(
    "li",
    {},
    h("p", { class: "share-head" }, h("span", {}, name), h("span", { class: "share" }, `${right}/${total}`)),
    h("div", { class: "share-track", "aria-hidden": "true" }, right > 0 && fill),
  );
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
        review(question, item),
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
  state = deserialize(readSaved());
  try {
    exams = await load();
  } catch {
    showFailure();
    return;
  }
  state = reconcile(state, exams);
  connectNavigation();
  syncWithUrl();
}

matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => applyTheme(state.theme));
boot();
