/**
 * ai-worker.js — 将棋AI探索をバックグラウンドスレッドで実行する Web Worker
 */
/* global importScripts, ShogiEngine, ShogiAI */
"use strict";

importScripts("./shogi-engine.js", "./shogi-ai.js");

self.onmessage = function (e) {
  const data = e.data;
  if (!data || data.type !== "search") return;

  try {
    const pos = {
      board: new Uint8Array(data.pos.board),
      hands: [new Uint8Array(data.pos.hands[0]), new Uint8Array(data.pos.hands[1])],
      turn: data.pos.turn,
      kingSq: [data.pos.kingSq[0], data.pos.kingSq[1]],
      ply: data.pos.ply,
      hashLo: data.pos.hashLo,
      hashHi: data.pos.hashHi,
    };

    const result = ShogiAI.findBestMove(pos, data.level, data.options || {});
    self.postMessage({
      type: "result",
      requestId: data.requestId,
      result,
    });
  } catch (err) {
    self.postMessage({
      type: "error",
      requestId: data.requestId,
      message: err && err.message ? err.message : String(err),
    });
  }
};
