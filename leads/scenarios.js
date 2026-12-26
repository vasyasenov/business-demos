import { buildNotification } from './tkassa.js';

// Проверки из задачи. Одни и те же функции запускают кнопки в демо и автоматические тесты.
// ctx: { core, crm, password, uid, flush }, где flush отправляет всё, что ждёт в очереди.
const base = (uid, extra) => ({
  eventId: uid(), form: 'question', name: 'Проверка', phone: '+7 900 000-00-01', text: 'Есть ли мангал в наличии?',
  page: 'https://shop.example/catalog/mangaly/', landing: 'https://shop.example/?utm_source=yandex&utm_medium=cpc',
  tags: { utm_source: 'yandex', utm_medium: 'cpc' }, ...extra,
});
const dealsOf = (crm, id) => crm.s.deals.filter((d) => d.originId === id).length;
const rub = (k) => `${(k / 100).toLocaleString('ru-RU')} ₽`;

export const SCENARIOS = [
  {
    key: 'offline', title: 'CRM отключили на время отправки', expect: 'После включения одна сделка',
    async run({ core, crm, uid, flush }) {
      const was = crm.s.on; crm.s.on = false;
      try {
        const { lead } = core.submit(base(uid, { name: 'Отключённая CRM' }));
        await flush();
        const during = dealsOf(crm, lead.id), saved = !!core.lead(lead.id);
        crm.s.on = true;
        await flush(); await flush();
        const after = dealsOf(crm, lead.id);
        return { ok: saved && during === 0 && after === 1, got: `Пока CRM молчала: сделок ${during}, заявка сохранена. После включения: ${after}`, leads: [lead.id] };
      } finally { crm.s.on = was; }
    },
  },
  {
    key: 'repeat', title: 'То же событие пришло ещё раз', expect: 'Одна заявка и одна сделка',
    async run({ core, crm, uid, flush }) {
      const ev = base(uid, { name: 'Повтор события' });
      const a = core.submit(ev), b = core.submit(ev);
      await flush();
      const c = core.submit(ev);
      await flush();
      const deals = dealsOf(crm, a.lead.id);
      return { ok: b.duplicate && c.duplicate && a.lead.id === c.lead.id && deals === 1, got: `Событие пришло 3 раза, заявка одна (${a.lead.id}), сделок: ${deals}`, leads: [a.lead.id] };
    },
  },
  {
    key: 'second', title: 'Вторая заявка того же человека', expect: 'Две отдельные заявки и две сделки',
    async run({ core, crm, uid, flush }) {
      const a = core.submit(base(uid, { name: 'Один человек' })), b = core.submit(base(uid, { name: 'Один человек', form: 'call', text: '' }));
      await flush();
      const n = dealsOf(crm, a.lead.id) + dealsOf(crm, b.lead.id);
      return { ok: a.lead.id !== b.lead.id && n === 2, got: `Телефон один, заявки ${a.lead.id} и ${b.lead.id}, сделок: ${n}`, leads: [a.lead.id, b.lead.id] };
    },
  },
  {
    key: 'pay-repeat', title: 'Банк прислал уведомление об оплате дважды', expect: 'Сумма не изменилась',
    async run({ core, crm, uid, flush, password }) {
      const { lead } = core.submit(base(uid, { name: 'Повтор оплаты' }));
      const inv = core.invoice(lead.id, 890000);
      const note = await buildNotification({ orderId: inv.orderId, paymentId: uid(), amount: inv.amount }, password);
      await core.payment(note); await flush();
      const first = core.lead(lead.id).paid;
      const second = await core.payment(note); await flush();
      const last = core.lead(lead.id).paid;
      const deal = crm.s.deals.find((d) => d.originId === lead.id);
      return { ok: first === 890000 && last === first && second.result === 'repeat' && deal.paid === first, got: `После первого ${rub(first)}, после второго ${rub(last)}`, leads: [lead.id] };
    },
  },
  {
    key: 'unmatched', title: 'Платёж без совпадения', expect: 'Виден менеджеру и никуда не приписан',
    async run({ core, uid, password }) {
      const pid = uid();
      const r = await core.payment(await buildNotification({ orderId: 'касса-77', paymentId: pid, amount: 450000, phone: '+79000000009' }, password));
      const seen = core.state().unmatched.some((p) => p.id === pid);
      return { ok: r.result === 'unmatched' && seen, got: `Платёж на ${rub(450000)} в списке «Платежи без заявки»`, leads: [] };
    },
  },
  {
    key: 'two-leads', title: 'У покупателя две заявки на одну сумму', expect: 'Оплата попала в нужную, по номеру счёта',
    async run({ core, uid, flush, password }) {
      const p = { name: 'Две заявки', phone: '+7 900 000-00-02' };
      const a = core.submit(base(uid, p)).lead, b = core.submit(base(uid, { ...p, form: 'call' })).lead;
      core.invoice(a.id, 1250000); const ib = core.invoice(b.id, 1250000);
      await core.payment(await buildNotification({ orderId: ib.orderId, paymentId: uid(), amount: 1250000, phone: p.phone }, password));
      await flush();
      const pa = core.lead(a.id).paid, pb = core.lead(b.id).paid;
      return { ok: pa === 0 && pb === 1250000, got: `Счёт ${ib.orderId}. На ${a.id} ${rub(pa)}, на ${b.id} ${rub(pb)}`, leads: [a.id, b.id] };
    },
  },
  {
    key: 'lost', title: 'Сделка создана, но ответ CRM потерялся', expect: 'Повтор находит её, второй нет',
    async run({ core, crm, uid, flush }) {
      crm.s.loseNext = true;
      const { lead } = core.submit(base(uid, { name: 'Потерянный ответ' }));
      await flush(); await flush();
      const n = dealsOf(crm, lead.id), l = core.lead(lead.id);
      return { ok: n === 1 && l.sync === 'done' && !!l.dealId, got: `Первая попытка с ошибкой, вторая нашла сделку ${l.dealId}. Сделок: ${n}`, leads: [lead.id] };
    },
  },
];
