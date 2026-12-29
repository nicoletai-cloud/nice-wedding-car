// ==UserScript==
// @name         好好禮車 LINE 後台登入偵測 (nwc-oa-heartbeat)
// @namespace    niceweddingcar
// @version      1.2
// @description  chat.line.biz 有登入時, 每 3 分鐘通知系統「後台還登入著」; 機器人要接話前, 查這位客人的對話有沒有剛被真人手動回過, 有就請機器人不要插話。
// @match        https://chat.line.biz/*
// @match        https://nicoletai-cloud.github.io/nice-wedding-car/*
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @connect      script.google.com
// @connect      script.googleusercontent.com
// @run-at       document-idle
// @downloadURL  none
// ==/UserScript==
/* 2026-12-21 nTai 選「監控登出 + 立刻通知」(nwc-gas PR #97 oaWatch_)。
 * 2026-12-29 1.2: 加回「真人剛回過, 機器人不插話」(tools/oa-human-scan)。
 * 系統網址和金鑰不寫在這個檔案: 打開機場派車工具 (nice-wedding-car) 時, 從那個頁面已存的設定自動抄一份到 Tampermonkey 裡。
 * 只讀 LINE 後台, 不傳訊息、不標已讀。回報給系統的只有客人代號和時間, 沒有對話內容。 */
(function () {
  'use strict';
  if (location.host === 'nicoletai-cloud.github.io') {
    const u = localStorage.getItem('hhlc_bot_url'), t = localStorage.getItem('hhlc_bot_token');
    if (u && t && (GM_getValue('url') !== u || GM_getValue('token') !== t)) { GM_setValue('url', u); GM_setValue('token', t); console.log('[nwc-oa] 已取得系統設定'); }
    return;
  }
  const OA_NAME = '好好禮車', LIST_MS = 5000, PEND_MS = 2500, ACTIVE_MS = 75000, BEAT_MS = 180000;
  let botId = '', okAt = 0, listAt = 0, pendAt = 0, beatAt = 0, seenRecv = 0, activeTo = 0, backoff = 0, busy = false, lastKey = '';

  const line = path => fetch(path, { credentials: 'same-origin' }).then(r => { if (!r.ok) throw new Error('LINE ' + r.status); return r.json(); });
  const gas = body => new Promise((res, rej) => {
    const url = GM_getValue('url'), token = GM_getValue('token');
    if (!url || !token) return rej(new Error('還沒有系統設定: 請在這個 Chrome 打開一次機場派車工具'));
    GM_xmlhttpRequest({ method: 'POST', url: url, timeout: 30000, headers: { 'Content-Type': 'text/plain;charset=utf-8' }, data: JSON.stringify(Object.assign({ token: token }, body)),
      onload: r => { try { res(JSON.parse(r.responseText)); } catch (e) { rej(new Error('系統回應 ' + r.status)); } }, onerror: () => rej(new Error('連不到系統')), ontimeout: () => rej(new Error('系統逾時')) });
  });
  const chats = async n => {
    if (!botId) { const b = ((await line('/api/v1/bots?noFilter=true&limit=1000')).list || []).find(x => x.name === OA_NAME); if (!b) throw new Error('找不到官方帳號 ' + OA_NAME); botId = b.botId; }
    const L = (await line('/api/v2/bots/' + botId + '/chats?folderType=ALL&limit=' + n)).list || []; okAt = Date.now(); return L;
  };
  // 真人在手機或後台手動傳的才有 bizId; 機器人、自動回應、系統推播沒有
  const times = ev => ({
    humanAt: Math.max(0, ...ev.filter(e => e.type === 'messageSent' && e.bizId).map(e => e.timestamp)),
    custAt: Math.max(0, ...ev.filter(e => e.type === 'message').map(e => e.timestamp)),
  });
  // 後台的聊天代號和系統的客人代號不一樣: 用 名稱相同 + 那一刻真的有客人訊息 認人, 認不出來就不回報
  async function look(o, L) {
    const c0 = L.filter(c => (o.chat ? c.chatId === o.chat : (c.profile || {}).name === o.name && c.lastReceivedAt >= o.last - 5000));
    for (const c of c0.slice(0, 3)) {
      const ev = (await line('/api/v3/bots/' + botId + '/chats/' + c.chatId + '/messages')).list || [];
      if (ev.some(e => e.type === 'message' && Math.abs(e.timestamp - o.last) < 3000)) return Object.assign({ uid: o.uid, chat: c.chatId }, times(ev));
    }
    return null;
  }
  async function pend() {
    const L = ((await gas({ action: 'oaPend' })) || {}).list || []; if (!L.length) return;
    const key = JSON.stringify(L); if (key === lastKey) return; lastKey = key;
    const list = []; const cs = await chats(25);
    for (const o of L) { try { const r = await look(o, cs); if (r) list.push(r); } catch (e) { console.warn('[nwc-oa]', e.message); } }
    await gas({ action: 'oaHuman', scan: 1, pend: 1, list: list });
    console.log('[nwc-oa] 查了 ' + L.length + ' 位, 認出 ' + list.length + ' 位');
  }
  async function tick() {
    const now = Date.now(); if (busy || now < backoff) return; busy = true;
    try {
      if (now - listAt >= LIST_MS) {
        listAt = now; const r = Math.max(0, ...(await chats(10)).map(c => c.lastReceivedAt || 0));
        if (r > seenRecv) { if (now - r < ACTIVE_MS) activeTo = now + ACTIVE_MS; seenRecv = r; }   // 有客人傳新訊息, 接下來 75 秒才問系統要不要查
      }
      if (now < activeTo && now - pendAt >= PEND_MS) { pendAt = now; await pend(); }
      if (now - beatAt >= BEAT_MS && now - okAt < 30000) { beatAt = now; await gas({ action: 'oaHuman', scan: 1, list: [{ beat: 1 }] }); console.log('[nwc-oa] 回報 ok'); }
    } catch (e) { console.warn('[nwc-oa]', e.message); if (/^LINE|JSON|fetch/i.test(e.message)) backoff = Date.now() + 60000; }   // 登出或 LINE 暫時不給讀: 1 分鐘後再試
    busy = false;
  }
  // 分頁在背景時 Chrome 會把計時器降到 1 分鐘一次, 放在 Worker 裡不受影響; 同時開很多分頁只有一個在跑
  navigator.locks.request('nwc-oa', () => new Promise(() => {
    const w = new Worker(URL.createObjectURL(new Blob(['setInterval(() => postMessage(1), 1000)'], { type: 'text/javascript' })));
    w.onmessage = tick;
  }));
})();
