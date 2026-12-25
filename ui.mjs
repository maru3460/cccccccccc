/* Parts that the practice and exam screens share. */

/** Text only ever enters the page as text nodes. */
export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === false) continue;
    if (key.startsWith("on")) el.addEventListener(key.slice(2), value);
    else el.setAttribute(key, value === true ? "" : value);
  }
  el.append(...children.flat().filter((child) => child !== null && child !== undefined && child !== false));
  return el;
}

export const hidden = (text) => h("span", { class: "visually-hidden" }, text);

export const rich = (text) => text.split(/`([^`]+)`/).map((part, i) => (i % 2 ? h("code", {}, part) : part));

const MARKS = {
  right: "M12 4.5a7.5 7.5 0 1 0 0 15a7.5 7.5 0 1 0 0-15",
  wrong: "M5.5 5.5l13 13M18.5 5.5l-13 13",
};

export function mark(right) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", `mark ${right ? "is-right" : "is-wrong"}`);
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", right ? MARKS.right : MARKS.wrong);
  svg.append(path);
  return svg;
}

export const externalLink = (href, label, context = "") =>
  h("a", { href, target: "_blank", rel: "noopener", class: "link" }, label, hidden(`${context}（新しいタブで開く）`));

/** The right choices and the reader's own mistakes come first. Everything else is folded. */
export function review(question, item) {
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

export const fold = (label, ...body) => h("details", { class: "review-fold" }, h("summary", {}, label), h("div", { class: "fold-body" }, body));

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
