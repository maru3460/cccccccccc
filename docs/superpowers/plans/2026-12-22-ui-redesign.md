# UI刷新 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 練習問題サイトの見た目を黄色を主役に作り直し、解いた分の進み具合と点数の伸びが見えるようにする。

**Architecture:** 今の構成のまま直す。判断と記録は `engine.mjs` の純粋な関数、表示は `app.js` の画面ごとの関数、見た目は `style.css` の色の変数に置く。点数の一覧は、回を解き終えた遷移の中で状態に足す。

**Tech Stack:** 素のHTML、CSS、ES modules。テストは `node --test`。画面の確認は `playwright-cli`。

**Spec:** [docs/superpowers/specs/2026-12-22-ui-redesign-design.md](../specs/2026-12-22-ui-redesign-design.md)。見本は同じ場所の `2026-12-22-ui-redesign-mock.html`。

## Global Constraints

- 作業場所は `../cccccccccc-ui`（ブランチ `ui-redesign`）。元のフォルダー `cccccccccc` とmainは触らない。
- ライブラリ、ビルド、外部フォントを足さない。`data/` は変えない。
- 保存の鍵は `claude-cert-drill:v1` のまま。今までの保存データから何も失わない。
- 主役の色は `#ffc629`、Nordだけ `#ebcb8b`。黄色を文字の色に使わない。
- 明暗比は文字4.5以上、状態を示す図形3以上。
- 戻る操作、キーボード、読み上げ、二度押しの防止（`DOUBLE_TAP_MS`）、`prefers-reduced-motion` を保つ。
- ページに入れる文字は今と同じく `h()` のテキストノードだけにする。`innerHTML` は使わない。
- コード内のコメントは今のファイルに合わせて英語、画面の文言は日本語。

## Review Focus

1. 更新前に解き終えた回の結果を開く。グラフも差も出さず、点数と一覧は出る（Task 1、5）。
2. 結果の画面を再読み込みしたり、ホームへ戻って開き直したりする。点数の一覧は増えず、同じ差が出る（Task 1、5）。
3. ダークで結果の黄色の面をキーボードで操作する。文字とフォーカスの枠が黄色に埋もれない（Task 5）。
4. 長い分野名「ステークホルダーとのコミュニケーションとライフサイクル管理」を幅360pxで出す。ホームの枠、表、結果の棒がはみ出さない（Task 3、5）。
5. 2つ選ぶ問題で、片方だけ当たる。正解2つと間違えた1つが出て、当たったほうに「正解、あなたの回答」と付く（Task 4）。

## ファイル

| ファイル | 変えること |
| --- | --- |
| `engine.mjs` | 点数の一覧、伸びの計算、次に解く分野の選び方 |
| `test/engine.test.mjs` | 上の3つと、保存データの読み込みのテスト |
| `style.css` | 色の変数、書体、共通の部品、各画面 |
| `app.js` | ホーム、問題、答え合わせ、結果の中身 |
| `index.html` | `?v=2` を `?v=3` に、アイコンの色 |

画面の確認に使うスクリプトは、セッションの作業用フォルダーに置き、コミットしない。
`python3 -m http.server --bind 127.0.0.1` で作業場所を配り、`localStorage` に状態を入れてから開く。
1回の実行は1分以内に収め、互いに関係のない組み合わせは `playwright-cli` の別セッションで同時に流す。

---

### Task 1: 点数の記録と、次に解く分野

**Files:** Modify `engine.mjs`、Test `test/engine.test.mjs`

**Interfaces:**
- Produces:
  - `state.scores: { [examId]: { right: number, total: number }[] }`。古い順。`initialState()` では `{}`。`serialize` と `deserialize` の対象。
  - `RECENT_SCORES = 5`
  - `scoreTrend(state): null | { scores: {right,total}[], change: number | null, best: "recent" | "ever" | null }`。`scores` は直近5件までで、最後が今の回。`change` は前の回との差。`best` は、一覧が5件以上なら `"recent"`、2〜4件なら `"ever"`、今回だけが最高でなければ `null`。
  - `weakestDomain(exam, records): string | null`。`exam` は `{ domains: {id, weight}[], questions }`。

- [ ] **Step 1: 失敗するテストを書く**

`finish` は、`questions` を全問解いて結果へ進む補助関数。先頭から `rightCount` 問を正解にする。

```js
function finish(questions, rightCount, state = initial(), options = {}) {
  const { mode = "new", domain = ALL_DOMAINS } = options;
  let s = reduce(state, { type: "start", round: createRound({ domain, mode, questions }) });
  questions.forEach((_, i) => (s = reduce(answer(s, questions, i < rightCount), { type: "next" })));
  return s;
}
const ten = many("a", 10);

test("only a finished random round of ten is scored, and once", () => {
  const done = finish(ten, 7);
  assert.deepEqual(done.scores, { x: [{ right: 7, total: 10 }] });
  assert.deepEqual(reduce(done, { type: "next" }).scores, done.scores);
  assert.deepEqual(go(go(done, "home"), "round").scores, done.scores);
  assert.deepEqual(finish(ten, 7, initial(), { mode: "review" }).scores, {});
  assert.deepEqual(finish(ten, 7, initial(), { domain: "a" }).scores, {});
  assert.deepEqual(finish(ten.slice(1), 7).scores, {});
});

test("the trend compares this round with the ones before it", () => {
  const after = (...rights) => scoreTrend(rights.reduce((s, r) => finish(ten, r, s), initial()));
  assert.deepEqual(after(4), { scores: [{ right: 4, total: 10 }], change: null, best: null });
  assert.equal(after(4, 6).change, 2);
  assert.equal(after(4, 6).best, "ever");
  assert.equal(after(6, 4).change, -2);
  assert.equal(after(6, 4).best, null);
  assert.equal(after(6, 6).change, 0);
  assert.equal(after(6, 6).best, null);
  const long = after(9, 4, 5, 6, 5, 7);
  assert.deepEqual(long.scores.map((s) => s.right), [4, 5, 6, 5, 7]);
  assert.equal(long.best, "recent");
});

test("a round without a score of its own has no trend", () => {
  assert.equal(scoreTrend(initial()), null);
  assert.equal(scoreTrend(start(ten)), null);
  const scored = finish(ten, 7);
  assert.equal(scoreTrend(finish(ten, 7, scored, { mode: "review" })), null);
  assert.equal(scoreTrend({ ...scored, scores: {} }), null); // finished before scores were kept
});

test("scores are saved per exam, and broken ones are dropped alone", () => {
  const done = finish(ten, 7);
  const loaded = reconcile(deserialize(serialize(done)), [{ ...exam, questions: ten }]);
  assert.deepEqual(loaded.scores, done.scores);
  assert.equal(scoreTrend(go(loaded, "round")).scores.length, 1);
  const read = (scores) => deserialize(JSON.stringify({ rounds: {}, scores })).scores;
  assert.deepEqual(read({ x: [{ right: 7, total: 10 }, { right: 11, total: 10 }, null, { right: "1", total: 10 }], y: 3 }), {
    x: [{ right: 7, total: 10 }],
  });
  assert.deepEqual(read([]), {});
  assert.deepEqual(deserialize(SINGLE_ROUND_SAVE).scores, {});
});

test("the weakest domain has the lowest share of right answers among answered ones", () => {
  const questions = [...many("a", 4), ...many("b", 4), ...many("c", 4)];
  const weakest = (marks) => {
    const records = Object.fromEntries(Object.entries(marks).map(([id, right]) => [id, { right, at: 1 }]));
    return weakestDomain({ ...exam, questions }, records);
  };
  assert.equal(weakest({}), null);
  assert.equal(weakest({ a0: true, b0: true }), null);
  assert.equal(weakest({ a0: true, a1: false, b0: false, b1: false, b2: true }), "b");
  assert.equal(weakest({ a0: false, b0: false, b1: false }), "b"); // same share: more wrong answers
  assert.equal(weakest({ b0: false, c0: false }), "b"); // same again: greater weight
});
```

- [ ] **Step 2: 失敗を確かめる**　`node --test`。`scoreTrend` がexportされていないという読み込みエラーになる。
- [ ] **Step 3: `engine.mjs` に実装する**
  - 点数は `revealed.next` で最後の問題を越えたときだけ足す。条件は、`domain === ALL_DOMAINS`、`mode === "new"`、`items.length === ROUND_SIZE`。
  - `scoreTrend` は、今の回が同じ条件を満たして `result` にあり、一覧の最後の正解数が今の回と同じときだけ値を返す。
  - `deserialize` は `0 <= right <= total`、`total > 0` の整数だけ残す。残りが0件の試験は入れない。
  - ファイル冒頭の `State` の説明に `scores` を足す。
- [ ] **Step 4: 通ることを確かめる**　`node --test`。22件すべて合格。
- [ ] **Step 5: コミット**　`feat(engine): keep round scores and find the weakest domain`

### Task 2: 色、書体、共通の部品

**Files:** Modify `style.css`、`index.html`、`app.js`（`?v=` だけ）

**Interfaces:**
- Produces: 全テーマで定義する変数 `--ground --sheet --rule --ink --ink-soft --link --ring --off --off-ink --code --accent --accent-ink --accent-edge --right --wrong`。`--print --picked --button --button-ink --right-tint --wrong-tint` はなくす。クラス `.button.primary`、`.button.secondary`、`.sheet`、`.row`、`.circle` の名前は残す。

- [ ] **Step 1: 変数を入れ替える**
  - ライトとダークは設計書の色の表のとおり。`--link` は `--ink` と同じ、`--code` は `--off` と同じ、`--off-ink` は `--ink-soft` と同じ。
  - `--ring` は未回答の丸の輪郭の色で、ラジオボタンの輪郭にも使う。Nordは `#81a1c1`。
  - `--accent-edge` はライト `#9a7400`、ダークとNordは `--accent` と同じ。
  - Nordは `--accent: #ebcb8b`、`--accent-ink: #2e3440`。ほかは今の値。
- [ ] **Step 2: 書体と形を直す**
  - `body` の書体の先頭に `"Hiragino Maru Gothic ProN"`。
  - `.sheet` は画面端まで伸ばさず、角の丸み14px、外枠なし。中の角がはみ出さないよう切り抜く。広い画面用の `.sheet` の上書きは消す。
  - `.button` は角の丸み14px、枠なし。`primary` は `--accent` と `--accent-ink`、`secondary` は `--sheet` と `--ink`。
  - 選んだ行は、背景の代わりに `--accent` の内側の枠2pxで示す。選んだ `.circle` は、ライトは `--ink`、ダークとNordは `--accent` で塗る。
  - 冒頭の「pale blue stock」のコメントを新しい見た目に合わせる。
- [ ] **Step 3: 版を上げる**　`index.html` の3か所と `app.js` の `?v=2` を `?v=3` にする。アイコンは背景 `#ffc629`、丸 `#1f1f1f`。最初の `theme-color` は `#f2f2f0`。
- [ ] **Step 4: 確かめる**
  - `grep -nE -- '--(print|picked|button|right-tint|wrong-tint)|\?v=2' style.css app.js index.html` の出力が空。
  - 分野別、設定、メニューを、幅360と1280px、3テーマで撮って見る。`document.documentElement.scrollWidth` が画面幅を超えない。
- [ ] **Step 5: コミット**　`feat(site): switch to neutral themes with one yellow accent`

### Task 3: ホーム

**Files:** Modify `app.js`（`homeScreen`）、`style.css`

**Interfaces:**
- Consumes: `weakestDomain(exam, records)`、今ある `progressOf`、`inDomain`、`unfinishedRound`、`roundName`、`roundSize`
- Produces: `domainStats(exam): { id, name, weight, total, answered, right, wrong }[]`（`app.js` の中。試験の分野の順）

- [ ] **Step 1: `homeScreen` を設計書「ホーム」の順に組み直す**
  - 上の帯は試験の記号と「変更」。フォーカスを受ける `h1` は「100問中54問、塗れました」の見出しにする。
  - 枠は `.next` の1つ。解きかけがあれば見出し「解きかけの問題があります」、本文「ランダム10問の4問目から再開できます。新しく解き始めると、この続きは消えます。」、ボタン「続きから」。
  - なければ「次はここ」、分野名、「解いた7問中2問正解」を縦に並べ、ボタンは「8問を解く」（`roundSize` の数）。押すと `startNew(分野)`。
  - 表は `ul.sheet`。1分野が1つの `li` で、名前、必要なら「苦手」、丸の列。丸の列は `aria-hidden`、読み上げ用の文は `hidden()` で入れる。
  - 下のボタンは主が「10問を解く」、副が「間違えた22問から10問を復習」。間違いが10問以下なら「間違えた4問を復習」。0問なら出さない。
- [ ] **Step 2: 見た目を付ける**　丸は18px、間隔5px、折り返しあり。正解は `--accent` で塗り、輪郭は `--accent-edge`。間違いは `--wrong` の輪郭と×。未回答は `--ring` の輪郭。
- [ ] **Step 3: ブラウザーで確かめる**

| 入れる状態 | 期待すること |
| --- | --- |
| 記録なし | 見出し「100問、これから塗っていきます」、枠なし、副ボタンなし、丸は100個すべて未回答 |
| 一部を回答 | 丸の正解、間違い、未回答の数が記録と同じ。「苦手」が1つで、枠の分野と同じ |
| 解きかけあり | 枠は「続きから」だけ。「苦手」は残る。押すと同じ問題に戻る |
| 全問正解 | 「100問すべて塗れました」、枠なし、副ボタンなし |
| CCAR-Pのd6が最も苦手、幅360px | 長い分野名が枠と表の中で折り返し、横にはみ出さない |

- [ ] **Step 4: コミット**　`feat(site): show progress as filled circles on the home screen`

### Task 4: 問題と答え合わせ

**Files:** Modify `app.js`（`currentQuestion`、`strip`、`answeringScreen`、`revealedScreen`、`review`、`answer`）、`style.css`

**Interfaces:**
- Produces: `review(question, item): Node[]`（見出しの階層の引数はなくす。Task 5の一覧でも使う）

- [ ] **Step 1: 問題の画面を直す**　上の帯は「ホームへ」と「3問目 / 10問」。印は高さ6pxの棒10本で、正解は `--right`、不正解は `--wrong`、今は `--accent`（輪郭 `--accent-edge`）、残りは `--off`。選択肢は間隔10pxの独立した面にする。`h1` の「問3」は読み上げ用に残す。
- [ ] **Step 2: `review` を組み直す**　順に、正解の選択肢（表示順）、自分が選んだ誤りの選択肢、折りたたみ3つ。
  - 札は「正解」「正解、あなたの回答」「あなたの回答」。
  - 折りたたみは `details` と `summary` で、「くわしい解説」「ほかの選択肢が違う理由」「出典」。最初は閉じる。
  - 「ほかの選択肢が違う理由」には、選ばなかった誤りの選択肢だけを入れる。
  - 出典の中身は、今の `source()` をそのまま使う。
- [ ] **Step 3: ブラウザーで確かめる**
  - 1つ選ぶ問題の正解と不正解、2つ選ぶ問題の片方だけ当たりで、札と個数がReview Focusの5のとおり。
  - 回答した直後、390×844pxで、判定と正解の選択肢がスクロールせずに見える。
  - Tabと矢印とスペースだけで、選ぶ、回答する、解説を開く、次へ進むができる。
- [ ] **Step 4: コミット**　`feat(site): lead the review with the right answer and fold the rest`

### Task 5: 結果

**Files:** Modify `app.js`（`render`、`resultScreen`、`solved`）、`style.css`

**Interfaces:**
- Consumes: `scoreTrend(state)`、`domainStats(exam)`、`review(question, item)`

- [ ] **Step 1: 黄色の面を作る**
  - `render` で `document.body.dataset.phase = phase` とし、`result` のとき上の帯も `--accent` にする。
  - 面と上の帯の中では `--ink`、`--ink-soft`、`--link` を `--accent-ink` に置き換える。文字、アイコン、フォーカスの枠がすべて読める。メニューの中には効かせない。
  - `h1` は見た目が「7 / 10問正解」、読み上げは「10問中7問正解」。その下に小さく「CCDV-F、ランダム10問」。
  - `showFailure` のように `render` を通らない画面では `dataset.phase` を消す。
- [ ] **Step 2: 伸びを出す**　`scoreTrend` が `null` なら何も出さない。
  - 差は「前回より +2」「前回より −2」（マイナスは `−`）「前回と同じ」。`change` が `null` なら出さない。
  - `best` が `"recent"` なら「最近5回でいちばん高い点です」、`"ever"` なら「これまででいちばん高い点です」。
  - 棒は `ol`。高さは `right / total` に比例し、0問でも下端に2pxの線を残す。今回は `--accent-ink`、前の回は同じ色の40%。各棒の上に正解数。`ol` に `aria-label="最近の正解数、古い順"`。
- [ ] **Step 3: 分野ごとの正解と一覧を置く**　見出し「分野ごとの正解（全100問のうち）」、`right / total` の低い順。棒の下地は `--off`、中は `--accent`、輪郭は `--accent-edge`。続けて「解いた問題」の一覧を `solved` で出す。`strip` は外す。
- [ ] **Step 4: ボタンを直す**　間違いがあれば、主「間違えた3問をもう一度」、副「ホームへ」。なければ、主は今の「次のランダム10問」か「この分野の10問を解く」、副「ホームへ」。
- [ ] **Step 5: ブラウザーで確かめる**

| 入れる状態 | 期待すること |
| --- | --- |
| 点数の一覧が4, 5, 6, 5で、今回7 | 「前回より +2」「最近5回でいちばん高い点です」、棒5本 |
| 初めての回 | 棒1本、差の文なし |
| 今回が前回より低い | 「前回より −2」だけ。最高の文なし |
| 復習の回、分野別の回 | グラフも差もなし。回の名前と分野ごとの正解は出る |
| `scores` のない保存データで、解き終えた回を開く | 点数と一覧が出る。グラフと差はなく、エラーもない |
| 結果で再読み込み、ホームへ行って「戻る」 | 棒の数も差も変わらない |
| ダークでTabを進める | 黄色の上の枠が濃い色で見える |
| CCAR-P、幅360px | 長い分野名が折り返し、横にはみ出さない |

- [ ] **Step 6: コミット**　`feat(site): show score history and domain progress on the result screen`

### Task 6: 通しの確認

**Files:** 見つかった不具合の修正だけ

- [ ] **Step 1: まとめて流す**　`node --test` と `npm run check` を同時に。22件合格と「すべて合格」。
- [ ] **Step 2: 全画面を撮る**　ホーム、分野別、設定、メニュー、問題、答え合わせ、結果、読み込みエラーを、幅360、390、1280px、3テーマで。テーマごとに別セッションで同時に流す。横のはみ出しが0、コンソールのエラーが0。画像を見て、見本と設計書に照らす。
- [ ] **Step 3: 明暗比を計算する**　3テーマの、文字と背景、状態の図形と背景の組。文字4.5以上、図形3以上。
- [ ] **Step 4: 通しで操作する**　mainの版で途中まで解いた `localStorage` を新しい版で開き、続きから10問を終えて結果を見る。回答の記録、テーマ、試験が残っている。ブラウザーの「戻る」とメニューも試す。
- [ ] **Step 5: `prefers-reduced-motion` で動きが止まることを確かめる**
- [ ] **Step 6: 直したものがあればコミット**　`fix(site): ...`
