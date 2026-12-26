import { CrmError } from './core.js';

// Замена Битрикс24 для демо и тестов: можно выключить или «потерять» ответ.
export function fakeCrm(saved = {}) {
  const s = { on: true, loseNext: false, delay: 0, deals: [], last: 500, calls: 0, ...saved };
  const wait = () => new Promise((r) => setTimeout(r, s.delay));
  const guard = async () => { s.calls++; await wait(); if (!s.on) throw new CrmError('Битрикс24 не отвечает'); };
  return {
    s,
    async findDeal(originId) { await guard(); return s.deals.find((d) => d.originId === originId)?.id ?? null; },
    async createDeal(f) {
      await guard();
      const d = { ...f, id: ++s.last, stage: f.stage ?? f.stageNew };
      s.deals.push(d);
      if (s.loseNext) { s.loseNext = false; throw new CrmError('Ответ Битрикс24 не дошёл'); }
      return d.id;
    },
    async updateDeal(id, f) {
      await guard();
      const d = s.deals.find((x) => x.id === id);
      if (!d) throw new CrmError(`Сделка ${id} не найдена`, { retry: false });
      const { stage, stageNew, ...rest } = f;
      Object.assign(d, rest, stage ? { stage } : {});
    },
    async getDeal(id) { await guard(); return s.deals.find((x) => String(x.id) === String(id)) ?? null; },
  };
}
