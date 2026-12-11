import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { classify, normalized, priority } from './companies.js';

export function openStore(filename = process.env.DB_PATH || 'data/catalog.sqlite') {
  if (filename !== ':memory:') mkdirSync(dirname(resolve(filename)), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(filename);
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 4000;
    CREATE TABLE IF NOT EXISTS companies (
      id INTEGER PRIMARY KEY,
      external_id TEXT,
      fingerprint TEXT,
      sample INTEGER NOT NULL DEFAULT 0,
      data TEXT NOT NULL,
      verdict TEXT NOT NULL DEFAULT 'pending',
      updated_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS company_external ON companies (external_id) WHERE external_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS company_fingerprint ON companies (sample, fingerprint);
    CREATE TABLE IF NOT EXISTS demos (
      company_id INTEGER PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE,
      token TEXT NOT NULL UNIQUE,
      content TEXT NOT NULL,
      public INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `);
  const query = {
    all: db.prepare('SELECT c.*, d.token AS demo_token, d.public AS demo_public FROM companies c LEFT JOIN demos d ON d.company_id = c.id'),
    company: db.prepare('SELECT * FROM companies WHERE id = ?'),
    identifier: db.prepare('SELECT * FROM companies WHERE external_id = ?'),
    fingerprint: db.prepare('SELECT * FROM companies WHERE sample = ? AND fingerprint = ? AND (external_id IS NULL OR ? IS NULL) LIMIT 2'),
    insert: db.prepare('INSERT INTO companies (external_id, fingerprint, sample, data, updated_at) VALUES (?, ?, ?, ?, ?)'),
    update: db.prepare('UPDATE companies SET external_id = ?, fingerprint = ?, data = ?, updated_at = ? WHERE id = ?'),
    verdict: db.prepare('UPDATE companies SET verdict = ? WHERE id = ?'),
    demo: db.prepare('SELECT * FROM demos WHERE company_id = ?'),
    token: db.prepare('SELECT * FROM demos WHERE token = ?'),
    demoSave: db.prepare('INSERT INTO demos VALUES (?, ?, ?, ?) ON CONFLICT(company_id) DO UPDATE SET content=excluded.content, public=excluded.public'),
    revoke: db.prepare('UPDATE demos SET token = ?, public = 0 WHERE company_id = ?'),
    settings: db.prepare('SELECT key, value FROM settings'),
    put: db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value'),
  };

  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function unpack(row) {
    if (!row) return null;
    const company = {
      ...JSON.parse(row.data), id: row.id, siteVerdict: row.verdict, updatedAt: row.updated_at,
      hasDemo: Boolean(row.demo_token), demoPublic: Boolean(row.demo_public),
    };
    return { ...company, tier: classify(company), priority: priority(company) };
  }

  function getDemo(row) {
    return row && { token: row.token, public: Boolean(row.public), ...JSON.parse(row.content) };
  }

  function merge(old, incoming) {
    const useList = (key) => incoming[key].length ? incoming[key] : old[key];
    return {
      ...old, ...incoming,
      externalId: incoming.externalId || old.externalId,
      sourceUrl: incoming.sourceUrl || old.sourceUrl,
      source: old.source === 'api' ? 'api' : incoming.source,
      address: incoming.address || old.address,
      city: incoming.city || old.city,
      category: incoming.category || old.category,
      description: incoming.description || old.description,
      phones: useList('phones'), emails: useList('emails'), social: useList('social'),
      websites: incoming.siteKnown ? incoming.websites : old.websites,
      siteKnown: incoming.siteKnown || old.siteKnown,
      services: useList('services'), rating: incoming.rating ?? old.rating, reviews: incoming.reviews ?? old.reviews,
    };
  }

  return {
    close: () => db.close(),
    all: () => query.all.all().map(unpack),
    company: (id) => unpack(query.company.get(id)),
    setVerdict: (id, verdict) => query.verdict.run(verdict, id),
    upsert(companies) {
      return transaction(() => {
        let added = 0;
        let updated = 0;
        const now = new Date().toISOString();
        for (const incoming of companies) {
          const sample = Number(incoming.source === 'sample');
          const externalId = incoming.externalId || null;
          const fingerprint = incoming.address
            ? [incoming.name, incoming.city, incoming.address].map(normalized).join('|')
            : createHash('sha256').update(JSON.stringify(incoming)).digest('hex');
          let existing = externalId ? query.identifier.get(externalId) : undefined;
          if (!existing && fingerprint) {
            const matches = query.fingerprint.all(sample, fingerprint, externalId);
            if (matches.length === 1) existing = matches[0];
          }
          if (existing) {
            const data = merge(JSON.parse(existing.data), incoming);
            query.update.run(data.externalId || null, fingerprint || existing.fingerprint, JSON.stringify(data), now, existing.id);
            updated++;
          } else {
            query.insert.run(externalId, fingerprint, sample, JSON.stringify(incoming), now);
            added++;
          }
        }
        return { added, updated };
      });
    },
    settings: () => Object.fromEntries(query.settings.all().map((row) => [row.key, row.value])),
    saveSettings(settings) {
      transaction(() => {
        for (const [key, value] of Object.entries(settings)) query.put.run(key, value);
      });
    },
    demo: (companyId) => getDemo(query.demo.get(companyId)),
    byToken: (token) => getDemo(query.token.get(token)),
    saveDemo(companyId, content, published) {
      return transaction(() => {
        const token = query.demo.get(companyId)?.token ?? randomUUID();
        query.demoSave.run(companyId, token, JSON.stringify(content), Number(published));
        return getDemo(query.demo.get(companyId));
      });
    },
    revokeDemo: (companyId) => query.revoke.run(randomUUID(), companyId),
  };
}
