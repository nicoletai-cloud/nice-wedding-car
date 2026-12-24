'use strict';
// 離線測試, 全部是假資料。執行: node tools/tt2768-sync/test.cjs
const assert = require('assert'), { plan, putBody } = require('./nwc-tt2768-sync.user.js');
const T = s => Date.parse(s + ':00+08:00'), now = T('2030-01-01T09:00'); let n = 0;
const ok = (name, f) => { f(); n++; console.log('OK ' + name); };
const wed = (o) => Object.assign({ no: '20300110TP01', title: '禮車-臺北測試區（主禮車）', start: T('2030-01-10T07:40'), end: T('2030-01-10T12:00'), gather: '07:40', text: '內容 A' }, o);
const air = (o) => Object.assign({ code: 'TST1', title: '新北送機－測試客', start: T('2030-01-05T17:30'), end: T('2030-01-05T18:30'), label: 3, note: '單號：TST1' }, o);
let id = 0;
const ev = (o) => Object.assign({ uuid: 'e' + (++id), title: '行程', all_day: false, start_at: T('2030-01-10T07:40'), end_at: T('2030-01-10T12:00'), start_timezone: 'Asia/Shanghai', end_timezone: 'Asia/Shanghai', label_id: 6, note: '', alerts: [10], attendees: [7], recurrences: [], attachment: {}, category: 1, deactivated_at: null }, o);
const W = '〔單號 20300110TP01｜系統同步〕', A = '〔機場單 TST1｜系統同步〕';
const applied = (r) => { const s = r.store; r.ops.forEach(o => { if (o.store) s.seen[o.key] = o.store; }); return s; };
const evOf = (o) => ev({ title: o.body.title, start_at: o.body.start_at, end_at: o.body.end_at, note: o.body.note, label_id: o.body.label_id });

ok('沒有的單: 禮車、機場各新增一筆, 標籤和標記正確', () => {
  const r = plan([wed()], [air()], [], {}, now); assert.deepStrictEqual(r.ops.map(o => o.type), ['create', 'create']);
  assert.strictEqual(r.ops[0].body.title, '禮車-台北測試區（主禮車）'); assert.strictEqual(r.ops[0].body.label_id, 6);
  assert.ok(r.ops[0].body.note.endsWith(W) && r.ops[0].body.note.startsWith('集合時間：07:40')); assert.ok(r.ops[1].body.note.endsWith(A));
});
ok('新增後再跑: 不重複新增、不更新', () => {
  const r = plan([wed()], [air()], [], {}, now), s = applied(r); assert.strictEqual(plan([wed()], [air()], r.ops.map(evOf), s, now).ops.length, 0);
});
ok('新增成功但沒記錄到: 靠標記認出, 不重複', () => {
  const r = plan([wed()], [air()], [], {}, now); assert.strictEqual(plan([wed()], [air()], r.ops.map(evOf), {}, now).ops.length, 0);
});
ok('手動補的行程第一次只記錄; 系統改日期後才移動, 不動沒變的內容', () => {
  const e = ev({ note: '手動內容\n' + W }), r1 = plan([wed()], [], [e], {}, now); assert.strictEqual(r1.ops.length, 0);
  const r2 = plan([wed({ start: T('2030-01-11T07:40'), end: T('2030-01-11T12:00') })], [], [e], r1.store, now);
  assert.deepStrictEqual(Object.keys(r2.ops[0].patch).sort(), ['end_at', 'start_at']);
});
ok('派車單發出後換成完整內容, 標記下面的手動備註保留', () => {
  const e = ev({ note: '舊\n\n' + W + '\n我的備註' }), r1 = plan([wed()], [], [e], {}, now), r2 = plan([wed({ text: '完整派車單' })], [], [e], r1.store, now);
  assert.ok(/完整派車單/.test(r2.ops[0].patch.note)); assert.ok(r2.ops[0].patch.note.endsWith(W + '\n我的備註')); assert.ok(!('start_at' in r2.ops[0].patch));
});
ok('分段行程 (#2): 只更新內容, 時間不動並提醒', () => {
  const E = [ev({ note: W }), ev({ note: '〔單號 20300110TP01#2｜系統同步〕', start_at: T('2030-01-10T16:10') })], r1 = plan([wed()], [], E, {}, now);
  const r2 = plan([wed({ text: '新', start: T('2030-01-10T15:00') })], [], E, r1.store, now);
  assert.strictEqual(r2.ops.length, 2); assert.ok(r2.ops.every(o => !('start_at' in o.patch) && !('title' in o.patch))); assert.ok(r2.ops[1].patch.note.includes('#2｜')); assert.ok(r2.warn.some(w => /分段/.test(w)));
});
ok('機場改派: 加【已改派】不刪除; 重複跑不再加; 派回來會拿掉', () => {
  const e = ev({ title: '新北送機－測試客', note: A, start_at: T('2030-01-05T17:30'), end_at: T('2030-01-05T18:30') }), g = plan([], [{ code: 'TST1', gone: true }], [e], {}, now);
  assert.strictEqual(g.ops[0].patch.title, '【已改派】新北送機－測試客'); const e2 = Object.assign({}, e, g.ops[0].patch);
  assert.strictEqual(plan([], [{ code: 'TST1', gone: true }], [e2], {}, now).ops.length, 0);
  assert.strictEqual(plan([], [air()], [e2], {}, now).ops[0].patch.title, '新北送機－測試客');
});
ok('禮車改派: 連續兩輪不見才標; 系統回空的不算', () => {
  const e = ev({ note: W }), other = wed({ no: '20300120TP01', start: T('2030-01-20T07:40'), end: T('2030-01-20T12:00') }), e3 = ev({ note: '〔單號 20300120TP01｜系統同步〕', start_at: other.start });
  const r0 = plan([], [], [e, e3], {}, now); assert.strictEqual(r0.ops.length, 0);
  const r1 = plan([other], [], [e, e3], r0.store, now); assert.strictEqual(r1.ops.length, 0);
  const rE = plan([], [], [e, e3], r1.store, now); assert.strictEqual(rE.ops.length, 0);
  const r2 = plan([other], [], [e, e3], rE.store, now); assert.deepStrictEqual(r2.ops.map(o => [o.type, o.uuid]), [['gone', e.uuid]]);
  const r3 = plan([other, wed()], [], [e, e3], r1.store, now); assert.strictEqual(r3.ops.length, 0); assert.deepStrictEqual(r3.store.miss, {});
});
ok('過去的行程不動', () => {
  const e = ev({ note: W, start_at: T('2029-12-20T07:40') }); assert.strictEqual(plan([wed({ no: 'X9999' })], [], [e], { miss: { '單號 20300110TP01': 5 } }, now).ops.filter(o => o.type === 'gone').length, 0);
});
ok('2768 已有同一位客人的手動行程: 不另外新增, 提醒', () => {
  const r = plan([], [air()], [ev({ title: '送機 測試客', start_at: T('2030-01-05T17:00') })], {}, now); assert.strictEqual(r.ops.length, 0); assert.strictEqual(r.warn.length, 1);
});
ok('已刪除的行程不算; 沒有標記的別人行程不會被改', () => {
  const r = plan([wed()], [], [ev({ note: W, deactivated_at: 1 }), ev({ title: '私人' })], {}, now); assert.deepStrictEqual(r.ops.map(o => o.type), ['create']);
});
ok('更新時沒改的欄位照原本送回', () => { const b = putBody(ev({ title: 'A' }), { note: 'N' }); assert.deepStrictEqual([b.title, b.alerts, b.attendees, b.note], ['A', [10], [7], 'N']); });
ok('檔案裡沒有網址金鑰', () => { const s = require('fs').readFileSync(__dirname + '/nwc-tt2768-sync.user.js', 'utf8'); assert.ok(!/macros\/s\/|AKfy|token:\s*['"]/.test(s)); });
console.log('全部通過 ' + n + ' 項');
