# 将棋道場 — CPU対戦・本将棋オンライン

ブラウザだけで本格的な本将棋のCPU対戦を楽しめる静的Webサイトです（ビルド不要・純粋 HTML / CSS / JavaScript）。

- **公開URL（GitHub Pages）**: https://pg-darksan.github.io/shogi/

## 主な機能

- **本将棋ルールの完全実装**: 9×9盤面、成り（強制成り・選択成り）、持ち駒打ち、二歩禁止、打ち歩詰め禁止、行き所のない駒禁止、王手放置禁止、詰み・千日手（連続王手の千日手を含む）判定
- **4段階のCPU思考AI（Web Worker 非同期実行）**:
  - **入門 / 初級 / 中級 / 上級** の4段階
  - αβ枝刈り・PVS・静止探索・置換表（Zobristハッシュ）・駒位置評価テーブル（PST）・玉の囲い評価・序盤定跡ブック搭載
- **対局サポート**: 先手／後手／おまかせ選択、盤面反転、待った、AIヒント、形勢判断バー、日本語棋譜表示＆コピー、戦績の自動保存、Web Audio API による木製駒音、昼（和紙）／夜（黒檀）テーマ切替
- **来客数カウンター（道場来客帳）**: 累計来客数・本日の来客数（JST）・累計対局数をリアルタイム集計・表示
- **スポンサー紹介**: [HisatorNotebook](https://hisator-notebook.com/) へのPRバナー・スポンサーカード掲載

## ファイル構成

```text
.
├── index.html          # メインページ
├── favicon.svg         # 将棋駒ファビコン
├── .nojekyll           # GitHub Pages 静的配信設定
├── css/
│   └── styles.css      # 和モダン・本榧盤＆黄楊駒デザインシステム
└── js/
    ├── shogi-engine.js # 本将棋ルールエンジン・Zobristハッシュ・日本語棋譜
    ├── shogi-ai.js     # αβ探索・評価関数・定跡エンジン
    ├── ai-worker.js    # Web Worker ラッパー
    ├── sound.js        # Web Audio API 木製駒音シンセサイザー
    ├── counter.js      # 来客数・対局数カウンター
    └── app.js          # UIコントローラ
```
