import { CrmError } from './core.js';

// Битрикс24 через входящий вебхук: https://portal.bitrix24.ru/rest/<user>/<код>/
const SOURCE = 'site-forms';
const DEAL = 2, CONTACT = 3;

export function bitrix(webhook, { fetch: f = fetch, timeout = 15000 } = {}) {
  const base = webhook.replace(/\/?$/, '/');

  async function call(method, params) {
    let res, body;
    try {
      res = await f(base + method, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(params), signal: AbortSignal.timeout(timeout),
      });
      body = await res.json();
    } catch (e) {
      // Адрес вебхука секретный, в текст ошибки он попадать не должен.
      throw new CrmError(e.name === 'TimeoutError' ? 'Битрикс24 не ответил вовремя' : 'Битрикс24 не отвечает');
    }
    if (body.error) {
      const code = String(body.error);
      const retry = res.status >= 500 || res.status === 429 || code === 'QUERY_LIMIT_EXCEEDED' || code === 'OPERATION_TIME_LIMIT';
      throw new CrmError(`Битрикс24: ${body.error_description || code}`, { retry });
    }
    if (!res.ok) throw new CrmError(`Битрикс24 вернул ошибку ${res.status}`, { retry: res.status >= 500 || res.status === 429 });
    return body.result;
  }

  async function contact(lead) {
    const known = await call('crm.duplicate.findbycomm', { entity_type: 'CONTACT', type: 'PHONE', values: ['+' + lead.phone] });
    const id = Array.isArray(known) ? null : known?.CONTACT?.[0];
    if (id) return Number(id);
    const r = await call('crm.item.add', {
      entityTypeId: CONTACT,
      fields: { name: lead.name || 'Без имени', fm: [{ typeId: 'PHONE', valueType: 'WORK', value: '+' + lead.phone }] },
    });
    return r.item.id;
  }

  const common = (l) => ({
    title: l.title,
    ...(l.managerId ? { assignedById: l.managerId } : {}),
    ...(l.stage ? { stageId: l.stage } : {}),
    ...(l.amount ? { opportunity: l.amount / 100, currencyId: 'RUB', isManualOpportunity: 'Y' } : {}),
  });

  return {
    async findDeal(originId) {
      const r = await call('crm.item.list', { entityTypeId: DEAL, select: ['id'], filter: { '=originatorId': SOURCE, '=originId': originId }, order: { id: 'ASC' } });
      return r.items[0]?.id ?? null;
    },
    async createDeal(l) {
      const contactId = await contact(l);
      const t = l.tags;
      const r = await call('crm.item.add', {
        entityTypeId: DEAL,
        fields: {
          ...common(l), categoryId: l.category, stageId: l.stage ?? l.stageNew, contactId,
          originatorId: SOURCE, originId: l.originId, sourceId: 'WEB', sourceDescription: l.page,
          utmSource: t.utm_source, utmMedium: t.utm_medium, utmCampaign: t.utm_campaign, utmContent: t.utm_content, utmTerm: t.utm_term,
          comments: [l.text, `Страница: ${l.page}`, l.landing && `Первая страница: ${l.landing}`, l.referrer && `Откуда: ${l.referrer}`, t.yclid && `yclid: ${t.yclid}`].filter(Boolean).join('\n'),
        },
      });
      return r.item.id;
    },
    async updateDeal(id, l) { await call('crm.item.update', { entityTypeId: DEAL, id, fields: common(l) }); },
    async getDeal(id) {
      const r = await call('crm.item.get', { entityTypeId: DEAL, id });
      return r.item && { id: r.item.id, stage: r.item.stageId };
    },
  };
}
