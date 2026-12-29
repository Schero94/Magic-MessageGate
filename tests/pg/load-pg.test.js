'use strict';

/**
 * 200 contacts at the same time on PostgreSQL with four server processes:
 * see tests/helpers/load.js.
 */
const test = require('node:test');

const { startFakeProviders } = require('../helpers/fake-providers');
const { pgKnex } = require('../helpers/core');
const { runLoad } = require('../helpers/load');
const { dropSchema } = require('../../server/src/store/schema');

const URL = process.env.MG_TEST_PG_URL || 'postgres://strapi@127.0.0.1:5440/mg_test';

for (const processes of [1, 4]) {
  test(
    `cascade and answers for 200 contacts at once, PostgreSQL, ${processes} process(es)`,
    { timeout: 180_000 },
    async (t) => {
      const fake = await startFakeProviders();
      const knex = pgKnex();
      try {
        await dropSchema(knex);
        const intervalMs = Number(process.env.MG_LOAD_INTERVAL) || 250;
        t.diagnostic(JSON.stringify(await runLoad({ knex, target: ['pg', URL], fake, processes, intervalMs })));
      } finally {
        await fake.close();
      }
    }
  );
}
