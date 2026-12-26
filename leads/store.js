// Хранилище в памяти. Тот же набор методов у SQLite-версии в sqlite-store.js.
export function memoryStore(initial = {}) {
  let t = structuredClone(initial);
  const table = (n) => (t[n] ??= {});
  return {
    get: (n, id) => { const v = table(n)[id]; return v && structuredClone(v); },
    put: (n, id, v) => { table(n)[id] = structuredClone(v); },
    // Вставка только если такого ключа ещё нет. На этом держится защита от дублей.
    add: (n, id, v) => { if (Object.hasOwn(table(n), id)) return false; table(n)[id] = structuredClone(v); return true; },
    all: (n) => Object.values(table(n)).map((v) => structuredClone(v)),
    tx: (fn) => { const before = structuredClone(t); try { return fn(); } catch (e) { t = before; throw e; } },
    dump: () => structuredClone(t),
  };
}
