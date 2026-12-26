import test from 'node:test';
import assert from 'node:assert/strict';
import { rmSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCore, CrmError } from '../leads/core.js';
import { memoryStore } from '../leads/store.js';
import { sqliteStore } from '../leads/sqlite-store.js';
import { fakeCrm } from '../leads/fake-crm.js';
import { SCENARIOS } from '../leads/scenarios.js';
import { makeToken, buildNotification } from '../leads/tkassa.js';
import { capture } from '../leads/attribution.js';

const password = 'secret';
function setup(store = memoryStore(), settings = {}) {
  let n = 0; const clock = { t: Date.UTC(2026, 11, 26, 9) };
  const crm = fakeCrm();
  const core = createCore({ store, crm, now: () => clock.t, settings: { password, ...settings } });
  const flush = async () => { clock.t += 4e6; await core.tick(); };
  return { core, crm, clock, password, uid: () => `id-${++n}`, flush, store };
}
const ev = (x = {}) => ({ eventId: 'e1', form: 'call', name: 'Пётр', phone: '8 (900) 111-22-33', page: 'https://shop.example/', ...x });

const dir = mkdtempSync(join(tmpdir(), 'leads-'));
test.after(() => rmSync(dir, { recursive: true }));

for (const [name, make] of [['память', () => memoryStore()], ['SQLite', () => sqliteStore(join(dir, `${Math.random()}.db`))]])
  for (const s of SCENARIOS)
    test(`${name}: ${s.title}`, async () => { const r = await s.run(setup(make())); assert.ok(r.ok, r.got); });

test('подпись совпадает с примером из документации Т-Кассы', async () => {
  const t = await makeToken({ TerminalKey: 'MerchantTerminalKey', Amount: 19200, OrderId: '00000', Description: 'Подарочная карта на 1000 рублей', DATA: { Phone: '+71234567890' } }, '11111111111111');
  assert.equal(t, '72dd466f8ace0a37a1f740ce5fb78101712bc0665d91a8108c7c8a0ccd426db2');
});

test('подделанная сумма не проходит', async () => {
  const { core } = setup(); const { lead } = core.submit(ev()); const inv = core.invoice(lead.id, 1000);
  const n = await buildNotification({ orderId: inv.orderId, paymentId: 'p', amount: 1000 }, password);
  assert.equal((await core.payment({ ...n, Amount: 1 })).result, 'bad-signature');
  assert.equal(core.lead(lead.id).paid, 0);
  assert.equal(core.state().log[0].kind, 'payment');
});

test('одновременные отправки создают одну сделку', async () => {
  const x = setup(); x.crm.s.delay = 5; const { lead } = x.core.submit(ev());
  await Promise.all([x.core.deliver(lead.id), x.core.deliver(lead.id, true), x.core.tick(), x.core.retry(lead.id)]);
  assert.equal(x.crm.s.deals.length, 1);
});

test('изменение во время отправки не теряется', async () => {
  const x = setup(); x.crm.s.delay = 10; const { lead } = x.core.submit(ev());
  const p = x.core.deliver(lead.id); x.core.assign(lead.id, 13); await p;
  assert.equal(x.core.lead(lead.id).sync, 'queued');
  await x.flush();
  assert.equal(x.crm.s.deals[0].managerId, 13); assert.equal(x.crm.s.deals.length, 1);
});

test('сервер упал во время отправки: после запуска одна сделка', async () => {
  const path = join(dir, 'restart.db'); const s1 = sqliteStore(path); const a = setup(s1);
  const { lead } = a.core.submit(ev());
  // Сделка в CRM создана, но процесс умер раньше, чем записал ответ.
  let created; const dying = { ...a.crm, createDeal: async (f) => { created = await a.crm.createDeal(f); return new Promise(() => {}); } };
  createCore({ store: s1, crm: dying, now: () => a.clock.t }).deliver(lead.id);
  await new Promise((r) => setTimeout(r, 20)); assert.ok(created); s1.close();
  const s2 = sqliteStore(path); const core = createCore({ store: s2, crm: a.crm, now: () => a.clock.t });
  assert.equal(core.lead(lead.id).sync, 'sending');
  await core.tick(); assert.equal(a.crm.s.deals.length, 1); assert.equal(core.lead(lead.id).dealId, null);
  a.clock.t += 61000; await core.tick();
  assert.equal(a.crm.s.deals.length, 1); assert.equal(core.lead(lead.id).dealId, created); s2.close();
});

test('попытки кончаются, повтор вручную доставляет', async () => {
  const x = setup(); x.crm.s.on = false; const { lead } = x.core.submit(ev());
  for (let i = 0; i < 8; i++) await x.flush();
  assert.equal(x.core.lead(lead.id).sync, 'failed'); assert.equal(x.core.state().log.length, 6);
  x.crm.s.on = true; await x.flush(); assert.equal(x.crm.s.deals.length, 0);
  assert.ok(await x.core.retry(lead.id)); assert.equal(x.crm.s.deals.length, 1);
  assert.ok(x.core.state().log.every((e) => e.fixedAt));
});

test('ошибка данных не повторяется впустую', async () => {
  const x = setup(); x.crm.createDeal = async () => { throw new CrmError('Нет такого этапа', { retry: false }); };
  const { lead } = x.core.submit(ev()); await x.flush(); assert.equal(x.core.lead(lead.id).sync, 'failed');
});

test('менеджеры по очереди, без свободных заявка без ответственного', async () => {
  const x = setup(); const ids = [1, 2, 3].map((i) => x.core.submit(ev({ eventId: 'q' + i })).lead.managerId);
  assert.deepEqual(ids, [11, 12, 11]);
  const off = x.core.state().settings.managers.map((m) => ({ ...m, on: false })); x.core.saveSettings({ managers: off });
  const l = x.core.submit(ev({ eventId: 'q9' })).lead; assert.equal(l.managerId, null);
  await x.flush(); assert.equal(x.core.lead(l.id).managerId, null);
  x.core.saveSettings({ managers: off.map((m) => ({ ...m, on: m.id === 12 })) });
  assert.equal(x.core.lead(l.id).managerId, 12);
});

test('рабочее время учитывается по Москве', () => {
  const m = [{ id: 11, name: 'А', on: true, from: 9, to: 18 }];
  const x = setup(memoryStore(), { managers: m, rules: { call: [11] } });
  assert.equal(x.core.submit(ev({ eventId: 'd' })).lead.managerId, 11);       // 12:00 МСК
  x.clock.t = Date.UTC(2026, 11, 26, 15); assert.equal(x.core.submit(ev({ eventId: 'n' })).lead.managerId, null); // 18:00 МСК
});

test('просрочка видна и снимается', () => {
  const x = setup(); const { lead } = x.core.submit(ev()); assert.equal(x.core.state().leads[0].late, false);
  x.clock.t += 16 * 60000; assert.equal(x.core.state().leads[0].late, true);
  x.core.handle(lead.id); assert.equal(x.core.state().leads[0].late, false);
});

test('ручная привязка: подсказка есть, повторно привязать нельзя', async () => {
  const x = setup(); const { lead } = x.core.submit(ev()); const other = x.core.submit(ev({ eventId: 'e2' })).lead;
  await x.core.payment(await buildNotification({ orderId: 'zzz', paymentId: 77, amount: 500, phone: '+79001112233' }, password));
  assert.equal(x.core.hints(77).length, 2); assert.equal(x.core.lead(lead.id).paid, 0);
  x.core.link(77, lead.id); assert.equal(x.core.lead(lead.id).paid, 500);
  assert.throws(() => x.core.link(77, other.id)); assert.equal(x.core.state().unmatched.length, 0);
});

test('возврат обнуляет оплату, даже если пришёл раньше подтверждения', async () => {
  for (const order of [['CONFIRMED', 'REFUNDED'], ['REFUNDED', 'CONFIRMED']]) {
    const x = setup(); const { lead } = x.core.submit(ev()); const inv = x.core.invoice(lead.id, 700);
    for (const status of order) await x.core.payment(await buildNotification({ orderId: inv.orderId, paymentId: 5, amount: 700, status }, password));
    assert.equal(x.core.lead(lead.id).paid, 0);
  }
});

test('две разные оплаты одной заявки складываются', async () => {
  const x = setup(); const { lead } = x.core.submit(ev());
  for (const i of [1, 2]) { const inv = x.core.invoice(lead.id, 300); await x.core.payment(await buildNotification({ orderId: inv.orderId, paymentId: i, amount: 300 }, password)); }
  await x.flush(); assert.equal(x.core.lead(lead.id).paid, 600); assert.equal(x.crm.s.deals[0].stage, 'WON');
});

test('метки сохраняются при переходе на другую страницу', () => {
  const m = new Map(), s = { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) };
  capture('https://shop.example/a?utm_source=yandex&yclid=9', 'https://ya.ru/', s);
  const r = capture('https://shop.example/contacts/', 'https://shop.example/a', s);
  assert.deepEqual(r.tags, { utm_source: 'yandex', yclid: '9' }); assert.equal(r.referrer, 'https://ya.ru/');
});

test('неверный телефон и форма не принимаются', () => {
  const { core } = setup(); assert.throws(() => core.submit(ev({ phone: '123' }))); assert.throws(() => core.submit(ev({ form: 'x' }))); assert.throws(() => core.submit(ev({ eventId: '' })));
});
