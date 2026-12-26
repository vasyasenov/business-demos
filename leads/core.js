import { checkToken } from './tkassa.js';

export const FORMS = { call: 'Заказать звонок', question: 'Задать вопрос' };

export const DEFAULTS = {
  managers: [
    { id: 11, name: 'Анна', on: true, from: 0, to: 24 },
    { id: 12, name: 'Игорь', on: true, from: 0, to: 24 },
    { id: 13, name: 'Марина', on: true, from: 0, to: 24 },
  ],
  rules: { call: [11, 12], question: [12, 13] },
  autoAssign: true,           // раздать ждущие заявки, как только менеджер вышел на смену
  answerMinutes: 15,          // срок, после которого необработанная заявка считается просроченной
  timezone: 3,                // часы от UTC, по ним считается рабочее время
  delays: [5, 30, 120, 600, 3600], // паузы между попытками, секунды
  leaseSeconds: 60,           // если сервер упал во время отправки, через это время заявку возьмут снова
  password: 'demo-password',  // пароль терминала Т-Кассы
  stageNew: 'NEW', stagePaid: 'WON', category: 0,
};

export class CrmError extends Error {
  constructor(message, { retry = true } = {}) { super(message); this.retry = retry; }
}

export const phoneKey = (s) => {
  const d = String(s ?? '').replace(/\D/g, '');
  return d.length === 11 && d[0] === '8' ? '7' + d.slice(1) : d.length === 10 ? '7' + d : d;
};

const clip = (v, n = 500) => String(v ?? '').trim().slice(0, n);

export function createCore({ store, crm, now = () => Date.now(), settings = {} }) {
  if (!store.get('meta', 'settings')) store.put('meta', 'settings', { ...DEFAULTS, ...settings });
  const cfg = () => store.get('meta', 'settings');
  const next = (name, from) => { const n = (store.get('meta', name)?.n ?? from) + 1; store.put('meta', name, { n }); return n; };
  const step = (lead, key, text) => { lead.steps.push({ at: now(), key, text }); };
  const touch = (lead) => { lead.rev++; if (lead.sync !== 'sending') { lead.sync = 'queued'; lead.nextAt = now(); lead.attempts = 0; } };

  function log(entry) {
    const n = next('log', 0);
    store.put('log', n, { id: n, at: now(), ...entry });
  }

  // ---- Ответственный ----
  function available(m, c) {
    const h = new Date(now() + c.timezone * 36e5).getUTCHours();
    return m.on && h >= m.from && h < m.to;
  }
  function pick(form) {
    const c = cfg();
    const list = (c.rules[form] ?? []).map((id) => c.managers.find((m) => m.id === id)).filter((m) => m && available(m, c));
    if (!list.length) return null;
    // По очереди: берём того, кому давно не давали. Выключенный менеджер очередь не ломает.
    const turn = store.get('meta', 'turn') ?? {};
    list.sort((a, b) => (turn[a.id] ?? 0) - (turn[b.id] ?? 0));
    turn[list[0].id] = next('turnNo', 0);
    store.put('meta', 'turn', turn);
    return list[0];
  }

  function assignWaiting() {
    if (!cfg().autoAssign) return;
    for (const lead of store.all('leads')) {
      if (lead.managerId) continue;
      const m = pick(lead.form);
      if (!m) continue;
      lead.managerId = m.id;
      step(lead, 'manager', `${m.name}, по правилу`);
      touch(lead);
      store.put('leads', lead.id, lead);
    }
  }

  // ---- Приём заявки ----
  function submit(ev) {
    const eventId = clip(ev?.eventId, 100);
    if (!eventId) throw new TypeError('Нет номера события');
    if (!FORMS[ev.form]) throw new TypeError('Неизвестная форма');
    const phone = phoneKey(ev.phone);
    if (phone.length < 11 || phone.length > 15) throw new TypeError('Проверьте телефон');
    return store.tx(() => {
      const known = store.get('events', eventId);
      if (known) {
        const lead = store.get('leads', known.leadId);
        lead.repeats++;
        store.put('leads', lead.id, lead);
        return { lead, duplicate: true };
      }
      const id = `L-${next('leadNo', 1000)}`;
      const tags = {};
      for (const [k, v] of Object.entries(ev.tags ?? {})) if (/^(utm_\w+|yclid)$/.test(k)) tags[k] = clip(v, 200);
      const m = pick(ev.form);
      const lead = {
        id, form: ev.form, name: clip(ev.name, 100), phone, text: clip(ev.text, 2000),
        page: clip(ev.page), landing: clip(ev.landing), referrer: clip(ev.referrer), tags,
        createdAt: now(), managerId: m?.id ?? null, handledAt: null, repeats: 0,
        dealId: null, sync: 'queued', rev: 1, syncedRev: 0, attempts: 0, nextAt: now(), leaseUntil: 0, tried: false, error: null,
        invoice: 0, paid: 0, steps: [],
      };
      step(lead, 'form', FORMS[ev.form]);
      step(lead, 'manager', m ? `${m.name}, по правилу` : 'Свободных менеджеров нет');
      store.put('leads', id, lead);
      store.put('events', eventId, { leadId: id });
      return { lead, duplicate: false };
    });
  }

  // ---- Доставка в CRM ----
  // Заявка хранит нужное состояние и номер его версии. Доставка приводит сделку к этому состоянию.
  function dealFields(lead) {
    const c = cfg();
    const paid = lead.invoice > 0 && lead.paid >= lead.invoice;
    return {
      originId: lead.id, title: `${FORMS[lead.form]}: ${lead.name || lead.phone} (${lead.id})`,
      name: lead.name, phone: lead.phone, text: lead.text, page: lead.page, landing: lead.landing, referrer: lead.referrer,
      tags: lead.tags, managerId: lead.managerId, amount: lead.invoice, paid: lead.paid,
      category: c.category, stage: paid ? c.stagePaid : null, stageNew: c.stageNew,
    };
  }

  function claim(id, force) {
    return store.tx(() => {
      const lead = store.get('leads', id);
      if (!lead || lead.sync === 'done') return null;
      if (lead.sync === 'sending' && lead.leaseUntil > now()) return null;
      if (lead.sync === 'failed' && !force) return null;
      if (lead.sync === 'queued' && lead.nextAt > now() && !force) return null;
      if (lead.sync === 'failed') lead.attempts = 0;
      lead.sync = 'sending';
      lead.leaseUntil = now() + cfg().leaseSeconds * 1000;
      lead.attempts++;
      store.put('leads', id, lead);
      return lead;
    });
  }

  async function deliver(id, force = false) {
    const job = claim(id, force);
    if (!job) return false;
    let phase = job.dealId ? 'Обновление сделки' : 'Создание сделки';
    try {
      let dealId = job.dealId, found = false, fresh = false;
      if (!dealId && job.tried) {
        // Прошлая попытка могла создать сделку, а ответ не дошёл. Сначала ищем.
        phase = 'Поиск сделки';
        dealId = await crm.findDeal(job.id);
        found = !!dealId;
        phase = 'Создание сделки';
      }
      if (!dealId) {
        const l = store.get('leads', id); l.tried = true; store.put('leads', id, l);
        dealId = await crm.createDeal(dealFields(job));
        fresh = true;
      }
      if (!fresh) { phase = 'Обновление сделки'; await crm.updateDeal(dealId, dealFields(job)); }
      store.tx(() => {
        const l = store.get('leads', id);
        if (!l.dealId) step(l, 'deal', found ? `Сделка ${dealId} найдена, вторая не создана` : `Сделка ${dealId}`);
        l.dealId = dealId; l.syncedRev = job.rev; l.error = null; l.attempts = 0; l.leaseUntil = 0;
        // Пока шла отправка, заявка могла измениться. Тогда отправляем ещё раз.
        l.sync = l.rev > job.rev ? 'queued' : 'done'; l.nextAt = now();
        store.put('leads', id, l);
        for (const e of store.all('log')) if (e.leadId === id && e.kind === 'delivery' && !e.fixedAt) store.put('log', e.id, { ...e, fixedAt: now() });
      });
      return true;
    } catch (e) {
      const retry = e.retry !== false;
      store.tx(() => {
        const l = store.get('leads', id), d = cfg().delays;
        const more = retry && l.attempts <= d.length;
        l.error = e.message; l.leaseUntil = 0;
        l.sync = more ? 'queued' : 'failed';
        l.nextAt = more ? now() + d[l.attempts - 1] * 1000 : 0;
        store.put('leads', id, l);
        log({ kind: 'delivery', leadId: id, step: phase, reason: e.message, attempt: l.attempts, nextAt: l.nextAt });
      });
      return false;
    }
  }

  let running = null;
  function tick({ force = false } = {}) {
    if (running) return running;
    running = (async () => {
      store.tx(assignWaiting);
      let n = 0;
      for (const l of store.all('leads')) if (l.sync !== 'done' && await deliver(l.id, force && l.sync !== 'failed')) n++;
      return n;
    })().finally(() => { running = null; });
    return running;
  }

  // ---- Действия менеджера ----
  const change = (id, fn) => store.tx(() => {
    const lead = store.get('leads', id);
    if (!lead) throw new TypeError(`Нет заявки ${id}`);
    const r = fn(lead);
    store.put('leads', id, lead);
    return r ?? lead;
  });
  const assign = (id, managerId) => change(id, (l) => {
    const m = cfg().managers.find((x) => x.id === Number(managerId));
    if (!m) throw new TypeError('Нет такого менеджера');
    l.managerId = m.id; step(l, 'manager', `${m.name}, вручную`); touch(l);
  });
  const handle = (id) => change(id, (l) => {
    if (l.handledAt) return;
    l.handledAt = now(); step(l, 'handled', 'Взята в работу');
  });
  const retry = (id) => deliver(id, true);

  // ---- Оплата ----
  // Номер платежа принадлежит ровно одной заявке. По нему и связываем.
  const invoice = (id, amount) => {
    amount = Math.round(Number(amount));
    if (!(amount > 0)) throw new TypeError('Укажите сумму');
    return change(id, (l) => {
      const orderId = `${id}-${next('inv:' + id, 0)}`;
      store.put('invoices', orderId, { orderId, leadId: id, amount });
      l.invoice += amount;
      step(l, 'invoice', `Счёт ${orderId}`); touch(l);
      return { orderId, amount };
    });
  };

  function recount(leadId) {
    const sum = store.all('payments').filter((p) => p.leadId === leadId && p.confirmed && !p.refunded).reduce((s, p) => s + p.amount, 0);
    const l = store.get('leads', leadId);
    if (l.paid === sum) return;
    l.paid = sum;
    touch(l);
    store.put('leads', leadId, l);
  }

  async function payment(body) {
    if (!await checkToken(body, cfg().password)) {
      log({ kind: 'payment', step: 'Уведомление банка', reason: 'Подпись не совпала, платёж не принят', attempt: 1 });
      return { ok: false, result: 'bad-signature' };
    }
    return store.tx(() => {
      const id = String(body.PaymentId), status = String(body.Status), amount = Number(body.Amount);
      const key = `${id}:${status}`;
      if (!store.add('payevents', key, { key, at: now(), amount })) {
        const p = store.get('payments', id);
        if (p) { p.repeats++; store.put('payments', id, p); }
        return { ok: true, result: 'repeat', payment: p };
      }
      if (!['CONFIRMED', 'REFUNDED', 'PARTIAL_REFUNDED'].includes(status)) return { ok: true, result: 'ignored' };
      const inv = store.get('invoices', String(body.OrderId));
      const p = store.get('payments', id) ?? {
        id, orderId: String(body.OrderId), amount: 0, phone: phoneKey(body.Data?.Phone), at: now(),
        leadId: inv?.leadId ?? null, confirmed: false, refunded: false, check: null, repeats: 0, linkedBy: inv ? 'номер' : null,
      };
      if (status === 'CONFIRMED') { p.confirmed = true; p.amount = amount; if (inv && inv.amount !== amount) p.check = 'Сумма не равна счёту'; }
      if (status === 'REFUNDED') p.refunded = true;
      if (status === 'PARTIAL_REFUNDED') p.check = 'Частичный возврат, сверьте сумму в Т-Кассе';
      store.put('payments', id, p);
      if (p.leadId) {
        const l = store.get('leads', p.leadId);
        step(l, 'paid', status === 'CONFIRMED' ? `Платёж ${id}` : status === 'REFUNDED' ? `Возврат по платежу ${id}` : `Частичный возврат по платежу ${id}`);
        store.put('leads', l.id, l);
        recount(p.leadId);
      }
      return { ok: true, result: p.leadId ? 'linked' : 'unmatched', payment: p };
    });
  }

  // Подсказка для платежа без заявки. Сама ничего не связывает.
  function hints(paymentId) {
    const p = store.get('payments', String(paymentId));
    if (!p) return [];
    return store.all('leads').map((l) => {
      const why = [];
      if (p.phone && p.phone === l.phone) why.push('тот же телефон');
      if (l.invoice && l.invoice - l.paid === p.amount) why.push('та же сумма');
      return { leadId: l.id, name: l.name, why };
    }).filter((x) => x.why.length).sort((a, b) => b.why.length - a.why.length);
  }

  const link = (paymentId, leadId) => store.tx(() => {
    const p = store.get('payments', String(paymentId)), l = store.get('leads', leadId);
    if (!p || !l) throw new TypeError('Нет такого платежа или заявки');
    if (p.leadId) throw new TypeError(`Платёж уже привязан к ${p.leadId}`);
    p.leadId = leadId; p.linkedBy = 'менеджер';
    store.put('payments', p.id, p);
    if (!l.invoice) l.invoice = p.amount;
    step(l, 'paid', `Платёж ${p.id}, привязан вручную`);
    store.put('leads', leadId, l);
    recount(leadId);
    return p;
  });

  // Менеджер сдвинул сделку в Битрикс24: значит, заявку взяли в работу.
  async function dealChanged(dealId) {
    const lead = store.all('leads').find((l) => String(l.dealId) === String(dealId));
    if (!lead || lead.handledAt) return false;
    const deal = await crm.getDeal(dealId);
    if (!deal || deal.stage === cfg().stageNew) return false;
    handle(lead.id);
    return true;
  }

  function saveSettings(patch) {
    const allowed = ['managers', 'rules', 'answerMinutes', 'autoAssign'];
    const c = cfg();
    for (const k of allowed) if (k in patch) c[k] = patch[k];
    store.put('meta', 'settings', c);
    store.tx(assignWaiting);
    return state().settings;
  }

  function state() {
    const c = cfg(), t = now();
    const { password, ...settings } = c;
    const leads = store.all('leads').map((l) => ({
      ...l,
      manager: c.managers.find((m) => m.id === l.managerId)?.name ?? null,
      late: !l.handledAt && t - l.createdAt > c.answerMinutes * 60000,
    })).sort((a, b) => Number(b.id.slice(2)) - Number(a.id.slice(2)));
    const payments = store.all('payments');
    return {
      now: t, leads, payments, settings,
      unmatched: payments.filter((p) => !p.leadId).map((p) => ({ ...p, hints: hints(p.id) })),
      log: store.all('log').sort((a, b) => b.id - a.id),
    };
  }

  return { submit, tick, deliver, retry, assign, handle, invoice, payment, hints, link, dealChanged, saveSettings, state, lead: (id) => store.get('leads', id) };
}
