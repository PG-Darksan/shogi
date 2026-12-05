/**
 * counter.js — 来客数カウンター (Abacus Counter API 連携 + JST日別集計 + 累計対局数 + フォールバック)
 *
 * - 外部API: https://abacus.jasoncameron.dev (無料・CORS対応・登録不要)
 * - 同一ブラウザセッションでのリロード重複カウントを sessionStorage で防止
 * - 通信不可・オフライン時は localStorage キャッシュへ優雅にフォールバック
 */
(function (root) {
  "use strict";

  const API_BASE = "https://abacus.jasoncameron.dev";
  const NAMESPACE = "pg-darksan.github.io";
  const KEY_TOTAL_VISITS = "shogi-total-visits";
  const KEY_TOTAL_GAMES = "shogi-total-games";
  const LS_CACHE_KEY = "shogi_counter_cache_v1";

  function getJstDateKey() {
    // UTC+9 (日本標準時) の YYYY-MM-DD を取得
    const jst = new Date(Date.now() + 9 * 60 * 60 * 1000);
    const y = jst.getUTCFullYear();
    const m = String(jst.getUTCMonth() + 1).padStart(2, "0");
    const d = String(jst.getUTCDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }

  function loadCache() {
    try {
      const raw = localStorage.getItem(LS_CACHE_KEY);
      if (raw) return JSON.parse(raw);
    } catch (e) {}
    return { totalVisits: 0, todayDate: "", todayVisits: 0, totalGames: 0 };
  }

  function saveCache(cache) {
    try {
      localStorage.setItem(LS_CACHE_KEY, JSON.stringify(cache));
    } catch (e) {}
  }

  async function fetchJsonWithTimeout(url, timeoutMs) {
    const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs || 4500) : null;
    try {
      const res = await fetch(url, {
        method: "GET",
        mode: "cors",
        cache: "no-store",
        signal: controller ? controller.signal : undefined,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function hitOrGet(key, shouldHit) {
    const endpoint = shouldHit ? "hit" : "get";
    const url = `${API_BASE}/${endpoint}/${encodeURIComponent(NAMESPACE)}/${encodeURIComponent(key)}`;
    try {
      const data = await fetchJsonWithTimeout(url, 4500);
      if (data && typeof data.value === "number") {
        return { value: data.value, online: true };
      }
      throw new Error("Invalid counter payload");
    } catch (err) {
      // GET が 404 (キー未作成) の場合は 0 を返す
      if (!shouldHit && String(err && err.message).includes("404")) {
        return { value: 0, online: true };
      }
      throw err;
    }
  }

  function animateNumber(el, target, padDigits) {
    if (!el || typeof target !== "number" || !Number.isFinite(target)) return;
    const startVal = parseInt((el.dataset.currentVal || "0"), 10) || 0;
    const endVal = Math.max(0, Math.round(target));
    el.dataset.currentVal = String(endVal);

    const format = (n) => {
      if (padDigits && n < Math.pow(10, padDigits)) {
        return String(n).padStart(padDigits, "0").replace(/\B(?=(\d{3})+(?!\d))/g, ",");
      }
      return n.toLocaleString("ja-JP");
    };

    if (startVal === endVal || endVal - startVal <= 1) {
      el.textContent = format(endVal);
      return;
    }

    const duration = 520;
    const startTime = performance.now();
    function tick(now) {
      const t = Math.min(1, (now - startTime) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      const cur = Math.round(startVal + (endVal - startVal) * eased);
      el.textContent = format(cur);
      if (t < 1) requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
  }

  function renderAll(values, isOnline) {
    const headerTotal = document.getElementById("header-visitor-count");
    const headerToday = document.getElementById("header-today-count");
    const footerTotal = document.getElementById("footer-total-visits");
    const footerToday = document.getElementById("footer-today-visits");
    const footerGames = document.getElementById("footer-total-games");
    const statusBadge = document.getElementById("counter-status-badge");

    if (typeof values.totalVisits === "number") {
      animateNumber(headerTotal, values.totalVisits, 0);
      animateNumber(footerTotal, values.totalVisits, 6);
    }
    if (typeof values.todayVisits === "number") {
      animateNumber(headerToday, values.todayVisits, 0);
      animateNumber(footerToday, values.todayVisits, 0);
    }
    if (typeof values.totalGames === "number") {
      animateNumber(footerGames, values.totalGames, 0);
    }
    if (statusBadge) {
      statusBadge.textContent = isOnline ? "LIVE集計中" : "ローカル記録";
      statusBadge.classList.toggle("is-online", isOnline);
    }
  }

  let currentState = loadCache();

  async function init() {
    const today = getJstDateKey();
    const todayKey = `shogi-day-${today}`;
    const sessionKey = `shogi_visit_counted_${today}`;
    let alreadyCounted = false;
    try {
      alreadyCounted = !!sessionStorage.getItem(sessionKey);
    } catch (e) {}

    // 初期キャッシュがあれば即時表示（体感ゼロレイテンシ）
    if (currentState.totalVisits > 0) {
      renderAll(
        {
          totalVisits: currentState.totalVisits,
          todayVisits: currentState.todayDate === today ? currentState.todayVisits : 0,
          totalGames: currentState.totalGames || 0,
        },
        false
      );
    }

    try {
      const [totalRes, todayRes, gamesRes] = await Promise.all([
        hitOrGet(KEY_TOTAL_VISITS, !alreadyCounted),
        hitOrGet(todayKey, !alreadyCounted),
        hitOrGet(KEY_TOTAL_GAMES, false),
      ]);

      if (!alreadyCounted) {
        try {
          sessionStorage.setItem(sessionKey, "1");
        } catch (e) {}
      }

      currentState = {
        totalVisits: Math.max(1, totalRes.value),
        todayDate: today,
        todayVisits: Math.max(1, todayRes.value),
        totalGames: Math.max(0, gamesRes.value),
      };
      saveCache(currentState);
      renderAll(currentState, true);
    } catch (err) {
      // 外部APIへ接続できない環境ではローカルカウンタで確実に表示
      if (!alreadyCounted) {
        currentState.totalVisits = (currentState.totalVisits || 0) + 1;
        if (currentState.todayDate === today) {
          currentState.todayVisits = (currentState.todayVisits || 0) + 1;
        } else {
          currentState.todayDate = today;
          currentState.todayVisits = 1;
        }
        try {
          sessionStorage.setItem(sessionKey, "1");
        } catch (e) {}
        saveCache(currentState);
      } else {
        currentState.totalVisits = Math.max(1, currentState.totalVisits || 1);
        currentState.todayVisits =
          currentState.todayDate === today ? Math.max(1, currentState.todayVisits || 1) : 1;
      }
      renderAll(currentState, false);
    }
  }

  async function incrementGameCount() {
    try {
      const res = await hitOrGet(KEY_TOTAL_GAMES, true);
      currentState.totalGames = Math.max(1, res.value);
      saveCache(currentState);
      renderAll({ totalGames: currentState.totalGames }, true);
    } catch (err) {
      currentState.totalGames = (currentState.totalGames || 0) + 1;
      saveCache(currentState);
      renderAll({ totalGames: currentState.totalGames }, false);
    }
  }

  root.ShogiCounter = {
    init,
    incrementGameCount,
  };
})(window);
