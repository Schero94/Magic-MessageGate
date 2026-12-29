'use strict';

/**
 * 200 contacts at the same time on SQLite, in one and in four processes:
 * nothing lost, nothing sent twice, every answer at its message. The
 * PostgreSQL run is in tests/pg.
 */
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { startFakeProviders } = require('./helpers/fake-providers');
const { sqliteKnex } = require('./helpers/core');
const { runLoad } = require('./helpers/load');

for (const processes of [1, 4]) {
  test(
    `cascade and answers for 200 contacts at once, SQLite, ${processes} process(es)`,
    { timeout: 180_000 },
    async (t) => {
      const fake = await startFakeProviders();
      try {
        const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mg-load-')), 'db.sqlite');
        const intervalMs = Number(process.env.MG_LOAD_INTERVAL) || 250;
        const times = await runLoad({ knex: sqliteKnex(file), target: ['sqlite', file], fake, processes, intervalMs });
        t.diagnostic(JSON.stringify(times));
      } finally {
        await fake.close();
      }
    }
  );
}
