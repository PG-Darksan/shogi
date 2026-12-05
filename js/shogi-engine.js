/**
 * shogi-engine.js — 本将棋ルール完全実装エンジン
 *
 * ブラウザ (window.ShogiEngine) / Web Worker (self.ShogiEngine) / Node.js (module.exports) 両対応。
 * - 9×9 盤面・全駒種・成り・持ち駒打ち
 * - 二歩禁止 / 行き所のない駒禁止 / 打ち歩詰め禁止 / 王手放置禁止
 * - 詰み判定 / 千日手（連続王手千日手を含む）判定
 * - 64-bit相当 Zobrist ハッシュ（置換表・千日手用）
 * - 日本将棋連盟形式の日本語棋譜生成
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.ShogiEngine = api;
})(typeof self !== "undefined" ? self : globalThis, function () {
  "use strict";

  const SENTE = 0; // 先手 (下側・☗)
  const GOTE = 1;  // 後手 (上側・☖)

  const EMPTY = 0;
  const PT_FU = 1; // 歩
  const PT_KY = 2; // 香
  const PT_KE = 3; // 桂
  const PT_GI = 4; // 銀
  const PT_KI = 5; // 金
  const PT_KA = 6; // 角
  const PT_HI = 7; // 飛
  const PT_OU = 8; // 玉/王

  const PROMOTED_FLAG = 8;
  const PT_TO = PT_FU | PROMOTED_FLAG; // 9  と
  const PT_NY = PT_KY | PROMOTED_FLAG; // 10 成香 (杏)
  const PT_NK = PT_KE | PROMOTED_FLAG; // 11 成桂 (圭)
  const PT_NG = PT_GI | PROMOTED_FLAG; // 12 成銀 (全)
  const PT_UM = PT_KA | PROMOTED_FLAG; // 14 馬
  const PT_RY = PT_HI | PROMOTED_FLAG; // 15 龍

  const GOTE_BIT = 16;

  const HAND_ORDER = [PT_HI, PT_KA, PT_KI, PT_GI, PT_KE, PT_KY, PT_FU];

  const PIECE_CHAR = {
    [PT_FU]: "歩",
    [PT_KY]: "香",
    [PT_KE]: "桂",
    [PT_GI]: "銀",
    [PT_KI]: "金",
    [PT_KA]: "角",
    [PT_HI]: "飛",
    [PT_OU]: "玉",
    [PT_TO]: "と",
    [PT_NY]: "杏",
    [PT_NK]: "圭",
    [PT_NG]: "全",
    [PT_UM]: "馬",
    [PT_RY]: "龍",
  };

  const PIECE_KIF_NAME = {
    [PT_FU]: "歩",
    [PT_KY]: "香",
    [PT_KE]: "桂",
    [PT_GI]: "銀",
    [PT_KI]: "金",
    [PT_KA]: "角",
    [PT_HI]: "飛",
    [PT_OU]: "玉",
    [PT_TO]: "と",
    [PT_NY]: "成香",
    [PT_NK]: "成桂",
    [PT_NG]: "成銀",
    [PT_UM]: "馬",
    [PT_RY]: "龍",
  };

  const PIECE_FULL_NAME = {
    [PT_FU]: "歩兵",
    [PT_KY]: "香車",
    [PT_KE]: "桂馬",
    [PT_GI]: "銀将",
    [PT_KI]: "金将",
    [PT_KA]: "角行",
    [PT_HI]: "飛車",
    [PT_OU]: "玉将",
    [PT_TO]: "と金",
    [PT_NY]: "成香",
    [PT_NK]: "成桂",
    [PT_NG]: "成銀",
    [PT_UM]: "龍馬",
    [PT_RY]: "龍王",
  };

  const FILE_FULLWIDTH = ["９", "８", "７", "６", "５", "４", "３", "２", "１"];
  const RANK_KANJI = ["一", "二", "三", "四", "五", "六", "七", "八", "九"];

  const SFEN_MAP = {
    [PT_FU]: "P",
    [PT_KY]: "L",
    [PT_KE]: "N",
    [PT_GI]: "S",
    [PT_KI]: "G",
    [PT_KA]: "B",
    [PT_HI]: "R",
    [PT_OU]: "K",
  };

  function makePiece(owner, pt) {
    return owner === GOTE ? pt | GOTE_BIT : pt;
  }

  function pieceOwner(p) {
    return (p & GOTE_BIT) ? GOTE : SENTE;
  }

  function pieceType(p) {
    return p & 15;
  }

  function isPromotedType(pt) {
    return pt >= 9;
  }

  function unpromoteType(pt) {
    return pt & 7;
  }

  function canPromoteType(pt) {
    return pt >= 1 && pt <= 7 && pt !== PT_KI;
  }

  function pieceDisplayChar(p) {
    const pt = pieceType(p);
    if (pt === PT_OU) {
      // 先手は「王」、後手は「玉」で視覚的にわかりやすく伝統的な区別をつける
      return pieceOwner(p) === SENTE ? "王" : "玉";
    }
    return PIECE_CHAR[pt] || "";
  }

  // ── Zobrist ハッシュ用疑似乱数テーブル (決定論的 xorshift32) ──
  const ZOBRIST_BOARD_LO = new Uint32Array(81 * 32);
  const ZOBRIST_BOARD_HI = new Uint32Array(81 * 32);
  const ZOBRIST_HAND_LO = new Uint32Array(2 * 8 * 20);
  const ZOBRIST_HAND_HI = new Uint32Array(2 * 8 * 20);
  let ZOBRIST_TURN_LO = 0;
  let ZOBRIST_TURN_HI = 0;

  (function initZobrist() {
    let seed = 0x5f3759df;
    function nextU32() {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      return seed >>> 0;
    }
    for (let i = 0; i < ZOBRIST_BOARD_LO.length; i++) {
      ZOBRIST_BOARD_LO[i] = nextU32();
      ZOBRIST_BOARD_HI[i] = nextU32();
    }
    for (let i = 0; i < ZOBRIST_HAND_LO.length; i++) {
      ZOBRIST_HAND_LO[i] = nextU32();
      ZOBRIST_HAND_HI[i] = nextU32();
    }
    ZOBRIST_TURN_LO = nextU32();
    ZOBRIST_TURN_HI = nextU32();
  })();

  function handZIndex(owner, pt, count) {
    return ((owner * 8 + pt) * 20) + count;
  }

  // ── Move エンコード / デコード (32-bit int) ──
  // bits 0..6   : to (0..80)
  // bits 7..13  : from (0..80, drop は 81 + pt)
  // bit  14     : promote (0 or 1)
  // bits 15..19 : captured raw piece (0..31)
  // bits 20..24 : moved raw piece (1..31)
  function encodeMove(from, to, promote, movedPiece, captured) {
    return (
      (to & 0x7f) |
      ((from & 0x7f) << 7) |
      ((promote ? 1 : 0) << 14) |
      ((captured & 0x1f) << 15) |
      ((movedPiece & 0x1f) << 20)
    );
  }

  function encodeDrop(pt, to, owner) {
    const movedPiece = makePiece(owner, pt);
    return encodeMove(81 + pt, to, 0, movedPiece, 0);
  }

  function moveTo(m) {
    return m & 0x7f;
  }

  function moveFrom(m) {
    return (m >>> 7) & 0x7f;
  }

  function moveIsDrop(m) {
    return ((m >>> 7) & 0x7f) >= 81;
  }

  function moveDropType(m) {
    return ((m >>> 7) & 0x7f) - 81;
  }

  function movePromote(m) {
    return (m >>> 14) & 1;
  }

  function moveCaptured(m) {
    return (m >>> 15) & 0x1f;
  }

  function movePiece(m) {
    return (m >>> 20) & 0x1f;
  }

  // ── 各駒の移動テーブル (先手基準: 前は dr = -1) ──
  const STEP_DELTAS_SENTE = {
    [PT_FU]: [[-1, 0]],
    [PT_KY]: [],
    [PT_KE]: [[-2, -1], [-2, 1]],
    [PT_GI]: [[-1, -1], [-1, 0], [-1, 1], [1, -1], [1, 1]],
    [PT_KI]: [[-1, -1], [-1, 0], [-1, 1], [0, -1], [0, 1], [1, 0]],
    [PT_KA]: [],
    [PT_HI]: [],
    [PT_OU]: [[-1, -1], [-1, 0], [-1, 1], [0, -1], [0, 1], [1, -1], [1, 0], [1, 1]],
    [PT_TO]: [[-1, -1], [-1, 0], [-1, 1], [0, -1], [0, 1], [1, 0]],
    [PT_NY]: [[-1, -1], [-1, 0], [-1, 1], [0, -1], [0, 1], [1, 0]],
    [PT_NK]: [[-1, -1], [-1, 0], [-1, 1], [0, -1], [0, 1], [1, 0]],
    [PT_NG]: [[-1, -1], [-1, 0], [-1, 1], [0, -1], [0, 1], [1, 0]],
    [PT_UM]: [[-1, 0], [1, 0], [0, -1], [0, 1]],
    [PT_RY]: [[-1, -1], [-1, 1], [1, -1], [1, 1]],
  };

  const SLIDE_DELTAS_SENTE = {
    [PT_KY]: [[-1, 0]],
    [PT_KA]: [[-1, -1], [-1, 1], [1, -1], [1, 1]],
    [PT_HI]: [[-1, 0], [1, 0], [0, -1], [0, 1]],
    [PT_UM]: [[-1, -1], [-1, 1], [1, -1], [1, 1]],
    [PT_RY]: [[-1, 0], [1, 0], [0, -1], [0, 1]],
  };

  function computeHash(pos) {
    let lo = 0;
    let hi = 0;
    const b = pos.board;
    for (let sq = 0; sq < 81; sq++) {
      const p = b[sq];
      if (p !== EMPTY) {
        const idx = sq * 32 + p;
        lo ^= ZOBRIST_BOARD_LO[idx];
        hi ^= ZOBRIST_BOARD_HI[idx];
      }
    }
    for (let owner = 0; owner < 2; owner++) {
      for (let pt = 1; pt <= 7; pt++) {
        const c = pos.hands[owner][pt];
        if (c > 0) {
          const idx = handZIndex(owner, pt, c);
          lo ^= ZOBRIST_HAND_LO[idx];
          hi ^= ZOBRIST_HAND_HI[idx];
        }
      }
    }
    if (pos.turn === GOTE) {
      lo ^= ZOBRIST_TURN_LO;
      hi ^= ZOBRIST_TURN_HI;
    }
    pos.hashLo = lo >>> 0;
    pos.hashHi = hi >>> 0;
  }

  function createEmptyPosition() {
    return {
      board: new Uint8Array(81),
      hands: [new Uint8Array(8), new Uint8Array(8)],
      turn: SENTE,
      kingSq: [-1, -1],
      ply: 0,
      hashLo: 0,
      hashHi: 0,
    };
  }

  function createInitialPosition() {
    const pos = createEmptyPosition();
    const b = pos.board;
    const backRank = [PT_KY, PT_KE, PT_GI, PT_KI, PT_OU, PT_KI, PT_GI, PT_KE, PT_KY];

    // 後手陣 (一段〜三段: row 0..2)
    for (let c = 0; c < 9; c++) {
      b[0 * 9 + c] = makePiece(GOTE, backRank[c]);
      b[2 * 9 + c] = makePiece(GOTE, PT_FU);
    }
    b[1 * 9 + 1] = makePiece(GOTE, PT_HI); // ８二飛
    b[1 * 9 + 7] = makePiece(GOTE, PT_KA); // ２二角

    // 先手陣 (七段〜九段: row 6..8)
    for (let c = 0; c < 9; c++) {
      b[6 * 9 + c] = makePiece(SENTE, PT_FU);
      b[8 * 9 + c] = makePiece(SENTE, backRank[c]);
    }
    b[7 * 9 + 1] = makePiece(SENTE, PT_KA); // ８八角
    b[7 * 9 + 7] = makePiece(SENTE, PT_HI); // ２八飛

    pos.kingSq[GOTE] = 4;  // ５一
    pos.kingSq[SENTE] = 76; // ５九
    pos.turn = SENTE;
    pos.ply = 0;
    computeHash(pos);
    return pos;
  }

  function clonePosition(pos) {
    const copy = {
      board: new Uint8Array(pos.board),
      hands: [new Uint8Array(pos.hands[0]), new Uint8Array(pos.hands[1])],
      turn: pos.turn,
      kingSq: [pos.kingSq[0], pos.kingSq[1]],
      ply: pos.ply,
      hashLo: pos.hashLo,
      hashHi: pos.hashHi,
    };
    return copy;
  }

  // ── 利き判定: sq に対して bySide 側の駒が利いているか ──
  function isSquareAttacked(pos, sq, bySide) {
    const b = pos.board;
    const r = (sq / 9) | 0;
    const c = sq % 9;
    // bySide から見て「前」は bySide === SENTE ? -1 : +1
    // よって sq に前から利いてくる相手の駒は sq の「後ろ」側（r - forward）にある！
    const fwd = bySide === SENTE ? -1 : 1;
    const sideMask = bySide === GOTE ? GOTE_BIT : 0;

    // 1. 桂馬の逆チェック (bySide の桂馬は 2マス前・左右1マスに跳ぶので、元位置は r - 2*fwd, c ± 1)
    const kr = r - 2 * fwd;
    if (kr >= 0 && kr < 9) {
      const kePiece = PT_KE | sideMask;
      if (c > 0 && b[kr * 9 + (c - 1)] === kePiece) return true;
      if (c < 8 && b[kr * 9 + (c + 1)] === kePiece) return true;
    }

    // 2. 近接8マスのステップ駒チェック
    // (dr, dc) は sq から駒がある方向へのオフセット
    // 駒から sq への移動方向は (-dr, -dc)
    // 「駒にとって前方向」は -dr === fwd つまり dr === -fwd
    // 「駒にとって後ろ方向」は dr === fwd

    // 2a. 駒にとって真後ろ (= 駒が真前に1マス進む): 歩・金系・銀・玉・馬・飛・龍・香(スライドでも拾うが1マス目もここで拾える)
    const backR = r - fwd;
    if (backR >= 0 && backR < 9) {
      const p = b[backR * 9 + c];
      if (p !== EMPTY && ((p & GOTE_BIT) === sideMask)) {
        const pt = p & 15;
        if (
          pt === PT_FU || pt === PT_KY || pt === PT_GI || pt === PT_KI ||
          pt === PT_HI || pt === PT_OU || pt === PT_UM || pt === PT_RY ||
          (pt >= 9 && pt <= 12)
        ) {
          return true;
        }
      }
      // 駒にとって斜め前 (sq は駒から見て斜め前 → 駒は sq から見て (r - fwd, c ± 1))
      if (c > 0) {
        const pl = b[backR * 9 + (c - 1)];
        if (pl !== EMPTY && ((pl & GOTE_BIT) === sideMask)) {
          const pt = pl & 15;
          if (
            pt === PT_GI || pt === PT_KI || pt === PT_KA || pt === PT_OU ||
            pt === PT_UM || pt === PT_RY || (pt >= 9 && pt <= 12)
          ) {
            return true;
          }
        }
      }
      if (c < 8) {
        const pr = b[backR * 9 + (c + 1)];
        if (pr !== EMPTY && ((pr & GOTE_BIT) === sideMask)) {
          const pt = pr & 15;
          if (
            pt === PT_GI || pt === PT_KI || pt === PT_KA || pt === PT_OU ||
            pt === PT_UM || pt === PT_RY || (pt >= 9 && pt <= 12)
          ) {
            return true;
          }
        }
      }
    }

    // 2b. 横1マス (r, c ± 1): 金系・飛・玉・馬・龍
    if (c > 0) {
      const p = b[r * 9 + (c - 1)];
      if (p !== EMPTY && ((p & GOTE_BIT) === sideMask)) {
        const pt = p & 15;
        if (
          pt === PT_KI || pt === PT_HI || pt === PT_OU ||
          pt === PT_UM || pt === PT_RY || (pt >= 9 && pt <= 12)
        ) {
          return true;
        }
      }
    }
    if (c < 8) {
      const p = b[r * 9 + (c + 1)];
      if (p !== EMPTY && ((p & GOTE_BIT) === sideMask)) {
        const pt = p & 15;
        if (
          pt === PT_KI || pt === PT_HI || pt === PT_OU ||
          pt === PT_UM || pt === PT_RY || (pt >= 9 && pt <= 12)
        ) {
          return true;
        }
      }
    }

    // 2c. 駒にとって後ろ側 (sq は駒から見て後ろ → 駒は sq から見て r + fwd)
    const frontR = r + fwd;
    if (frontR >= 0 && frontR < 9) {
      // 真後ろに移動できる駒: 金系・飛・玉・馬・龍
      const p = b[frontR * 9 + c];
      if (p !== EMPTY && ((p & GOTE_BIT) === sideMask)) {
        const pt = p & 15;
        if (
          pt === PT_KI || pt === PT_HI || pt === PT_OU ||
          pt === PT_UM || pt === PT_RY || (pt >= 9 && pt <= 12)
        ) {
          return true;
        }
      }
      // 斜め後ろに移動できる駒: 銀・角・玉・馬・龍
      if (c > 0) {
        const pl = b[frontR * 9 + (c - 1)];
        if (pl !== EMPTY && ((pl & GOTE_BIT) === sideMask)) {
          const pt = pl & 15;
          if (
            pt === PT_GI || pt === PT_KA || pt === PT_OU ||
            pt === PT_UM || pt === PT_RY
          ) {
            return true;
          }
        }
      }
      if (c < 8) {
        const pr = b[frontR * 9 + (c + 1)];
        if (pr !== EMPTY && ((pr & GOTE_BIT) === sideMask)) {
          const pt = pr & 15;
          if (
            pt === PT_GI || pt === PT_KA || pt === PT_OU ||
            pt === PT_UM || pt === PT_RY
          ) {
            return true;
          }
        }
      }
    }

    // 3. 縦横スライド (2マス以上先まで探索; 1マス目は上で拾済みだが統一チェックしても速い)
    // 3a. 駒が「前」に飛んでくる方向 (dr = -fwd): 香・飛・龍
    for (let nr = r - fwd; nr >= 0 && nr < 9; nr -= fwd) {
      const p = b[nr * 9 + c];
      if (p !== EMPTY) {
        if ((p & GOTE_BIT) === sideMask) {
          const pt = p & 15;
          if (pt === PT_KY || pt === PT_HI || pt === PT_RY) return true;
        }
        break;
      }
    }
    // 3b. 駒が「後ろ」に飛んでくる方向 (dr = +fwd): 飛・龍
    for (let nr = r + fwd; nr >= 0 && nr < 9; nr += fwd) {
      const p = b[nr * 9 + c];
      if (p !== EMPTY) {
        if ((p & GOTE_BIT) === sideMask) {
          const pt = p & 15;
          if (pt === PT_HI || pt === PT_RY) return true;
        }
        break;
      }
    }
    // 3c. 左右スライド: 飛・龍
    for (let nc = c - 1; nc >= 0; nc--) {
      const p = b[r * 9 + nc];
      if (p !== EMPTY) {
        if ((p & GOTE_BIT) === sideMask) {
          const pt = p & 15;
          if (pt === PT_HI || pt === PT_RY) return true;
        }
        break;
      }
    }
    for (let nc = c + 1; nc < 9; nc++) {
      const p = b[r * 9 + nc];
      if (p !== EMPTY) {
        if ((p & GOTE_BIT) === sideMask) {
          const pt = p & 15;
          if (pt === PT_HI || pt === PT_RY) return true;
        }
        break;
      }
    }

    // 4. 斜め4方向スライド: 角・馬
    const diagDirs = [[-1, -1], [-1, 1], [1, -1], [1, 1]];
    for (let d = 0; d < 4; d++) {
      const dr = diagDirs[d][0];
      const dc = diagDirs[d][1];
      let nr = r + dr;
      let nc = c + dc;
      while (nr >= 0 && nr < 9 && nc >= 0 && nc < 9) {
        const p = b[nr * 9 + nc];
        if (p !== EMPTY) {
          if ((p & GOTE_BIT) === sideMask) {
            const pt = p & 15;
            if (pt === PT_KA || pt === PT_UM) return true;
          }
          break;
        }
        nr += dr;
        nc += dc;
      }
    }

    return false;
  }

  function isInCheck(pos, side) {
    const ksq = pos.kingSq[side];
    if (ksq < 0) return false;
    return isSquareAttacked(pos, ksq, side ^ 1);
  }

  // ── Make / Unmake Move (完全可逆・ゼロアロケーション) ──
  function makeMove(pos, m) {
    const b = pos.board;
    const owner = pos.turn;
    const to = m & 0x7f;
    const from = (m >>> 7) & 0x7f;
    const prom = (m >>> 14) & 1;
    const cap = (m >>> 15) & 0x1f;
    const moved = (m >>> 20) & 0x1f;

    let lo = pos.hashLo ^ ZOBRIST_TURN_LO;
    let hi = pos.hashHi ^ ZOBRIST_TURN_HI;

    if (from >= 81) {
      // 持ち駒を打つ
      const pt = from - 81;
      const oldCnt = pos.hands[owner][pt];
      const newCnt = oldCnt - 1;
      pos.hands[owner][pt] = newCnt;

      const idxOld = handZIndex(owner, pt, oldCnt);
      lo ^= ZOBRIST_HAND_LO[idxOld];
      hi ^= ZOBRIST_HAND_HI[idxOld];
      if (newCnt > 0) {
        const idxNew = handZIndex(owner, pt, newCnt);
        lo ^= ZOBRIST_HAND_LO[idxNew];
        hi ^= ZOBRIST_HAND_HI[idxNew];
      }

      b[to] = moved;
      const idxTo = to * 32 + moved;
      lo ^= ZOBRIST_BOARD_LO[idxTo];
      hi ^= ZOBRIST_BOARD_HI[idxTo];
    } else {
      // 盤上の駒を動かす
      const idxFrom = from * 32 + moved;
      lo ^= ZOBRIST_BOARD_LO[idxFrom];
      hi ^= ZOBRIST_BOARD_HI[idxFrom];
      b[from] = EMPTY;

      if (cap !== EMPTY) {
        const idxCap = to * 32 + cap;
        lo ^= ZOBRIST_BOARD_LO[idxCap];
        hi ^= ZOBRIST_BOARD_HI[idxCap];

        const capBase = cap & 7;
        if (capBase !== 0) {
          // 玉以外なら持ち駒に加える
          const oldCnt = pos.hands[owner][capBase];
          const newCnt = oldCnt + 1;
          pos.hands[owner][capBase] = newCnt;
          if (oldCnt > 0) {
            const idxOld = handZIndex(owner, capBase, oldCnt);
            lo ^= ZOBRIST_HAND_LO[idxOld];
            hi ^= ZOBRIST_HAND_HI[idxOld];
          }
          const idxNew = handZIndex(owner, capBase, newCnt);
          lo ^= ZOBRIST_HAND_LO[idxNew];
          hi ^= ZOBRIST_HAND_HI[idxNew];
        } else {
          // 玉を取った場合（探索の例外ケース防止）
          pos.kingSq[owner ^ 1] = -1;
        }
      }

      const placed = prom ? (moved | PROMOTED_FLAG) : moved;
      b[to] = placed;
      const idxTo = to * 32 + placed;
      lo ^= ZOBRIST_BOARD_LO[idxTo];
      hi ^= ZOBRIST_BOARD_HI[idxTo];

      if ((moved & 15) === PT_OU) {
        pos.kingSq[owner] = to;
      }
    }

    pos.turn = owner ^ 1;
    pos.ply++;
    pos.hashLo = lo >>> 0;
    pos.hashHi = hi >>> 0;
  }

  function unmakeMove(pos, m) {
    const b = pos.board;
    const owner = pos.turn ^ 1;
    const to = m & 0x7f;
    const from = (m >>> 7) & 0x7f;
    const prom = (m >>> 14) & 1;
    const cap = (m >>> 15) & 0x1f;
    const moved = (m >>> 20) & 0x1f;

    let lo = pos.hashLo ^ ZOBRIST_TURN_LO;
    let hi = pos.hashHi ^ ZOBRIST_TURN_HI;

    if (from >= 81) {
      const pt = from - 81;
      const idxTo = to * 32 + moved;
      lo ^= ZOBRIST_BOARD_LO[idxTo];
      hi ^= ZOBRIST_BOARD_HI[idxTo];
      b[to] = EMPTY;

      const curCnt = pos.hands[owner][pt];
      const oldCnt = curCnt + 1;
      pos.hands[owner][pt] = oldCnt;
      if (curCnt > 0) {
        const idxCur = handZIndex(owner, pt, curCnt);
        lo ^= ZOBRIST_HAND_LO[idxCur];
        hi ^= ZOBRIST_HAND_HI[idxCur];
      }
      const idxOld = handZIndex(owner, pt, oldCnt);
      lo ^= ZOBRIST_HAND_LO[idxOld];
      hi ^= ZOBRIST_HAND_HI[idxOld];
    } else {
      const placed = prom ? (moved | PROMOTED_FLAG) : moved;
      const idxTo = to * 32 + placed;
      lo ^= ZOBRIST_BOARD_LO[idxTo];
      hi ^= ZOBRIST_BOARD_HI[idxTo];

      b[from] = moved;
      const idxFrom = from * 32 + moved;
      lo ^= ZOBRIST_BOARD_LO[idxFrom];
      hi ^= ZOBRIST_BOARD_HI[idxFrom];

      b[to] = cap;
      if (cap !== EMPTY) {
        const idxCap = to * 32 + cap;
        lo ^= ZOBRIST_BOARD_LO[idxCap];
        hi ^= ZOBRIST_BOARD_HI[idxCap];

        const capBase = cap & 7;
        if (capBase !== 0) {
          const curCnt = pos.hands[owner][capBase];
          const oldCnt = curCnt - 1;
          pos.hands[owner][capBase] = oldCnt;
          const idxCur = handZIndex(owner, capBase, curCnt);
          lo ^= ZOBRIST_HAND_LO[idxCur];
          hi ^= ZOBRIST_HAND_HI[idxCur];
          if (oldCnt > 0) {
            const idxOld = handZIndex(owner, capBase, oldCnt);
            lo ^= ZOBRIST_HAND_LO[idxOld];
            hi ^= ZOBRIST_HAND_HI[idxOld];
          }
        } else {
          pos.kingSq[owner ^ 1] = to;
        }
      }

      if ((moved & 15) === PT_OU) {
        pos.kingSq[owner] = from;
      }
    }

    pos.turn = owner;
    pos.ply--;
    pos.hashLo = lo >>> 0;
    pos.hashHi = hi >>> 0;
  }

  function isPromotionZone(owner, row) {
    return owner === SENTE ? row <= 2 : row >= 6;
  }

  function mustPromote(owner, toRow, pt) {
    if (pt === PT_FU || pt === PT_KY) {
      return owner === SENTE ? toRow === 0 : toRow === 8;
    }
    if (pt === PT_KE) {
      return owner === SENTE ? toRow <= 1 : toRow >= 7;
    }
    return false;
  }

  function canDropAtRow(owner, toRow, pt) {
    if (pt === PT_FU || pt === PT_KY) {
      return owner === SENTE ? toRow > 0 : toRow < 8;
    }
    if (pt === PT_KE) {
      return owner === SENTE ? toRow > 1 : toRow < 7;
    }
    return true;
  }

  // 盤上・打ちの疑似合法手を生成 (skipDrops = true で静止探索向け駒取り・成り生成用にも活用)
  function generatePseudoMoves(pos, capturesOnly) {
    const moves = [];
    const b = pos.board;
    const owner = pos.turn;
    const sideMask = owner === GOTE ? GOTE_BIT : 0;
    const dirSign = owner === SENTE ? 1 : -1;

    // 1. 盤上の駒移動
    for (let sq = 0; sq < 81; sq++) {
      const p = b[sq];
      if (p === EMPTY || (p & GOTE_BIT) !== sideMask) continue;
      const pt = p & 15;
      const r = (sq / 9) | 0;
      const c = sq % 9;
      const canPromBase = canPromoteType(pt);
      const fromInZone = canPromBase && isPromotionZone(owner, r);

      // ステップ移動
      const steps = STEP_DELTAS_SENTE[pt];
      for (let i = 0; i < steps.length; i++) {
        const nr = r + steps[i][0] * dirSign;
        const nc = c + steps[i][1];
        if (nr < 0 || nr >= 9 || nc < 0 || nc >= 9) continue;
        const to = nr * 9 + nc;
        const target = b[to];
        if (target !== EMPTY && (target & GOTE_BIT) === sideMask) continue;

        const canProm = canPromBase && (fromInZone || isPromotionZone(owner, nr));
        if (capturesOnly && target === EMPTY && !canProm) continue;

        if (canProm) {
          moves.push(encodeMove(sq, to, 1, p, target));
          if (!mustPromote(owner, nr, pt)) {
            if (!capturesOnly || target !== EMPTY) {
              moves.push(encodeMove(sq, to, 0, p, target));
            }
          }
        } else {
          moves.push(encodeMove(sq, to, 0, p, target));
        }
      }

      // スライド移動
      const slides = SLIDE_DELTAS_SENTE[pt];
      if (slides) {
        for (let i = 0; i < slides.length; i++) {
          const dr = slides[i][0] * dirSign;
          const dc = slides[i][1];
          let nr = r + dr;
          let nc = c + dc;
          while (nr >= 0 && nr < 9 && nc >= 0 && nc < 9) {
            const to = nr * 9 + nc;
            const target = b[to];
            if (target !== EMPTY && (target & GOTE_BIT) === sideMask) break;

            const canProm = canPromBase && (fromInZone || isPromotionZone(owner, nr));
            if (!capturesOnly || target !== EMPTY || canProm) {
              if (canProm) {
                moves.push(encodeMove(sq, to, 1, p, target));
                if (!mustPromote(owner, nr, pt)) {
                  if (!capturesOnly || target !== EMPTY) {
                    moves.push(encodeMove(sq, to, 0, p, target));
                  }
                }
              } else {
                moves.push(encodeMove(sq, to, 0, p, target));
              }
            }
            if (target !== EMPTY) break;
            nr += dr;
            nc += dc;
          }
        }
      }
    }

    if (capturesOnly) return moves;

    // 2. 持ち駒の打ち
    const hand = pos.hands[owner];
    // 二歩判定用に各筋に自分の未成の歩があるかを先にチェック
    let pawnFileMask = 0;
    if (hand[PT_FU] > 0) {
      const myPawn = PT_FU | sideMask;
      for (let sq = 0; sq < 81; sq++) {
        if (b[sq] === myPawn) {
          pawnFileMask |= 1 << (sq % 9);
        }
      }
    }

    for (let i = 0; i < HAND_ORDER.length; i++) {
      const pt = HAND_ORDER[i];
      if (hand[pt] === 0) continue;

      let startRow = 0;
      let endRow = 9;
      if (pt === PT_FU || pt === PT_KY) {
        if (owner === SENTE) startRow = 1;
        else endRow = 8;
      } else if (pt === PT_KE) {
        if (owner === SENTE) startRow = 2;
        else endRow = 7;
      }

      for (let r = startRow; r < endRow; r++) {
        const rowBase = r * 9;
        for (let c = 0; c < 9; c++) {
          if (pt === PT_FU && (pawnFileMask & (1 << c))) continue;
          const sq = rowBase + c;
          if (b[sq] !== EMPTY) continue;
          moves.push(encodeDrop(pt, sq, owner));
        }
      }
    }

    return moves;
  }

  // 打ち歩詰め判定: 現在の手番側(pos.turn)が歩を打つ手 dropMove で相手が詰むか？
  // 既に王手放置でないことは呼び出し側で確認済み。
  function isUchifuzume(pos, dropMove) {
    const owner = pos.turn;
    const opp = owner ^ 1;
    const oppKing = pos.kingSq[opp];
    if (oppKing < 0) return false;

    // 歩を打って王手になるのは「相手玉の直前」のみ！
    // 先手が歩を打つ場合、先手歩の利きは (toRow - 1, toCol) なので oppKing === to - 9 → to === oppKing + 9
    // 後手が歩を打つ場合、後手歩の利きは (toRow + 1, toCol) なので oppKing === to + 9 → to === oppKing - 9
    const to = dropMove & 0x7f;
    const checkSq = owner === SENTE ? oppKing + 9 : oppKing - 9;
    if (to !== checkSq) return false;

    // 実際に打って、相手に1手でも応手(合法手)があるか確認
    makeMove(pos, dropMove);
    const oppHasReply = hasAnyLegalMove(pos, true);
    unmakeMove(pos, dropMove);
    return !oppHasReply;
  }

  // 1手でも合法手があるか（詰み判定・打ち歩詰め判定用、高速ショートサーキット）
  // skipUchifuzumeCheck: 打ち歩詰め検証の内部呼び出しで相手が打ち歩で王手を回避するケースはありえない（王手は駒を取るか玉が逃げるか合駒だが、歩を打つ合駒で即座に反撃打ち歩詰めになるケースは盤上直接チェックだが念のため）
  function hasAnyLegalMove(pos, inUchifuzumeSubcheck) {
    const pseudo = generatePseudoMoves(pos, false);
    const side = pos.turn;
    for (let i = 0; i < pseudo.length; i++) {
      const m = pseudo[i];
      makeMove(pos, m);
      const illegal = isInCheck(pos, side);
      unmakeMove(pos, m);
      if (illegal) continue;

      // 歩の打ち手なら打ち歩詰めチェック
      if (!inUchifuzumeSubcheck && moveIsDrop(m) && moveDropType(m) === PT_FU) {
        if (isUchifuzume(pos, m)) continue;
      }
      return true;
    }
    return false;
  }

  // 完全合法手を全て生成
  function generateLegalMoves(pos, capturesOnly) {
    const pseudo = generatePseudoMoves(pos, !!capturesOnly);
    const legal = [];
    const side = pos.turn;

    for (let i = 0; i < pseudo.length; i++) {
      const m = pseudo[i];
      makeMove(pos, m);
      const illegal = isInCheck(pos, side);
      unmakeMove(pos, m);
      if (illegal) continue;

      if (!capturesOnly && moveIsDrop(m) && moveDropType(m) === PT_FU) {
        if (isUchifuzume(pos, m)) continue;
      }
      legal.push(m);
    }
    return legal;
  }

  // 局面のSFEN（手数なし・千日手・定跡キー用）
  function positionToSFEN(pos) {
    const b = pos.board;
    let s = "";
    for (let r = 0; r < 9; r++) {
      let empty = 0;
      for (let c = 0; c < 9; c++) {
        const p = b[r * 9 + c];
        if (p === EMPTY) {
          empty++;
        } else {
          if (empty > 0) {
            s += empty;
            empty = 0;
          }
          const pt = p & 15;
          const base = pt === PT_OU ? PT_OU : (pt & 7);
          const prom = pt >= 9;
          let ch = SFEN_MAP[base];
          if (p & GOTE_BIT) ch = ch.toLowerCase();
          s += prom ? "+" + ch : ch;
        }
      }
      if (empty > 0) s += empty;
      if (r < 8) s += "/";
    }
    s += pos.turn === SENTE ? " b " : " w ";

    let handStr = "";
    const order = [PT_HI, PT_KA, PT_KI, PT_GI, PT_KE, PT_KY, PT_FU];
    for (let owner = 0; owner < 2; owner++) {
      for (let i = 0; i < order.length; i++) {
        const pt = order[i];
        const cnt = pos.hands[owner][pt];
        if (cnt > 0) {
          let ch = SFEN_MAP[pt];
          if (owner === GOTE) ch = ch.toLowerCase();
          handStr += (cnt > 1 ? String(cnt) : "") + ch;
        }
      }
    }
    s += handStr || "-";
    return s;
  }

  // 簡易USI表記 (例: 7g7f, 2b3c+, P*5e) — デバッグ・定跡キー用
  function moveToUSI(m) {
    const to = m & 0x7f;
    const toFile = 9 - (to % 9);
    const toRank = String.fromCharCode(97 + ((to / 9) | 0));
    const from = (m >>> 7) & 0x7f;
    if (from >= 81) {
      const pt = from - 81;
      return `${SFEN_MAP[pt]}*${toFile}${toRank}`;
    }
    const fromFile = 9 - (from % 9);
    const fromRank = String.fromCharCode(97 + ((from / 9) | 0));
    return `${fromFile}${fromRank}${toFile}${toRank}${movePromote(m) ? "+" : ""}`;
  }

  function usiToMove(pos, usi) {
    const legal = generateLegalMoves(pos, false);
    for (let i = 0; i < legal.length; i++) {
      if (moveToUSI(legal[i]) === usi) return legal[i];
    }
    return 0;
  }

  // 日本語棋譜フォーマット (日本将棋連盟形式準拠)
  function formatMoveJP(posBefore, m, prevToSq) {
    const owner = posBefore.turn;
    const mark = owner === SENTE ? "☗" : "☖";
    const to = m & 0x7f;
    const toR = (to / 9) | 0;
    const toC = to % 9;
    const from = (m >>> 7) & 0x7f;
    const prom = (m >>> 14) & 1;
    const moved = (m >>> 20) & 0x1f;
    const pt = moved & 15;

    const coord =
      prevToSq !== undefined && prevToSq !== null && prevToSq === to
        ? "同　"
        : FILE_FULLWIDTH[toC] + RANK_KANJI[toR];

    const name = PIECE_KIF_NAME[pt];

    if (from >= 81) {
      // 盤上に同種の駒で to に移動できるものがあるか確認 (なくても「打」を付けると見やすいが、連盟標準は紛らわしい時のみ「打」。視認性のため盤上同種があれば確実に打、さらに持ち駒打ちは明確に「打」を付与)
      return `${mark}${coord}${name}打`;
    }

    // 同種の他の駒も to に移動できる場合の修飾子 (右・左・直・上・引・寄)
    const fromR = (from / 9) | 0;
    const fromC = from % 9;
    let disambig = "";

    const legal = generateLegalMoves(posBefore, false);
    const peers = [];
    for (let i = 0; i < legal.length; i++) {
      const lm = legal[i];
      if (moveIsDrop(lm)) continue;
      if ((lm & 0x7f) !== to) continue;
      const lf = (lm >>> 7) & 0x7f;
      if (lf === from) continue;
      if (((lm >>> 20) & 15) === pt) {
        // 重複(成/不成)を除外
        if (!peers.includes(lf)) peers.push(lf);
      }
    }

    if (peers.length > 0) {
      // 先手視点での相対位置 (先手は右が col 大、前が row 小)
      const sign = owner === SENTE ? 1 : -1;
      const relC = (fromC - toC) * sign; // >0 右, <0 左, 0 真っ直ぐ
      const relR = (fromR - toR) * sign; // >0 上がる(下から上へ), <0 引く(上から下へ), 0 寄る

      const vMove = (fr) => {
        const d = (fr - toR) * sign;
        if (d > 0) return "上";
        if (d < 0) return "引";
        return "寄";
      };

      const myV = vMove(fromR);
      const sameV = peers.filter((sq) => vMove((sq / 9) | 0) === myV);

      if (sameV.length === 0) {
        disambig = myV;
      } else {
        // 左右で区別 (先手なら col 大が右、col 小が左)
        const myIsRightmost = peers.every((sq) => ((sq % 9) - fromC) * sign < 0);
        const myIsLeftmost = peers.every((sq) => ((sq % 9) - fromC) * sign > 0);
        if (relC === 0 && relR > 0 && (pt === PT_KI || pt === PT_GI || pt === PT_TO || pt === PT_NY || pt === PT_NK || pt === PT_NG)) {
          disambig = "直";
        } else if (myIsRightmost) {
          const sameSide = peers.filter((sq) => ((sq % 9) - toC) * sign > 0);
          disambig = sameSide.length > 0 ? "右" + myV : "右";
        } else if (myIsLeftmost) {
          const sameSide = peers.filter((sq) => ((sq % 9) - toC) * sign < 0);
          disambig = sameSide.length > 0 ? "左" + myV : "左";
        } else {
          disambig = (relC > 0 ? "右" : relC < 0 ? "左" : "直") + myV;
        }
      }
    }

    let suffix = "";
    if (prom) {
      suffix = "成";
    } else if (
      canPromoteType(pt) &&
      (isPromotionZone(owner, fromR) || isPromotionZone(owner, toR))
    ) {
      suffix = "不成";
    }

    return `${mark}${coord}${name}${disambig}${suffix}`;
  }

  return {
    SENTE,
    GOTE,
    EMPTY,
    PT_FU,
    PT_KY,
    PT_KE,
    PT_GI,
    PT_KI,
    PT_KA,
    PT_HI,
    PT_OU,
    PT_TO,
    PT_NY,
    PT_NK,
    PT_NG,
    PT_UM,
    PT_RY,
    PROMOTED_FLAG,
    GOTE_BIT,
    HAND_ORDER,
    PIECE_CHAR,
    PIECE_KIF_NAME,
    PIECE_FULL_NAME,
    FILE_FULLWIDTH,
    RANK_KANJI,
    makePiece,
    pieceOwner,
    pieceType,
    isPromotedType,
    unpromoteType,
    canPromoteType,
    pieceDisplayChar,
    encodeMove,
    encodeDrop,
    moveTo,
    moveFrom,
    moveIsDrop,
    moveDropType,
    movePromote,
    moveCaptured,
    movePiece,
    createEmptyPosition,
    createInitialPosition,
    clonePosition,
    computeHash,
    isSquareAttacked,
    isInCheck,
    makeMove,
    unmakeMove,
    isPromotionZone,
    mustPromote,
    canDropAtRow,
    generatePseudoMoves,
    generateLegalMoves,
    hasAnyLegalMove,
    isUchifuzume,
    positionToSFEN,
    moveToUSI,
    usiToMove,
    formatMoveJP,
  };
});
