/**
 * app.js — 将棋道場 UIコントローラ (盤面描画・操作・Web Worker AI連携・棋譜・戦績・テーマ)
 */
(function () {
  "use strict";

  const E = window.ShogiEngine;
  const AI = window.ShogiAI;
  const Sound = window.ShogiSound;
  const Counter = window.ShogiCounter;

  const RECORD_KEY = "shogi_user_record_v1";
  const THEME_KEY = "shogi_theme";

  // ── ゲーム状態 ──
  const state = {
    pos: E.createInitialPosition(),
    humanSide: E.SENTE,        // E.SENTE or E.GOTE
    sidePref: "sente",         // "sente" | "gote" | "random"
    level: 3,                  // 1..4
    flipped: false,            // false: 下が先手, true: 下が後手
    selectedSq: null,          // 選択中の盤上マス (0..80)
    selectedHandPt: null,      // 選択中の持ち駒種 (1..7)
    legalMoves: [],            // 現在局面の全合法手
    pendingPromoMoves: null,   // { promote: m1, unpromote: m2 }
    history: [],               // [{ posBefore, move, jp, prevToSq, hashKey, wasCheckByMover }]
    positionCounts: new Map(), // hashKey -> 出現回数 (千日手判定用)
    lastFromSq: null,
    lastToSq: null,
    justMovedSq: null,
    hintMove: null,            // ヒントの指し手
    evalScoreSente: 0,         // 先手視点の最新評価値
    isThinking: false,
    gameOver: false,
    gameResult: null,          // { winner, reason, detail }
    gameCounted: false,
    requestId: 0,
    record: { wins: 0, losses: 0, draws: 0 },
  };

  // ── DOM 参照 ──
  const els = {
    board: document.getElementById("shogi-board"),
    coordsTop: document.getElementById("board-coords-top"),
    coordsRight: document.getElementById("board-coords-right"),
    topStrip: document.getElementById("top-player-strip"),
    topMark: document.getElementById("top-player-mark"),
    topName: document.getElementById("top-player-name"),
    topRole: document.getElementById("top-player-role"),
    topStatus: document.getElementById("top-player-status"),
    topHand: document.getElementById("top-hand-pieces"),
    bottomStrip: document.getElementById("bottom-player-strip"),
    bottomMark: document.getElementById("bottom-player-mark"),
    bottomName: document.getElementById("bottom-player-name"),
    bottomRole: document.getElementById("bottom-player-role"),
    bottomStatus: document.getElementById("bottom-player-status"),
    bottomHand: document.getElementById("bottom-hand-pieces"),
    plyCounter: document.getElementById("ply-counter"),
    kifuList: document.getElementById("kifu-list"),
    kifuCountLabel: document.getElementById("kifu-count-label"),
    evalVerdict: document.getElementById("eval-verdict"),
    evalFillSente: document.getElementById("eval-fill-sente"),
    evalTrack: document.getElementById("eval-track"),
    recWins: document.getElementById("rec-wins"),
    recLosses: document.getElementById("rec-losses"),
    recDraws: document.getElementById("rec-draws"),
    hintBanner: document.getElementById("hint-banner"),
    hintBannerText: document.getElementById("hint-banner-text"),
    btnDismissHint: document.getElementById("btn-dismiss-hint"),
    btnNewGame: document.getElementById("btn-new-game"),
    btnUndo: document.getElementById("btn-undo"),
    btnHint: document.getElementById("btn-hint"),
    btnFlip: document.getElementById("btn-flip"),
    btnResign: document.getElementById("btn-resign"),
    btnCopyKifu: document.getElementById("btn-copy-kifu"),
    btnSoundToggle: document.getElementById("btn-sound-toggle"),
    soundToggleLabel: document.getElementById("sound-toggle-label"),
    btnThemeToggle: document.getElementById("btn-theme-toggle"),
    themeToggleLabel: document.getElementById("theme-toggle-label"),
    btnOpenRules: document.getElementById("btn-open-rules"),
    btnCloseRules: document.getElementById("btn-close-rules"),
    rulesModal: document.getElementById("rules-modal"),
    promoModal: document.getElementById("promo-modal"),
    promoPreviewYes: document.getElementById("promo-preview-yes"),
    promoPreviewNo: document.getElementById("promo-preview-no"),
    btnChoosePromote: document.getElementById("btn-choose-promote"),
    btnChooseUnpromote: document.getElementById("btn-choose-unpromote"),
    btnPromoCancel: document.getElementById("btn-promo-cancel"),
    resultModal: document.getElementById("result-modal"),
    resultBadge: document.getElementById("result-modal-badge"),
    resultHeading: document.getElementById("result-modal-heading"),
    resultDetail: document.getElementById("result-modal-detail"),
    btnResultClose: document.getElementById("btn-result-close"),
    btnResultRematch: document.getElementById("btn-result-rematch"),
    toast: document.getElementById("toast"),
  };

  // ── Web Worker 初期化 (利用不可時はメインスレッド非同期フォールバック) ──
  let worker = null;
  const pendingWorkerRequests = new Map();

  function initWorker() {
    if (typeof Worker === "undefined") return;
    try {
      worker = new Worker("./js/ai-worker.js");
      worker.onmessage = function (e) {
        const msg = e.data;
        if (!msg || !msg.requestId) return;
        const cb = pendingWorkerRequests.get(msg.requestId);
        if (!cb) return;
        pendingWorkerRequests.delete(msg.requestId);
        if (msg.type === "result") {
          cb.resolve(msg.result);
        } else {
          cb.reject(new Error(msg.message || "AI worker error"));
        }
      };
      worker.onerror = function () {
        // file:// や制約環境ではフォールバックに切り替え
        worker = null;
      };
    } catch (e) {
      worker = null;
    }
  }

  function requestAISearch(pos, level, options) {
    const reqId = ++state.requestId;
    if (worker) {
      return new Promise((resolve, reject) => {
        pendingWorkerRequests.set(reqId, { resolve, reject });
        worker.postMessage({
          type: "search",
          requestId: reqId,
          level,
          options: options || {},
          pos: {
            board: Array.from(pos.board),
            hands: [Array.from(pos.hands[0]), Array.from(pos.hands[1])],
            turn: pos.turn,
            kingSq: [pos.kingSq[0], pos.kingSq[1]],
            ply: pos.ply,
            hashLo: pos.hashLo,
            hashHi: pos.hashHi,
          },
        });
      });
    }

    // Worker 非対応時の非同期フォールバック
    return new Promise((resolve) => {
      setTimeout(() => {
        const res = AI.findBestMove(pos, level, options || {});
        resolve(res);
      }, 30);
    });
  }

  // ── ヘルパー関数 ──
  let toastTimer = null;
  function showToast(msg) {
    if (!els.toast) return;
    els.toast.textContent = msg;
    els.toast.classList.add("is-visible");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      els.toast.classList.remove("is-visible");
    }, 2400);
  }

  function hashKey(pos) {
    return `${pos.hashLo}_${pos.hashHi}`;
  }

  function loadRecord() {
    try {
      const raw = localStorage.getItem(RECORD_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed.wins === "number") {
          state.record = {
            wins: parsed.wins || 0,
            losses: parsed.losses || 0,
            draws: parsed.draws || 0,
          };
        }
      }
    } catch (e) {}
    renderRecord();
  }

  function saveRecord() {
    try {
      localStorage.setItem(RECORD_KEY, JSON.stringify(state.record));
    } catch (e) {}
    renderRecord();
  }

  function renderRecord() {
    els.recWins.textContent = String(state.record.wins);
    els.recLosses.textContent = String(state.record.losses);
    els.recDraws.textContent = String(state.record.draws);
  }

  function createKomaElement(rawPiece, isOpponentView, justMoved) {
    const pt = E.pieceType(rawPiece);
    const wrap = document.createElement("div");
    wrap.className = "koma-wrap";
    if (isOpponentView) wrap.classList.add("is-opponent");
    if (justMoved) wrap.classList.add("just-moved");

    const koma = document.createElement("div");
    koma.className = "koma";
    if (E.isPromotedType(pt)) koma.classList.add("is-promoted");
    if (pt === E.PT_OU) koma.classList.add("is-king");
    if (pt === E.PT_FU) koma.classList.add("is-pawn");

    const glyph = document.createElement("span");
    glyph.className = "koma-glyph";
    glyph.textContent = E.pieceDisplayChar(rawPiece);

    koma.appendChild(glyph);
    wrap.appendChild(koma);
    return wrap;
  }

  // ── 対局開始 / リセット ──
  function startNewGame(countGame) {
    // 進行中のAIリクエストを無効化
    state.requestId++;
    pendingWorkerRequests.clear();

    if (state.sidePref === "random") {
      state.humanSide = Math.random() < 0.5 ? E.SENTE : E.GOTE;
    } else {
      state.humanSide = state.sidePref === "gote" ? E.GOTE : E.SENTE;
    }

    // 自分が常に手前（下側）になるように盤面向きを設定
    state.flipped = state.humanSide === E.GOTE;

    state.pos = E.createInitialPosition();
    state.selectedSq = null;
    state.selectedHandPt = null;
    state.pendingPromoMoves = null;
    state.history = [];
    state.positionCounts = new Map();
    state.positionCounts.set(hashKey(state.pos), 1);
    state.lastFromSq = null;
    state.lastToSq = null;
    state.justMovedSq = null;
    state.hintMove = null;
    state.evalScoreSente = 0;
    state.isThinking = false;
    state.gameOver = false;
    state.gameResult = null;
    state.gameCounted = false;
    state.legalMoves = E.generateLegalMoves(state.pos, false);

    hideHintBanner();
    els.promoModal.hidden = true;
    els.resultModal.hidden = true;

    renderAll();

    // CPUが先手なら即座に思考開始
    if (state.pos.turn !== state.humanSide) {
      triggerCPUMove();
    }
  }

  // ── 着手処理 ──
  function applyMove(move, evalSenteOpt) {
    if (!state.gameCounted && Counter) {
      state.gameCounted = true;
      Counter.incrementGameCount();
    }
    const posBefore = E.clonePosition(state.pos);
    const prevToSq = state.lastToSq;
    const jp = E.formatMoveJP(posBefore, move, prevToSq);

    const isDrop = E.moveIsDrop(move);
    const fromSq = isDrop ? null : E.moveFrom(move);
    const toSq = E.moveTo(move);
    const isCapture = E.moveCaptured(move) !== E.EMPTY;
    const isPromote = !!E.movePromote(move);

    E.makeMove(state.pos, move);
    const oppInCheck = E.isInCheck(state.pos, state.pos.turn);

    const hk = hashKey(state.pos);
    const nextCount = (state.positionCounts.get(hk) || 0) + 1;
    state.positionCounts.set(hk, nextCount);

    state.history.push({
      posBefore,
      move,
      jp,
      prevToSq,
      hashKey: hk,
      gaveCheck: oppInCheck,
    });

    state.selectedSq = null;
    state.selectedHandPt = null;
    state.pendingPromoMoves = null;
    state.lastFromSq = fromSq;
    state.lastToSq = toSq;
    state.justMovedSq = toSq;
    state.hintMove = null;
    hideHintBanner();

    if (typeof evalSenteOpt === "number") {
      state.evalScoreSente = evalSenteOpt;
    } else {
      const ev = AI.evaluate(state.pos);
      state.evalScoreSente = state.pos.turn === E.SENTE ? ev : -ev;
    }

    state.legalMoves = E.generateLegalMoves(state.pos, false);

    // 効果音
    if (Sound) {
      Sound.playMove({ capture: isCapture, promote: isPromote, drop: isDrop });
      if (oppInCheck) Sound.playCheck();
    }

    // 終局判定
    const endCheck = checkGameOver(hk, nextCount);
    renderAll();

    if (endCheck) {
      finishGame(endCheck);
      return;
    }

    // 次の手番がCPUなら思考開始
    if (state.pos.turn !== state.humanSide) {
      triggerCPUMove();
    }
  }

  function checkGameOver(currentHashKey, repCount) {
    // 1. 詰み（合法手なし）
    if (state.legalMoves.length === 0) {
      const loser = state.pos.turn;
      const winner = loser ^ 1;
      const winnerName = winner === state.humanSide ? "あなた" : `CPU（${AI.LEVELS[state.level].name}）`;
      return {
        winner,
        reason: "詰み",
        detail: `${state.history.length}手までで詰みとなり、${winnerName}の勝ちです。`,
      };
    }

    // 2. 千日手 (同一局面4回出現)
    if (repCount >= 4) {
      // 連続王手の千日手か確認 (直前の同手番側が連続して王手をかけ続けていたか)
      const lastMover = state.pos.turn ^ 1;
      let perpetualCheck = true;
      let checkedSteps = 0;
      for (let i = state.history.length - 1; i >= 0; i -= 2) {
        const entry = state.history[i];
        if (!entry.gaveCheck) {
          perpetualCheck = false;
          break;
        }
        checkedSteps++;
        if (checkedSteps >= 4) break;
      }

      if (perpetualCheck && checkedSteps >= 4) {
        const winner = lastMover ^ 1;
        const violatorName = lastMover === state.humanSide ? "あなた" : "CPU";
        return {
          winner,
          reason: "連続王手の千日手（反則）",
          detail: `${violatorName}による連続王手の千日手のため、反則負けとなりました。`,
        };
      }

      return {
        winner: null,
        reason: "千日手",
        detail: `同一局面が4回出現したため、${state.history.length}手で千日手（引き分け）となりました。`,
      };
    }

    return null;
  }

  function finishGame(result) {
    state.gameOver = true;
    state.isThinking = false;
    state.gameResult = result;

    if (result.winner === null) {
      state.record.draws++;
      if (Sound) Sound.playGameEnd("draw");
    } else if (result.winner === state.humanSide) {
      state.record.wins++;
      if (Sound) Sound.playGameEnd("win");
    } else {
      state.record.losses++;
      if (Sound) Sound.playGameEnd("lose");
    }
    saveRecord();
    renderAll();

    // 終局モーダル表示
    els.resultBadge.textContent = result.reason;
    els.resultBadge.className = "result-badge";
    if (result.winner === state.humanSide) {
      els.resultBadge.classList.add("is-win");
      els.resultHeading.textContent = "あなたの勝ちです！";
    } else if (result.winner === null) {
      els.resultHeading.textContent = "千日手（引き分け）";
    } else {
      els.resultBadge.classList.add("is-lose");
      els.resultHeading.textContent = "CPUの勝ちです";
    }
    els.resultDetail.textContent = result.detail;
    els.resultModal.hidden = false;
  }

  // ── CPU 思考実行 ──
  function triggerCPUMove() {
    if (state.gameOver) return;
    state.isThinking = true;
    renderPlayerStrips();
    renderQuickActions();

    const startTime = performance.now();
    const myReqAtStart = state.requestId + 1;

    // 2回以上出た局面ハッシュをAIに伝えて無意味な千日手を回避させる
    const avoidHashes = [];
    state.positionCounts.forEach((cnt, key) => {
      if (cnt >= 2) avoidHashes.push(key);
    });

    requestAISearch(state.pos, state.level, { avoidHashes })
      .then((res) => {
        // 新規対局や待ったでキャンセルされていたら無視
        if (state.requestId !== myReqAtStart || state.gameOver || state.pos.turn === state.humanSide) {
          return;
        }
        const elapsed = performance.now() - startTime;
        // 定跡や超高速手でも少し自然な「間」を置いて見やすくする (最低260ms)
        const minDelay = Math.max(0, 260 - elapsed);
        setTimeout(() => {
          if (state.requestId !== myReqAtStart || state.gameOver || state.pos.turn === state.humanSide) {
            return;
          }
          state.isThinking = false;
          if (!res || !res.move) {
            const end = checkGameOver(hashKey(state.pos), 1);
            if (end) finishGame(end);
            return;
          }
          applyMove(res.move, res.scoreSente);
        }, minDelay);
      })
      .catch(() => {
        state.isThinking = false;
        renderAll();
        showToast("思考処理でエラーが発生しました。もう一度お試しください。");
      });
  }

  // ── ヒント計算 ──
  function runHint() {
    if (state.gameOver || state.isThinking || state.pos.turn !== state.humanSide) return;
    state.isThinking = true;
    renderQuickActions();
    showHintBanner("AIがおすすめ手を考えています...");

    const myReqAtStart = state.requestId + 1;
    requestAISearch(state.pos, 3, { isHint: true, timeMs: 650 })
      .then((res) => {
        if (state.requestId !== myReqAtStart) return;
        state.isThinking = false;
        if (res && res.move) {
          state.hintMove = res.move;
          const jp = E.formatMoveJP(state.pos, res.move, state.lastToSq);
          showHintBanner(`おすすめ手：${jp}`);
        } else {
          hideHintBanner();
        }
        renderAll();
      })
      .catch(() => {
        state.isThinking = false;
        hideHintBanner();
        renderAll();
      });
  }

  function showHintBanner(text) {
    els.hintBannerText.textContent = text;
    els.hintBanner.hidden = false;
  }

  function hideHintBanner() {
    els.hintBanner.hidden = true;
    els.hintBannerText.textContent = "";
  }

  // ── 待った (自分の直前の手番まで戻す) ──
  function undoMove() {
    if (state.history.length === 0) return;
    // AI思考中でも即座に中断して戻せる
    state.requestId++;
    pendingWorkerRequests.clear();
    state.isThinking = false;
    state.gameOver = false;
    state.gameResult = null;
    els.resultModal.hidden = true;
    els.promoModal.hidden = true;

    // 自分の手番に戻るまで1手または2手戻す
    let stepsToUndo = 1;
    if (state.pos.turn === state.humanSide && state.history.length >= 2) {
      stepsToUndo = 2;
    } else if (state.pos.turn === state.humanSide && state.history.length === 1) {
      // CPUが先手で1手だけ指した直後 → それ以上戻すとまたCPUの番になるためリセット扱い
      stepsToUndo = 1;
    }

    for (let i = 0; i < stepsToUndo && state.history.length > 0; i++) {
      const last = state.history.pop();
      const cnt = state.positionCounts.get(last.hashKey) || 1;
      if (cnt <= 1) state.positionCounts.delete(last.hashKey);
      else state.positionCounts.set(last.hashKey, cnt - 1);
      state.pos = last.posBefore;
    }

    const prevEntry = state.history.length > 0 ? state.history[state.history.length - 1] : null;
    state.lastFromSq = prevEntry && !E.moveIsDrop(prevEntry.move) ? E.moveFrom(prevEntry.move) : null;
    state.lastToSq = prevEntry ? E.moveTo(prevEntry.move) : null;
    state.justMovedSq = null;
    state.selectedSq = null;
    state.selectedHandPt = null;
    state.hintMove = null;
    hideHintBanner();

    const ev = AI.evaluate(state.pos);
    state.evalScoreSente = state.pos.turn === E.SENTE ? ev : -ev;
    state.legalMoves = E.generateLegalMoves(state.pos, false);

    renderAll();
    showToast("待ったをしました");

    // 戻した先がCPUの手番ならCPUに再思考させる
    if (state.pos.turn !== state.humanSide) {
      triggerCPUMove();
    }
  }

  // ── プレイヤーの盤面・持ち駒クリック処理 ──
  function getLegalTargetsForSelection() {
    const targets = new Map(); // toSq -> move[]
    if (state.selectedSq !== null) {
      for (let i = 0; i < state.legalMoves.length; i++) {
        const m = state.legalMoves[i];
        if (!E.moveIsDrop(m) && E.moveFrom(m) === state.selectedSq) {
          const to = E.moveTo(m);
          if (!targets.has(to)) targets.set(to, []);
          targets.get(to).push(m);
        }
      }
    } else if (state.selectedHandPt !== null) {
      for (let i = 0; i < state.legalMoves.length; i++) {
        const m = state.legalMoves[i];
        if (E.moveIsDrop(m) && E.moveDropType(m) === state.selectedHandPt) {
          const to = E.moveTo(m);
          targets.set(to, [m]);
        }
      }
    }
    return targets;
  }

  function onCellClick(sq) {
    if (state.gameOver || state.isThinking || state.pos.turn !== state.humanSide) return;

    const targets = getLegalTargetsForSelection();
    if (targets.has(sq)) {
      const candidates = targets.get(sq);
      if (candidates.length === 1) {
        applyMove(candidates[0]);
      } else {
        // 成り / 不成 の両方がある場合はモーダルで確認
        const promMove = candidates.find((m) => E.movePromote(m) === 1);
        const unpromMove = candidates.find((m) => E.movePromote(m) === 0);
        openPromotionModal(promMove, unpromMove);
      }
      return;
    }

    // 自分の駒を選択 or 選択解除
    const p = state.pos.board[sq];
    if (p !== E.EMPTY && E.pieceOwner(p) === state.humanSide) {
      if (state.selectedSq === sq) {
        state.selectedSq = null;
      } else {
        state.selectedSq = sq;
        state.selectedHandPt = null;
      }
    } else {
      state.selectedSq = null;
      state.selectedHandPt = null;
    }
    renderBoard();
    renderHands();
  }

  function onHandClick(owner, pt) {
    if (state.gameOver || state.isThinking || state.pos.turn !== state.humanSide) return;
    if (owner !== state.humanSide) return;
    if (state.pos.hands[owner][pt] <= 0) return;

    if (state.selectedHandPt === pt) {
      state.selectedHandPt = null;
    } else {
      state.selectedHandPt = pt;
      state.selectedSq = null;
    }
    renderBoard();
    renderHands();
  }

  function openPromotionModal(promMove, unpromMove) {
    state.pendingPromoMoves = { promote: promMove, unpromote: unpromMove };
    const rawMoved = E.movePiece(promMove);
    const rawPromoted = rawMoved | E.PROMOTED_FLAG;

    els.promoPreviewYes.innerHTML = "";
    els.promoPreviewYes.appendChild(createKomaElement(rawPromoted, false, false));

    els.promoPreviewNo.innerHTML = "";
    els.promoPreviewNo.appendChild(createKomaElement(rawMoved, false, false));

    els.promoModal.hidden = false;
  }

  // ── 描画処理 ──
  function renderAll() {
    renderCoords();
    renderBoard();
    renderHands();
    renderPlayerStrips();
    renderEval();
    renderKifu();
    renderQuickActions();
    state.justMovedSq = null;
  }

  function renderCoords() {
    const files = state.flipped
      ? [...E.FILE_FULLWIDTH].reverse()
      : E.FILE_FULLWIDTH;
    const ranks = state.flipped
      ? [...E.RANK_KANJI].reverse()
      : E.RANK_KANJI;

    els.coordsTop.innerHTML = "";
    files.forEach((f) => {
      const span = document.createElement("span");
      span.className = "coord-label";
      span.textContent = f;
      els.coordsTop.appendChild(span);
    });

    els.coordsRight.innerHTML = "";
    ranks.forEach((r) => {
      const span = document.createElement("span");
      span.className = "coord-label";
      span.textContent = r;
      els.coordsRight.appendChild(span);
    });
  }

  function renderBoard() {
    const targets = getLegalTargetsForSelection();
    const checkSide = E.isInCheck(state.pos, state.pos.turn) ? state.pos.turn : -1;
    const checkKingSq = checkSide !== -1 ? state.pos.kingSq[checkSide] : -1;

    const hintFrom =
      state.hintMove && !E.moveIsDrop(state.hintMove) ? E.moveFrom(state.hintMove) : null;
    const hintTo = state.hintMove ? E.moveTo(state.hintMove) : null;

    const bottomSide = state.flipped ? E.GOTE : E.SENTE;
    const frag = document.createDocumentFragment();

    for (let vr = 0; vr < 9; vr++) {
      for (let vc = 0; vc < 9; vc++) {
        const r = state.flipped ? 8 - vr : vr;
        const c = state.flipped ? 8 - vc : vc;
        const sq = r * 9 + c;
        const p = state.pos.board[sq];

        const cell = document.createElement("div");
        cell.className = "cell";
        cell.setAttribute("role", "gridcell");
        cell.dataset.sq = String(sq);

        const coordLabel = E.FILE_FULLWIDTH[c] + E.RANK_KANJI[r];
        cell.setAttribute(
          "aria-label",
          p !== E.EMPTY
            ? `${coordLabel} ${E.pieceOwner(p) === E.SENTE ? "先手" : "後手"}${E.PIECE_FULL_NAME[E.pieceType(p)]}`
            : `${coordLabel} 空きマス`
        );

        if (sq === state.lastFromSq) cell.classList.add("is-last-from");
        if (sq === state.lastToSq) cell.classList.add("is-last-to");
        if (sq === state.selectedSq) cell.classList.add("is-selected");
        if (sq === checkKingSq) cell.classList.add("is-check");
        if (sq === hintFrom) cell.classList.add("is-hint-from");
        if (sq === hintTo) cell.classList.add("is-hint-to");

        if (targets.has(sq)) {
          cell.classList.add(p === E.EMPTY ? "is-legal-empty" : "is-legal-capture");
        }

        if (p !== E.EMPTY) {
          const isOppOrientation = E.pieceOwner(p) !== bottomSide;
          cell.appendChild(createKomaElement(p, isOppOrientation, sq === state.justMovedSq));
        }

        cell.addEventListener("click", () => onCellClick(sq));
        frag.appendChild(cell);
      }
    }

    els.board.innerHTML = "";
    els.board.appendChild(frag);
  }

  function renderHands() {
    const bottomSide = state.flipped ? E.GOTE : E.SENTE;
    const topSide = bottomSide ^ 1;
    renderSingleHand(els.topHand, topSide, true);
    renderSingleHand(els.bottomHand, bottomSide, false);
  }

  function renderSingleHand(container, owner, isTopView) {
    container.innerHTML = "";
    const hand = state.pos.hands[owner];
    const hintDropPt =
      state.hintMove && E.moveIsDrop(state.hintMove) && state.pos.turn === owner
        ? E.moveDropType(state.hintMove)
        : null;

    let any = false;
    for (let i = 0; i < E.HAND_ORDER.length; i++) {
      const pt = E.HAND_ORDER[i];
      const count = hand[pt];
      if (count <= 0) continue;
      any = true;

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "hand-piece-btn";
      const canInteract =
        !state.gameOver && !state.isThinking && owner === state.humanSide && state.pos.turn === state.humanSide;
      btn.disabled = !canInteract;
      btn.setAttribute("aria-label", `持ち駒 ${E.PIECE_FULL_NAME[pt]} ${count}枚`);

      if (owner === state.humanSide && state.selectedHandPt === pt) {
        btn.classList.add("is-selected");
      }
      if (hintDropPt === pt) {
        btn.classList.add("is-hint");
      }

      const rawPiece = E.makePiece(owner, pt);
      btn.appendChild(createKomaElement(rawPiece, isTopView, false));

      if (count > 1) {
        const badge = document.createElement("span");
        badge.className = "hand-count";
        badge.textContent = String(count);
        btn.appendChild(badge);
      }

      btn.addEventListener("click", () => onHandClick(owner, pt));
      container.appendChild(btn);
    }

    if (!any) {
      const empty = document.createElement("span");
      empty.className = "komadai-empty";
      empty.textContent = "なし";
      container.appendChild(empty);
    }
  }

  function renderPlayerStrips() {
    const bottomSide = state.flipped ? E.GOTE : E.SENTE;
    const topSide = bottomSide ^ 1;
    const cpuLabel = `CPU（${AI.LEVELS[state.level].name}）`;
    const inCheck = E.isInCheck(state.pos, state.pos.turn);

    function updateStrip(stripEl, markEl, nameEl, roleEl, statusEl, side) {
      const isHuman = side === state.humanSide;
      const isTurn = !state.gameOver && state.pos.turn === side;

      markEl.textContent = side === E.SENTE ? "☗" : "☖";
      nameEl.textContent = isHuman ? "あなた" : cpuLabel;
      roleEl.textContent = side === E.SENTE ? "先手" : "後手";
      stripEl.classList.toggle("is-turn", isTurn);

      statusEl.innerHTML = "";
      if (state.gameOver) {
        if (state.gameResult && state.gameResult.winner === side) {
          const b = document.createElement("span");
          b.className = "turn-badge";
          b.textContent = "勝利";
          statusEl.appendChild(b);
        }
      } else if (isTurn) {
        if (!isHuman && state.isThinking) {
          const b = document.createElement("span");
          b.className = "turn-badge";
          b.innerHTML = `思考中 <span class="thinking-dots" aria-hidden="true"><span></span><span></span><span></span></span>`;
          statusEl.appendChild(b);
        } else {
          const b = document.createElement("span");
          b.className = "turn-badge" + (inCheck ? " is-check" : "");
          b.textContent = inCheck ? "王手！手番" : "あなたの手番";
          if (!isHuman) b.textContent = inCheck ? "王手" : "手番";
          statusEl.appendChild(b);
        }
      }
    }

    updateStrip(els.topStrip, els.topMark, els.topName, els.topRole, els.topStatus, topSide);
    updateStrip(els.bottomStrip, els.bottomMark, els.bottomName, els.bottomRole, els.bottomStatus, bottomSide);
  }

  function renderEval() {
    const s = state.evalScoreSente;
    // シグモイド関数で 5%〜95% の見やすい割合に変換
    const clamped = Math.max(-3000, Math.min(3000, s));
    const pct = Math.round(5 + 90 / (1 + Math.exp(-clamped / 550)));

    els.evalFillSente.style.width = `${pct}%`;
    els.evalTrack.setAttribute("aria-valuenow", String(pct));

    let verdict = "互角";
    if (s > AI.MATE_SCORE - 1000) verdict = "先手 詰み";
    else if (s < -AI.MATE_SCORE + 1000) verdict = "後手 詰み";
    else if (s >= 900) verdict = "先手 優勢";
    else if (s >= 300) verdict = "先手 有利";
    else if (s >= 120) verdict = "先手 やや有利";
    else if (s <= -900) verdict = "後手 優勢";
    else if (s <= -300) verdict = "後手 有利";
    else if (s <= -120) verdict = "後手 やや有利";

    els.evalVerdict.textContent = verdict;
  }

  function renderKifu() {
    const total = state.history.length;
    els.plyCounter.textContent = `${total}手目`;
    els.kifuCountLabel.textContent = `${total}手`;

    if (total === 0) {
      els.kifuList.innerHTML = `<div class="kifu-empty">まだ指し手がありません</div>`;
      return;
    }

    const frag = document.createDocumentFragment();
    for (let i = 0; i < total; i++) {
      const item = document.createElement("div");
      item.className = "kifu-item" + (i === total - 1 ? " is-latest" : "");
      const ply = document.createElement("span");
      ply.className = "kifu-ply";
      ply.textContent = String(i + 1);
      const txt = document.createElement("span");
      txt.className = "kifu-text";
      txt.textContent = state.history[i].jp;
      item.appendChild(ply);
      item.appendChild(txt);
      frag.appendChild(item);
    }

    els.kifuList.innerHTML = "";
    els.kifuList.appendChild(frag);
    els.kifuList.scrollTop = els.kifuList.scrollHeight;
  }

  function renderQuickActions() {
    els.btnUndo.disabled = state.history.length === 0;
    els.btnHint.disabled = state.gameOver || state.isThinking || state.pos.turn !== state.humanSide;
    els.btnResign.disabled = state.gameOver;
  }

  // ── テーマ・効果音トグル ──
  function syncThemeUI() {
    const isDark = document.documentElement.getAttribute("data-theme") === "dark";
    els.themeToggleLabel.textContent = isDark ? "昼モード" : "夜モード";
  }

  function toggleTheme() {
    const isDark = document.documentElement.getAttribute("data-theme") === "dark";
    const next = isDark ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", next);
    try {
      localStorage.setItem(THEME_KEY, next);
    } catch (e) {}
    syncThemeUI();
  }

  function syncSoundUI() {
    const on = Sound ? Sound.isEnabled() : false;
    els.btnSoundToggle.setAttribute("aria-pressed", on ? "true" : "false");
    els.soundToggleLabel.textContent = on ? "駒音 ON" : "駒音 OFF";
  }

  // ── イベントバインド ──
  function bindEvents() {
    // 難易度選択
    document.querySelectorAll("#level-selector .seg-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const lv = parseInt(btn.dataset.level, 10);
        if (!lv || lv === state.level) return;
        state.level = lv;
        document.querySelectorAll("#level-selector .seg-btn").forEach((b) => {
          b.classList.toggle("is-active", parseInt(b.dataset.level, 10) === lv);
        });
        renderPlayerStrips();
        showToast(`CPUの強さを「${AI.LEVELS[lv].name}」に変更しました`);
      });
    });

    // 手番選択
    document.querySelectorAll("#side-selector .seg-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const pref = btn.dataset.side;
        if (!pref || pref === state.sidePref) return;
        state.sidePref = pref;
        document.querySelectorAll("#side-selector .seg-btn").forEach((b) => {
          b.classList.toggle("is-active", b.dataset.side === pref);
        });
        startNewGame(true);
        showToast(
          `あなた：${state.humanSide === E.SENTE ? "先手（☗）" : "後手（☖）"}で新規対局を開始しました`
        );
      });
    });

    els.btnNewGame.addEventListener("click", () => {
      startNewGame(true);
      showToast("新しい対局を開始しました");
    });

    els.btnUndo.addEventListener("click", undoMove);
    els.btnHint.addEventListener("click", runHint);
    els.btnDismissHint.addEventListener("click", () => {
      state.hintMove = null;
      hideHintBanner();
      renderBoard();
      renderHands();
    });

    els.btnFlip.addEventListener("click", () => {
      state.flipped = !state.flipped;
      renderAll();
    });

    els.btnResign.addEventListener("click", () => {
      if (state.gameOver) return;
      state.requestId++;
      pendingWorkerRequests.clear();
      finishGame({
        winner: state.humanSide ^ 1,
        reason: "投了",
        detail: `${state.history.length}手で投了しました。CPU（${AI.LEVELS[state.level].name}）の勝ちです。`,
      });
    });

    // 棋譜コピー
    els.btnCopyKifu.addEventListener("click", () => {
      if (state.history.length === 0) {
        showToast("コピーする棋譜がまだありません");
        return;
      }
      const header = [
        `# 将棋道場 棋譜 (https://pg-darksan.github.io/shogi/)`,
        `先手：${state.humanSide === E.SENTE ? "あなた" : "CPU(" + AI.LEVELS[state.level].name + ")"}`,
        `後手：${state.humanSide === E.GOTE ? "あなた" : "CPU(" + AI.LEVELS[state.level].name + ")"}`,
        `手数：${state.history.length}手`,
        `---`,
      ];
      const lines = state.history.map((h, idx) => `${String(idx + 1).padStart(3, " ")} ${h.jp}`);
      const text = header.concat(lines).join("\n");
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard
          .writeText(text)
          .then(() => showToast("棋譜をクリップボードにコピーしました"))
          .catch(() => showToast("コピーに失敗しました"));
      } else {
        showToast("このブラウザでは自動コピーに対応していません");
      }
    });

    // 成りモーダル
    els.btnChoosePromote.addEventListener("click", () => {
      const m = state.pendingPromoMoves && state.pendingPromoMoves.promote;
      els.promoModal.hidden = true;
      if (m) applyMove(m);
    });
    els.btnChooseUnpromote.addEventListener("click", () => {
      const m = state.pendingPromoMoves && state.pendingPromoMoves.unpromote;
      els.promoModal.hidden = true;
      if (m) applyMove(m);
    });
    els.btnPromoCancel.addEventListener("click", () => {
      state.pendingPromoMoves = null;
      els.promoModal.hidden = true;
    });

    // 終局モーダル
    els.btnResultClose.addEventListener("click", () => {
      els.resultModal.hidden = true;
    });
    els.btnResultRematch.addEventListener("click", () => {
      startNewGame(true);
    });

    // ルールモーダル
    els.btnOpenRules.addEventListener("click", () => {
      els.rulesModal.hidden = false;
    });
    els.btnCloseRules.addEventListener("click", () => {
      els.rulesModal.hidden = true;
    });
    els.rulesModal.addEventListener("click", (e) => {
      if (e.target === els.rulesModal) els.rulesModal.hidden = true;
    });
    els.resultModal.addEventListener("click", (e) => {
      if (e.target === els.resultModal) els.resultModal.hidden = true;
    });

    // Escキーでモーダルを閉じる
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        if (!els.promoModal.hidden) {
          state.pendingPromoMoves = null;
          els.promoModal.hidden = true;
        } else if (!els.rulesModal.hidden) {
          els.rulesModal.hidden = true;
        } else if (!els.resultModal.hidden) {
          els.resultModal.hidden = true;
        }
      }
    });

    // サウンド & テーマ
    els.btnSoundToggle.addEventListener("click", () => {
      if (Sound) Sound.toggle();
      syncSoundUI();
    });
    els.btnThemeToggle.addEventListener("click", toggleTheme);
  }

  // ── 初期化 ──
  function boot() {
    initWorker();
    loadRecord();
    syncThemeUI();
    syncSoundUI();
    bindEvents();
    if (Counter) Counter.init();
    startNewGame(false);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
