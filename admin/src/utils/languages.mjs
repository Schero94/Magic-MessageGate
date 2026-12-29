/**
 * Languages offered for templates: the codes WhatsApp accepts for message
 * templates plus the plain codes the other channels use. Unknown codes of
 * existing templates stay selectable.
 *
 * @see https://developers.facebook.com/docs/whatsapp/business-management-api/message-templates/supported-languages
 */
export const TEMPLATE_LANGUAGES =
  'af sq ar az bn bg ca zh_CN zh_HK zh_TW hr cs da nl en en_GB en_US et fil fi fr ka de el gu ha he hi hu id ga it ja kn kk rw_RW ko ky_KG lo lv lt mk ms ml mr nb fa pl pt pt_BR pt_PT pa ro ru sr sk sl es es_AR es_ES es_MX sw sv ta te th tr uk ur uz vi zu'.split(
    ' '
  );

/**
 * Language name in the admin language with its code, e.g. "German (de)".
 *
 * @param {string} code - Template language code.
 * @param {string} locale - Admin language.
 * @returns {string} Label.
 */
export function languageLabel(code, locale) {
  try {
    const name = new Intl.DisplayNames([locale], { type: 'language', languageDisplay: 'standard' }).of(
      String(code).replace('_', '-')
    );
    if (!name || name === code) return code;
    // "Portuguese (Brazil)" becomes "Portuguese (Brazil, pt_BR)".
    return name.endsWith(')') ? `${name.slice(0, -1)}, ${code})` : `${name} (${code})`;
  } catch {
    return code;
  }
}

/**
 * Options sorted by name, with the current code when the list lacks it.
 *
 * @param {string} locale - Admin language.
 * @param {string} [current] - Selected code.
 * @returns {Array<{code: string, label: string}>} Options.
 */
export function languageOptions(locale, current) {
  const codes =
    current && !TEMPLATE_LANGUAGES.includes(current) ? [current, ...TEMPLATE_LANGUAGES] : TEMPLATE_LANGUAGES;
  return codes
    .map((code) => ({ code, label: languageLabel(code, locale) }))
    .sort((a, b) => a.label.localeCompare(b.label, locale));
}
