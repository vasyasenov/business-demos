import { DatabaseSync } from 'node:sqlite';

export function sqliteStore(path) {
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS rows (seq INTEGER PRIMARY KEY, tbl TEXT NOT NULL, id TEXT NOT NULL, body TEXT NOT NULL, UNIQUE(tbl, id))`);
  const q = {
    get: db.prepare('SELECT body FROM rows WHERE tbl=? AND id=?'),
    put: db.prepare('INSERT INTO rows(tbl,id,body) VALUES(?,?,?) ON CONFLICT(tbl,id) DO UPDATE SET body=excluded.body'),
    add: db.prepare('INSERT INTO rows(tbl,id,body) VALUES(?,?,?) ON CONFLICT(tbl,id) DO NOTHING'),
    all: db.prepare('SELECT body FROM rows WHERE tbl=? ORDER BY seq'),
  };
  let depth = 0;
  return {
    get: (n, id) => { const r = q.get.get(n, String(id)); return r && JSON.parse(r.body); },
    put: (n, id, v) => { q.put.run(n, String(id), JSON.stringify(v)); },
    add: (n, id, v) => q.add.run(n, String(id), JSON.stringify(v)).changes === 1,
    all: (n) => q.all.all(n).map((r) => JSON.parse(r.body)),
    tx: (fn) => {
      if (depth) return fn();
      db.exec('BEGIN IMMEDIATE'); depth++;
      try { const r = fn(); db.exec('COMMIT'); return r; }
      catch (e) { db.exec('ROLLBACK'); throw e; }
      finally { depth--; }
    },
    close: () => db.close(),
  };
}
