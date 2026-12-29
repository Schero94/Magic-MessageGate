'use strict';

/**
 * Magic MessageGate server entry.
 *
 * Lifecycle (https://docs.strapi.io/cms/plugins-development/server-api):
 * - register: mount the raw-body middleware for webhooks (before strapi::body).
 * - bootstrap: create tables, register RBAC actions, start the worker,
 *   maintenance and retention timers (all unref'd, all multi-process safe).
 * - destroy: stop the timers.
 */
const config = require('./config');
const routes = require('./routes');
const controllers = require('./controllers');
const services = require('./services');
const { createRawBodyMiddleware } = require('./utils/raw-body');
const { registerActions } = require('./permissions');
const { restPrefixOf } = require('./core/context');

const timers = new WeakMap();

/**
 * @param {Function} fn
 * @param {number} ms
 * @returns {NodeJS.Timeout}
 */
function every(fn, ms) {
  let running = false;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      await fn();
    } finally {
      running = false;
    }
  }, ms);
  if (typeof timer.unref === 'function') timer.unref();
  return timer;
}

module.exports = {
  register({ strapi }) {
    // Content API routes live under `api.rest.prefix` (default `/api`).
    const prefix = restPrefixOf(strapi.config.get('api.rest.prefix', '/api'));
    strapi.server.use(createRawBodyMiddleware({ pathPrefix: `${prefix}/magic-messagegate/webhooks/` }));
  },

  async bootstrap({ strapi }) {
    const core = services.coreFor(strapi);
    await core.init();
    await registerActions(strapi);
    const cfg = core.ctx.config;
    const list = [];
    const log = (scope) => (error) =>
      strapi.log.error(`[magic-messagegate] ${scope} failed: ${error?.name || 'Error'}`);
    if (cfg.worker.enabled) {
      list.push(every(() => core.outbox.run().catch(log('worker')), cfg.worker.intervalMs));
      list.push(every(() => core.outbox.maintain().catch(log('maintenance')), 30_000));
      list.push(every(() => core.twilioTemplates.poll().catch(log('template status')), 60_000));
      list.push(every(() => core.inbound.mediaTick().catch(log('media')), cfg.worker.intervalMs));
      list.push(every(() => core.hooksOut.tick().catch(log('outgoing webhook')), cfg.worker.intervalMs));
      list.push(
        every(async () => {
          const settings = await core.settings.get();
          const done = await core.outbox.purge(settings.retention);
          // Same retention lease: only the process that won it purges.
          if (done) {
            await core.inbound.purge(settings.inbound.retentionDays);
            await core.hooksOut.purge(30);
          }
        }, 60 * 60_000)
      );
    }
    if (cfg.providers.mode === 'sandbox') {
      strapi.log.warn('[magic-messagegate] SANDBOX mode: no message leaves this server, statuses are simulated');
    }
    timers.set(strapi, list);
    strapi.log.info(`[magic-messagegate] ready (worker ${cfg.worker.enabled ? 'on' : 'off'})`);
  },

  destroy({ strapi }) {
    for (const timer of timers.get(strapi) || []) clearInterval(timer);
    if (timers.has(strapi)) services.coreFor(strapi).outbox.stop();
    timers.delete(strapi);
  },

  config,
  routes,
  controllers,
  services,
  contentTypes: {},
  policies: {},
  middlewares: {},
};
