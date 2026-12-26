import { MARKETS, keyOf, rowsOf } from './core.js';

const FIELDS = {
  items: { sku: 'Артикул', name: 'Название', category: 'Категория', make: 'Производство, дней', ship: 'Доставка, дней', moq: 'Минимальная партия', step: 'Кратность', cost: 'Себестоимость, ₽' },
  daily: { date: 'Дата', sku: 'Артикул', mp: 'Площадка', sold: 'Продано', stock: 'Остаток на конец дня' },
  transit: { sku: 'Артикул', mp: 'Площадка', qty: 'Количество', sent: 'Отправлено', due: 'Ожидается', received: 'Принято' },
};
export const KINDS = { items: 'Артикулы', daily: 'Продажи и остатки', transit: 'Поставки' };
export const fieldsOf = (kind) => FIELDS[kind];
export const OPTIONAL = { items: ['name', 'category', 'ship', 'step', 'cost'], daily: [], transit: ['sent', 'received'] };
const GUESS = {
  date: /^дата|^день|date/, sku: /артикул|sku|код товара/, mp: /площад|маркетплейс|магазин|канал/, sold: /прода|заказ|sold/, stock: /остат|stock/,
  name: /назван|наимен|товар$/, category: /категор|группа/, make: /производ|изготов/, ship: /доставк|логист/, moq: /миним|moq/, step: /кратн|короб/, cost: /себестоим|цена|стоимость/,
  qty: /колич|кол-во|шт/, sent: /отправ|отгруж|дата заказа/, due: /ожида|приход|план/, received: /принят|получен|факт/,
};

const low = (v) => String(v ?? '').trim().toLowerCase();
export function autoMap(t) {
  const map = {}, used = new Set();
  for (const f of Object.keys(FIELDS[t.kind])) {
    let i = t.head.findIndex((h, k) => !used.has(k) && low(h) === low(FIELDS[t.kind][f]));
    if (i < 0) i = t.head.findIndex((h, k) => !used.has(k) && GUESS[f].test(low(h)));
    map[f] = i; if (i >= 0) used.add(i);
  }
  return map;
}
function kindOf(name, head) {
  const has = (re) => head.some((h) => re.test(low(h)));
  if (/поставк|в пути/.test(low(name)) || (has(GUESS.qty) && has(GUESS.due))) return 'transit';
  if (has(GUESS.stock) && has(GUESS.sold)) return 'daily';
  if (has(GUESS.moq) || has(GUESS.make)) return 'items';
  return null;
}

export function readBook(XLSX, wb) {
  const out = [];
  for (const name of wb.SheetNames) {
    const a = XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, raw: true, blankrows: true, defval: '' });
    // Над таблицей бывают заголовки отчёта, поэтому шапку ищем в первых десяти строках.
    for (let i = 0; i < Math.min(10, a.length); i++) {
      const kind = kindOf(name, a[i]);
      if (!kind || a[i].filter((x) => low(x)).length < 3 || !a[i].some((h) => GUESS.sku.test(low(h)))) continue;
      const offset = wb.Sheets[name]['!ref'] ? XLSX.utils.decode_range(wb.Sheets[name]['!ref']).s.r : 0;
      out.push({ name, kind, head: a[i].map((x) => String(x ?? '').trim()), body: a.slice(i + 1), first: offset + i + 2 }); break;
    }
  }
  const order = ['items', 'daily', 'transit'];
  return out.sort((x, y) => order.indexOf(x.kind) - order.indexOf(y.kind));
}

function number(v) {
  if (typeof v === 'number') return v;
  const s = String(v ?? '').replace(/[\s\u00a0\u202f]/g, '').replace(',', '.');
  return s === '' || !/^-?\d+(\.\d+)?$/.test(s) ? NaN : Number(s);
}
function date(v) {
  if (typeof v === 'number') return v > 20000 && v < 80000 ? Math.floor(v) - 25569 : NaN; // дата Excel
  const s = String(v ?? '').trim();
  let m = s.match(/^(\d{4})-(\d\d?)-(\d\d?)/); if (!m) { m = s.match(/^(\d\d?)[./](\d\d?)[./](\d{4})/); if (m) m = [0, m[3], m[2], m[1]]; }
  if (!m) return NaN;
  const t = new Date(Date.UTC(+m[1], m[2] - 1, +m[3]));
  return t.getUTCMonth() === m[2] - 1 && t.getUTCDate() === +m[3] ? t / 864e5 : NaN;
}
function place(v) {
  const s = low(v);
  return /^(ozon|озон)/.test(s) ? MARKETS[0] : /^(wb|wildberries|вб|вайлдберриз)/.test(s) ? MARKETS[1] : null;
}

// map[поле] = номер столбца, -1 (нет) или '=Ozon', если весь файл с одной площадки.
export function parseTable(t, map, known) {
  const rows = [], errors = [], seen = new Map();
  t.body.forEach((line, i) => {
    if (!line.some((x) => String(x ?? '').trim() !== '')) return;
    const get = (f) => (typeof map[f] === 'string' ? map[f].slice(1) : map[f] >= 0 ? line[map[f]] : ''), bad = [];
    const num = (f, { min = 0, whole = true, def } = {}) => { const raw = get(f); if (def !== undefined && String(raw).trim() === '') return def; const n = number(raw); if (Number.isNaN(n)) bad.push(`«${FIELDS[t.kind][f]}»: нужно число`); else if (n < min) bad.push(`«${FIELDS[t.kind][f]}»: не меньше ${min}`); else if (whole && !Number.isInteger(n)) bad.push(`«${FIELDS[t.kind][f]}»: нужно целое число`); return n; };
    const dt = (f, empty) => { const raw = get(f); if (empty && String(raw).trim() === '') return null; const n = date(raw); if (Number.isNaN(n)) bad.push(`«${FIELDS[t.kind][f]}»: не похоже на дату`); return n; };
    const sku = String(get('sku')).trim(); let r, key;
    if (!sku) bad.push('Нет артикула'); else if (t.kind !== 'items' && !known.has(sku)) bad.push(`Артикула ${sku} нет в списке`);
    if (t.kind === 'items') { r = { sku, name: String(get('name')).trim() || sku, category: String(get('category')).trim() || 'Без категории', make: num('make'), ship: num('ship', { def: 0 }), step: num('step', { min: 1, def: 1 }), moq: num('moq', { min: 1 }), cost: num('cost', { whole: false, def: 0 }) }; key = sku; }
    else {
      const mp = place(get('mp')); if (!mp) bad.push('Площадка: нужен Ozon или Wildberries');
      if (t.kind === 'daily') { r = { date: dt('date'), sku, mp, sold: num('sold'), stock: num('stock') }; key = `${r.date}|${keyOf(sku, mp)}`; }
      else { r = { sku, mp, qty: num('qty', { min: 1 }), sent: dt('sent', true), due: dt('due'), received: dt('received', true) }; key = null; }
    }
    if (!bad.length && key && seen.has(key)) bad.push(`Повтор строки ${seen.get(key)}`);
    if (bad.length) errors.push({ row: t.first + i, text: bad.join('. ') });
    else { if (key) seen.set(key, t.first + i); rows.push(r); }
  });
  return { rows, errors };
}

const cell = (d) => (d === null || d === undefined ? null : { t: 'n', v: d + 25569, z: 'dd.mm.yyyy' });
function sheet(XLSX, aoa, widths) { const ws = XLSX.utils.aoa_to_sheet(aoa); ws['!cols'] = widths.map((wch) => ({ wch })); ws['!autofilter'] = { ref: ws['!ref'] }; return ws; }

export function makeTemplate(XLSX, data) {
  const wb = XLSX.utils.book_new(), put = (kind, rows, w) => XLSX.utils.book_append_sheet(wb, sheet(XLSX, [Object.values(FIELDS[kind]), ...rows], w), KINDS[kind]);
  put('items', data.items.map((i) => [i.sku, i.name, i.category, i.make, i.ship, i.moq, i.step, i.cost]), [10, 24, 14, 20, 16, 20, 12, 18]);
  put('daily', rowsOf(data).map((r) => [cell(r.date), r.sku, r.mp, r.sold, r.stock]), [12, 10, 14, 10, 22]);
  put('transit', data.transit.map((t) => [t.sku, t.mp, t.qty, cell(t.sent), cell(t.due), cell(t.received)]), [10, 14, 12, 12, 12, 12]);
  return wb;
}

export function makeReport(XLSX, plan) {
  const status = { today: 'Запустить сегодня', soon: 'В ближайшие 14 дней', later: 'Позже', none: 'Не требуется' };
  const head = ['Артикул', 'Название', 'Решение', 'Дата риска', 'Дата запуска', 'Партия, шт', 'Почему', 'Остаток Ozon', 'Остаток Wildberries', 'В пути', 'Спрос в день', 'Производство и доставка, дней', 'Минимальная партия', 'Излишек, шт', 'Излишек, ₽', 'Примечания'];
  const rows = plan.map((r) => [r.sku, r.name, status[r.group], cell(r.risk), cell(r.start), r.batch || null, r.why, ...MARKETS.map((m) => r.markets.find((x) => x.mp === m)?.stock ?? null), r.inWay, Math.round(r.perDay * 10) / 10, r.total, r.moq, r.excess, r.excessMoney, r.notes.join(' ')]);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, sheet(XLSX, [head, ...rows], [10, 24, 22, 12, 13, 11, 90, 13, 19, 9, 13, 28, 20, 12, 12, 60]), 'План производства');
  return wb;
}
