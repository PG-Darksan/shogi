/**
 * sound.js — Web Audio API による木製将棋駒の打音・和風効果音シンセサイザー
 * 外部音声ファイル不要で、ロードゼロ・オフラインでも動作します。
 */
(function (root) {
  "use strict";

  const STORAGE_KEY = "shogi_sound_enabled";
  let ctx = null;
  let enabled = true;

  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === "0" || saved === "false") enabled = false;
  } catch (e) {}

  function ensureContext() {
    if (!ctx) {
      const AudioCtx = root.AudioContext || root.webkitAudioContext;
      if (!AudioCtx) return null;
      ctx = new AudioCtx();
    }
    if (ctx.state === "suspended") {
      ctx.resume().catch(() => {});
    }
    return ctx;
  }

  // 本榧盤に黄楊駒を打つ「パチッ」音を合成
  function playMove(options) {
    if (!enabled) return;
    const audio = ensureContext();
    if (!audio) return;

    const opts = options || {};
    const now = audio.currentTime;
    const isStrong = !!(opts.capture || opts.promote || opts.drop);
    const gainScale = isStrong ? 1.15 : 0.9;

    // 1. 木の衝撃アタック (バンドパス・ホワイトノイズ)
    const bufferSize = Math.floor(audio.sampleRate * 0.035);
    const noiseBuffer = audio.createBuffer(1, bufferSize, audio.sampleRate);
    const data = noiseBuffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) {
      const env = Math.exp(-i / (bufferSize * 0.16));
      data[i] = (Math.random() * 2 - 1) * env;
    }

    const noise = audio.createBufferSource();
    noise.buffer = noiseBuffer;

    const bp = audio.createBiquadFilter();
    bp.type = "bandpass";
    bp.frequency.setValueAtTime(isStrong ? 2100 : 1850, now);
    bp.Q.setValueAtTime(2.1, now);

    const noiseGain = audio.createGain();
    noiseGain.gain.setValueAtTime(0.45 * gainScale, now);
    noiseGain.gain.exponentialRampToValueAtTime(0.001, now + 0.035);

    noise.connect(bp);
    bp.connect(noiseGain);
    noiseGain.connect(audio.destination);
    noise.start(now);

    // 2. 将棋盤の空洞・木質共鳴トーン (低域の「コツン」)
    const oscBody = audio.createOscillator();
    oscBody.type = "triangle";
    oscBody.frequency.setValueAtTime(isStrong ? 340 : 300, now);
    oscBody.frequency.exponentialRampToValueAtTime(115, now + 0.048);

    const bodyGain = audio.createGain();
    bodyGain.gain.setValueAtTime(0.28 * gainScale, now);
    bodyGain.gain.exponentialRampToValueAtTime(0.001, now + 0.052);

    oscBody.connect(bodyGain);
    bodyGain.connect(audio.destination);
    oscBody.start(now);
    oscBody.stop(now + 0.058);

    // 3. 駒の硬質な高域クリック倍音
    const oscClick = audio.createOscillator();
    oscClick.type = "sine";
    oscClick.frequency.setValueAtTime(isStrong ? 1280 : 1120, now);
    oscClick.frequency.exponentialRampToValueAtTime(520, now + 0.02);

    const clickGain = audio.createGain();
    clickGain.gain.setValueAtTime(0.16 * gainScale, now);
    clickGain.gain.exponentialRampToValueAtTime(0.001, now + 0.022);

    oscClick.connect(clickGain);
    clickGain.connect(audio.destination);
    oscClick.start(now);
    oscClick.stop(now + 0.026);
  }

  // 王手時の上品な拍子木風アクセント
  function playCheck() {
    if (!enabled) return;
    const audio = ensureContext();
    if (!audio) return;

    const now = audio.currentTime + 0.06;
    const osc = audio.createOscillator();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(880, now);
    osc.frequency.exponentialRampToValueAtTime(660, now + 0.12);

    const g = audio.createGain();
    g.gain.setValueAtTime(0.12, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.14);

    osc.connect(g);
    g.connect(audio.destination);
    osc.start(now);
    osc.stop(now + 0.15);
  }

  // 終局時の控えめな和風チャイム
  function playGameEnd(result) {
    if (!enabled) return;
    const audio = ensureContext();
    if (!audio) return;

    const notes =
      result === "win"
        ? [523.25, 659.25, 783.99, 1046.5]
        : result === "draw"
          ? [523.25, 587.33, 523.25]
          : [440, 392, 329.63];

    const start = audio.currentTime + 0.08;
    notes.forEach((freq, idx) => {
      const t = start + idx * 0.11;
      const osc = audio.createOscillator();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, t);

      const g = audio.createGain();
      g.gain.setValueAtTime(0.001, t);
      g.gain.linearRampToValueAtTime(0.11, t + 0.015);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.35);

      osc.connect(g);
      g.connect(audio.destination);
      osc.start(t);
      osc.stop(t + 0.38);
    });
  }

  function isEnabled() {
    return enabled;
  }

  function setEnabled(val) {
    enabled = !!val;
    try {
      localStorage.setItem(STORAGE_KEY, enabled ? "1" : "0");
    } catch (e) {}
    return enabled;
  }

  function toggle() {
    const next = setEnabled(!enabled);
    if (next) playMove({});
    return next;
  }

  root.ShogiSound = {
    playMove,
    playCheck,
    playGameEnd,
    isEnabled,
    setEnabled,
    toggle,
  };
})(window);
