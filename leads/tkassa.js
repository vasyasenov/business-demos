// Подпись Т-Кассы: корневые параметры без Token и вложенных объектов + Password,
// сортировка по ключу, склейка значений, SHA-256.
export async function makeToken(params, password) {
  const data = { Password: password };
  for (const [k, v] of Object.entries(params)) {
    if (k === 'Token' || v === null || v === undefined || typeof v === 'object') continue;
    data[k] = String(v);
  }
  const raw = Object.keys(data).sort().map((k) => data[k]).join('');
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw));
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function checkToken(body, password) {
  if (!password || typeof body?.Token !== 'string') return false;
  const good = await makeToken(body, password);
  const got = body.Token.toLowerCase();
  if (good.length !== got.length) return false;
  let diff = 0;
  for (let i = 0; i < good.length; i++) diff |= good.charCodeAt(i) ^ got.charCodeAt(i);
  return diff === 0;
}

// Уведомление в том виде, в каком его присылает банк. Нужно для демо и тестов.
export async function buildNotification({ orderId, paymentId, status = 'CONFIRMED', amount, phone }, password, terminal = 'DEMO') {
  const body = { TerminalKey: terminal, OrderId: orderId, Success: true, Status: status, PaymentId: paymentId, ErrorCode: '0', Amount: amount };
  if (phone) body.Data = { Phone: phone };
  body.Token = await makeToken(body, password);
  return body;
}
