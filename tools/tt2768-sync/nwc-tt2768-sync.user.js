// ==UserScript==
// @name         好好禮車 2768 行程自動同步 (nwc-tt2768-sync)
// @namespace    niceweddingcar
// @version      1.1
// @description  2768 的機場單和禮車單, 每 10 分鐘自動新增／更新到 TimeTree 2768。安裝後先是「只預覽」, 按「啟用」才會寫入。
// @match        https://timetreeapp.com/*
// @match        https://nicoletai-cloud.github.io/nice-wedding-car/*
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @connect      script.google.com
// @connect      script.googleusercontent.com
// @updateURL    https://nicoletai-cloud.github.io/nice-wedding-car/tools/tt2768-sync/nwc-tt2768-sync.user.js
// @downloadURL  https://nicoletai-cloud.github.io/nice-wedding-car/tools/tt2768-sync/nwc-tt2768-sync.user.js
// @run-at       document-idle
// @noframes
// ==/UserScript==
/* 取代「好好禮車 2768 同步 (V)」: 舊版讀瀏覽器裡存的訂單, 派車系統沒打開就會過期; 這版每次直接問系統。
 * 資料來源是正式 Apps Script 原本就有的唯讀動作: ttTicket + ttJobs (禮車)、ttAirJobs (機場), 不用改 Apps Script。
 * 系統網址和金鑰不寫在這個檔案: 打開機場派車工具時, 從那個網站已存的設定抄一份到 Tampermonkey (機場派車工具或婚禮派車系統的設定都可以, 是同一組)。
 * 規則:
 * 1. 用備註裡的〔單號 X｜系統同步〕／〔機場單 X｜系統同步〕認行程, 沒有才新增。
 * 2. 第一次看到已經存在的行程只記錄, 不改 (保留手動補的內容); 之後系統那邊的時間或內容變了才更新。
 * 3. 改派或取消只在標題前加【已改派】, 不刪除。
 * 4. 〔…〕那行下面的文字是手動備註, 更新時會保留。 */
(function () {
  'use strict';
  const CAL = 85538428, TZ = 'Asia/Taipei', GONE = '【已改派】', EVERY = 10 * 60 * 1000, MAX_WRITES = 10, MISS_LIMIT = 2;
  const TAG_RE = /〔(單號|機場單) ([A-Za-z0-9-]+)(#\d+)?｜系統同步〕/;

  const hash = s => { let h = 5381; s = String(s); for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0; return h.toString(36) + '.' + s.length; };
  const tagOf = e => { const m = TAG_RE.exec(e.note || ''); return m ? { key: m[1] + ' ' + m[2], kind: m[1], id: m[2], part: m[3] || '' } : null; };
  const tagText = (key, part) => '〔' + key.replace(/^(\S+) (.*)$/, '$1 $2') + (part || '') + '｜系統同步〕';

  /** Apps Script 的兩種回傳 → 同一種格式 */
  function normalize(wed, air) {
    const items = [], gone = [];
    (wed || []).forEach(j => {
      if (!j.no || !j.start || !j.end) return;
      const text = String(j.text || '').trim();
      items.push({ key: '單號 ' + j.no, title: String(j.title || '').replace(/臺/g, '台').replace('禮車-（', '禮車（').replace('（）', ''),
        start: j.start, end: j.end, label: 6, body: '集合時間：' + j.gather + (text ? '\n\n' + text : ''), who: '' });
    });
    (air || []).forEach(j => {
      if (!j.code) return;
      if (j.gone) { gone.push('機場單 ' + j.code); return; }
      if (!j.start || !j.end) return;
      items.push({ key: '機場單 ' + j.code, title: j.title, start: j.start, end: j.end, label: j.label || 3, body: String(j.note || '').trim(), who: (/－(.+)$/.exec(j.title || '') || [])[1] || '' });
    });
    return { items: items, gone: gone };
  }

  /** 純計算: 比對系統資料與 2768 現況, 列出要做的事。不連網、不寫入。
   *  store = { 記錄: { [key]: { t: 時間雜湊, b: 內容雜湊 } }, miss: { [key]: 次數 } } */
  function plan(wed, air, events, store, now) {
    const S = { seen: Object.assign({}, (store || {}).seen), miss: {} }, ops = [], warn = [];
    const live = events.filter(e => !e.deactivated_at), by = {};
    live.forEach(e => { const t = tagOf(e); if (t) (by[t.key] = by[t.key] || []).push({ e: e, t: t }); });
    const N = normalize(wed, air), want = {};
    N.items.forEach(it => { if (it.end <= now) return; want[it.key] = it; });

    Object.keys(want).forEach(key => {
      const it = want[key], hit = by[key] || [], sig = { t: hash(it.start + '|' + it.end), b: hash(it.title + '|' + it.body) }, old = S.seen[key];
      const op = { key: key, store: sig };
      if (!hit.length) {
        const dup = live.find(e => !tagOf(e) && Math.abs(e.start_at - it.start) <= 3600000 && (it.who ? (e.title + (e.note || '')).indexOf(it.who) >= 0 : (e.note || '').indexOf(key.split(' ')[1]) >= 0));
        if (dup) { warn.push(key + '：2768 已有一筆手動行程「' + dup.title + '」, 沒有另外新增'); return; }
        ops.push(Object.assign(op, { type: 'create', title: it.title, start: it.start, body: {
          title: it.title, all_day: false, start_at: it.start, start_timezone: TZ, end_at: it.end, end_timezone: TZ, label_id: it.label,
          note: it.body + '\n\n' + tagText(key), category: 1, attendees: [], recurrences: [], alerts: [], attachment: { virtual_user_attendees: [] } } }));
        return;
      }
      const split = hit.length > 1 || hit.some(h => h.t.part), back = hit.filter(h => h.e.title.indexOf(GONE) === 0);
      const timeNew = !!old && old.t !== sig.t, bodyNew = !!old && old.b !== sig.b;
      hit.forEach(h => {
        const p = {}, e = h.e;
        if (timeNew && !split) { p.start_at = it.start; p.end_at = it.end; }
        if (bodyNew) {
          const tag = tagText(key, h.t.part), mine = String(e.note || '').split(tag).slice(1).join(tag);   // 標記那行下面 = 手動備註
          p.note = it.body + '\n\n' + tag + mine;
          if (!split) p.title = it.title;
        }
        if (back.indexOf(h) >= 0) p.title = p.title || e.title.slice(GONE.length);
        Object.keys(p).forEach(k => { if (p[k] === e[k]) delete p[k]; });
        if (Object.keys(p).length) ops.push({ key: key, type: 'update', uuid: e.uuid, title: p.title || e.title, start: p.start_at || e.start_at, patch: p, cur: e, store: sig });
      });
      if (split && timeNew) warn.push(key + '：系統時間有改, 但 2768 是分段行程, 時間請手動調整');
      if (!split && !timeNew && (hit[0].e.start_at !== it.start)) warn.push(key + '：2768 的開始時間和系統不同');
      if (!ops.some(o => o.key === key)) S.seen[key] = sig;
    });

    const mark = (key, h) => { if (h.e.start_at > now && h.e.title.indexOf(GONE) !== 0) ops.push({ key: key, type: 'gone', uuid: h.e.uuid, title: GONE + h.e.title, start: h.e.start_at, patch: { title: GONE + h.e.title }, cur: h.e }); };
    N.gone.forEach(key => { if (!want[key]) (by[key] || []).forEach(h => mark(key, h)); });
    // 禮車沒有明確的「改派」清單: 系統有回資料、而且連續兩輪都沒有這張單, 才標已改派
    if ((wed || []).length) Object.keys(by).forEach(key => {
      if (key.indexOf('單號 ') !== 0 || want[key] || !by[key].some(h => h.e.start_at > now && h.e.title.indexOf(GONE) !== 0)) return;
      const n = (((store || {}).miss || {})[key] || 0) + 1; S.miss[key] = n;
      if (n >= MISS_LIMIT) by[key].forEach(h => mark(key, h)); else warn.push(key + '：系統這輪沒有這張單, 下一輪還是沒有才標' + GONE);
    });
    else S.miss = Object.assign({}, (store || {}).miss);
    return { ops: ops, warn: warn, store: S };
  }

  /** 更新要帶的內容: 沒改的欄位照原本的送回去, 避免 TimeTree 清掉 */
  function putBody(cur, patch) {
    return Object.assign({ title: cur.title, all_day: !!cur.all_day, start_at: cur.start_at, start_timezone: cur.start_timezone, end_at: cur.end_at, end_timezone: cur.end_timezone,
      label_id: cur.label_id, note: cur.note, location: cur.location || undefined, category: cur.category || 1, attendees: cur.attendees || [], recurrences: cur.recurrences || [], alerts: cur.alerts || [], attachment: cur.attachment || {} }, patch);
  }

  if (typeof module !== 'undefined' && module.exports) { module.exports = { plan: plan, normalize: normalize, putBody: putBody, tagOf: tagOf }; return; }

  if (location.host === 'nicoletai-cloud.github.io') {
    let w = {}; try { w = JSON.parse(localStorage.getItem('nwcw_settings') || '{}') || {}; } catch (e) {}
    const u = localStorage.getItem('hhlc_bot_url') || String(w.driveUrl || '').trim(), t = localStorage.getItem('hhlc_bot_token') || String(w.driveKey || '').trim();
    if (u && t && (GM_getValue('url') !== u || GM_getValue('token') !== t)) { GM_setValue('url', u); GM_setValue('token', t); }
    return;
  }

  const gas = data => new Promise((ok, no) => GM_xmlhttpRequest({
    method: 'POST', url: GM_getValue('url'), headers: { 'Content-Type': 'text/plain;charset=utf-8' }, data: JSON.stringify(data), timeout: 90000,
    onload: r => { try { const j = JSON.parse(r.responseText); j && j.ok ? ok(j) : no(new Error('系統回覆: ' + ((j && j.error) || '不成功'))); } catch (e) { no(new Error('系統回覆不是資料 (' + r.status + ')')); } },
    onerror: () => no(new Error('連不到系統')), ontimeout: () => no(new Error('系統逾時')) }));
  const tt = async (method, path, body) => {
    const h = { 'X-TimeTreeA': 'web/2.1.0/zh-TW' };
    if (body) { h['Content-Type'] = 'application/json'; h['X-CSRF-Token'] = (document.querySelector('meta[name="csrf-token"]') || {}).content || ''; }
    const r = await fetch('/api/v1/calendar/' + CAL + path, { method: method, headers: h, credentials: 'include', body: body ? JSON.stringify(body) : undefined });
    if (!r.ok) throw new Error('TimeTree ' + method + ' 失敗 (' + r.status + ')');
    return r.json();
  };
  const readEvents = async () => {
    const all = {}; let since = '';
    for (let i = 0; i < 200; i++) {
      const j = await tt('GET', '/events/sync' + (since ? '?since=' + since : ''));
      (j.events || []).forEach(e => { all[e.uuid] = e; });
      if (!j.chunk) return Object.values(all);
      since = j.since;
    }
    throw new Error('TimeTree 行程讀不完');   // 沒讀完就不比對, 避免重複新增
  };

  /* ----- 右下角小面板 ----- */
  const box = document.createElement('div');
  box.style.cssText = 'position:fixed;right:12px;bottom:12px;z-index:99999;max-width:340px;max-height:50vh;overflow:auto;background:#fff;border:1px solid #ccc;border-radius:8px;padding:8px 10px;font:12px/1.5 sans-serif;color:#222;box-shadow:0 2px 8px rgba(0,0,0,.15)';
  const el = (tag, text) => { const x = document.createElement(tag); x.textContent = text; return x; };
  const when = ms => new Intl.DateTimeFormat('zh-TW', { timeZone: TZ, month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).format(ms);
  const NAME = { create: '新增', update: '更新', gone: '標已改派' };
  function show(status, res) {
    const on = !!GM_getValue('on');
    box.replaceChildren(el('b', '2768 自動同步' + (on ? '（已啟用）' : '（只預覽, 不寫入）')), el('div', status));
    if (res) {
      res.ops.forEach(o => box.append(el('div', (on ? '✓ ' : '將') + NAME[o.type] + ' ' + when(o.start) + ' ' + o.title)));
      if (!res.ops.length) box.append(el('div', '沒有要新增或更新的行程'));
      res.warn.forEach(w => box.append(el('div', '⚠️ ' + w)));
    }
    const b1 = el('button', on ? '停用' : '啟用'), b2 = el('button', '立即檢查');
    b1.onclick = () => { GM_setValue('on', !on); tick(); }; b2.onclick = () => tick(); b2.style.marginLeft = '6px';
    box.append(b1, b2);
  }

  async function run() {
    if (!GM_getValue('url') || !GM_getValue('token')) { show('還沒有系統設定: 請在這個 Chrome 打開一次機場派車工具, 再回來重新整理'); return; }
    show('檢查中…');
    const token = GM_getValue('token'), key = (await gas({ action: 'ttTicket', token: token })).key;
    const wed = (await gas({ action: 'ttJobs', key: key })).jobs || [], a = await gas({ action: 'ttAirJobs', token: token });
    const on = !!GM_getValue('on'), store = GM_getValue('store') || {};
    const res = plan(wed, a.jobs || [], await readEvents(), store, Date.now());
    if (!on) { show('預覽 ' + when(Date.now()) + (a.dup ? '（機場單 90 秒內查過, 這次略過）' : ''), res); return; }
    const S = res.store, todo = res.ops.slice(0, MAX_WRITES), failed = {};
    GM_setValue('store', S);
    for (const o of todo) {
      try {
        if (o.type === 'create') await tt('POST', '/event', o.body); else await tt('PUT', '/event/' + o.uuid, putBody(o.cur, o.patch));
        if (o.store && !failed[o.key]) S.seen[o.key] = o.store;
      } catch (e) { failed[o.key] = 1; delete S.seen[o.key]; if (store.seen && store.seen[o.key]) S.seen[o.key] = store.seen[o.key]; res.warn.push(o.key + '：' + e.message + ', 下一輪再試'); }
      GM_setValue('store', S);
    }
    if (res.ops.length > MAX_WRITES) res.warn.push('一次最多寫 ' + MAX_WRITES + ' 筆, 其餘下一輪再寫');
    show('上次同步 ' + when(Date.now()), { ops: todo.filter(o => !failed[o.key]), warn: res.warn });
  }
  // 同一個 Chrome 開好幾個 TimeTree 分頁時, 只讓一個分頁做
  const tick = () => navigator.locks.request('nwc-tt2768-sync', { ifAvailable: true }, async l => { if (!l) { show('另一個分頁正在同步'); return; } try { await run(); } catch (e) { show('⚠️ ' + e.message + ', 10 分鐘後再試'); } });
  document.body.append(box); show('準備中…');
  setTimeout(tick, 8000); setInterval(tick, EVERY);
})();
