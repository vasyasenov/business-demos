import { plan, backtest, check, score, asOf, dayState, lastDay, rowsOf, buildSeries, keyOf, day, iso, ru, plural, DEFAULTS, MARKETS, setMarkets } from './core.js';
import { demoData } from './demo-data.js';
import { readBook, autoMap, channelsOf, parseTable, makeTemplate, makeReport, KINDS, OPTIONAL, fieldsOf } from './excel.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const num = (x, d = 0) => Number(x).toLocaleString('ru-RU', { maximumFractionDigits: d });
const pct = (x) => (x === null ? 'нет данных' : `${num(x * 100)}%`);
const daysWord = (n) => `${n} ${plural(n, 'день', 'дня', 'дней')}`;
const STATE = { sales: 'были продажи', quiet: 'товар был, продаж не было', out: 'товара не было', partial: 'товар кончился в течение дня', gap: 'нет данных', before: 'до начала продаж' };
const GROUP = { today: 'Запустить сегодня', soon: 'В ближайшие 14 дней', later: 'Позже', none: 'Не требуется' };
const TABS = { plan: 'Что производить', stock: 'Без товара и излишки', past: 'Проверка на прошлом', data: 'Данные' };

// ---- Хранение загруженных данных между днями: в браузере, на сервер ничего не уходит ----
const idb = (mode, fn) => new Promise((ok, no) => {
  const q = indexedDB.open('plan-demo', 1);
  q.onupgradeneeded = () => q.result.createObjectStore('kv'); q.onerror = () => no(q.error);
  q.onsuccess = () => { const t = q.result.transaction('kv', mode), r = fn(t.objectStore('kv')); t.oncomplete = () => { q.result.close(); ok(r.result); }; t.onerror = () => no(t.error); };
});
let data, own = false, D, rows, tab = 'plan', group = 'all', find = '', open = new Set(), past = null, pastDate = null, loaded = null, message = '';
let options = { ...DEFAULTS };
const title = (r) => esc(r.name === r.sku ? r.sku : `${r.sku}, ${r.name}`);
function use(d, isOwn) { data = d; setMarkets(d.markets); own = isOwn; D = lastDay(d); past = null; pastDate = null; open.clear(); recount(); }
function recount() { rows = plan(data, D, options); }

let lib;
const xlsx = () => (lib ??= new Promise((ok, no) => { const s = document.createElement('script'); s.src = 'vendor/xlsx.full.min.js'; s.onload = () => ok(window.XLSX); s.onerror = () => { lib = null; no(new Error('Не загрузился модуль Excel, обновите страницу')); }; document.head.append(s); }));

// ---- График остатка: факт сплошной линией, прогноз пунктиром ----
const charts = new Map();
function chart(r, m) {
  const s = data.series.get(keyOf(r.sku, m.mp)), W = 560, H = 190, L = 42, B = 22, T = 16, back = 60, ahead = Math.min(120, m.line.length - 1);
  const pts = [];
  for (let d = D - back; d <= D; d++) { const i = d - s.from; pts.push({ d, v: i >= 0 && i < s.stock.length && !Number.isNaN(s.stock[i]) ? s.stock[i] : null, st: dayState(s, d), sold: s.sold[i] }); }
  const next = m.line.slice(0, ahead + 1).map((v, i) => ({ d: D + i, v }));
  const top = Math.max(5, ...pts.map((p) => p.v ?? 0), ...next.map((p) => p.v)), raw = top / 3, e = 10 ** Math.floor(Math.log10(raw)), step = Math.max(1, [1, 2, 5, 10].find((k) => k * e >= raw) * e), max = Math.ceil(top / step) * step;
  const x = (d) => L + ((d - D + back) / (back + ahead)) * (W - L - 8), y = (v) => T + (1 - v / max) * (H - T - B);
  let path = '', pen = false; for (const p of pts) { if (p.v === null) { pen = false; continue; } path += `${pen ? 'L' : 'M'}${x(p.d).toFixed(1)} ${y(p.v).toFixed(1)}`; pen = true; }
  const id = `${r.sku}|${m.mp}`; charts.set(id, { all: [...pts.slice(0, -1), ...next.map((p, i) => ({ ...p, st: i ? null : pts.at(-1).st, sold: i ? null : pts.at(-1).sold }))], x, W, D });
  const ticks = []; for (let v = 0; v <= max; v += step) ticks.push(`<line x1="${L}" x2="${W - 8}" y1="${y(v)}" y2="${y(v)}" stroke="#dfe5e7"/><text x="${L - 6}" y="${y(v) + 4}" text-anchor="end">${num(v)}</text>`);
  const months = []; for (let d = D - back; d <= D + ahead; d++) if (iso(d).endsWith('-01') && Math.abs(x(d) - x(D)) > 40) months.push(`<text x="${x(d)}" y="${H - 6}" text-anchor="middle">${ru(d).slice(0, 5)}</text>`);
  const end = m.runOut !== null && m.runOut > D && m.runOut <= D + ahead ? `<circle cx="${x(m.runOut)}" cy="${y(0)}" r="4.5" fill="#b93a0c" stroke="#f7f9f9" stroke-width="2"/><text class="mark" x="${x(m.runOut) + (x(m.runOut) > W - 120 ? -9 : 9)}" y="${y(0) - 9}" text-anchor="${x(m.runOut) > W - 120 ? 'end' : 'start'}">кончится ${ru(m.runOut).slice(0, 5)}</text>` : '';
  return `<svg viewBox="0 0 ${W} ${H}" data-chart="${esc(id)}" role="img" aria-label="Остаток на ${esc(m.mp)}: сейчас ${num(m.stock)} шт.${m.runOut ? `, кончится ${ru(m.runOut)}` : ''}">${ticks.join('')}${months.join('')}
    <line x1="${x(D)}" x2="${x(D)}" y1="${T}" y2="${H - B}" stroke="#8b999e"/><text x="${x(D)}" y="${H - 6}" text-anchor="middle">сегодня</text>
    <path d="${path}" fill="none" stroke="#1f6b73" stroke-width="2" stroke-linejoin="round"/><path d="${next.map((p, i) => `${i ? 'L' : 'M'}${x(p.d).toFixed(1)} ${y(p.v).toFixed(1)}`).join('')}" fill="none" stroke="#1f6b73" stroke-width="2" stroke-dasharray="5 4"/>${end}
    <line class="cross" y1="${T}" y2="${H - B}" stroke="#1b2427" visibility="hidden"/></svg>`;
}
function calendar(s) {
  const from = D - 90 - ((D - 90 + 3) % 7); let c = ''; // столбец начинается с понедельника
  for (let d = from; d <= D; d++) c += `<i class="${dayState(s, d)}" data-tip="${ru(d)}: ${STATE[dayState(s, d)]}"></i>`;
  return `<div class="cal" aria-hidden="true">${c}</div>`;
}
const KEY = `<div class="key">${['sales', 'quiet', 'partial', 'out', 'gap'].map((k) => `<span><i class="${k}"></i>${STATE[k]}</span>`).join('')}</div>`;

function detail(r) {
  return `<tr class="more"><td colspan="7">${r.notes.length ? `<ul>${r.notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}<div class="two">${r.markets.map((m) => {
    const s = data.series.get(keyOf(r.sku, m.mp)); let list = '';
    for (let d = D; d > D - 90; d--) { const i = d - s.from, st = dayState(s, d); list += `<tr><td>${ru(d)}</td><td class="n">${st === 'gap' || st === 'before' ? '' : num(s.sold[i])}</td><td class="n">${st === 'gap' || st === 'before' ? '' : num(s.stock[i])}</td><td>${STATE[st]}</td></tr>`; }
    return `<section><h3>${esc(m.mp)}: остаток, шт.</h3>${chart(r, m)}<dl><dt>Спрос в день</dt><dd>${num(m.perDay, 1)} шт., по ${daysWord(m.usableDays)} с товаром</dd><dt>В пути</dt><dd>${m.coming.map((t) => `${num(t.qty)} шт. к ${ru(t.due)}`).join(', ') || 'ничего'}</dd>
      <dt>Без товара за 90 дней</dt><dd>${m.out ? `${daysWord(m.out)}, потеряно около ${num(m.lost)} шт. (оценка)` : 'не было'}</dd>${m.need !== undefined ? `<dt>Не хватит к приходу</dt><dd>${num(Math.ceil(m.need))} шт.</dd>` : ''}</dl>
      <h3>Последние 90 дней</h3>${calendar(s)}<details><summary>Показать дни таблицей</summary><div class="scroll"><table><thead><tr><th>Дата</th><th class="n">Продано</th><th class="n">Остаток</th><th>День</th></tr></thead><tbody>${list}</tbody></table></div></details></section>`;
  }).join('')}</div>${KEY}</td></tr>`;
}

const VIEWS = {
  plan() {
    const c = Object.fromEntries(Object.keys(GROUP).map((g) => [g, rows.filter((r) => r.group === g).length])), q = find.toLowerCase();
    const list = rows.filter((r) => (group === 'all' || r.group === group) && (!q || `${r.sku} ${r.name} ${r.category}`.toLowerCase().includes(q)));
    const t = rows.filter((r) => r.group === 'today');
    return `<p class="lead">${ru(D)}: ${t.length ? `запустить сегодня ${t.length} ${plural(t.length, 'артикул', 'артикула', 'артикулов')}, всего ${num(t.reduce((a, r) => a + r.batch, 0))} шт.` : 'сегодня запускать нечего.'} В ближайшие 14 дней ещё ${c.soon}.</p>
    <div class="bar"><button data-group="all" aria-pressed="${group === 'all'}">Все ${rows.length}</button>${Object.entries(GROUP).filter(([g]) => c[g]).map(([g, n]) => `<button data-group="${g}" aria-pressed="${group === g}">${n} ${c[g]}</button>`).join('')}<input id="find" type="search" placeholder="Артикул или название" aria-label="Поиск" value="${esc(find)}"><button class="end" data-do="report">Скачать план в Excel</button></div>
    <div class="bar"><label>Страховой запас, дней <input type="number" min="0" max="60" data-opt="safetyDays" value="${options.safetyDays}"></label><label>Партии хватает, дней <input type="number" min="7" max="180" data-opt="coverDays" value="${options.coverDays}"></label></div>
    <div class="wrap"><table class="plan"><thead><tr><th>Артикул</th><th>Дата запуска</th><th class="n">Партия, шт.</th><th>Риск дефицита</th><th>Почему</th><th class="n">Остаток и в пути</th><th class="n">Спрос в день</th></tr></thead><tbody>${list.map((r) => `<tr class="${r.group}"><td><button class="open" data-open="${esc(r.sku)}" aria-expanded="${open.has(r.sku)}">${title(r)}</button>${r.category === 'Без категории' ? '' : `<span class="sub">${esc(r.category)}</span>`}</td>
      <td data-l="Запуск">${r.start === null ? 'не требуется' : r.group === 'today' ? `<span class="bad">сегодня</span>${r.lateBy > 0 ? `<span class="sub">срок был ${ru(r.start)}</span>` : ''}` : ru(r.start)}</td><td class="n" data-l="Партия, шт."><span class="batch">${r.batch ? num(r.batch) : ''}</span></td><td data-l="Риск дефицита">${r.risk === null ? 'нет' : ru(r.risk)}</td><td>${esc(r.why)}${r.notes.length ? `<span class="sub wait">${r.notes.length} ${plural(r.notes.length, 'примечание', 'примечания', 'примечаний')} внутри</span>` : ''}</td>
      <td class="n" data-l="Остаток">${num(r.stock)}<span class="sub">в пути ${num(r.inWay)}</span></td><td class="n" data-l="Спрос в день">${num(r.perDay, 1)}</td></tr>${open.has(r.sku) ? detail(r) : ''}`).join('') || '<tr><td colspan="7">Ничего не нашлось.</td></tr>'}</tbody></table></div>`;
  },
  stock() {
    const out = rows.flatMap((r) => r.markets.filter((m) => m.out).map((m) => ({ r, m }))).sort((a, b) => b.m.lost - a.m.lost), ex = rows.filter((r) => r.excess).sort((a, b) => b.excessMoney - a.excessMoney);
    return `<h2>Дни без товара за последние 90 дней</h2><p class="hint">День без товара: остаток на конец дня 0 и продаж не было. Если остаток 0, но продажи были, товар кончился в течение дня, такой день считается отдельно. Потери: обычный спрос за дни без товара, это оценка.</p>
    <div class="wrap"><table><thead><tr><th>Артикул</th><th>Площадка</th><th class="n">Дней без товара</th><th class="n">Потеряно, шт.</th></tr></thead><tbody>${out.map(({ r, m }) => `<tr><td>${title(r)}</td><td>${esc(m.mp)}</td><td class="n">${m.out}</td><td class="n">≈ ${num(m.lost)}</td></tr>`).join('') || '<tr><td colspan="4">Таких дней не было.</td></tr>'}</tbody></table></div>
    <h2>Излишек запасов</h2><p class="hint">Всё, что на складе и в пути сверх спроса на заданный срок. Считается по каждой площадке отдельно.</p><div class="bar"><label>Срок, дней <input type="number" min="14" max="250" data-opt="excessDays" value="${options.excessDays}"></label><b>Всего ${num(ex.reduce((a, r) => a + r.excess, 0))} шт. на ${num(ex.reduce((a, r) => a + r.excessMoney, 0))} ₽</b></div>
    <div class="wrap"><table><thead><tr><th>Артикул</th><th class="n">Остаток и в пути</th><th class="n">Излишек, шт.</th><th class="n">Излишек, ₽</th></tr></thead><tbody>${ex.map((r) => `<tr><td>${title(r)}</td><td class="n">${num(r.stock + r.inWay)}</td><td class="n">${num(r.excess)}</td><td class="n">${num(r.excessMoney)}</td></tr>`).join('') || '<tr><td colspan="4">Излишка нет.</td></tr>'}</tbody></table></div>`;
  },
  past() {
    past ??= backtest(data);
    if (!past.byDate.length) { const h = D - Math.min(...[...data.series.values()].map((s) => s.from)) + 1; return `<p class="lead">В загруженных данных ${daysWord(h)}. Для проверки нужно хотя бы 5 месяцев: 3 месяца для расчёта и 60 дней для сравнения.</p>`; }
    const t = past.total, H = past.horizon; pastDate ??= past.byDate.at(-1).D;
    const list = check(data, pastDate, H), s = score(list), better = t.model < t.simple;
    const line = (x, name) => `<tr><td>${name}</td><td class="n"><b>${pct(x.model)}</b></td><td class="n">${pct(x.simple)}</td><td class="n">${x.hit}</td><td class="n">${x.missed}</td><td class="n">${x.falseAlarm}</td><td class="n">${x.dateError === null ? '' : x.dateError}</td><td class="n">${num(x.excess)} / ${num(x.excessFact)}</td></tr>`;
    const min = Math.min(...[...data.series.values()].map((x) => x.from)) + 90;
    return `<p class="lead">Ошибка прогноза спроса на ${H} дней: ${pct(t.model)}. У простого среднего за месяц: ${pct(t.simple)}. ${better ? '' : 'На этих данных простое среднее точнее.'}</p>
    <p class="hint">На каждую дату расчёт видит только то, что было известно в тот вечер: продажи, остатки и уже отправленные поставки. Потом прогноз сравнивается с фактом. Дни, когда товара не было, в ошибку спроса не входят.${own ? '' : ' Данные вымышленные, поэтому точность на ваших продажах будет другой.'}${past.unknownTransit ? ` Поставок без даты отправки: ${past.unknownTransit}, в проверку они не попали.` : ''}</p>
    <div class="wrap"><table><thead><tr><th>Дата расчёта</th><th class="n">Ошибка прогноза</th><th class="n">Простое среднее</th><th class="n">Дефицит предсказан</th><th class="n">Пропущен</th><th class="n">Ложная тревога</th><th class="n">Ошибка в дате, дней</th><th class="n">Излишек: прогноз / факт, шт.</th></tr></thead><tbody>${past.byDate.map((x) => line(x, `<button class="open" data-past="${x.D}">${ru(x.D)}</button>`)).join('')}${line(t, '<b>Все даты</b>')}</tbody></table></div>
    <h2>По артикулам на выбранную дату</h2><div class="bar"><label>Дата расчёта <input type="date" id="pastdate" min="${iso(min)}" max="${iso(D - H)}" value="${iso(pastDate)}"></label><span>Ошибка ${pct(s.model)}, простое среднее ${pct(s.simple)}</span></div>
    <p class="hint">«Кончился бы» отвечает на вопрос: когда иссяк бы запас, известный на эту дату, при настоящих продажах.</p>
    <div class="wrap"><table><thead><tr><th>Артикул</th><th>Площадка</th><th class="n">Прогноз, шт.</th><th class="n">Факт, шт.</th><th>Прогноз: кончится</th><th>Факт: кончился бы</th><th>Итог</th></tr></thead><tbody>${list.map((x) => `<tr><td>${esc(x.sku)}</td><td>${esc(x.mp)}</td><td class="n">${num(x.model)}</td><td class="n">${num(x.fact)}</td><td>${x.seen ? ru(x.seen) : 'хватит'}</td><td>${x.ended ? ru(x.ended) : 'хватило'}</td><td>${x.seen && x.ended ? '<span class="good">предсказан</span>' : x.ended ? '<span class="bad">пропущен</span>' : x.seen ? '<span class="wait">ложная тревога</span>' : 'дефицита не было'}</td></tr>`).join('')}</tbody></table></div>`;
  },
  data() {
    const n = [...data.series.values()].reduce((a, s) => a + s.sold.filter((v) => !Number.isNaN(v)).length, 0), first = Math.min(...[...data.series.values()].map((s) => s.from));
    return `${message ? `<p class="lead" role="status">${esc(message)}</p>` : ''}<div class="panel"><h2>Сейчас в расчёте</h2><p>${data.items.length} ${plural(data.items.length, 'артикул', 'артикула', 'артикулов')}, ${num(n)} строк продаж и остатков с ${ru(first)} по ${ru(D)}, поставок: ${data.transit.length}.</p>
    <div class="bar"><label class="file main">Загрузить Excel или CSV<input type="file" id="file" accept=".xlsx,.xls,.csv" multiple></label><button data-do="template">Скачать эти данные как образец</button>${own ? '<button data-do="demo">Вернуть демоданные</button>' : ''}</div>
    <p class="hint">Файлы читает ваш браузер, на сервер они не уходят. Нужны артикулы, продажи с остатками по дням и поставки. Поставки могут стоять в одной строке с артикулом, каналы могут называться как угодно. Минимум 3 месяца истории, для сезонных товаров лучше 24.</p></div>${loaded ? importer() : ''}`;
  },
};

function importer() {
  const L = loaded;
  return `<div class="panel"><h2>Проверка файла</h2>${L.tables.map((t, i) => {
    const res = L.results[i], F = fieldsOf(t.kind);
    return `<h3>${KINDS[t.kind]}, лист «${esc(t.name)}»</h3><div class="map">${Object.entries(F).map(([f, name]) => `<label>${name}${OPTIONAL[t.kind].includes(f) ? ', необязательно' : ''}<select data-map="${i}" data-f="${f}"><option value="-1">нет в файле</option>${f === 'mp' ? L.markets.map((m) => `<option value="=${esc(m)}" ${t.map[f] === `=${m}` ? 'selected' : ''}>весь файл: ${esc(m)}</option>`).join('') : ''}${t.head.map((h, k) => `<option value="${k}" ${t.map[f] === k ? 'selected' : ''}>${esc(h || `столбец ${k + 1}`)}</option>`).join('')}</select></label>`).join('')}</div>
    <p>Подходит строк: <b>${num(res.rows.length)}</b>. ${res.errors.length ? `<span class="bad">С ошибками: ${num(res.errors.length)}, они не загрузятся.</span>` : 'Ошибок нет.'}</p>${res.errors.length ? `<ul class="errs">${res.errors.slice(0, 100).map((e) => `<li>Строка ${e.row}. ${esc(e.text)}</li>`).join('')}${res.errors.length > 100 ? `<li>И ещё ${num(res.errors.length - 100)}.</li>` : ''}</ul>` : ''}`;
  }).join('')}
  <div class="bar"><label><input type="radio" name="mode" value="add" ${L.add ? 'checked' : ''}> Дополнить текущие данные</label><label><input type="radio" name="mode" value="new" ${L.add ? '' : 'checked'}> Заменить всё</label></div><p class="hint">При дополнении те же день, артикул и площадка перезаписываются, продажи не удваиваются. Список поставок берётся из файла целиком.</p>
  <div class="bar"><button class="main" data-do="apply" ${L.results.some((r) => r.rows.length) ? '' : 'disabled'}>Загрузить в расчёт</button><button data-do="cancel">Отменить</button></div></div>`;
}
function reparse() {
  const L = loaded, items = L.tables.findIndex((t) => t.kind === 'items'), known = new Set(L.add ? data.items.map((i) => i.sku) : []);
  const found = channelsOf(L.tables), same = !found || found.every((c) => MARKETS.includes(c));
  L.markets = same && (L.add || !found) ? [...MARKETS] : L.add ? [...new Set([...MARKETS, ...found])] : found;
  L.results = [];
  if (items >= 0) L.tables.forEach((t, i) => { if (t.kind === 'items') { L.results[i] = parseTable(t, t.map, known, L.markets); L.results[i].rows.forEach((r) => known.add(r.sku)); } });
  L.tables.forEach((t, i) => { L.results[i] ??= parseTable(t, t.map, known, L.markets); });
}
async function readFiles(files) {
  const X = await xlsx(), tables = [];
  for (const f of files) {
    const buf = await f.arrayBuffer(); let wb;
    if (/\.csv$/i.test(f.name)) { let text; try { text = new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { text = new TextDecoder('windows-1251').decode(buf); } wb = X.read(text, { type: 'string', raw: true }); }
    else wb = X.read(buf, { type: 'array' });
    tables.push(...readBook(X, wb));
  }
  if (!tables.length) throw new Error('Не нашёл в файле таблиц. Проверьте, что в шапке есть «Артикул», «Дата», «Продано» и «Остаток». Образец можно скачать здесь же.');
  for (const t of tables) t.map = autoMap(t);
  loaded = { tables, add: own || !tables.some((t) => t.kind === 'items') }; reparse();
}
async function apply() {
  const get = (k) => { const r = loaded.tables.flatMap((t, i) => (t.kind === k ? loaded.results[i].rows : [])); return loaded.tables.some((t) => t.kind === k) ? r : null; };
  const old = loaded.add ? data : { items: [], series: new Map(), transit: [] }, items = new Map(old.items.map((i) => [i.sku, i]));
  for (const i of get('items') ?? []) items.set(i.sku, i);
  const daily = get('daily'), d = { items: [...items.values()], series: daily ? buildSeries(rowsOf(old).concat(daily)) : old.series, transit: get('transit') ?? old.transit, markets: loaded.markets };
  if (!d.items.length) throw new Error('Нет списка артикулов: добавьте таблицу со сроком производства и минимальной партией.');
  if (!d.series.size) throw new Error('Нет продаж и остатков: добавьте таблицу по дням.');
  use(d, true); loaded = null; message = `Готово, расчёт обновлён на ${ru(D)}.`;
  try { await idb('readwrite', (s) => s.put(d, 'data')); } catch { message += ' Браузер не дал сохранить данные, после закрытия страницы их нужно загрузить снова.'; }
}

function draw() {
  $('source').textContent = own ? 'Ваши данные. Хранятся только в этом браузере.' : 'Рабочая модель. 50 артикулов, продажи и остатки вымышленные. Можно загрузить свои.';
  $('tabs').innerHTML = Object.entries(TABS).map(([k, n]) => `<button data-tab="${k}" ${k === tab ? 'aria-current="page"' : ''}>${n}</button>`).join('');
  charts.clear(); $('view').innerHTML = VIEWS[tab]();
}
function keep(sel) { draw(); document.querySelector(sel)?.focus(); }
async function act(fn) { try { message = ''; await fn(); } catch (e) { message = e.message; tab = 'data'; } draw(); }
const stamp = () => iso(D);

document.addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return; const d = b.dataset;
  if (d.tab) { tab = d.tab; message = ''; keep(`[data-tab="${tab}"]`); }
  else if (d.group) { group = d.group; keep(`[data-group="${group}"]`); }
  else if (d.open) { open.has(d.open) ? open.delete(d.open) : open.add(d.open); keep(`[data-open="${CSS.escape(d.open)}"]`); }
  else if (d.past) { pastDate = Number(d.past); keep('#pastdate'); }
  else if (d.do === 'report') act(async () => { const X = await xlsx(); X.writeFile(makeReport(X, rows), `План-${stamp()}.xlsx`, { compression: true }); });
  else if (d.do === 'template') act(async () => { const X = await xlsx(); X.writeFile(makeTemplate(X, data), `Данные-${stamp()}.xlsx`, { compression: true }); });
  else if (d.do === 'demo') act(async () => { await idb('readwrite', (s) => s.delete('data')).catch(() => {}); use(demoData(), false); });
  else if (d.do === 'cancel') act(() => { loaded = null; });
  else if (d.do === 'apply') act(apply);
});
document.addEventListener('change', (e) => {
  const t = e.target, d = t.dataset;
  if (t.id === 'file') { const f = [...t.files]; if (f.length) act(() => readFiles(f)); }
  else if (d.opt) { const v = Math.min(Number(t.max), Math.max(Number(t.min), Math.round(Number(t.value)) || 0)); options[d.opt] = v; recount(); keep(`[data-opt="${d.opt}"]`); }
  else if (d.map) act(() => { loaded.tables[d.map].map[d.f] = t.value.startsWith('=') ? t.value : Number(t.value); reparse(); });
  else if (t.name === 'mode') act(() => { loaded.add = t.value === 'add'; reparse(); });
  else if (t.id === 'pastdate' && t.value) { pastDate = Math.min(day(t.max), Math.max(day(t.min), day(t.value))); keep('#pastdate'); }
});
document.addEventListener('input', (e) => { if (e.target.id === 'find') { find = e.target.value; const at = e.target.selectionStart; keep('#find'); $('find').setSelectionRange(at, at); } });
document.addEventListener('pointermove', (e) => {
  const tip = $('tip'), svg = e.target.closest?.('[data-chart]'), c = e.target.closest?.('[data-tip]');
  for (const l of document.querySelectorAll('.cross')) l.setAttribute('visibility', 'hidden');
  let text = c?.dataset.tip;
  if (svg) {
    const g = charts.get(svg.dataset.chart), r = svg.getBoundingClientRect(), at = ((e.clientX - r.left) / r.width) * g.W;
    const p = g.all.reduce((a, b) => (Math.abs(g.x(b.d) - at) < Math.abs(g.x(a.d) - at) ? b : a)), l = svg.querySelector('.cross');
    l.setAttribute('x1', g.x(p.d)); l.setAttribute('x2', g.x(p.d)); l.setAttribute('visibility', 'visible');
    text = p.d > g.D ? `${ru(p.d)}\nПрогноз остатка ${num(p.v)} шт.` : p.v === null ? `${ru(p.d)}\n${STATE[p.st]}` : `${ru(p.d)}\nОстаток ${num(p.v)} шт., продано ${num(p.sold)}`;
  }
  tip.hidden = !text; if (text) { tip.textContent = text; tip.style.left = `${Math.min(innerWidth - tip.offsetWidth - 8, e.clientX + 14)}px`; tip.style.top = `${Math.max(4, e.clientY - tip.offsetHeight - 10)}px`; }
});

let saved = null; try { saved = await idb('readonly', (s) => s.get('data')); } catch { /* хранилище закрыто */ }
if (saved) use(saved, true); else use(demoData(), false);
draw();
