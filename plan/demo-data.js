import { day, buildSeries, MARKETS } from './core.js';
// Вымышленные данные: 50 артикулов, две площадки, 24 месяца. При каждом открытии одинаковые.
export function rng(seed) { let a = seed; return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const CATS = [
  ['Мангалы', 'М', [.35, .4, .8, 1.5, 2.1, 1.9, 1.7, 1.3, .8, .5, .3, .35], ['Складной 300', 'Складной 400', 'Складной 500', 'С крышей', 'Разборный', 'Для дачи 600', 'Для дачи 800', 'Чемодан', 'Настольный', 'С полкой']],
  ['Дровоколы', 'Д', [1.2, 1, .8, .7, .7, .6, .7, 1, 1.4, 1.6, 1.3, 1], ['Ручной 5 кг', 'Ручной 7 кг', 'Рычажный', 'Рычажный усиленный', 'Щепокол малый', 'Щепокол большой', 'Щепокол настенный', 'Конусный', 'Клин стальной', 'Подставка для колки']],
  ['Печи', 'П', [.5, .5, .8, 1.3, 1.7, 1.6, 1.4, 1.2, 1, .8, .6, .6], ['Под казан 8 л', 'Под казан 12 л', 'Под казан 16 л', 'Ракета малая', 'Ракета большая', 'Садовая', 'Садовая с трубой', 'Походная']],
  ['Аксессуары', 'А', [.6, .6, .9, 1.4, 1.7, 1.5, 1.3, 1.1, .8, .7, .6, .8], ['Шампур 45 см', 'Шампур 60 см', 'Набор шампуров', 'Решётка малая', 'Решётка большая', 'Кочерга', 'Совок', 'Щипцы', 'Веер', 'Пресс для гриля', 'Чехол для мангала', 'Крюк']],
  ['Дровницы', 'Г', [1.4, 1.1, .8, .6, .5, .5, .6, .8, 1.2, 1.6, 1.6, 1.3], ['Напольная', 'Настенная', 'Круглая', 'С полкой', 'Сумка для дров', 'Сумка большая']],
  ['Туризм', 'Т', [.5, .5, .7, 1, 1.5, 1.8, 1.9, 1.5, 1, .6, .5, .5], ['Горелка на щепе', 'Котелок', 'Тренога', 'Складной стол']],
];
export function demoData({ end = day('2026-12-25'), length = 730, seed = 26 } = {}) {
  const r = rng(seed), start = end - length + 1, items = [], rows = [], transit = [];
  const poisson = (l) => { if (l > 40) return Math.max(0, Math.round(l + Math.sqrt(l) * (r() + r() + r() + r() - 2) * 1.73)); const L = Math.exp(-l); let k = 0, p = 1; do { k++; p *= r(); } while (p > L); return k - 1; };
  for (const [category, code, year, names] of CATS) names.forEach((name, i) => {
    const small = category === 'Аксессуары', step = small ? 20 : 10;
    const it = { sku: `${code}-${String(i + 1).padStart(2, '0')}`, name, category, make: 10 + Math.floor(r() * 21), ship: 5 + Math.floor(r() * 6), step, moq: step * (small ? 5 + Math.floor(r() * 10) : 3 + Math.floor(r() * 9)), cost: small ? 150 + Math.floor(r() * 60) * 10 : 900 + Math.floor(r() * 45) * 100 };
    items.push(it);
    const size = (small ? 5 : 1.6) * (0.4 + r() * 1.7), growth = 0.85 + r() * 0.5, young = r() < 0.08 ? 640 : r() < 0.1 ? 420 : 0;
    MARKETS.forEach((mp, j) => {
      const level = size * (j ? 0.6 + r() * 0.9 : 1), begin = start + young, habit = 0.75 + r() * 0.6;
      const need = (d) => { const t = new Date(d * 864e5), m = t.getUTCMonth(), p = t.getUTCDate() / 30 - 0.5; return level * (year[m] + (year[(m + (p < 0 ? 11 : 1)) % 12] - year[m]) * Math.abs(p)) * growth ** ((d - start) / 365) * ([0, 6].includes(t.getUTCDay()) ? 1.2 : 0.92); };
      let stock = Math.round(need(begin) * 50) + 5; const way = []; const gapAt = r() < 0.12 ? begin + Math.floor(r() * (end - begin - 30)) : null;
      for (let d = begin; d <= end; d++) {
        for (const t of way) if (t.received === null && d >= t.arrives) { stock += t.qty; t.received = d; }
        const sold = Math.min(stock, poisson(need(d))); stock -= sold;
        if (gapAt === null || d < gapAt || d > gapAt + 5) rows.push({ date: d, sku: it.sku, mp, sold, stock });
        const coming = way.filter((t) => t.received === null).reduce((a, t) => a + t.qty, 0);
        // Прежний порядок закупки «на глаз»: смотрит на прошлый месяц и поэтому опаздывает к сезону.
        const lead = it.make + it.ship, usual = need(d - 25) * habit;
        if (d % 7 === j && stock + coming < usual * (lead + 12)) {
          const qty = Math.max(step, Math.ceil(usual * 42 / step) * step), due = d + lead;
          way.push({ sku: it.sku, mp, qty, sent: d, due, received: null, arrives: due + (r() < 0.15 ? 2 + Math.floor(r() * 8) : 0) });
        }
      }
      transit.push(...way.map(({ arrives, ...t }) => t));
    });
  });
  return { items, series: buildSeries(rows), transit };
}
