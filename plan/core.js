// Расчёт: когда кончится товар, когда запускать производство и сколько делать.
// Дни считаются целыми числами от 1970-01-01, чтобы часовые пояса ничего не сдвигали.
export const day = (iso) => Math.round(Date.parse(iso + 'T00:00:00Z') / 864e5);
export const iso = (d) => new Date(d * 864e5).toISOString().slice(0, 10);
export const ru = (d) => iso(d).split('-').reverse().join('.');
const short = (d) => ru(d).slice(0, 5);
const monthOf = (d) => new Date(d * 864e5).getUTCMonth();

export const DEFAULT_MARKETS = ['Ozon', 'Wildberries'];
export const MARKETS = [...DEFAULT_MARKETS]; // каналы текущих данных: в чужом файле они могут называться «А» и «Б»
export const setMarkets = (names) => MARKETS.splice(0, MARKETS.length, ...(names?.length ? names : DEFAULT_MARKETS));
export const DEFAULTS = {
  safetyDays: 10,   // страховой запас, дней спроса
  coverDays: 45,    // на сколько дней хватает партии после прихода
  excessDays: 60,   // запас сверх этого срока считается излишком
};
const WINDOW = 56, HALF_LIFE = 21, HORIZON = 300;

export const plural = (n, a, b, c) => { const x = Math.abs(n) % 100, y = x % 10; return x > 10 && x < 20 ? c : y === 1 ? a : y > 1 && y < 5 ? b : c; };
const days = (n) => `${n} ${plural(n, 'день', 'дня', 'дней')}`;

/* Данные:
   items:   [{ sku, name, category, make, ship, moq, step, cost }]
   series:  Map 'sku|площадка' -> { sku, mp, from, sold: Float64Array, stock: Float64Array }, NaN = строки в выгрузке нет
   transit: [{ sku, mp, qty, sent, due, received }], sent и received могут быть null */
export const keyOf = (sku, mp) => `${sku}|${mp}`;

export function buildSeries(rows) {
  const span = new Map();
  for (const r of rows) {
    const k = keyOf(r.sku, r.mp), s = span.get(k);
    if (!s) span.set(k, { sku: r.sku, mp: r.mp, from: r.date, to: r.date }); else { s.from = Math.min(s.from, r.date); s.to = Math.max(s.to, r.date); }
  }
  const out = new Map();
  for (const [k, s] of span) out.set(k, { sku: s.sku, mp: s.mp, from: s.from, sold: new Float64Array(s.to - s.from + 1).fill(NaN), stock: new Float64Array(s.to - s.from + 1).fill(NaN) });
  // Запись по ключу «день + артикул + площадка» заменяет прежнюю, поэтому повторная загрузка не удваивает продажи.
  for (const r of rows) { const s = out.get(keyOf(r.sku, r.mp)); s.sold[r.date - s.from] = r.sold; s.stock[r.date - s.from] = r.stock; }
  return out;
}

export function rowsOf(data) {
  const out = [];
  for (const s of data.series.values()) s.sold.forEach((v, i) => { if (!Number.isNaN(v)) out.push({ date: s.from + i, sku: s.sku, mp: s.mp, sold: v, stock: s.stock[i] }); });
  return out;
}

export const lastDay = (data) => Math.max(...[...data.series.values()].map((s) => s.from + s.sold.length - 1));

// Состояние дня. Отличает «не покупали» от «нечего было купить» и от «нет выгрузки».
export function dayState(s, d) {
  const i = d - s.from;
  if (i < 0) return 'before';
  if (i >= s.sold.length || Number.isNaN(s.sold[i]) || Number.isNaN(s.stock[i])) return 'gap';
  const sold = s.sold[i], stock = s.stock[i];
  if (stock <= 0) return sold > 0 ? 'partial' : 'out';
  return sold > 0 ? 'sales' : 'quiet';
}
const usable = (st) => st === 'sales' || st === 'quiet';

// Всё, что было известно вечером дня D. Расчёт получает только этот срез.
export function asOf(data, D) {
  const series = new Map();
  for (const [k, s] of data.series) {
    const n = Math.min(s.sold.length, D - s.from + 1);
    if (n > 0) series.set(k, { ...s, sold: s.sold.slice(0, n), stock: s.stock.slice(0, n) });
  }
  const transit = data.transit.filter((t) => t.sent !== null && t.sent <= D).map((t) => ({ ...t, received: t.received !== null && t.received <= D ? t.received : null }));
  return { items: data.items, series, transit };
}

// Сезонность по категории: во сколько раз месяц отличается от среднего.
export function seasons(data) {
  const cat = new Map(data.items.map((i) => [i.sku, i.category]));
  const acc = new Map();
  for (const s of data.series.values()) {
    const years = Math.floor(s.sold.length / 365);
    if (!years) continue;
    const sold = new Float64Array(12), n = new Float64Array(12), end = s.from + s.sold.length - 1;
    for (let d = end - Math.min(years, 3) * 365 + 1; d <= end; d++) if (usable(dayState(s, d))) { const m = monthOf(d); sold[m] += s.sold[d - s.from]; n[m]++; }
    const rate = [...sold].map((v, m) => (n[m] >= 8 ? v / n[m] : null)), have = rate.filter((v) => v !== null);
    const mean = have.reduce((a, b) => a + b, 0) / have.length;
    if (have.length < 10 || !mean) continue;
    const c = cat.get(s.sku);
    if (!acc.has(c)) acc.set(c, { sum: new Float64Array(12), w: new Float64Array(12), years: 0 });
    const a = acc.get(c); a.years = Math.max(a.years, years);
    rate.forEach((v, m) => { if (v !== null) { a.sum[m] += v; a.w[m] += mean; } });
  }
  const out = new Map();
  for (const [c, a] of acc) {
    const raw = [...a.sum].map((v, m) => (a.w[m] ? v / a.w[m] : 1)), avg = raw.reduce((x, y) => x + y, 0) / 12;
    out.set(c, { months: raw.map((v) => Math.max(0.05, v / avg)), years: a.years });
  }
  return out;
}
// Внутри месяца коэффициент меняется плавно, без ступеньки первого числа.
function factor(season, d) {
  if (!season) return 1;
  const t = new Date(d * 864e5), y = t.getUTCFullYear(), m = t.getUTCMonth();
  const p = (t.getUTCDate() - 0.5) / new Date(Date.UTC(y, m + 1, 0)).getUTCDate() - 0.5;
  const a = season.months[m], b = season.months[(m + (p < 0 ? 11 : 1)) % 12];
  return a + (b - a) * Math.abs(p);
}

// Спрос в день без сезона: только дни, когда товар был весь день. Недавние дни весят больше.
function demandLevel(s, season, D) {
  const run = (window, half) => {
    let sold = 0, base = 0, n = 0;
    for (let d = Math.min(D, s.from + s.sold.length - 1); d > D - window && d >= s.from; d--) {
      if (!usable(dayState(s, d))) continue;
      const w = 0.5 ** ((D - d) / half);
      sold += w * s.sold[d - s.from]; base += w * factor(season, d); n++;
    }
    return { level: base ? sold / base : 0, n };
  };
  const near = run(WINDOW, HALF_LIFE);
  return near.n >= 14 ? near : run(365, 120);
}

function lastStock(s, D) {
  for (let d = Math.min(D, s.from + s.sold.length - 1); d >= s.from; d--) if (!Number.isNaN(s.stock[d - s.from])) return { stock: s.stock[d - s.from], date: d };
  return { stock: 0, date: null };
}

function market(data, item, mp, season, D, o) {
  const s = data.series.get(keyOf(item.sku, mp));
  if (!s) return null;
  const { level, n } = demandLevel(s, season, D), now = lastStock(s, D);
  const f = (d) => level * factor(season, d);
  const sum = (from, len) => { let x = 0; for (let i = 0; i < len; i++) x += f(from + i); return x; };
  const coming = data.transit.filter((t) => t.sku === item.sku && t.mp === mp && t.received === null)
    .map((t) => ({ qty: t.qty, due: t.due, at: Math.max(t.due, D + 1), late: t.due <= D }));
  const line = [now.stock]; let runOut = now.stock <= 0 ? D : null;
  // Просадка: отрезок, где запас ниже страхового и доходит до нуля. end — день, когда его закрыла поставка.
  const dips = []; let dip = null;
  let ahead = sum(D + 1, o.safetyDays);
  for (let i = 1; i <= HORIZON; i++) {
    const d = D + i;
    let x = line[i - 1] + coming.filter((t) => t.at === d).reduce((a, t) => a + t.qty, 0) - f(d);
    if (x <= 0) { x = 0; runOut ??= d; }
    line.push(x);
    ahead += f(d + o.safetyDays) - f(d);
    if (level > 0 && x < ahead) { dip ??= { mp, risk: d, runOut: now.stock <= 0 && i === 1 ? D : null, end: null }; if (x <= 0) dip.runOut ??= d; }
    else if (dip) { if (dip.runOut !== null) dips.push({ ...dip, end: d }); dip = null; }
  }
  if (dip?.runOut != null) dips.push(dip);
  let out = 0, lost = 0;
  for (let d = D - 89; d <= D; d++) if (dayState(s, d) === 'out') { out++; lost += f(d); }
  const inWay = coming.reduce((a, t) => a + t.qty, 0);
  return {
    mp, level, perDay: sum(D + 1, 14) / 14, stock: now.stock, stockDate: now.date, coming, inWay, line, runOut: level > 0 ? runOut : null, dips,
    out, lost, usableDays: n, history: D - s.from + 1, sum, excess: Math.max(0, now.stock + inWay - sum(D + 1, o.excessDays)),
  };
}

export function planItem(data, item, season, D, options = {}) {
  const o = { ...DEFAULTS, ...options }, total = item.make + item.ship;
  const markets = MARKETS.map((mp) => market(data, item, mp, season, D, o)).filter(Boolean);
  // Новая партия не успеет к просадке, которую раньше закроет поставка в пути. Такую показываем в примечании.
  const all = markets.flatMap((m) => m.dips).sort((a, b) => a.risk - b.risk);
  const arriveFor = (x) => Math.max(x.risk - total, D) + total;
  const first = all.find((x) => x.end === null || x.end > arriveFor(x));
  const covered = all.filter((x) => x.end !== null && x.end <= arriveFor(x) && (!first || x.risk < first.risk));
  const excess = Math.round(markets.reduce((a, m) => a + m.excess, 0));
  const base = {
    ...item, D, markets, total, excess, excessMoney: excess * item.cost,
    stock: markets.reduce((a, m) => a + m.stock, 0), inWay: markets.reduce((a, m) => a + m.inWay, 0), perDay: markets.reduce((a, m) => a + m.perDay, 0),
    notes: [...covered.map((x) => `${x.mp}: с ${short(x.runOut)} до ${short(x.end)} товара не будет. Поставка в пути придёт раньше, чем новая партия.`), ...notes(markets, season, D)],
  };
  if (!first) return { ...base, risk: null, start: null, batch: 0, need: 0, group: 'none', why: markets.some((m) => m.level > 0) ? 'Запаса и поставок хватает на весь расчётный срок.' : 'Продаж за последний год не было, запускать нечего.' };
  const risk = first.risk, start = risk - total;
  const arrive = Math.max(start, D) + total;
  // Излишек одной площадки не закрывает дефицит другой, поэтому потребность считается отдельно.
  for (const m of markets) {
    const have = m.line[arrive - D] ?? m.line.at(-1);
    const later = m.coming.filter((t) => t.at > arrive && t.at <= arrive + o.coverDays).reduce((a, t) => a + t.qty, 0);
    m.need = Math.max(0, m.sum(arrive + 1, o.coverDays + o.safetyDays) - have - later);
  }
  const need = Math.ceil(markets.reduce((a, m) => a + m.need, 0) - 1e-9);
  const batch = Math.ceil(Math.max(need, item.moq) / item.step) * item.step;
  const group = start <= D ? 'today' : start <= D + 14 ? 'soon' : 'later';
  const lateBy = D - start;
  const stop = first.runOut <= D ? `На ${first.mp} товара уже нет.` : `На ${first.mp} товар кончится ${short(first.runOut)}.`;
  const why = [
    stop, `С учётом запаса на ${days(o.safetyDays)} новая партия нужна к ${short(risk)}, производство и доставка ${days(total)}.`,
    lateBy > 0 ? `Запускать надо было ${short(start)}, опоздание ${days(lateBy)}.` : lateBy === 0 ? 'Запускать сегодня.' : `Запускать ${short(start)}.`,
    batch > need ? (need < item.moq ? `Нужно ${need} шт., но минимальная партия ${item.moq}.` : `Нужно ${need} шт., округлено до кратности ${item.step}.`) : '',
  ].filter(Boolean).join(' ');
  return { ...base, risk, start, arrive, batch, need, group, lateBy, why };
}

function notes(markets, season, D) {
  const n = [];
  if (!season) n.push('Меньше года истории в категории: сезонность не учтена.');
  else if (season.years < 2) n.push('Сезонность посчитана по одному году.');
  for (const m of markets) {
    if (m.history < 90) n.push(`${m.mp}: история ${days(m.history)}, оценка грубая.`);
    else if (m.usableDays < 14) n.push(`${m.mp}: мало дней с товаром, оценка грубая.`);
    if (m.stockDate !== null && D - m.stockDate > 1) n.push(`${m.mp}: последний остаток от ${ru(m.stockDate)}.`);
    for (const t of m.coming) if (t.late) n.push(`${m.mp}: поставка ${t.qty} шт. ждалась ${ru(t.due)} и ещё не принята.`);
  }
  return n;
}

export function plan(data, D = lastDay(data), options = {}) {
  const cut = asOf({ ...data, transit: data.transit.map((t) => ({ ...t, sent: t.sent ?? D })) }, D), se = seasons(cut), order = { today: 0, soon: 1, later: 2, none: 3 };
  return cut.items.map((i) => planItem(cut, i, se.get(i.category), D, options))
    .sort((a, b) => order[a.group] - order[b.group] || (a.start ?? 1e9) - (b.start ?? 1e9) || a.sku.localeCompare(b.sku));
}

// ---- Проверка на прошлом ----
// Расчёт видит только срез asOf(data, D). Факт используется лишь для сравнения после расчёта.
export function check(data, D, horizon = 60) {
  const known = asOf(data, D), se = seasons(known), rows = [];
  for (const item of data.items) for (const mp of MARKETS) {
    const m = known.series.has(keyOf(item.sku, mp)) && market(known, item, mp, se.get(item.category), D, DEFAULTS);
    if (!m) continue;
    const real = data.series.get(keyOf(item.sku, mp)), past = known.series.get(keyOf(item.sku, mp));
    let base = 0, bn = 0;
    for (let d = D - 29; d <= D; d++) { const i = d - past.from; if (i >= 0 && !Number.isNaN(past.sold[i])) { base += past.sold[i]; bn++; } }
    const mean = bn ? base / bn : 0;
    let fact = 0, model = 0, simple = 0, n = 0, left = m.stock, ended = null, gone = 0;
    for (let i = 1; i <= horizon; i++) {
      const d = D + i, st = dayState(real, d);
      if (usable(st)) { fact += real.sold[d - real.from]; model += m.sum(d, 1); simple += mean; n++; }
      // Хватило бы запаса, известного на дату D, при настоящих продажах?
      left += m.coming.filter((t) => t.at === d).reduce((a, t) => a + t.qty, 0);
      const sold = real.sold[d - real.from]; if (sold > 0) { left -= sold; gone += sold; }
      if (ended === null && (left <= 0 || m.stock <= 0)) ended = d;
    }
    const seen = m.runOut !== null && m.runOut <= D + horizon ? m.runOut : null;
    rows.push({ sku: item.sku, mp, D, days: n, fact, model, simple, seen, ended, excess: Math.max(0, m.stock + m.inWay - m.sum(D + 1, horizon)), excessFact: Math.max(0, m.stock + m.inWay - gone) });
  }
  return rows;
}

export function backtest(data, { points = 6, horizon = 60, every = 30 } = {}) {
  const end = lastDay(data) - horizon, first = Math.min(...[...data.series.values()].map((s) => s.from));
  const dates = Array.from({ length: points }, (_, i) => end - i * every).filter((d) => d - first >= 90).reverse();
  const byDate = dates.map((D) => ({ D, ...score(check(data, D, horizon)) }));
  const rows = dates.flatMap((D) => check(data, D, horizon));
  return { horizon, byDate, total: score(rows), rows, unknownTransit: data.transit.filter((t) => t.sent === null).length };
}
export function score(rows) {
  const r = rows.filter((x) => x.days > 0), fact = r.reduce((a, x) => a + x.fact, 0), err = (k) => fact ? r.reduce((a, x) => a + Math.abs(x[k] - x.fact), 0) / fact : null;
  const hit = rows.filter((x) => x.seen && x.ended), gaps = hit.map((x) => Math.abs(x.seen - x.ended)).sort((a, b) => a - b);
  const add = (k) => Math.round(rows.reduce((a, x) => a + x[k], 0));
  return {
    model: err('model'), simple: err('simple'), bias: fact ? r.reduce((a, x) => a + x.model - x.fact, 0) / fact : null, hit: hit.length,
    missed: rows.filter((x) => !x.seen && x.ended).length, falseAlarm: rows.filter((x) => x.seen && !x.ended).length,
    dateError: gaps.length ? gaps[gaps.length >> 1] : null, excess: add('excess'), excessFact: add('excessFact'),
  };
}
