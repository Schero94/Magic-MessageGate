'use strict';

/**
 * One server process of the load test: the plugin's webhook controller and
 * send service behind HTTP, and its worker, on a shared database.
 *
 * argv: dialect (sqlite|pg), target (file or connection URL), JSON plugin config, worker interval ms
 */
const http = require('node:http');
const knexFactory = require('knex');
const { fakeStrapi, makeCtx } = require('./strapi');
const webhookController = require('../../server/src/controllers/webhooks');

/**
 * @param {string} dialect
 * @param {string} target
 * @returns {import('knex').Knex} With the pool sizes Strapi uses by default.
 */
const connect = (dialect, target) =>
  dialect === 'pg'
    ? knexFactory({ client: 'pg', connection: target, pool: { min: 2, max: 10 } })
    : knexFactory({
        client: 'better-sqlite3',
        connection: { filename: target, options: { timeout: 20_000 } },
        useNullAsDefault: true,
        pool: { min: 1, max: 1 },
      });

/**
 * @param {http.IncomingMessage} req
 * @returns {Promise<Buffer>}
 */
const read = (req) =>
  new Promise((resolve) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks)));
  });

async function main() {
  const [dialect, target, config, intervalMs] = process.argv.slice(2);
  const knex = connect(dialect, target);
  const strapi = await fakeStrapi(JSON.parse(config), knex);
  const { core } = strapi;
  const webhooks = webhookController({ strapi });

  const server = http.createServer(async (req, res) => {
    const raw = await read(req);
    if (req.url === '/send') {
      try {
        res.end(JSON.stringify(await core.sender.send(JSON.parse(raw), { source: 'content-api', keyScope: 'load' })));
      } catch (error) {
        res.statusCode = 500;
        res.end(JSON.stringify({ code: error.code || error.message }));
      }
      return;
    }
    const [provider, path] = req.url.split('/').slice(-2);
    const ctx = makeCtx({ method: 'POST', params: { provider, path }, headers: req.headers, raw, path: req.url });
    await webhooks.receive(ctx);
    res.statusCode = ctx.status;
    res.end();
  });
  // The driver reuses its connections; Node would close idle ones after 5 s.
  server.keepAliveTimeout = 60_000;
  server.listen(0, '127.0.0.1', () => process.send({ port: server.address().port }));

  // Like the plugin's own timers (server/src/index.js).
  let running = false;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    await core.outbox.run().catch((error) => strapi.log.error(`worker: ${error.message}`));
    running = false;
  }, Number(intervalMs));

  process.on('message', async () => {
    clearInterval(timer);
    core.outbox.stop();
    server.closeAllConnections();
    server.close();
    const count = (name) => strapi.emitted.filter((e) => e.name === name).length;
    process.send({
      received: count('messagegate.message.received'),
      fallback: count('messagegate.message.fallback'),
      errors: strapi.logs.filter(([level]) => level === 'error').map(([, message]) => message),
    });
    await knex.destroy();
    process.disconnect();
  });
}

main().catch((error) => {
  process.stderr.write(`${error?.stack || error}\n`);
  process.exit(1);
});
