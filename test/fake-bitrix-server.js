import http from 'node:http';
// Замена портала Битрикс24 по HTTP: те же методы и формат ответа, что использует bitrix.js.
export function fakeBitrix() {
  const s = { on: true, limit: 0, loseNext: false, items: { 2: [], 3: [] }, calls: [], last: 100 };
  const server = http.createServer(async (req, res) => {
    let b = ''; for await (const c of req) b += c;
    const p = JSON.parse(b || '{}'), m = req.url.split('/').pop(); s.calls.push(m);
    const out = (code, v) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(v)); };
    if (!s.on) return req.socket.destroy();
    if (s.limit > 0) { s.limit--; return out(503, { error: 'QUERY_LIMIT_EXCEEDED', error_description: 'Too many requests' }); }
    const T = s.items[p.entityTypeId];
    if (m === 'crm.duplicate.findbycomm') { const ids = s.items[3].filter((c) => c.fm.some((f) => p.values.includes(f.value))).map((c) => c.id); return out(200, { result: ids.length ? { CONTACT: ids } : [] }); }
    if (m === 'crm.item.list') return out(200, { result: { items: T.filter((d) => Object.entries(p.filter).every(([k, v]) => d[k.replace(/^=/, '')] === v)) } });
    if (m === 'crm.item.add') { const item = { id: ++s.last, ...p.fields }; T.push(item); if (s.loseNext && p.entityTypeId === 2) { s.loseNext = false; return req.socket.destroy(); } return out(200, { result: { item } }); }
    if (m === 'crm.item.update') { const item = T.find((d) => d.id === p.id); if (!item) return out(400, { error: 'NOT_FOUND', error_description: 'Элемент не найден' }); Object.assign(item, p.fields); return out(200, { result: { item } }); }
    if (m === 'crm.item.get') return out(200, { result: { item: T.find((d) => d.id === Number(p.id)) } });
    out(400, { error: 'ERROR_METHOD_NOT_FOUND' });
  });
  return new Promise((ok) => server.listen(0, '127.0.0.1', () => ok({ s, url: `http://127.0.0.1:${server.address().port}/rest/1/secretcode/`, close: () => { server.closeAllConnections(); server.close(); } })));
}
