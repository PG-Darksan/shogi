/**
 * shogi-ai.js — 本将棋 思考エンジン (αβ探索 / 静止探索 / 置換表 / PST / 玉の囲い評価 / 定跡)
 *
 * ブラウザ (window.ShogiAI) / Web Worker (self.ShogiAI) / Node.js (module.exports) 両対応。
 */
(function (root, factory) {
  let Engine;
  if (typeof module === "object" && module.exports) {
    Engine = require("./shogi-engine.js");
  } else {
    Engine = root.ShogiEngine;
  }
  const api = factory(Engine);
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.ShogiAI = api;
})(typeof self !== "undefined" ? self : globalThis, function (E) {
  "use strict";

  const INF = 1000000;
  const MATE_SCORE = 900000;

  // ── 駒の基本価値 (盤上) ──
  const PIECE_VALUE = new Int32Array(16);
  PIECE_VALUE[E.PT_FU] = 100;
  PIECE_VALUE[E.PT_KY] = 330;
  PIECE_VALUE[E.PT_KE] = 390;
  PIECE_VALUE[E.PT_GI] = 520;
  PIECE_VALUE[E.PT_KI] = 600;
  PIECE_VALUE[E.PT_KA] = 860;
  PIECE_VALUE[E.PT_HI] = 990;
  PIECE_VALUE[E.PT_OU] = 15000;
  PIECE_VALUE[E.PT_TO] = 560;
  PIECE_VALUE[E.PT_NY] = 530;
  PIECE_VALUE[E.PT_NK] = 540;
  PIECE_VALUE[E.PT_NG] = 570;
  PIECE_VALUE[E.PT_UM] = 1120;
  PIECE_VALUE[E.PT_RY] = 1320;

  // ── 持ち駒の価値 (盤上より打てる柔軟性を加味) ──
  const HAND_VALUE = new Int32Array(8);
  HAND_VALUE[E.PT_FU] = 115;
  HAND_VALUE[E.PT_KY] = 360;
  HAND_VALUE[E.PT_KE] = 430;
  HAND_VALUE[E.PT_GI] = 570;
  HAND_VALUE[E.PT_KI] = 650;
  HAND_VALUE[E.PT_KA] = 920;
  HAND_VALUE[E.PT_HI] = 1060;

  // ── 駒位置テーブル (先手視点: row 0 = 一段(敵陣奥), row 8 = 九段(自陣底)) ──
  // 後手は sq' = 80 - sq で点対称参照
  const PST_FU = [
    0,  0,  0,  0,  0,  0,  0,  0,  0,
    40, 45, 50, 55, 55, 55, 50, 45, 40,
    30, 36, 42, 46, 48, 46, 42, 36, 30,
    18, 22, 26, 32, 34, 32, 26, 22, 18,
    10, 14, 18, 22, 24, 22, 18, 14, 10,
     4,  8, 12, 14, 14, 14, 12,  8,  4,
     0,  2,  4,  4,  2,  4,  4,  2,  0,
    -4, -2,  0,  0,  0,  0,  0, -2, -4,
     0,  0,  0,  0,  0,  0,  0,  0,  0,
  ];

  const PST_KY = [
    0,  0,  0,  0,  0,  0,  0,  0,  0,
    25, 25, 25, 25, 25, 25, 25, 25, 25,
    18, 18, 20, 20, 20, 20, 20, 18, 18,
    10, 12, 14, 16, 16, 16, 14, 12, 10,
     6,  8, 10, 12, 12, 12, 10,  8,  6,
     4,  4,  6,  8,  8,  8,  6,  4,  4,
     2,  2,  4,  4,  4,  4,  4,  2,  2,
     0,  0,  0,  0,  0,  0,  0,  0,  0,
     4,  0,  0,  0,  0,  0,  0,  0,  4,
  ];

  const PST_KE = [
    -20,-20,-20,-20,-20,-20,-20,-20,-20,
    -10,-10,-10,-10,-10,-10,-10,-10,-10,
     10, 24, 30, 32, 32, 32, 30, 24, 10,
      8, 22, 28, 32, 34, 32, 28, 22,  8,
      4, 16, 24, 28, 28, 28, 24, 16,  4,
      0, 10, 18, 20, 20, 20, 18, 10,  0,
     -4,  6, 14, 12, 12, 12, 14,  6, -4,
     -8,  0,  2,  2,  2,  2,  2,  0, -8,
    -10,  2, -4, -4, -4, -4, -4,  2,-10,
  ];

  const PST_GI = [
    -4,  4,  8, 10, 10, 10,  8,  4, -4,
     4, 16, 22, 26, 26, 26, 22, 16,  4,
     8, 20, 28, 32, 34, 32, 28, 20,  8,
     6, 16, 24, 28, 30, 28, 24, 16,  6,
     4, 12, 20, 24, 26, 24, 20, 12,  4,
     2, 10, 16, 20, 20, 20, 16, 10,  2,
     0,  8, 14, 16, 16, 16, 14,  8,  0,
    -2,  6, 12, 14, 12, 14, 12,  6, -2,
    -6, -2,  4,  4,  0,  4,  4, -2, -6,
  ];

  const PST_KI = [
     0,  8, 14, 18, 18, 18, 14,  8,  0,
     6, 18, 26, 30, 32, 30, 26, 18,  6,
     8, 20, 28, 32, 34, 32, 28, 20,  8,
     4, 14, 20, 24, 26, 24, 20, 14,  4,
     0,  8, 14, 18, 18, 18, 14,  8,  0,
     0,  6, 12, 14, 14, 14, 12,  6,  0,
     2, 10, 16, 16, 14, 16, 16, 10,  2,
     2, 14, 20, 20, 14, 20, 20, 14,  2,
    -4,  4,  8, 10,  4, 10,  8,  4, -4,
  ];

  const PST_KA = [
    10, 16, 20, 20, 20, 20, 20, 16, 10,
    14, 24, 26, 26, 26, 26, 26, 24, 14,
    16, 26, 30, 30, 30, 30, 30, 26, 16,
    12, 22, 26, 28, 30, 28, 26, 22, 12,
     8, 18, 24, 26, 28, 26, 24, 18,  8,
     6, 16, 22, 22, 22, 22, 22, 16,  6,
     6, 14, 18, 18, 18, 18, 18, 14,  6,
     4, 10, 10, 10, 10, 10, 10, 10,  4,
     0,  4,  4,  4,  4,  4,  4,  4,  0,
  ];

  const PST_HI = [
    22, 26, 28, 30, 30, 30, 28, 26, 22,
    24, 30, 32, 34, 34, 34, 32, 30, 24,
    20, 26, 28, 30, 30, 30, 28, 26, 20,
    12, 16, 18, 20, 20, 20, 18, 16, 12,
     8, 12, 14, 16, 16, 16, 14, 12,  8,
     6, 10, 12, 14, 14, 14, 12, 10,  6,
     6,  8, 10, 10, 10, 10, 10,  8,  6,
     8, 12, 14, 14, 14, 14, 14, 14,  8,
     4,  6,  8,  8,  8,  8,  8,  6,  4,
  ];

  const PST_OU = [
    -60,-60,-60,-60,-60,-60,-60,-60,-60,
    -50,-50,-50,-50,-50,-50,-50,-50,-50,
    -45,-45,-45,-45,-45,-45,-45,-45,-45,
    -40,-40,-40,-40,-40,-40,-40,-40,-40,
    -35,-35,-35,-35,-35,-35,-35,-35,-35,
    -25,-25,-25,-25,-25,-25,-25,-25,-25,
     -5,  0, -2,-10,-14,-10, -2,  0, -5,
     14, 24, 18,  4, -6,  4, 18, 24, 14,
     18, 28, 22,  8, -4,  8, 22, 28, 18,
  ];

  const PST_PROM_MINOR = [
    12, 20, 26, 30, 30, 30, 26, 20, 12,
    20, 32, 40, 44, 46, 44, 40, 32, 20,
    22, 34, 42, 46, 48, 46, 42, 34, 22,
    14, 24, 30, 34, 36, 34, 30, 24, 14,
     6, 14, 20, 22, 24, 22, 20, 14,  6,
     0,  6, 10, 12, 12, 12, 10,  6,  0,
    -4,  2,  4,  4,  4,  4,  4,  2, -4,
    -8, -4,  0,  0,  0,  0,  0, -4, -8,
   -12, -8, -4, -4, -4, -4, -4, -8,-12,
  ];

  const PST_UM_RY = [
    26, 32, 36, 38, 38, 38, 36, 32, 26,
    30, 40, 44, 46, 48, 46, 44, 40, 30,
    28, 38, 44, 48, 50, 48, 44, 38, 28,
    20, 30, 36, 40, 42, 40, 36, 30, 20,
    14, 24, 30, 34, 36, 34, 30, 24, 14,
    10, 18, 24, 26, 28, 26, 24, 18, 10,
     8, 14, 18, 20, 20, 20, 18, 14,  8,
     6, 10, 14, 16, 16, 16, 14, 10,  6,
     4,  8, 10, 10, 10, 10, 10,  8,  4,
  ];

  const PST = {
    [E.PT_FU]: PST_FU,
    [E.PT_KY]: PST_KY,
    [E.PT_KE]: PST_KE,
    [E.PT_GI]: PST_GI,
    [E.PT_KI]: PST_KI,
    [E.PT_KA]: PST_KA,
    [E.PT_HI]: PST_HI,
    [E.PT_OU]: PST_OU,
    [E.PT_TO]: PST_PROM_MINOR,
    [E.PT_NY]: PST_PROM_MINOR,
    [E.PT_NK]: PST_PROM_MINOR,
    [E.PT_NG]: PST_PROM_MINOR,
    [E.PT_UM]: PST_UM_RY,
    [E.PT_RY]: PST_UM_RY,
  };

  // ── 序盤定跡ブック (USI列から安全にSFEN辞書を自動生成) ──
  const BOOK_LINES = [
    // 相居飛車・角換わり・矢倉系
    ["7g7f", "3c3d", "2g2f", "8c8d", "2f2e", "8d8e", "6i7h", "4a3b", "2e2d", "2c2d", "2h2d"],
    ["7g7f", "3c3d", "2g2f", "8c8d", "7i6h", "3a4b", "6g6f", "8d8e", "8h7g", "4a3b", "5i6h"],
    ["7g7f", "8c8d", "6g6f", "3c3d", "6i7h", "7a6b", "5g5f", "5c5d", "7i6h", "4a3b", "6h5g"],
    ["2g2f", "8c8d", "2f2e", "8d8e", "6i7h", "4a3b", "7g7f", "3c3d", "8h7g", "7a6b", "3i3h"],
    ["2g2f", "3c3d", "7g7f", "4c4d", "3i4h", "8b4b", "5i6h", "5a6b", "6h7h", "6b7b"],
    // 振り飛車（四間飛車・中飛車）対抗系
    ["7g7f", "3c3d", "6g6f", "8c8d", "2h6h", "8d8e", "8h7g", "6a7b", "5i4h", "5a4b", "4h3h", "4b3b"],
    ["7g7f", "3c3d", "2g2f", "4c4d", "3i4h", "8b4b", "2f2e", "2b3c", "5i6h", "5a6b", "6h7h"],
    ["7g7f", "8c8d", "5g5f", "8d8e", "2h5h", "3c3d", "8h7g", "7a6b", "5i4h", "5a4b"],
    ["7g7f", "3c3d", "7i6h", "8c8d", "6h5g", "8d8e", "8h7g", "3a4b", "5i6h", "5a4b"],
  ];

  const OPENING_BOOK = new Map();
  (function buildOpeningBook() {
    for (let li = 0; li < BOOK_LINES.length; li++) {
      const line = BOOK_LINES[li];
      const pos = E.createInitialPosition();
      for (let mi = 0; mi < line.length; mi++) {
        const sfen = E.positionToSFEN(pos);
        const m = E.usiToMove(pos, line[mi]);
        if (!m) break;
        let list = OPENING_BOOK.get(sfen);
        if (!list) {
          list = [];
          OPENING_BOOK.set(sfen, list);
        }
        if (!list.includes(m)) list.push(m);
        E.makeMove(pos, m);
      }
    }
  })();

  // ── 評価関数 (現在の手番側 pos.turn 視点のスコアを返す) ──
  function evaluate(pos) {
    const b = pos.board;
    let score = 0; // 先手プラス、後手マイナス

    // 1. 盤上の駒割 + 位置評価
    for (let sq = 0; sq < 81; sq++) {
      const p = b[sq];
      if (p === E.EMPTY) continue;
      const pt = p & 15;
      const val = PIECE_VALUE[pt];
      const pst = PST[pt];
      if ((p & E.GOTE_BIT) === 0) {
        score += val + (pst ? pst[sq] : 0);
      } else {
        score -= val + (pst ? pst[80 - sq] : 0);
      }
    }

    // 2. 持ち駒評価
    const hS = pos.hands[E.SENTE];
    const hG = pos.hands[E.GOTE];
    for (let pt = 1; pt <= 7; pt++) {
      if (hS[pt] > 0) score += hS[pt] * HAND_VALUE[pt];
      if (hG[pt] > 0) score -= hG[pt] * HAND_VALUE[pt];
    }

    // 3. 玉の安全度 (周囲の味方金銀による守り + 敵駒の近接ペナルティ)
    score += evaluateKingSafety(pos, E.SENTE);
    score -= evaluateKingSafety(pos, E.GOTE);

    return pos.turn === E.SENTE ? score : -score;
  }

  function evaluateKingSafety(pos, side) {
    const ksq = pos.kingSq[side];
    if (ksq < 0) return -10000;
    const b = pos.board;
    const kr = (ksq / 9) | 0;
    const kc = ksq % 9;
    const myMask = side === E.GOTE ? E.GOTE_BIT : 0;
    const fwd = side === E.SENTE ? -1 : 1;

    let safety = 0;
    for (let dr = -1; dr <= 1; dr++) {
      const r = kr + dr;
      if (r < 0 || r >= 9) continue;
      for (let dc = -1; dc <= 1; dc++) {
        if (dr === 0 && dc === 0) continue;
        const c = kc + dc;
        if (c < 0 || c >= 9) continue;
        const p = b[r * 9 + c];
        if (p === E.EMPTY) continue;
        const pt = p & 15;
        const isFront = dr === fwd;
        if ((p & E.GOTE_BIT) === myMask) {
          // 味方の守り駒
          if (pt === E.PT_KI || pt === E.PT_GI || (pt >= 9 && pt <= 12)) {
            safety += isFront ? 26 : 16;
          } else if (pt === E.PT_FU && isFront) {
            safety += 10;
          }
        } else {
          // 敵駒が玉に張り付いていると危険
          if (pt === E.PT_RY || pt === E.PT_UM) safety -= 65;
          else if (pt === E.PT_HI || pt === E.PT_KA) safety -= 45;
          else if (pt === E.PT_KI || pt === E.PT_GI || pt >= 9) safety -= 38;
          else safety -= 16;
        }
      }
    }
    return safety;
  }

  // ── 置換表 (Transposition Table) ──
  const TT_SIZE = 1 << 16; // 65536 エントリ
  const TT_MASK = TT_SIZE - 1;
  const TT_FLAG_EXACT = 1;
  const TT_FLAG_LOWER = 2;
  const TT_FLAG_UPPER = 3;

  const ttHashLo = new Uint32Array(TT_SIZE);
  const ttHashHi = new Uint32Array(TT_SIZE);
  const ttScore = new Int32Array(TT_SIZE);
  const ttMove = new Int32Array(TT_SIZE);
  const ttDepth = new Int8Array(TT_SIZE);
  const ttFlag = new Uint8Array(TT_SIZE);

  function clearTT() {
    ttFlag.fill(0);
  }

  // ── 探索状態 ──
  let nodes = 0;
  let deadline = 0;
  let aborted = false;
  const MAX_PLY = 32;
  const killer1 = new Int32Array(MAX_PLY);
  const killer2 = new Int32Array(MAX_PLY);

  function scoreMove(m, ttBest, ply) {
    if (m === ttBest) return 1000000;
    const cap = (m >>> 15) & 0x1f;
    const prom = (m >>> 14) & 1;
    const movedPt = (m >>> 20) & 15;
    let s = 0;

    if (cap !== E.EMPTY) {
      const capPt = cap & 15;
      // MVV-LVA: 価値の高い駒を安い駒で取る手を最優先
      s += 50000 + PIECE_VALUE[capPt] * 12 - PIECE_VALUE[movedPt];
    }
    if (prom) {
      s += 25000 + PIECE_VALUE[movedPt | E.PROMOTED_FLAG] - PIECE_VALUE[movedPt];
    }
    if (cap === E.EMPTY && !prom) {
      if (ply < MAX_PLY) {
        if (m === killer1[ply]) s += 15000;
        else if (m === killer2[ply]) s += 14000;
      }
      if (((m >>> 7) & 0x7f) >= 81) {
        // 打ち手は盤上移動より少し後ろだが中央付近を優先
        s += 200;
      } else {
        s += 500;
      }
    }
    return s;
  }

  function sortMoves(moves, ttBest, ply) {
    const n = moves.length;
    const scores = new Int32Array(n);
    for (let i = 0; i < n; i++) {
      scores[i] = scoreMove(moves[i], ttBest, ply);
    }
    // 挿入ソート (手数が少ないので高速・GC最小)
    for (let i = 1; i < n; i++) {
      const m = moves[i];
      const sc = scores[i];
      let j = i - 1;
      while (j >= 0 && scores[j] < sc) {
        moves[j + 1] = moves[j];
        scores[j + 1] = scores[j];
        j--;
      }
      moves[j + 1] = m;
      scores[j + 1] = sc;
    }
  }

  function checkTime() {
    if ((nodes & 2047) === 0 && Date.now() >= deadline) {
      aborted = true;
    }
  }

  // 静止探索 (駒取り・成りのみを読み切って水平線効果を防ぐ)
  function quiesce(pos, alpha, beta, qDepth) {
    nodes++;
    checkTime();
    if (aborted) return 0;

    const standPat = evaluate(pos);
    if (qDepth <= 0) return standPat;
    if (standPat >= beta) return beta;
    if (standPat > alpha) alpha = standPat;

    const side = pos.turn;
    const pseudo = E.generatePseudoMoves(pos, true);
    if (pseudo.length === 0) return alpha;

    sortMoves(pseudo, 0, MAX_PLY - 1);

    for (let i = 0; i < pseudo.length; i++) {
      const m = pseudo[i];
      // Delta pruning: 大きく負けているのに歩取りだけで挽回不能な手は枝刈り
      const cap = (m >>> 15) & 0x1f;
      const prom = (m >>> 14) & 1;
      const gain = (cap ? PIECE_VALUE[cap & 15] : 0) + (prom ? 450 : 0);
      if (standPat + gain + 180 < alpha) continue;

      E.makeMove(pos, m);
      if (E.isInCheck(pos, side)) {
        E.unmakeMove(pos, m);
        continue;
      }
      const score = -quiesce(pos, -beta, -alpha, qDepth - 1);
      E.unmakeMove(pos, m);

      if (aborted) return 0;
      if (score >= beta) return beta;
      if (score > alpha) alpha = score;
    }
    return alpha;
  }

  function negamax(pos, depth, alpha, beta, ply, qMax) {
    nodes++;
    checkTime();
    if (aborted) return 0;

    const origAlpha = alpha;
    const ttIdx = pos.hashLo & TT_MASK;
    let ttBest = 0;

    if (
      ttFlag[ttIdx] !== 0 &&
      ttHashLo[ttIdx] === pos.hashLo &&
      ttHashHi[ttIdx] === pos.hashHi
    ) {
      ttBest = ttMove[ttIdx];
      if (ttDepth[ttIdx] >= depth && ply > 0) {
        let s = ttScore[ttIdx];
        if (s > MATE_SCORE - 1000) s -= ply;
        else if (s < -MATE_SCORE + 1000) s += ply;

        if (ttFlag[ttIdx] === TT_FLAG_EXACT) return s;
        if (ttFlag[ttIdx] === TT_FLAG_LOWER && s > alpha) alpha = s;
        else if (ttFlag[ttIdx] === TT_FLAG_UPPER && s < beta) beta = s;
        if (alpha >= beta) return s;
      }
    }

    const inCheck = E.isInCheck(pos, pos.turn);
    // 王手を受けている時は1手延長して詰み見落としを防ぐ (最大ply制限付き)
    let effDepth = depth;
    if (inCheck && depth <= 0 && ply < 10) {
      effDepth = 1;
    }

    if (effDepth <= 0) {
      return qMax > 0 ? quiesce(pos, alpha, beta, qMax) : evaluate(pos);
    }

    const side = pos.turn;
    const pseudo = E.generatePseudoMoves(pos, false);
    sortMoves(pseudo, ttBest, ply);

    let bestScore = -INF;
    let bestMove = 0;
    let legalCount = 0;

    for (let i = 0; i < pseudo.length; i++) {
      const m = pseudo[i];
      E.makeMove(pos, m);
      if (E.isInCheck(pos, side)) {
        E.unmakeMove(pos, m);
        continue;
      }

      // ルート近傍や歩打ちの王手のみ打ち歩詰めを除外
      if (E.moveIsDrop(m) && E.moveDropType(m) === E.PT_FU) {
        const opp = side ^ 1;
        const checkSq = side === E.SENTE ? pos.kingSq[opp] + 9 : pos.kingSq[opp] - 9;
        if ((m & 0x7f) === checkSq) {
          if (!E.hasAnyLegalMove(pos, true)) {
            E.unmakeMove(pos, m);
            continue;
          }
        }
      }

      legalCount++;
      let score;
      // Principal Variation Search (PVS)
      if (legalCount === 1) {
        score = -negamax(pos, effDepth - 1, -beta, -alpha, ply + 1, qMax);
      } else {
        score = -negamax(pos, effDepth - 1, -alpha - 1, -alpha, ply + 1, qMax);
        if (score > alpha && score < beta && !aborted) {
          score = -negamax(pos, effDepth - 1, -beta, -alpha, ply + 1, qMax);
        }
      }
      E.unmakeMove(pos, m);

      if (aborted) return 0;

      if (score > bestScore) {
        bestScore = score;
        bestMove = m;
      }
      if (score > alpha) {
        alpha = score;
      }
      if (alpha >= beta) {
        // キラー手更新 (駒取り以外の静かな手)
        if (((m >>> 15) & 0x1f) === 0 && ply < MAX_PLY) {
          if (killer1[ply] !== m) {
            killer2[ply] = killer1[ply];
            killer1[ply] = m;
          }
        }
        break;
      }
    }

    if (legalCount === 0) {
      // 合法手なし = 詰み（負け）
      return -MATE_SCORE + ply;
    }

    // 置換表に保存
    let storeScore = bestScore;
    if (storeScore > MATE_SCORE - 1000) storeScore += ply;
    else if (storeScore < -MATE_SCORE + 1000) storeScore -= ply;

    ttHashLo[ttIdx] = pos.hashLo;
    ttHashHi[ttIdx] = pos.hashHi;
    ttScore[ttIdx] = storeScore;
    ttMove[ttIdx] = bestMove;
    ttDepth[ttIdx] = effDepth;
    if (bestScore <= origAlpha) ttFlag[ttIdx] = TT_FLAG_UPPER;
    else if (bestScore >= beta) ttFlag[ttIdx] = TT_FLAG_LOWER;
    else ttFlag[ttIdx] = TT_FLAG_EXACT;

    return bestScore;
  }

  // 難易度設定プロファイル
  const LEVELS = {
    1: { name: "入門", maxDepth: 1, qMax: 0, timeMs: 140, bookProb: 0.0, noise: 160 },
    2: { name: "初級", maxDepth: 2, qMax: 2, timeMs: 360, bookProb: 0.45, noise: 55 },
    3: { name: "中級", maxDepth: 3, qMax: 4, timeMs: 900, bookProb: 0.85, noise: 12 },
    4: { name: "上級", maxDepth: 5, qMax: 5, timeMs: 1850, bookProb: 1.0, noise: 0 },
  };

  /**
   * 最善手を探索する
   * @param {object} posInput 局面
   * @param {number} level 1..4
   * @param {object} [options] { timeMs, isHint, forbiddenHashes }
   * @returns {{ move: number, scoreSente: number, depth: number, nodes: number, fromBook: boolean }}
   */
  function findBestMove(posInput, level, options) {
    const cfg = LEVELS[level] || LEVELS[2];
    const opts = options || {};
    const pos = E.clonePosition(posInput);
    const legal = E.generateLegalMoves(pos, false);

    if (legal.length === 0) {
      return { move: 0, scoreSente: pos.turn === E.SENTE ? -MATE_SCORE : MATE_SCORE, depth: 0, nodes: 0, fromBook: false };
    }
    if (legal.length === 1) {
      const ev = evaluate(pos);
      return {
        move: legal[0],
        scoreSente: pos.turn === E.SENTE ? ev : -ev,
        depth: 1,
        nodes: 1,
        fromBook: false,
      };
    }

    // 1. 定跡チェック
    if (!opts.isHint && cfg.bookProb > 0 && pos.ply < 14) {
      const sfen = E.positionToSFEN(pos);
      const bookMoves = OPENING_BOOK.get(sfen);
      if (bookMoves && bookMoves.length > 0 && Math.random() < cfg.bookProb) {
        const validBook = bookMoves.filter((bm) => legal.includes(bm));
        if (validBook.length > 0) {
          const chosen = validBook[Math.floor(Math.random() * validBook.length)];
          const ev = evaluate(pos);
          return {
            move: chosen,
            scoreSente: pos.turn === E.SENTE ? ev : -ev,
            depth: 0,
            nodes: 1,
            fromBook: true,
          };
        }
      }
    }

    // 2. 反復深化 + αβ探索
    clearTT();
    killer1.fill(0);
    killer2.fill(0);
    nodes = 0;
    aborted = false;
    const budgetMs = opts.timeMs || cfg.timeMs;
    deadline = Date.now() + budgetMs;

    const maxDepth = opts.isHint ? 3 : cfg.maxDepth;
    const qMax = opts.isHint ? 4 : cfg.qMax;
    const noise = opts.isHint ? 0 : cfg.noise;
    const avoidSet = opts.avoidHashes ? new Set(opts.avoidHashes) : null;

    let bestMove = legal[0];
    let bestScore = -INF;
    let completedDepth = 0;
    let scoredRoots = [];

    for (let depth = 1; depth <= maxDepth; depth++) {
      let curBestMove = legal[0];
      let curBestScore = -INF;
      const curScored = [];

      sortMoves(legal, bestMove, 0);

      let alpha = -INF;
      const beta = INF;

      for (let i = 0; i < legal.length; i++) {
        const m = legal[i];
        E.makeMove(pos, m);

        // 千日手回避 (既に2回出た局面は有利時ペナルティ)
        let repPenalty = 0;
        if (avoidSet) {
          const hk = `${pos.hashLo}_${pos.hashHi}`;
          if (avoidSet.has(hk)) repPenalty = 120;
        }

        let sc;
        if (i === 0 || noise > 0) {
          // ノイズありレベルでは上位候補の比較精度のため全幅寄り
          sc = -negamax(pos, depth - 1, -beta, -alpha, 1, qMax);
        } else {
          sc = -negamax(pos, depth - 1, -alpha - 1, -alpha, 1, qMax);
          if (sc > alpha && !aborted) {
            sc = -negamax(pos, depth - 1, -beta, -alpha, 1, qMax);
          }
        }
        E.unmakeMove(pos, m);

        if (aborted) break;

        sc -= repPenalty;
        curScored.push({ move: m, score: sc });

        if (sc > curBestScore) {
          curBestScore = sc;
          curBestMove = m;
        }
        // ノイズなしの場合のみ alpha をタイトに更新して高速化
        if (noise === 0 && sc > alpha) {
          alpha = sc;
        }
      }

      if (!aborted) {
        bestMove = curBestMove;
        bestScore = curBestScore;
        completedDepth = depth;
        scoredRoots = curScored;

        // 必勝の詰みを見つけたら即終了
        if (bestScore > MATE_SCORE - 100) break;
        // 残り時間が少なければ次の深さに入らない
        if (Date.now() + budgetMs * 0.45 >= deadline && depth >= 2) break;
      } else {
        // 途中で時間切れになった場合、前の深さの結果を維持 (ただしdepth=1なら今見つけた最善を採用)
        if (completedDepth === 0 && curBestMove) {
          bestMove = curBestMove;
          bestScore = curBestScore;
          completedDepth = 1;
          scoredRoots = curScored;
        }
        break;
      }
    }

    // 3. 難易度に応じたゆらぎ（入門・初級で自然な人間らしさを演出）
    if (noise > 0 && scoredRoots.length > 1 && bestScore < MATE_SCORE - 1000) {
      let picked = bestMove;
      let bestNoisy = -INF;
      for (let i = 0; i < scoredRoots.length; i++) {
        const item = scoredRoots[i];
        // 詰まされる手は選ばない
        if (item.score < -MATE_SCORE + 1000) continue;
        const noisy = item.score + (Math.random() - 0.5) * 2 * noise;
        if (noisy > bestNoisy) {
          bestNoisy = noisy;
          picked = item.move;
        }
      }
      bestMove = picked;
    }

    const scoreSente = pos.turn === E.SENTE ? bestScore : -bestScore;
    return {
      move: bestMove,
      scoreSente,
      depth: completedDepth,
      nodes,
      fromBook: false,
    };
  }

  return {
    LEVELS,
    PIECE_VALUE,
    HAND_VALUE,
    MATE_SCORE,
    evaluate,
    findBestMove,
  };
});
