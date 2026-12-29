import { Field, TextInput } from '@strapi/design-system';
import { Duplicate } from '@strapi/icons';
import { useCopy } from '../../hooks/useCopy';
import { useT } from '../../hooks/useT';

/**
 * Read-only value (webhook URL, verify token) with a copy button.
 *
 * @param {{ name: string, label: string, value: string, hint?: string }} props - Props.
 * @returns {JSX.Element} Field.
 */
export const CopyField = ({ name, label, value, hint }) => {
  const t = useT();
  const copy = useCopy();
  return (
    <Field.Root name={name} hint={hint}>
      <Field.Label>{label}</Field.Label>
      <TextInput
        value={value}
        readOnly
        onFocus={(event) => event.target.select()}
        endAction={
          <Field.Action label={t('common.copyLabel', 'Copy {label}', { label })} onClick={() => copy(value)}>
            <Duplicate />
          </Field.Action>
        }
      />
      <Field.Hint />
    </Field.Root>
  );
};
