import { useMemo } from 'react';
import { Combobox, ComboboxOption } from '@strapi/design-system';
import { useIntl } from 'react-intl';

import { useT } from '../../hooks/useT';
import { languageOptions } from '../../utils/languages.mjs';

/**
 * Searchable language field; use inside a `Field.Root`. Languages are named
 * in the admin language, the stored value is the code (`de`, `pt_BR`).
 *
 * @param {{ value: string, disabled?: boolean, onChange: (code: string) => void }} props - Props.
 * @returns {JSX.Element} Combobox.
 */
export const LanguageSelect = ({ value, disabled, onChange }) => {
  const t = useT();
  const { locale } = useIntl();
  const options = useMemo(() => languageOptions(locale, value), [locale, value]);
  return (
    <Combobox
      name="language"
      value={value || ''}
      disabled={disabled}
      autocomplete={{ type: 'list', filter: 'contains' }}
      placeholder={t('editor.language.placeholder', 'Choose a language')}
      noOptionsMessage={() => t('editor.language.noMatch', 'No language matches.')}
      clearLabel={t('editor.language.clear', 'Clear the language')}
      onChange={(code) => onChange(code || '')}
      onClear={disabled ? undefined : () => onChange('')}
    >
      {options.map(({ code, label }) => (
        <ComboboxOption key={code} value={code}>
          {label}
        </ComboboxOption>
      ))}
    </Combobox>
  );
};
