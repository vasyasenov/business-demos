import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer } from '../leads/server.js';
import { buildNotification } from '../leads/tkassa.js';
import { fakeBitrix } from './fake-bitrix-server.js';

const until = async (fn, ms = 4000) => { const end = Date.now() + ms; while (!fn()) { if (Date.now() > end) throw new Error('не дождались'); await new Promise((r) => setTimeout(r, 15)); } };
const dir = mkdtempSync(join(tmpdir(), 'srv-')); test.after(() => rmSync(dir, { recursive: true }));
const auth = { Authorization: 'Basic ' + Buffer.from('m:panel').toString('base64') };
let n = 0;
async function run(fn) {
  const b = await fakeBitrix();
  const opt = { db: join(dir, `${++n}.db`), webhook: b.url, password: 'pw', panelPassword: 'panel', origins: ['https://shop.example'], bitrixToken: 'app', tickMs: 20, settings: { delays: [.05, .05, .05, .05, .1, .1, .1, .1, .1, .1, .1, .1], leaseSeconds: 1 } };
  const x = { b, s: await startServer(opt), restart: async () => { await x.s.close(); x.s = await startServer(opt); } };
  x.post = (p, body, h = {}) => fetch(x.s.url + p, { method: 'POST', headers: { 'Content-Type': 'application/json', ...h }, body: JSON.stringify(body) });
  try { await fn(x); } finally { await x.s.close(); b.close(); }
}
const lead = (o = {}) => ({ eventId: 'e1', form: 'question', name: 'Олег', phone: '+79001112233', text: 'Вопрос', page: 'https://shop.example/p', tags: { utm_source: 'yandex', yclid: '5' }, ...o });

test('сделка с контактом, метками и страницей', () => run(async ({ b, post }) => {
  const r = await post('/api/leads', lead(), { Origin: 'https://shop.example' });
  assert.equal(r.headers.get('access-control-allow-origin'), 'https://shop.example');
  assert.deepEqual(await r.json(), { number: 'L-1001', duplicate: false });
  await until(() => b.s.items[2].length); const d = b.s.items[2][0];
  assert.equal(d.originId, 'L-1001'); assert.equal(d.utmSource, 'yandex'); assert.match(d.comments, /yclid: 5/); assert.equal(d.contactId, b.s.items[3][0].id);
}));

test('Битрикс24 отключён, сервер перезапущен с очередью, потом одна сделка', () => run(async (x) => {
  x.b.s.on = false; await x.post('/api/leads', lead());
  await until(() => x.s.core.state().log.length); await x.restart();
  assert.equal(x.s.core.state().leads.length, 1); assert.equal(x.b.s.items[2].length, 0);
  x.b.s.on = true; await until(() => x.s.core.lead('L-1001').sync === 'done');
  assert.equal(x.b.s.items[2].length, 1);
  assert.ok(!JSON.stringify(x.s.core.state()).includes('secretcode'), 'адрес вебхука не должен попадать в журнал');
}));

test('ответ потерян: вторая сделка и второй контакт не созданы', () => run(async ({ b, s, post }) => {
  b.s.loseNext = true; await post('/api/leads', lead()); await until(() => s.core.lead('L-1001')?.sync === 'done');
  assert.equal(b.s.items[2].length, 1); assert.equal(b.s.items[3].length, 1);
}));

test('лимит запросов Битрикс24: ждём и доставляем', () => run(async ({ b, s, post }) => {
  b.s.limit = 2; await post('/api/leads', lead()); await until(() => s.core.lead('L-1001')?.sync === 'done'); assert.equal(b.s.items[2].length, 1);
}));

test('оплата: OK на верное и повторное уведомление, 403 на чужое', () => run(async ({ b, s, post }) => {
  await post('/api/leads', lead());
  const inv = (await (await post('/api/act', { name: 'invoice', args: ['L-1001', 890000] }, auth)).json()).result;
  const note = await buildNotification({ orderId: inv.orderId, paymentId: 10, amount: 890000 }, 'pw');
  for (let i = 0; i < 2; i++) { const r = await post('/api/tkassa', note); assert.equal(r.status, 200); assert.equal(await r.text(), 'OK'); }
  assert.equal((await post('/api/tkassa', { ...note, Amount: 5 })).status, 403);
  await until(() => b.s.items[2][0]?.stageId === 'WON'); assert.equal(b.s.items[2][0].opportunity, 8900); assert.equal(s.core.lead('L-1001').paid, 890000);
}));

test('панель закрыта паролем, лишние действия и файлы недоступны', () => run(async ({ s, post }) => {
  assert.equal((await fetch(s.url + '/')).status, 401); assert.equal((await fetch(s.url + '/api/state')).status, 401);
  assert.equal((await post('/api/act', { name: 'submit', args: [] }, auth)).status, 400);
  for (const f of ['server.js', '..%2fpackage.json', '1.db']) assert.equal((await fetch(`${s.url}/${f}`, { headers: auth })).status, 404);
  const st = await (await fetch(s.url + '/api/state', { headers: auth })).text(); assert.ok(!st.includes('"password"'));
  assert.equal((await post('/api/leads', lead({ phone: '1' }))).status, 422);
}));

test('менеджер сдвинул сделку в Битрикс24: заявка в работе', () => run(async ({ b, s, post }) => {
  await post('/api/leads', lead()); await until(() => s.core.lead('L-1001')?.sync === 'done');
  const id = b.s.items[2][0].id; b.s.items[2][0].stageId = 'PREPARATION';
  const hook = (t) => fetch(s.url + '/api/bitrix', { method: 'POST', body: new URLSearchParams({ 'data[FIELDS][ID]': id, 'auth[application_token]': t }) });
  assert.equal((await hook('x')).status, 403); assert.equal((await hook('app')).status, 200); assert.ok(s.core.lead('L-1001').handledAt);
}));
