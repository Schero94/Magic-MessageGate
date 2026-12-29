/**
 * CSV export of the message log (pure, testable without a browser).
 */

/** Cells that a spreadsheet would run as a formula get a leading apostrophe. */
const FORMULA = /^[=@\t\r]|^[+-](?![\d •]+$)/;

/**
 * One CSV cell: quoted when needed, never a formula. Phone numbers such as
 * `+4915123456789` stay as they are.
 *
 * @param {unknown} value - Cell value.
 * @param {string} separator - Field separator.
 * @returns {string} Cell.
 */
export function csvCell(value, separator = ',') {
  let text = value === null || value === undefined ? '' : String(value);
  if (FORMULA.test(text)) text = `'${text}`;
  return text.includes(separator) || /["\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/**
 * Separator the spreadsheet of this language expects: `;` where the comma is
 * the decimal separator (German, French, Spanish, Portuguese), else `,`.
 *
 * @param {string} locale - Admin language.
 * @returns {',' | ';'} Separator.
 */
export function csvSeparator(locale) {
  return new Intl.NumberFormat(locale).format(1.5).includes(',') ? ';' : ',';
}

/**
 * CSV file with a byte order mark, so spreadsheets read it as UTF-8.
 *
 * @param {string[]} header - Column titles.
 * @param {unknown[][]} rows - Rows.
 * @param {string} [separator] - Field separator.
 * @returns {string} File content.
 */
export function toCsv(header, rows, separator = ',') {
  const line = (cells) => cells.map((cell) => csvCell(cell, separator)).join(separator);
  return `\uFEFF${[header, ...rows].map(line).join('\r\n')}\r\n`;
}

const iso = (ms) => (ms ? new Date(ms).toISOString() : '');

/** Columns of the message export: id for the header text and the value. */
export const MESSAGE_COLUMNS = [
  ['created', (m) => iso(m.createdAt)],
  ['recipient', (m) => m.recipient?.phone || m.recipient?.phoneMasked || m.recipient?.waHandle],
  ['channel', (m) => m.channel],
  ['account', (m) => m.account?.name],
  ['template', (m) => m.templateKey],
  ['text', (m) => m.content?.text],
  ['status', (m) => m.status],
  ['sent', (m) => iso(m.sentAt)],
  ['delivered', (m) => iso(m.deliveredAt)],
  ['read', (m) => iso(m.readAt)],
  ['error', (m) => m.errorCode],
  ['replies', (m) => m.replies?.count ?? 0],
  ['lastReplyAt', (m) => iso(m.replies?.lastAt)],
  ['lastReply', (m) => m.replies?.lastText],
  ['id', (m) => m.id],
];
