import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { timingSafeEqual, createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createCore } from './core.js';
import { sqliteStore } from './sqlite-store.js';
import { bitrix } from './bitrix.js';

const HERE = new URL('./', import.meta.url);
const TYPES = { html: 'text/html', js: 'text/javascript', css: 'text/css' };
const PUBLIC = new Set(['index.html', 'app.js', 'style.css', 'core.js', 'store.js', 'fake-crm.js', 'tkassa.js', 'scenarios.js', 'attribution.js']);
const ACTIONS = ['assign', 'handle', 'retry', 'invoice', 'link', 'saveSettings'];
const same = (a, b) => timingSafeEqual(createHash('sha256').update(String(a)).digest(), createHash('sha256').update(String(b)).digest());

export function startServer({ db, webhook, password, panelPassword, origins = [], bitrixToken = '', port = 0, settings = {}, tickMs = 1000 }) {
  if (!password || !panelPassword) throw new Error('Нужны пароль терминала Т-Кассы и пароль панели');
  const store = sqliteStore(db);
  const core = createCore({ store, crm: bitrix(webhook), settings });
  // Пароль терминала берётся из окружения при каждом запуске, а не из старой базы.
  store.put('meta', 'settings', { ...store.get('meta', 'settings'), ...settings, password });

  const send = (res, code, body, type = 'application/json', extra = {}) => {
    res.writeHead(code, { 'Content-Type': `${type}; charset=utf-8`, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra });
    res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
  };
  async function read(req) {
    const parts = []; let n = 0;
    for await (const c of req) { n += c.length; if (n > 65536) throw Object.assign(new Error('Слишком большой запрос'), { code: 413 }); parts.push(c); }
    return Buffer.concat(parts).toString('utf8');
  }
  const json = async (req) => { try { return JSON.parse(await read(req)); } catch (e) { throw e.code ? e : Object.assign(new Error('Неверный JSON'), { code: 400 }); } };
  const allowed = (req) => {
    const [kind, v] = (req.headers.authorization ?? '').split(' ');
    return kind === 'Basic' && same(Buffer.from(v ?? '', 'base64').toString().split(':').slice(1).join(':'), panelPassword);
  };

  const server = http.createServer(async (req, res) => {
    try {
      const path = new URL(req.url, 'http://x').pathname;
      if (path === '/api/leads') {
        const origin = req.headers.origin;
        const cors = origin && origins.includes(origin) ? { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Headers': 'Content-Type', Vary: 'Origin' } : {};
        if (req.method === 'OPTIONS') return send(res, 204, '', 'text/plain', cors);
        if (req.method !== 'POST') return send(res, 405, { error: 'POST' });
        const { lead, duplicate } = core.submit(await json(req));
        // Отвечаем сразу после записи в базу. CRM посетителя не задерживает.
        send(res, 200, { number: lead.id, duplicate }, undefined, cors);
        return void core.tick();
      }
      if (path === '/api/tkassa' && req.method === 'POST') {
        const r = await core.payment(await json(req));
        send(res, r.ok ? 200 : 403, r.ok ? 'OK' : 'BAD TOKEN', 'text/plain');
        return void core.tick();
      }
      if (path === '/api/bitrix' && req.method === 'POST') {
        const p = new URLSearchParams(await read(req));
        if (!bitrixToken || !same(p.get('auth[application_token]') ?? '', bitrixToken)) return send(res, 403, 'BAD TOKEN', 'text/plain');
        await core.dealChanged(p.get('data[FIELDS][ID]'));
        return send(res, 200, 'OK', 'text/plain');
      }
      if (!allowed(req)) return send(res, 401, 'Нужен пароль', 'text/plain', { 'WWW-Authenticate': 'Basic realm="Leads", charset="UTF-8"' });
      if (path === '/api/state') return send(res, 200, core.state());
      if (path === '/api/act' && req.method === 'POST') {
        // Чужая страница не должна нажимать кнопки за менеджера, у которого открыта панель.
        if (!/^application\/json/.test(req.headers['content-type'] ?? '')) return send(res, 415, { error: 'JSON' });
        const { name, args = [] } = await json(req);
        if (!ACTIONS.includes(name) || !Array.isArray(args)) return send(res, 400, { error: 'Нет такого действия' });
        const r = await core[name](...args);
        send(res, 200, { result: r ?? null });
        return void core.tick();
      }
      const file = path === '/' ? 'index.html' : path.slice(1);
      if (!PUBLIC.has(file)) return send(res, 404, 'Нет такой страницы', 'text/plain');
      let body = await readFile(fileURLToPath(new URL(file, HERE)), 'utf8');
      if (file === 'index.html') body = body.replace('<html ', '<html data-server ');
      send(res, 200, body, TYPES[file.split('.').pop()]);
    } catch (e) {
      const code = e.code >= 400 && e.code < 500 ? e.code : e instanceof TypeError ? 422 : 500;
      if (code === 500) console.error(e);
      if (!res.headersSent) send(res, code, { error: code === 500 ? 'Ошибка сервера' : e.message });
    }
  });
  const timer = setInterval(() => core.tick().catch(console.error), tickMs);
  return new Promise((ok) => server.listen(port, '127.0.0.1', () => ok({
    core, url: `http://127.0.0.1:${server.address().port}`,
    close: async () => { clearInterval(timer); await new Promise((r) => { server.close(r); server.closeAllConnections(); }); await core.tick(); store.close(); },
  })));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const e = process.env;
  const s = await startServer({
    db: e.DB ?? 'leads.db', webhook: e.BITRIX_WEBHOOK ?? '', password: e.TKASSA_PASSWORD, panelPassword: e.PANEL_PASSWORD,
    origins: (e.SITE_ORIGINS ?? '').split(',').filter(Boolean), bitrixToken: e.BITRIX_APP_TOKEN, port: Number(e.PORT ?? 8080),
  });
  console.log(`Панель: ${s.url}`);
}
