import test from 'node:test';
import assert from 'node:assert/strict';
import { day, ru, buildSeries, dayState, plan, planItem, check, backtest, asOf, lastDay, seasons, keyOf, setMarkets } from '../plan/core.js';
import { demoData, rng } from '../plan/demo-data.js';

const D = day('2026-06-30');
const item = { sku: 'A', name: 'A', category: 'К', make: 18, ship: 7, moq: 10, step: 10, cost: 100 };
// Ровные продажи по q в день на обеих площадках.
function flat({ n = 120, q = 2, stock = 100, edit = () => {}, transit = [], items = [item] } = {}) {
  const rows = []; for (let i = 0; i < n; i++) for (const mp of ['Ozon', 'Wildberries']) { const r = { date: D - n + 1 + i, sku: 'A', mp, sold: q, stock }; edit(r, n - 1 - i); if (!r.skip) rows.push(r); }
  return { items, series: buildSeries(rows), transit };
}
const one = (d, o) => plan(d, D, o)[0];

test('пять состояний дня различаются', () => {
  const s = buildSeries([[1, 3, 5], [2, 0, 5], [3, 5, 0], [4, 0, 0], [6, 1, 9]].map(([date, sold, stock]) => ({ date, sold, stock, sku: 'A', mp: 'Ozon' }))).get('A|Ozon');
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6].map((d) => dayState(s, d)), ['before', 'sales', 'quiet', 'partial', 'out', 'gap', 'sales']);
});

test('дни без товара не занижают спрос, дни без спроса занижают', () => {
  const base = one(flat()).perDay; assert.ok(Math.abs(base - 4) < 1e-9);
  const out = one(flat({ edit: (r, back) => { if (back > 5 && back < 26) { r.sold = 0; r.stock = 0; } } })).perDay; assert.ok(Math.abs(out - 4) < 1e-9);
  const quiet = one(flat({ edit: (r, back) => { if (back > 5 && back < 26) r.sold = 0; } })).perDay; assert.ok(quiet < 3);
  const gap = one(flat({ edit: (r, back) => { if (back > 5 && back < 26) r.skip = true; } })).perDay; assert.ok(Math.abs(gap - 4) < 1e-9);
});

test('потерянные продажи: дни без товара на спрос', () => {
  const m = one(flat({ edit: (r, back) => { if (back > 5 && back < 16) { r.sold = 0; r.stock = 0; } } })).markets[0]; assert.equal(m.out, 10); assert.ok(Math.abs(m.lost - 20) < 1e-9);
});

test('дата риска, запуск и партия сходятся с расчётом вручную', () => {
  // 100 шт. по 2 в день, запас 10 дней = 20 шт. Ниже 20 остаток станет на 41-й день.
  const r = one(flat()); assert.equal(r.risk, D + 41); assert.equal(r.start, D + 41 - 25); assert.equal(r.markets[0].runOut, D + 50);
  // К приходу на каждой площадке 18 шт., нужно 55 дней × 2 = 110. Не хватает 92 + 92 = 184, кратность 10.
  assert.equal(r.need, 184); assert.equal(r.batch, 190); assert.match(r.why, /кратности 10/);
});

test('минимальная партия действует и объяснена', () => {
  const r = one(flat({ items: [{ ...item, moq: 500, step: 100 }] })); assert.equal(r.batch, 500); assert.match(r.why, /минимальная партия 500/);
});

test('поставка в пути сдвигает риск, просроченная отмечена', () => {
  const t = (due) => [{ sku: 'A', mp: 'Ozon', qty: 60, sent: D - 20, due, received: null }, { sku: 'A', mp: 'Wildberries', qty: 60, sent: D - 20, due, received: null }];
  assert.equal(one(flat({ transit: t(D + 10) })).risk, D + 71);
  const late = one(flat({ transit: t(D - 3) })); assert.equal(late.risk, D + 71); assert.match(late.notes.join(), /ещё не принята/);
  assert.equal(one(flat({ transit: t(D - 3).map((x) => ({ ...x, received: D - 2 })) })).risk, D + 41);
});

test('просадку, которую закроет поставка в пути, за срочный запуск не выдаём', () => {
  // Остаток 10 кончится через 5 дней, через 8 дней придёт 400 шт. Новая партия придёт только через 25.
  const t = ['Ozon', 'Wildberries'].map((mp) => ({ sku: 'A', mp, qty: 400, sent: D - 5, due: D + 8, received: null }));
  const r = one(flat({ stock: 10, transit: t })); assert.ok(r.risk > D + 150, String(r.risk - D)); assert.equal(r.group, 'later'); assert.match(r.notes.join(), /товара не будет/);
  assert.equal(one(flat({ stock: 10 })).group, 'today'); assert.equal(one(flat({ stock: 0, q: 2, edit: (x, b) => { x.stock = b ? 50 : 0; } })).markets[0].runOut, D);
});

test('излишек на одной площадке не прячет дефицит на другой', () => {
  const r = one(flat({ edit: (x) => { x.stock = x.mp === 'Ozon' ? 10 : 5000; } }));
  assert.equal(r.group, 'today'); assert.match(r.why, /На Ozon/); assert.equal(Math.round(r.markets[1].need), 0); assert.ok(r.excess > 4000);
});

test('повторная загрузка того же дня не удваивает продажи', () => {
  const a = [{ date: 5, sku: 'A', mp: 'Ozon', sold: 3, stock: 9 }]; assert.equal(buildSeries([...a, ...a]).get('A|Ozon').sold[0], 3);
});

test('без продаж запуск не предлагается', () => { const r = one(flat({ q: 0 })); assert.equal(r.group, 'none'); assert.equal(r.batch, 0); });

const demo = demoData();
test('демо: 50 артикулов, у каждого заполнены дата, партия и причина', () => {
  const p = plan(demo); assert.equal(p.length, 50);
  for (const r of p) { assert.ok(r.why); if (r.risk) { assert.ok(r.batch >= r.moq && r.batch >= r.need && r.batch % r.step === 0, r.sku); assert.equal(r.start, r.risk - r.total); } }
});

test('будущее не влияет на прогноз', () => {
  const cut = lastDay(demo) - 60, noise = rng(1), spoiled = structuredClone(demo);
  for (const s of spoiled.series.values()) for (let d = cut + 1; d < s.from + s.sold.length; d++) if (d >= s.from) { s.sold[d - s.from] = Math.floor(noise() * 999); s.stock[d - s.from] = Math.floor(noise() * 2); }
  spoiled.transit = spoiled.transit.filter((t) => t.sent <= cut).map((t) => (t.received > cut ? { ...t, received: null } : t)).concat({ sku: 'М-01', mp: 'Ozon', qty: 9999, sent: cut + 1, due: cut + 5, received: null });
  const pick = (x) => check(x, cut).map((r) => [r.sku, r.mp, r.seen, r.excess]);
  assert.deepEqual(pick(spoiled), pick(demo));
  const strip = (x) => plan(x, cut).map(({ sku, risk, start, batch, why }) => ({ sku, risk, start, batch, why })); assert.deepEqual(strip(spoiled), strip(demo));
});

test('сезонность восстанавливается из данных', () => {
  const m = seasons(asOf(demo, lastDay(demo))).get('Мангалы').months; assert.ok(m[4] / m[11] > 3, `${m.map((x) => x.toFixed(2))}`);
});

test('поставки без даты отправки в проверку на прошлом не попадают', () => {
  const d = flat({ transit: [{ sku: 'A', mp: 'Ozon', qty: 900, sent: null, due: D - 20, received: D - 20 }] }); assert.equal(asOf(d, D - 60).transit.length, 0); assert.equal(backtest(d, { horizon: 20 }).unknownTransit, 1);
});

test('проверка на прошлом считается', () => {
  const t = Date.now(), b = backtest(demo), p = plan(demo), c = {}; for (const r of p) c[r.group] = (c[r.group] ?? 0) + 1;
  console.log(b.total, b.byDate.map((x) => `${ru(x.D)} ${(x.model * 100).toFixed(0)}/${(x.simple * 100).toFixed(0)} миссы ${x.missed} ложные ${x.falseAlarm}`), c, Date.now() - t, 'мс'); console.log(p.slice(0, 3).map((r) => [r.sku, r.stock, r.inWay, r.why, r.batch]));
  assert.equal(b.byDate.length, 6); assert.ok(b.total.model > 0);
});

// ---- Excel ----
import { readFileSync } from 'node:fs';
import { readBook, makeTemplate, makeReport, autoMap, parseTable, channelsOf } from '../plan/excel.js';
import { rowsOf } from '../plan/core.js';
const XLSX = new Function(readFileSync(new URL('../plan/vendor/xlsx.full.min.js', import.meta.url), 'utf8') + ';return XLSX')();
const round = (wb) => XLSX.read(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }), { type: 'array' });

test('Excel: выгрузка и загрузка обратно дают те же данные', () => {
  const small = { items: demo.items, series: new Map([...demo.series].map(([k, s]) => [k, { ...s, from: s.from + s.sold.length - 40, sold: s.sold.slice(-40), stock: s.stock.slice(-40) }])), transit: demo.transit.slice(-60) };
  const tables = readBook(XLSX, round(makeTemplate(XLSX, small))); assert.deepEqual(tables.map((t) => t.kind), ['items', 'daily', 'transit']);
  const known = new Set(small.items.map((i) => i.sku)), res = Object.fromEntries(tables.map((t) => [t.kind, parseTable(t, autoMap(t), known)]));
  for (const r of Object.values(res)) assert.deepEqual(r.errors, []);
  assert.deepEqual(res.items.rows, small.items); assert.deepEqual(res.transit.rows, small.transit); assert.deepEqual(res.daily.rows, rowsOf(small));
});

test('Excel: ошибки названы по строкам, хорошие строки приняты', () => {
  const t = { kind: 'daily', name: 'x', head: ['Дата', 'Артикул продавца', 'Маркетплейс', 'Продано, шт', 'Остаток на конец дня'], first: 2, body: [['25.12.2026', 'A', 'озон', '1 234', '5,0'], ['2026-12-25', 'Z', 'WB', 1, 1], ['31.02.2026', 'A', 'WB', 1, 1], ['25.12.2026', 'A', 'WB', -1, 1], ['25.12.2026', 'A', 'Ozon', 7, 7], [], ['26.12.2026', 'A', 'Авито', 1, 1], ['26.12.2026', 'A', 'WB', '', 4]] };
  const r = parseTable(t, autoMap(t), new Set(['A']));
  assert.deepEqual(r.rows, [{ date: day('2026-12-25'), sku: 'A', mp: 'Ozon', sold: 1234, stock: 5 }]);
  assert.deepEqual(r.errors.map((e) => e.row), [3, 4, 5, 6, 8, 9]);
});

test('Excel: отчёт содержит даты, партию и причину, текст не становится формулой', () => {
  const p = plan(demo); p[0].name = '=1+1'; const wb = round(makeReport(XLSX, p)); const a = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: false });
  assert.equal(a.length, 51); assert.ok(a[0].includes('Партия, шт')); assert.ok(!wb.Sheets[wb.SheetNames[0]].B2.f); assert.equal(a[1][1], '=1+1');
});

test('формат заказчика: каналы А и Б, остаток на начало и на конец, поставка в строке артикула', () => {
  const serial = (s) => day(s) + 25569, H = ['Дата', 'Канал', 'Артикул', 'Продажи, шт.', 'Остаток на начало', 'Поступило за день', 'Остаток на конец'];
  const hist = []; for (const mp of ['А', 'Б']) { let left = mp === 'А' ? 7 : 40; for (let i = 0; i < 14; i++) { const sold = Math.min(2, left); hist.push([serial('2026-10-01') + i, mp, 'K-1', sold, left, 0, left - sold]); left -= sold; } }
  const par = [['K-1', 4, 20, 20, '2026-10-18', 'А'], ['K-2', 5, 30, 0, '', '']];
  const sheets = { История: [['Условные данные'], H, ...hist], Параметры: [['Условные данные'], ['Артикул', 'Срок производства', 'Мин. партия', 'В пути, шт.', 'Дата прибытия', 'Канал'], ...par] };
  const X = { utils: { sheet_to_json: (s) => s.a, decode_range: () => ({ s: { r: 0 } }) } }, wb = { SheetNames: Object.keys(sheets), Sheets: Object.fromEntries(Object.entries(sheets).map(([k, a]) => [k, { a, '!ref': 'A1' }])) };
  const T = readBook(X, wb); for (const t of T) t.map = autoMap(t);
  assert.deepEqual(T.map((t) => t.kind), ['items', 'daily', 'transit']); assert.equal(T[1].head[T[1].map.stock], 'Остаток на конец');
  const mk = channelsOf(T); assert.deepEqual(mk, ['А', 'Б']);
  const known = new Set(['K-1', 'K-2']), [i, d, t] = T.map((x) => parseTable(x, x.map, known, mk));
  assert.deepEqual([i, d, t].map((x) => [x.rows.length, x.errors.length]), [[2, 0], [28, 0], [1, 0]]);
  setMarkets(mk);
  try {
    const r = plan({ items: i.rows, series: buildSeries(d.rows), transit: t.rows }).find((x) => x.sku === 'K-1'), a = r.markets[0];
    assert.equal(a.mp, 'А'); assert.equal(Math.round(a.level * 100) / 100, 2, 'неполный день не занижает спрос'); assert.equal(a.out, 10); assert.equal(a.usableDays, 3); assert.equal(a.inWay, 20);
    assert.equal(r.group, 'today'); assert.ok(r.batch >= 20);
  } finally { setMarkets(); }
});
