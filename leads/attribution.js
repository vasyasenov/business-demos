// Рекламные метки. Подключается на всех страницах сайта, а не только там, где форма:
// человек приходит по рекламе на одну страницу, а пишет с другой.
export const KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'yclid'];
const SLOT = 'lead_attribution';

export function capture(url, referrer, storage, now = Date.now()) {
  const u = new URL(url);
  const tags = {};
  for (const k of KEYS) { const v = u.searchParams.get(k); if (v) tags[k] = v.slice(0, 200); }
  const saved = read(storage, now);
  if (Object.keys(tags).length) {
    storage.setItem(SLOT, JSON.stringify({ tags, landing: url, referrer: referrer || '', at: now }));
  } else if (!saved) {
    storage.setItem(SLOT, JSON.stringify({ tags: {}, landing: url, referrer: referrer || '', at: now }));
  }
  return read(storage, now);
}

export function read(storage, now = Date.now(), days = 30) {
  try {
    const v = JSON.parse(storage.getItem(SLOT));
    return v && now - v.at < days * 864e5 ? v : null;
  } catch { return null; }
}
