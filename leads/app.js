import { createCore, FORMS } from './core.js';
import { memoryStore } from './store.js';
import { fakeCrm } from './fake-crm.js';
import { buildNotification } from './tkassa.js';
import { SCENARIOS } from './scenarios.js';
import { capture } from './attribution.js';

const SERVER = 'server' in document.documentElement.dataset;
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const rub = (k) => `${(k / 100).toLocaleString('ru-RU')} ₽`;
const clock = (t) => new Date(t).toLocaleTimeString('ru-RU');
const phone = (p) => p ? `+${p}`.replace(/^\+7(\d{3})(\d{3})(\d\d)(\d\d)$/, '+7 $1 $2-$3-$4') : 'не указан';
const ago = (ms) => { const m = Math.floor(ms / 60000); return m < 1 ? 'меньше минуты' : m < 60 ? `${m} мин` : m < 1440 ? `${Math.floor(m / 60)} ч ${m % 60} мин` : `${Math.floor(m / 1440)} дн`; };
const uid = () => crypto.randomUUID();
const SLOT = 'leads-demo-2';
const password = 'demo-password';

// ---- Источник данных: логика в браузере или настоящий сервер ----
let core, crm, store, shift = 0, busy = false, api;
function save() { try { localStorage.setItem(SLOT, JSON.stringify({ t: store.dump(), crm: crm.s })); } catch { /* хранилище закрыто: демо работает до перезагрузки */ } }
async function openDemo(fresh) {
  let old = null;
  if (!fresh) try { old = JSON.parse(localStorage.getItem(SLOT)); } catch { /* начинаем заново */ }
  store = memoryStore(old?.t); crm = fakeCrm(old?.crm);
  core = createCore({ store, crm, now: () => Date.now() + shift, settings: { password, autoAssign: false, delays: [3, 6, 12, 25, 50], leaseSeconds: 10 } });
  if (!old) await seed();
  crm.s.delay = 250; crm.s.loseNext = false;
}
async function seed() {
  const at = (min) => { shift = -min * 60000; };
  const go = () => core.tick({ force: true });
  const mk = (o) => core.submit({ eventId: uid(), page: 'https://shop.example/catalog/pechi/', landing: 'https://shop.example/', referrer: 'https://ya.ru/', tags: {}, ...o }).lead;
  at(190); const a = mk({ form: 'question', name: 'Сергей', phone: '+79000001001', text: 'Нужны три складных мангала, есть скидка?', tags: { utm_source: 'yandex', utm_medium: 'cpc', utm_campaign: 'mangaly' } }); await go();
  at(184); core.handle(a.id); const inv = core.invoice(a.id, 2370000);
  at(140); await core.payment(await buildNotification({ orderId: inv.orderId, paymentId: '700100', amount: inv.amount }, password)); await go();
  at(47); mk({ form: 'call', name: 'Татьяна', phone: '+79000001002', page: 'https://shop.example/contacts/' }); await go();
  at(21); const all = core.state().settings.managers; core.saveSettings({ managers: all.map((m) => ({ ...m, on: false })) });
  mk({ form: 'question', name: 'Андрей', phone: '+79000001003', text: 'Какой дровокол подойдёт для сырых дров?', tags: { utm_source: 'vk', utm_campaign: 'osen' } }); await go();
  core.saveSettings({ managers: all });
  at(8); await core.payment(await buildNotification({ orderId: 'касса-41', paymentId: '700117', amount: 540000, phone: '+79000001002' }, password));
  shift = 0;
}
if (SERVER) {
  const call = async (path, body) => {
    const r = await fetch(path, body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const j = await r.json(); if (!r.ok) throw new Error(j.error); return j;
  };
  api = { state: () => call('/api/state'), act: async (name, ...args) => (await call('/api/act', { name, args })).result };
} else {
  await openDemo(false);
  api = { state: async () => core.state(), act: async (name, ...args) => core[name](...args) };
}

// ---- Экран ----
let view = null, filter = 'all', open = new Set(), last = '', lastNote = {};
const FILTERS = [
  ['all', 'Все', () => true], ['none', 'Без ответственного', (l) => !l.managerId],
  ['new', 'Не обработаны', (l) => !l.handledAt], ['stuck', 'Не дошли до CRM', (l) => l.sync !== 'done'],
];
const HOT = new Set(['none', 'stuck']);

function path(l) {
  const li = (cls, name, text) => `<li class="${cls}"><span>${name}</span><span>${text}</span></li>`;
  const t = (key) => { const s = l.steps.findLast((x) => x.key === key); return s ? clock(s.at) : ''; };
  const sent = l.sync === 'done';
  const wait = l.nextAt > view.now ? `<i data-next="${l.nextAt}"></i>` : 'сейчас';
  const crmStep = l.sync === 'failed' ? li('stop', 'Не доставлена', esc(l.error))
    : l.error ? li('stop', l.dealId ? 'Обновление ждёт' : 'В очереди', `повтор ${wait}`)
    : l.dealId ? li('done link', `Сделка ${l.dealId}`, sent ? t('deal') : 'обновляется')
    : li('wait', 'В очереди', 'отправляется');
  const pay = l.invoice > 0 && l.paid >= l.invoice ? li('done', 'Оплачено', t('paid'))
    : l.paid ? li('wait', 'Оплачена часть', rub(l.paid)) : l.invoice ? li('wait', 'Ждёт оплаты', rub(l.invoice)) : li('', 'Оплата', 'счёта нет');
  return `<ol class="path">${li('done link', 'Форма', clock(l.createdAt))}${crmStep}${l.managerId ? li('done link', esc(l.manager), t('manager')) : li('stop', 'Нет ответственного', 'назначьте')}${l.handledAt ? li('done link', 'В работе', clock(l.handledAt)) : li(l.late ? 'stop' : 'wait', 'Не обработана', `ждёт <i data-since="${l.createdAt}"></i>`)}${pay}</ol>`;
}

function leadHtml(l) {
  const isOpen = open.has(l.id), s = view.settings;
  const flags = [!l.managerId && 'нет ответственного', l.sync === 'failed' && 'не доставлена', l.late && 'ответ просрочен'].filter(Boolean);
  const inv = view.payments.filter((p) => p.leadId === l.id);
  return `<article class="lead ${flags.length ? 'need' : ''}">
  <button data-open="${l.id}" aria-expanded="${isOpen}"><span class="who"><b>${esc(l.name || 'Без имени')}</b><span>${l.id}, ${FORMS[l.form].toLowerCase()}</span>${flags.length ? `<span class="flag">${flags.join(', ')}</span>` : ''}${l.paid ? `<span class="sum">${rub(l.paid)}</span>` : ''}</span>${path(l)}</button>
  ${isOpen ? `<div class="more"><div><h3>Откуда пришла</h3><dl>
    <dt>Телефон</dt><dd>${phone(l.phone)}</dd>${l.text ? `<dt>Вопрос</dt><dd>${esc(l.text)}</dd>` : ''}
    <dt>Страница</dt><dd>${esc(l.page)}</dd><dt>Первая страница</dt><dd>${esc(l.landing || 'не записана')}</dd><dt>Источник</dt><dd>${esc(l.referrer || 'прямой заход')}</dd>
    <dt>Метки</dt><dd>${Object.entries(l.tags).map(([k, v]) => `${esc(k)}=${esc(v)}`).join('<br>') || 'нет'}</dd>${l.repeats ? `<dt>Повторы события</dt><dd>${l.repeats}, дубли не созданы</dd>` : ''}</dl></div>
    <div><h3>История</h3><ol>${l.steps.map((x) => `<li><span class="mute">${clock(x.at)}</span><span>${esc(x.text)}</span></li>`).join('')}</ol>
    ${inv.map((p) => `<p>Платёж ${esc(p.id)}: ${rub(p.amount)}${p.repeats ? `, повторных уведомлений ${p.repeats}, сумма прежняя` : ''}${p.check ? `<br><span class="bad">${esc(p.check)}</span>` : ''}</p>`).join('')}</div>
    <div class="acts">${l.handledAt ? '' : `<button class="main" data-act="handle" data-id="${l.id}">Взять в работу</button>`}
      <select data-assign="${l.id}" aria-label="Ответственный"><option value="">${l.managerId ? 'Передать другому' : 'Назначить'}</option>${s.managers.filter((m) => m.id !== l.managerId).map((m) => `<option value="${m.id}">${esc(m.name)}</option>`).join('')}</select>
      ${l.sync === 'queued' && l.error || l.sync === 'failed' ? `<button data-act="retry" data-id="${l.id}">Повторить доставку</button>` : ''}
      ${l.invoice ? '' : `<input type="number" min="1" value="7900" aria-label="Сумма счёта, ₽" data-sum="${l.id}"><button data-invoice="${l.id}">Выставить счёт, ₽</button>`}
      ${!SERVER && l.invoice > l.paid ? `<button data-pay="${l.id}">Оплатить за покупателя</button>` : ''}${!SERVER && lastNote[l.id] ? `<button data-again="${l.id}">Прислать то же уведомление банка</button>` : ''}
    </div></div>` : ''}</article>`;
}

function draw(force) {
  const key = JSON.stringify([{ ...view, now: 0 }, filter, [...open], Object.keys(lastNote)]);
  if (!force && key === last) return times();
  const a = document.activeElement;
  // Не перерисовываем то, что человек сейчас заполняет.
  if (!force && a?.closest('#leads,#alerts,#rules') && a.matches('input,select')) return times();
  last = key;
  const back = a?.dataset?.open;
  $('filters').innerHTML = FILTERS.map(([k, name, fn]) => { const n = view.leads.filter(fn).length; return `<button data-filter="${k}" aria-pressed="${k === filter}" class="${HOT.has(k) && n ? 'hot' : ''}">${name} <b>${n}</b></button>`; }).join('');
  $('alerts').innerHTML = view.unmatched.map((p) => `<div class="pay"><div><b>Платёж без заявки: ${rub(p.amount)}</b><p>Номер заказа «${esc(p.orderId)}» не найден. Телефон ${phone(p.phone)}.${p.hints[0] ? ` Похоже на ${p.hints[0].leadId}: ${p.hints[0].why.join(', ')}.` : ''}</p></div>
    <div class="act"><select id="to-${esc(p.id)}" aria-label="Заявка для платежа">${[...p.hints, ...view.leads.filter((l) => !p.hints.some((h) => h.leadId === l.id)).map((l) => ({ leadId: l.id, name: l.name }))].map((h) => `<option value="${h.leadId}">${h.leadId}, ${esc(h.name)}</option>`).join('')}</select><button data-link="${esc(p.id)}">Привязать</button></div></div>`).join('');
  const list = view.leads.filter(FILTERS.find((f) => f[0] === filter)[2]);
  $('leads').innerHTML = list.map(leadHtml).join('') || '<div class="empty">Здесь пусто: таких заявок сейчас нет.</div>';
  $('log').innerHTML = view.log.length ? `<table><thead><tr><th>Время</th><th>Заявка</th><th>Этап и причина</th><th>Попытка</th><th></th></tr></thead><tbody>${view.log.slice(0, 40).map((e) => { const l = view.leads.find((x) => x.id === e.leadId); return `<tr><td>${clock(e.at)}</td><td>${e.leadId ?? ''}</td><td>${esc(e.step)}<br><span class="mute">${esc(e.reason)}</span></td><td>${e.attempt}</td><td>${e.fixedAt ? '<span class="ok">Доставлено</span>' : l && l.sync !== 'done' ? `<button data-act="retry" data-id="${l.id}">Повторить</button>` : ''}</td></tr>`; }).join('')}</tbody></table>` : '<div class="empty">Ошибок нет. Отключите Битрикс24 и отправьте форму, чтобы увидеть, как работает журнал.</div>';
  const s = view.settings;
  $('rules').innerHTML = `<table><thead><tr><th>Менеджер</th><th>Звонки</th><th>Вопросы</th><th>Часы, МСК</th><th>На смене</th></tr></thead><tbody>${s.managers.map((m) => `<tr><td>${esc(m.name)}</td>${['call', 'question'].map((f) => `<td><input type="checkbox" data-rule="${f}" data-m="${m.id}" aria-label="${esc(m.name)}: ${FORMS[f].toLowerCase()}" ${s.rules[f].includes(m.id) ? 'checked' : ''}></td>`).join('')}<td><input class="num" type="number" min="0" max="24" data-hour="from" data-m="${m.id}" value="${m.from}" aria-label="${esc(m.name)}: с какого часа"> <input class="num" type="number" min="0" max="24" data-hour="to" data-m="${m.id}" value="${m.to}" aria-label="${esc(m.name)}: до какого часа"></td><td><input type="checkbox" data-on="${m.id}" aria-label="${esc(m.name)} на смене" ${m.on ? 'checked' : ''}></td></tr>`).join('')}
    <tr><td colspan="3">Ответить за, минут</td><td colspan="2"><input class="num" type="number" min="1" data-sla value="${s.answerMinutes}" aria-label="Срок ответа в минутах"></td></tr>
    <tr><td colspan="5"><label><input type="checkbox" data-auto ${s.autoAssign ? 'checked' : ''}> Раздавать ждущие заявки, когда менеджер выходит на смену</label></td></tr></tbody></table><p class="hint">Новую заявку получает тот, кому дольше не давали. Если на смене никого нет, она остаётся без ответственного и выделяется красным.</p>`;
  if (back) document.querySelector(`[data-open="${CSS.escape(back)}"]`)?.focus();
  times();
}
function times() {
  const t = SERVER ? view.now : Date.now();
  for (const e of document.querySelectorAll('[data-since]')) e.textContent = ago(t - e.dataset.since);
  for (const e of document.querySelectorAll('[data-next]')) { const s = Math.ceil((e.dataset.next - t) / 1000); e.textContent = s > 0 ? `через ${s} с` : 'сейчас'; }
}
async function refresh(force) { view = await api.state(); if (!SERVER) save(); draw(force); }
let toastTimer;
function toast(text) { let e = $('toast'); if (!e) { e = document.createElement('div'); e.id = 'toast'; e.setAttribute('role', 'status'); document.body.append(e); } e.textContent = text; clearTimeout(toastTimer); toastTimer = setTimeout(() => e.remove(), 4000); }
async function act(fn) { try { await fn(); } catch (e) { toast(e.message); } await refresh(true); }

document.addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return; const d = b.dataset;
  if (d.open) { open.has(d.open) ? open.delete(d.open) : open.add(d.open); draw(true); document.querySelector(`[data-open="${d.open}"]`)?.focus(); }
  else if (d.filter) { filter = d.filter; draw(true); document.querySelector(`[data-filter="${filter}"]`)?.focus(); }
  else if (d.act) act(async () => { if (await api.act(d.act, d.id) === false) toast('Пока не доставлено, причина в журнале'); });
  else if (d.link) { const to = $(`to-${d.link}`).value; act(() => to ? api.act('link', d.link, to) : toast('Сначала нужна заявка')); }
  else if (d.invoice) { const v = document.querySelector(`[data-sum="${d.invoice}"]`).value; act(() => api.act('invoice', d.invoice, v * 100)); }
  else if (d.pay) act(async () => {
    const inv = store.all('invoices').findLast((i) => i.leadId === d.pay), l = core.lead(d.pay);
    lastNote[d.pay] = inv ? await buildNotification({ orderId: inv.orderId, paymentId: String(Date.now()).slice(-9), amount: l.invoice - l.paid, phone: l.phone }, password) : null;
    await core.payment(lastNote[d.pay]);
  });
  else if (d.again) act(async () => { const r = await core.payment(lastNote[d.again]); toast(r.result === 'repeat' ? 'Повтор узнан, сумма не изменилась' : r.result); });
});
document.addEventListener('change', (e) => {
  const d = e.target.dataset, s = view.settings;
  const managers = (id, patch) => act(() => api.act('saveSettings', { managers: s.managers.map((m) => m.id === Number(id) ? { ...m, ...patch } : m) }));
  if (d.assign && e.target.value) { const v = e.target.value; act(() => api.act('assign', d.assign, v)); }
  else if (d.on) managers(d.on, { on: e.target.checked });
  else if (d.hour) managers(d.m, { [d.hour]: Math.min(24, Math.max(0, Number(e.target.value))) });
  else if (d.rule) { const id = Number(d.m), cur = s.rules[d.rule].filter((x) => x !== id); act(() => api.act('saveSettings', { rules: { ...s.rules, [d.rule]: e.target.checked ? [...cur, id] : cur } })); }
  else if ('auto' in d) { const v = e.target.checked; act(() => api.act('saveSettings', { autoAssign: v })); }
  else if ('sla' in d) act(() => api.act('saveSettings', { answerMinutes: Math.max(1, Number(e.target.value)) }));
});

// ---- Только в демо: сайт, переключатель CRM, проверки ----
if (!SERVER) {
  const PAGES = [['Каталог', '/catalog/pechi/?utm_source=yandex&utm_medium=cpc&utm_campaign=pechi&yclid=17439'], ['Доставка', '/delivery/'], ['Контакты', '/contacts/']];
  const mem = new Map(), box = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) };
  let page = 0, form = 'question', eventId = uid(), sentEvent = null, visit;
  const go = (i) => {
    page = i; const url = 'https://shop.example' + PAGES[i][1];
    visit = capture(url, i ? 'https://shop.example/' : 'https://yandex.ru/', box);
    $('addr').textContent = url.replace('https://', '');
    $('pages').innerHTML = PAGES.map(([n], k) => `<button type="button" data-page="${k}" aria-pressed="${k === i}">${n}</button>`).join('');
  };
  const setForm = (f) => { form = f; $('formtabs').innerHTML = Object.entries(FORMS).map(([k, n]) => `<button type="button" data-form="${k}" aria-pressed="${k === f}">${n}</button>`).join(''); $('textrow').hidden = f === 'call'; $('textrow').style.display = f === 'call' ? 'none' : ''; };
  go(0); setForm(form);
  $('pages').onclick = (e) => e.target.dataset.page && go(Number(e.target.dataset.page));
  $('formtabs').onclick = (e) => e.target.dataset.form && setForm(e.target.dataset.form);
  const post = (ev) => { try { const r = core.submit(ev); $('sent').textContent = r.duplicate ? `Это событие уже было, новая заявка не создана (${r.lead.id})` : `Заявка ${r.lead.id} сохранена`; filter = 'all'; return r; } catch (x) { $('sent').textContent = x.message; } };
  $('form').onsubmit = async (e) => {
    e.preventDefault(); const f = new FormData($('form'));
    const ev = { eventId, form, name: f.get('name'), phone: f.get('phone'), text: form === 'question' ? f.get('text') : '', page: 'https://shop.example' + PAGES[page][1], landing: visit.landing, referrer: visit.referrer, tags: visit.tags };
    const r = post(ev); if (!r) return;
    sentEvent = ev; eventId = uid(); $('again').disabled = false;
    await refresh(true); core.tick().then(() => refresh());
  };
  $('again').onclick = () => { post(sentEvent); refresh(true); };
  const showCrm = () => { $('crm').checked = crm.s.on; $('crmtext').textContent = crm.s.on ? 'Битрикс24 работает' : 'Битрикс24 отключён'; };
  $('crm').onchange = () => { crm.s.on = $('crm').checked; showCrm(); save(); };

  const results = {};
  const drawChecks = () => { $('checks').innerHTML = SCENARIOS.map((s) => { const r = results[s.key]; return `<tr><td>${s.title}</td><td>${s.expect}</td><td>${r === 'run' ? 'Идёт…' : r ? `<span class="${r.ok ? 'ok' : 'bad'}">${r.ok ? 'Сошлось.' : 'Не сошлось.'}</span> ${esc(r.got)}` : '<span class="mute">Ещё не запускали</span>'}</td><td><button data-check="${s.key}" aria-label="Запустить: ${s.title}" ${busy ? 'disabled' : ''}>Запустить</button></td></tr>`; }).join(''); $('runall').disabled = busy; };
  async function check(keys) {
    if (busy) return; busy = true;
    const on = crm.s.on, delay = crm.s.delay;
    try {
      await core.tick(); crm.s.on = true; crm.s.delay = 40;
      for (const k of keys) {
        results[k] = 'run'; drawChecks();
        const flush = async () => { await core.tick({ force: true }); };
        try { results[k] = await SCENARIOS.find((s) => s.key === k).run({ core, crm, password, uid, flush }); } catch (e) { results[k] = { ok: false, got: e.message }; }
        filter = 'all'; await refresh(true); drawChecks();
      }
    } finally { crm.s.on = on; crm.s.delay = delay; busy = false; drawChecks(); showCrm(); save(); }
  }
  $('checks').onclick = (e) => { const k = e.target.dataset.check; if (k) check([k]); };
  $('runall').onclick = () => check(SCENARIOS.map((s) => s.key));
  $('reset').onclick = async () => { if (busy) return; await core.tick(); await openDemo(true); for (const k in results) delete results[k]; open.clear(); lastNote = {}; filter = 'all'; showCrm(); drawChecks(); await refresh(true); toast('Исходные данные возвращены'); };
  drawChecks(); showCrm();
  setInterval(async () => { if (busy) return; const c = core; await c.tick(); if (!busy && c === core) await refresh(); }, 1000);
} else setInterval(() => refresh().catch(() => toast('Сервер не отвечает')), 3000);
await refresh(true);
