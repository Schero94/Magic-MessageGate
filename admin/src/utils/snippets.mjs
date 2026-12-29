/**
 * Code samples that send a template, shown in the template editor.
 */
import { syncVariables } from './templates.mjs';

/** @param {string} value @returns {string} JavaScript string literal in single quotes. */
const quote = (value) => `'${String(value).replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n')}'`;

/**
 * @param {object} template - Template, or `{ key, channel: 'auto', language, variables }` for one on all channels.
 * @returns {Array<[string, string]>} Variable names with a sample value.
 */
const samples = (template) =>
  (template.content ? syncVariables(template) : template.variables || []).map((v) => [
    v.name,
    v.example || v.label || v.name,
  ]);

/**
 * Call of the `messages` service inside the Strapi project.
 *
 * @param {object} template - Saved template.
 * @returns {string} JavaScript.
 */
export function serviceSnippet(template) {
  const lines = samples(template).map(
    ([name, value]) => `    ${/^\d/.test(name) ? quote(name) : name}: ${quote(value)},`
  );
  return [
    "await strapi.plugin('magic-messagegate').service('messages').send({",
    "  to: '+4915123456789',",
    `  channel: ${quote(template.channel)},`,
    `  template: ${quote(template.key)},`,
    `  language: ${quote(template.language)},`,
    ...(lines.length ? ['  variables: {', ...lines, '  },'] : []),
    '});',
  ].join('\n');
}

/**
 * Content API request for other services. The token comes from the
 * environment, so no secret ends up in the sample.
 *
 * @param {object} template - Saved template.
 * @param {string} url - Address of the send endpoint, reported by the server.
 * @returns {string} Shell command.
 */
export function curlSnippet(template, url) {
  const variables = Object.fromEntries(samples(template));
  const data = {
    to: '+4915123456789',
    channel: template.channel,
    template: template.key,
    language: template.language,
    ...(Object.keys(variables).length ? { variables } : {}),
  };
  // A single quote cannot appear inside a single-quoted shell string.
  const body = JSON.stringify({ data }, null, 2).replace(/'/g, "'\\''");
  return [
    `curl -X POST ${url} \\`,
    '  -H "Authorization: Bearer $STRAPI_API_TOKEN" \\',
    '  -H "Content-Type: application/json" \\',
    `  -d '${body}'`,
  ].join('\n');
}
