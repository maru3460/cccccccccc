import { mockIdOf, mockIdsOf, requiredPicks } from "./engine.mjs?v=8";
import { attemptSummary, createAttempt, isExpired } from "./mock.mjs?v=8";
import { choiceList, domainShare, h, hidden, rich, solved } from "./ui.mjs?v=8";

const WARNINGS = [1, 10]; // Minutes left. The lowest one passed is announced.
const RETRY_MS = 30_000;

/** Seconds are rounded up, so that zero shows only once the time is really up. */
function clockText(milliseconds) {
  const seconds = Math.max(0, Math.ceil(milliseconds / 1000));
  const pad = (n) => String(n).padStart(2, "0");
  return `${Math.floor(seconds / 3600)}:${pad(Math.floor(seconds / 60) % 60)}:${pad(seconds % 60)}`;
}

function durationText(seconds) {
  const minutes = Math.floor(seconds / 60);
  if (minutes === 0) return "1分未満";
  return minutes < 60 ? `${minutes}分` : `${Math.floor(minutes / 60)}時間${minutes % 60}分`;
}

const dateText = (at) => `${new Date(at).getMonth() + 1}月${new Date(at).getDate()}日`;

const heading = (text, props = {}) => h("h1", { tabindex: "-1", ...props }, text);

/**
 * The screens of the mock exam, and the clock that ends it. No answer, reason or source may enter the page before
 * grading. `ctx` is what app.js provides: the state, the ways to change it, and navigation.
 */
export function createExamScreens(ctx) {
  const entryOf = (mockId) => ctx.getState().mocks[mockId] ?? { attempt: null, last: null, history: [] };
  const currentId = () => mockIdOf(ctx.getExam().id, ctx.getState().set);
  const entry = () => entryOf(currentId());
  const setLabel = (exam) => (exam.mock.sets > 1 ? `第${ctx.getState().set}回 ` : "");
  const mockName = (exam, set) => (exam.mock.sets > 1 ? `${exam.code} 第${set}回` : exam.code);

  let confirming = null; // What the list of questions is asking to confirm: "grade", "quit" or nothing.
  let loadFailed = false;
  const grading = new Set();
  const retryAt = new Map();
  let remaining = {}; // The last seen time left, by start time of the attempt, to notice when a warning is passed.

  const clock = ({ endsAt }) => h("span", { class: "clock", "data-ends-at": endsAt }, clockText(endsAt - Date.now()));

  /* Loading. Every screen past the start needs the questions. */

  function withMock(build) {
    const exam = ctx.getExam();
    const mockId = currentId();
    const mock = ctx.getMock(mockId);
    if (mock) return build(exam, mock);
    if (loadFailed) {
      loadFailed = false;
      const title = heading("問題を読み込めませんでした");
      return {
        title: "読み込みエラー",
        top: [ctx.homeLink()],
        focus: title,
        content: [title, h("p", {}, "通信の状態を確かめてから、もう一度読み込んでください。解答は消えていません。")],
        actions: [ctx.action("もう一度読み込む", ctx.render)],
      };
    }
    const { screen } = ctx.getState();
    const isStillHere = () => ctx.getState().screen === screen && currentId() === mockId;
    ctx.loadMock(mockId).then(
      () => isStillHere() && ctx.replaceWith(screen),
      () => {
        if (!isStillHere()) return;
        loadFailed = true;
        ctx.render();
      },
    );
    return { title: "試験モード", top: [ctx.homeLink()], content: [h("p", {}, "読み込んでいます。")] };
  }

  /* Start */

  async function start(exam, problem) {
    const mockId = currentId();
    let mock;
    try {
      mock = await ctx.loadMock(mockId);
    } catch {
      problem.textContent = "問題を読み込めませんでした。通信の状態を確かめて、もう一度押してください。";
      return;
    }
    if (ctx.getState().screen !== "exam" || currentId() !== mockId) return;
    const number = entryOf(mockId).history.length + 1;
    const attempt = createAttempt({ mock, number, minutes: exam.mock.minutes, now: Date.now() });
    ctx.sendMock({ type: "start", exam: mockId, attempt });
    ctx.go("exam-run");
  }

  /** Every set asks other questions, so each has its own attempt and results. */
  function setChoice(exam) {
    const { set: selected } = ctx.getState();
    const status = ({ attempt, history }) => {
      if (attempt) return "試験の途中です";
      const latest = history.at(-1);
      return latest ? `前回は${latest.right}/${latest.total}問正解` : "まだ受けていません";
    };
    const row = (mockId, i) => {
      const set = i + 1;
      const onchange = () => {
        ctx.selectSet(set);
        ctx.render();
        document.querySelector(`input[name="set"][value="${set}"]`).focus({ preventScroll: true });
      };
      return ctx.radioRow(
        { name: "set", value: set, checked: set === selected, onchange },
        h("span", {}, `第${set}回`),
        h("span", { class: "small" }, status(entryOf(mockId))),
      );
    };
    return h(
      "fieldset",
      {},
      h("legend", {}, "受ける回"),
      h("div", { class: "sheet" }, mockIdsOf(exam).map(row)),
      h("p", { class: "small" }, "回ごとに問題が違います。"),
    );
  }

  function startScreen() {
    const exam = ctx.getExam();
    const title = heading("試験モード");
    const screen = { title: "試験モード", top: [title], focus: title };
    const code = h("p", { class: "exam-code" }, exam.code);
    if (!exam.mock.ready) return { ...screen, content: [code, h("p", {}, "この試験の問題は準備中です。")] };

    const { attempt, last, history } = entry();
    if (!attempt) ctx.loadMock(currentId()).catch(() => {}); // Pressing the button reports a failure.
    const problem = h("p", { class: "notice", role: "alert" });
    const past = ({ number, at, right, total }) =>
      h(
        "li",
        { class: "row past" },
        h(
          "span",
          { class: "row-body" },
          h("span", {}, `${right}/${total}問正解`),
          h("span", { class: "small" }, `受験${number}回目、${dateText(at)}`),
        ),
        !attempt && last?.number === number &&
          h("button", { type: "button", class: "link", onclick: () => ctx.go("exam-result") }, "結果を見る"),
      );
    return {
      ...screen,
      content: [
        ctx.storageNotice(),
        code,
        exam.mock.sets > 1 && setChoice(exam),
        h("p", { class: "exam-size" }, `${exam.mock.minutes}分で${exam.mock.questions}問を解きます。`),
        h(
          "ul",
          { class: "exam-rules" },
          ["ページを閉じても時間は進みます。", "正解と解説は、採点の後に出ます。", "結果は練習の記録に入りません。"].map((text) => h("li", {}, text)),
        ),
        !attempt && last && h("p", { class: "small" }, "採点すると、前に受けたときの解答の詳細は、新しい解答に置き換わります。"),
        attempt && h("p", { class: "exam-size" }, "試験の途中です。残り ", clock(attempt)),
        problem,
        history.length > 0 && h("section", {}, h("h2", {}, exam.mock.sets > 1 ? `第${ctx.getState().set}回の結果` : "これまでの結果"), h("ul", { class: "sheet" }, history.toReversed().map(past))),
      ],
      actions: [
        attempt
          ? ctx.action("試験に戻る", () => ctx.go("exam-run"))
          : ctx.action(history.length ? "もう一度受ける（同じ問題）" : "試験を始める", () => start(exam, problem)),
      ],
    };
  }

  /* During the exam */

  /** The scenarios in the order in which this attempt asks them, with the numbers that the reader sees. */
  function scenariosOf(attempt, mock) {
    const ids = [...new Set(attempt.items.map((item) => item.scenario))].filter((id) => id !== null);
    return ids.map((id, i) => {
      const scenario = mock.scenarios.find((s) => s.id === id);
      return { id, text: scenario?.text ?? "", label: `シナリオ${i + 1}：${scenario?.title ?? ""}` };
    });
  }

  const scenarioBox = ({ label, text }, open) =>
    h("details", { class: "scenario", open }, h("summary", {}, label), h("p", { class: "scenario-text" }, rich(text)));

  const examTop = (attempt) => [
    ctx.homeLink(),
    h("span", { class: "count" }, "残り ", clock(attempt)),
  ];

  const alertLine = () => h("p", { class: "exam-alert", id: "exam-alert" });

  /** Saving can start to fail during the exam, and then closing the page loses the answers. */
  const storageNotice = () => [ctx.storageNotice()].filter(Boolean);
  const storageLine = () => h("div", { id: "exam-storage" }, storageNotice());

  function showStorage() {
    const line = document.querySelector("#exam-storage");
    if (!line) return;
    const wasShown = line.hasChildNodes();
    line.replaceChildren(...storageNotice());
    if (!wasShown && line.hasChildNodes()) ctx.announce(line.textContent);
  }

  /** The time is up but the questions could not be fetched yet, so the answers wait for grading. */
  function waitingScreen() {
    const title = heading("時間になりました");
    return {
      title: "時間になりました",
      top: [ctx.homeLink()],
      focus: title,
      content: [title, h("p", {}, "採点しています。通信できないときは、通信が戻ると採点します。解答は残っています。")],
    };
  }

  /** Sends events for the attempt on the screen. When another tab ended that attempt, the screen gives way. */
  function sendFor(attempt, ...events) {
    const about = { exam: currentId(), startedAt: attempt.startedAt, now: Date.now() };
    ctx.sendMock(...events.map((event) => ({ ...about, ...event })));
    showStorage();
    const isStill = entry().attempt?.startedAt === attempt.startedAt;
    if (!isStill) refresh();
    return isStill;
  }

  const running = (build) => () => {
    const { attempt } = entry();
    return isExpired(attempt, Date.now()) ? waitingScreen() : withMock((exam, mock) => build(exam, mock, entry().attempt));
  };

  const runScreen = running((exam, mock, attempt) => {
    confirming = null;
    const { index, items } = attempt;
    const item = items[index];
    const question = mock.questions.find((q) => q.id === item.id);
    const scenario = scenariosOf(attempt, mock).find((s) => s.id === item.scenario);
    const isFirstOfScenario = items.findIndex((other) => other.scenario === item.scenario) === index;
    const title = heading(`${setLabel(exam)}問${index + 1}（全${items.length}問）`, { class: "visually-hidden" });
    // Another tab may have moved, so an answer always names the question that it is for.
    const change = (event) => sendFor(attempt, { type: "move", index }, event);
    const move = (to) => {
      if (sendFor(attempt, { type: "move", index: to })) ctx.render();
    };
    const isLast = index === items.length - 1;
    return {
      title: `試験 問${index + 1}`,
      top: examTop(attempt),
      focus: title,
      content: [
        alertLine(),
        storageLine(),
        title,
        h("p", { class: "count position", "aria-hidden": "true" }, `${setLabel(exam)}${index + 1} / ${items.length}問`),
        scenario && scenarioBox(scenario, isFirstOfScenario),
        h("p", { class: "stem", id: "stem" }, rich(question.stem)),
        ...choiceList({ question, item, onpick: (picked) => change({ type: "pick", picked }) }),
        h(
          "label",
          { class: "flag" },
          h("input", {
            type: "checkbox",
            checked: item.flagged,
            onchange: (event) => change({ type: "flag", flagged: event.target.checked }),
          }),
          "あとで見直す",
        ),
      ],
      actions: [
        ctx.action("前へ", () => move(index - 1), { kind: "secondary", disabled: index === 0 }),
        !isLast && ctx.action("問題一覧", () => ctx.go("exam-list"), { kind: "secondary" }),
        isLast ? ctx.action("問題一覧へ", () => ctx.go("exam-list")) : ctx.action("次へ", () => move(index + 1)),
      ],
    };
  });

  const listScreen = running((exam, mock, attempt) => {
    if (confirming) return confirmScreen(exam, mock, attempt);
    const questions = new Map(mock.questions.map((q) => [q.id, q]));
    const { answered, unanswered, flagged } = attemptSummary(attempt, mock);
    const title = heading(`${setLabel(exam)}問題一覧`);
    const ask = (what) => () => {
      confirming = what;
      ctx.render();
    };
    const cell = (item, index) => {
      const isAnswered = item.picked.length === requiredPicks(questions.get(item.id));
      const label = [`${index + 1}問目`, isAnswered ? "解答済み" : "未解答", item.flagged && "見直し"].filter(Boolean).join("、");
      return h(
        "li",
        {},
        h(
          "button",
          {
            type: "button",
            class: `cell ${isAnswered ? "is-answered" : ""} ${item.flagged ? "is-flagged" : ""}`,
            "aria-label": label,
            "aria-current": index === attempt.index && "true",
            onclick: () => {
              if (sendFor(attempt, { type: "move", index })) ctx.go("exam-run");
            },
          },
          index + 1,
        ),
      );
    };
    const cells = attempt.items.map((item, index) => ({ item, index }));
    const grid = (group) => h("ol", { class: "cells" }, group.map(({ item, index }) => cell(item, index)));
    const scenarios = scenariosOf(attempt, mock);
    return {
      title: "問題一覧",
      top: examTop(attempt),
      focus: title,
      content: [
        alertLine(),
        storageLine(),
        title,
        h("p", { class: "small" }, `解答済み${answered}問、未解答${unanswered}問、見直し${flagged}問`),
        h(
          "p",
          { class: "legend small", "aria-hidden": "true" },
          [["is-answered", "解答済み"], ["", "未解答"], ["is-flagged", "見直し"]].map(([kind, label]) =>
            h("span", {}, h("span", { class: `cell-sample ${kind}` }), label),
          ),
        ),
        ...(scenarios.length
          ? scenarios.map((s) => h("section", {}, h("h2", {}, s.label), grid(cells.filter(({ item }) => item.scenario === s.id))))
          : [grid(cells)]),
        h("p", { class: "quit" }, h("button", { type: "button", class: "link", onclick: ask("quit") }, "試験をやめる")),
      ],
      actions: [
        ctx.action("試験に戻る", () => ctx.go("exam-run"), { kind: "secondary" }),
        ctx.action("採点する", ask("grade")),
      ],
    };
  });

  function confirmScreen(exam, mock, attempt) {
    const isGrade = confirming === "grade";
    const title = heading(isGrade ? "採点しますか" : "試験をやめますか");
    const { unanswered, flagged } = attemptSummary(attempt, mock);
    const left = [unanswered && `未解答が${unanswered}問`, flagged && `見直しの印が${flagged}問`].filter(Boolean).join("、");
    const text = isGrade
      ? `${left ? `${left}あります。` : "全問に解答しました。"}採点すると解答は変えられません。`
      : "解答は消え、記録は残りません。";
    const confirm = () => {
      confirming = null;
      const { startedAt } = attempt;
      ctx.sendMock({ type: isGrade ? "grade" : "quit", exam: currentId(), startedAt, mock, now: Date.now() });
      ctx.replaceWith(isGrade ? "exam-result" : "exam");
    };
    const cancel = () => {
      confirming = null;
      ctx.go("exam-run");
    };
    return {
      title: title.textContent,
      top: examTop(attempt),
      focus: title,
      content: [alertLine(), title, h("p", {}, text)],
      actions: [
        ctx.action("試験に戻る", cancel, { kind: "secondary" }),
        ctx.action(isGrade ? "採点する" : "やめる", confirm),
      ],
    };
  }

  /* Result */

  const resultScreen = () => withMock((exam, mock) => {
    ctx.sendMock({ type: "seen", exam: currentId() });
    const { last, history } = entry();
    const summary = history.findLast((s) => s.number === last.number);
    const total = last.items.length;
    const right = last.items.filter((item) => item.right).length;
    const title = heading("", { class: "score" });
    title.append(
      hidden(`${total}問中${right}問正解`),
      h("span", { class: "score-number", "aria-hidden": "true" }, right),
      h("span", { "aria-hidden": "true" }, `/ ${total}問正解`),
    );
    const domains = exam.domains
      .filter((d) => summary?.byDomain[d.id])
      .map((d) => ({ name: d.name, ...summary.byDomain[d.id] }))
      .sort((a, b) => a.right / a.total - b.right / b.total);
    return {
      title: "試験の結果",
      top: [ctx.homeLink()],
      focus: title,
      content: [
        h(
          "section",
          { class: "hero" },
          title,
          h("p", { class: "round-name" }, `${mockName(exam, ctx.getState().set)} 試験モード 受験${last.number}回目`),
          h("p", { class: "round-name" }, `かかった時間 ${durationText((last.finishedAt - last.startedAt) / 1000)}`),
        ),
        h("p", { class: "small after-hero" }, "合否は出しません。本番の720点は換算後の点で、正答率とは比べられません。"),
        h("h2", {}, "分野ごとの正解"),
        h("ul", { class: "shares" }, domains.map((d) => domainShare(d, `${d.right}/${d.total}（${Math.round((d.right / d.total) * 100)}%）`))),
        h("h2", {}, "解いた問題"),
        ...answerList(exam, mock, last),
      ],
      actions: [ctx.action("ホームへ", () => ctx.go("home"))],
    };
  });

  function answerList(exam, mock, last) {
    const questions = new Map(mock.questions.map((q) => [q.id, q]));
    const scenarios = scenariosOf(last, mock);
    const list = h("ol", { class: "sheet solved" });
    const fill = (onlyWrong) => {
      const shown = last.items
        .map((item, i) => ({ item, number: i + 1, question: questions.get(item.id) }))
        .filter(({ item, question }) => question?.choices.length === item.order.length && !(onlyWrong && item.right));
      list.replaceChildren(
        ...shown.map(({ item, number, question }) => {
          const scenario = scenarios.find((s) => s.id === item.scenario);
          return solved({
            question,
            item,
            number,
            domain: exam.domains.find((d) => d.id === question.domain).name,
            outcome: item.right ? "正解" : item.picked.length === requiredPicks(question) ? "不正解" : "未解答",
            before: scenario && scenarioBox(scenario, false),
          });
        }),
      );
    };
    fill(false);
    const hasWrong = last.items.some((item) => !item.right);
    const filter = h(
      "label",
      { class: "flag" },
      h("input", { type: "checkbox", onchange: (event) => fill(event.target.checked) }),
      "間違いだけ",
    );
    return [hasWrong && filter, list];
  }

  /* Home. Attempts at every set of every exam are shown, because their clocks run whichever exam is selected. */

  const allMocks = () =>
    ctx.getExams().flatMap((exam) => mockIdsOf(exam).map((id, i) => ({ id, exam, set: i + 1, name: mockName(exam, i + 1) })));

  function notice({ id, exam, set, name }) {
    const { attempt, last } = entryOf(id);
    const box = (title, text, label, screen) =>
      h(
        "section",
        { class: "next" },
        h("h2", {}, title),
        h("p", { class: "small" }, text),
        label &&
          h(
            "button",
            {
              type: "button",
              class: "button next-button",
              onclick: () => {
                ctx.selectExam(exam.id);
                ctx.selectSet(set);
                ctx.go(screen);
              },
            },
            label,
          ),
      );
    if (attempt && isExpired(attempt, Date.now()))
      return box(`${name}の試験の時間になりました`, "通信が戻ると採点します。");
    if (attempt) return box(`${name}の試験の途中です`, ["残り ", clock(attempt)], "試験に戻る", "exam-run");
    if (last && !last.seen) return box(`${name}の試験が終わりました`, "採点した結果を見られます。", "結果を見る", "exam-result");
    return null;
  }

  const notices = () => allMocks().map(notice).filter(Boolean);

  const homeNotices = () => h("div", { id: "exam-notices" }, notices());

  function homeEntry() {
    const { mock } = ctx.getExam();
    if (!mock.ready) return null;
    return h(
      "button",
      { type: "button", class: "exam-entry", onclick: () => ctx.go("exam") },
      h("span", {}, "試験モード"),
      h("span", { class: "small" }, `${mock.questions}問、${mock.minutes}分${mock.sets > 1 ? `、${mock.sets}回分` : ""}`),
    );
  }

  /* The clock */

  /** Shows a change that did not come from the open screen: the time ran out, or another tab changed the exam. */
  function refresh() {
    const { screen } = ctx.getState();
    if (screen === "home") {
      document.querySelector("#exam-notices")?.replaceChildren(...notices());
    } else if (screen === "exam-run" || screen === "exam-list") {
      const { attempt, last } = entry();
      if (attempt) ctx.render();
      else ctx.replaceWith(last && !last.seen ? "exam-result" : "exam");
    } else if (screen === "exam" || screen === "exam-result") {
      ctx.replaceWith(screen);
    }
  }

  async function finish(mockId, { startedAt }) {
    if (grading.has(mockId) || Date.now() < (retryAt.get(mockId) ?? 0)) return;
    grading.add(mockId);
    try {
      const mock = await ctx.loadMock(mockId);
      ctx.sendMock({ type: "grade", exam: mockId, startedAt, mock, now: Date.now() });
    } catch {
      retryAt.set(mockId, Date.now() + RETRY_MS);
    } finally {
      grading.delete(mockId);
    }
    // The end of one exam must not redraw the question or the result of another.
    const { screen } = ctx.getState();
    if (screen === "home" || screen === "exam" || mockId === currentId()) refresh();
  }

  function warn(attempt, left) {
    const before = remaining[attempt.startedAt];
    remaining = { [attempt.startedAt]: left };
    const passed = WARNINGS.find((minutes) => left <= minutes * 60_000 && before > minutes * 60_000);
    const alert = document.querySelector("#exam-alert");
    if (!passed || !alert) return;
    alert.textContent = `残り${passed}分です。`;
    ctx.announce(alert.textContent);
  }

  function tick() {
    const now = Date.now();
    for (const { id } of allMocks()) {
      const { attempt } = entryOf(id);
      if (attempt && isExpired(attempt, now)) finish(id, attempt);
    }
    for (const el of document.querySelectorAll("[data-ends-at]")) el.textContent = clockText(el.dataset.endsAt - now);
    const { screen } = ctx.getState();
    const { attempt } = entry();
    if (attempt && (screen === "exam-run" || screen === "exam-list")) warn(attempt, attempt.endsAt - now);
  }

  /** Tries at once what waited for the network. */
  function retry() {
    retryAt.clear();
    tick();
  }

  return {
    screens: { exam: startScreen, "exam-run": runScreen, "exam-list": listScreen, "exam-result": resultScreen },
    homeNotices,
    homeEntry,
    refresh,
    retry,
    tick,
  };
}
