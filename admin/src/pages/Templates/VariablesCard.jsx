import { useState } from 'react';
import { Box, Checkbox, Field, Flex, Grid, TextInput, Typography } from '@strapi/design-system';

import { SectionCard } from '../../components/ui/SectionCard';
import { useT } from '../../hooks/useT';

/**
 * Name of a variable. The new name is applied to the whole content when the
 * field is left or Enter is pressed; Escape restores the current one.
 *
 * @param {{ name: string, disabled: boolean, onRename: (name: string) => null | 'invalid' | 'duplicate' }} props - Current name and rename handler, which returns an error code.
 * @returns {JSX.Element} Field.
 */
const NameField = ({ name, disabled, onRename }) => {
  const t = useT();
  const [value, setValue] = useState(name);
  const [error, setError] = useState(null);
  const errors = {
    invalid: t(
      'editor.variable.name.invalid',
      'Start with a lowercase letter; then lowercase letters, digits and "_".'
    ),
    duplicate: t('editor.variable.name.duplicate', 'Another variable has this name.'),
  };
  const commit = () => setError(value.trim() === name ? null : onRename(value.trim()));
  return (
    <Field.Root name={`variables.${name}.name`} error={error ? errors[error] : undefined}>
      <Field.Label>{t('editor.variable.name', 'Name in code')}</Field.Label>
      <TextInput
        value={value}
        maxLength={60}
        spellCheck={false}
        disabled={disabled}
        onChange={(e) => setValue(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') commit();
          if (e.key === 'Escape') {
            setValue(name);
            setError(null);
          }
        }}
      />
      <Field.Error />
    </Field.Root>
  );
};

/**
 * Variables found in the content: name, label, example and whether a value
 * is required when sending.
 *
 * @param {object} props - Props.
 * @param {Array<{name: string, label?: string, example?: string, required?: boolean}>} props.variables - Variables in content order.
 * @param {Record<string, string>} props.errors - Messages per field.
 * @param {boolean} props.readOnly - No changes allowed.
 * @param {boolean} props.canRename - Named variables can be renamed, numbered ones not.
 * @param {(name: string, patch: object) => void} props.onChange - Changes one variable.
 * @param {(from: string, to: string) => null | 'invalid' | 'duplicate'} props.onRename - Renames it everywhere; returns an error code.
 * @returns {JSX.Element} Section.
 */
export const VariablesCard = ({ variables, errors, readOnly, canRename, onChange, onRename }) => {
  const t = useT();
  return (
    <SectionCard
      title={t('editor.variables', 'Variables')}
      subtitle={t(
        'editor.variables.subtitle',
        'Found in the content automatically. Examples fill the preview and are required by Meta for review.'
      )}
    >
      {variables.length === 0 ? (
        <Typography textColor="neutral600">
          {t('editor.variables.none', 'No variables yet. Use "Insert variable" or type {example}.', {
            example: '{{first_name}}',
          })}
        </Typography>
      ) : (
        <Flex tag="ul" direction="column" alignItems="stretch" gap={4}>
          {variables.map((v) => (
            <Box key={v.name} tag="li" background="neutral100" hasRadius padding={4}>
              <Grid.Root gap={3}>
                <Grid.Item col={6} xs={12} direction="column" alignItems="stretch">
                  {canRename ? (
                    <NameField name={v.name} disabled={readOnly} onRename={(to) => onRename(v.name, to)} />
                  ) : (
                    <Typography fontWeight="bold" textColor="neutral800">{`{{${v.name}}}`}</Typography>
                  )}
                </Grid.Item>
                <Grid.Item col={6} xs={12} direction="column" alignItems="stretch">
                  <Field.Root name={`variables.${v.name}.example`} error={errors[`variables.${v.name}.example`]}>
                    <Field.Label>{t('editor.variable.example', 'Example')}</Field.Label>
                    <TextInput
                      name={`variables.${v.name}.example`}
                      value={v.example || ''}
                      maxLength={200}
                      disabled={readOnly}
                      onChange={(e) => onChange(v.name, { example: e.target.value })}
                    />
                    <Field.Error />
                  </Field.Root>
                </Grid.Item>
                <Grid.Item col={6} xs={12} direction="column" alignItems="stretch">
                  <Field.Root name={`variables.${v.name}.label`}>
                    <Field.Label>{t('editor.variable.label', 'Label')}</Field.Label>
                    <TextInput
                      value={v.label || ''}
                      maxLength={80}
                      disabled={readOnly}
                      onChange={(e) => onChange(v.name, { label: e.target.value })}
                    />
                  </Field.Root>
                </Grid.Item>
                <Grid.Item col={6} xs={12} direction="column" alignItems="flex-start">
                  <Box paddingTop={{ initial: 0, medium: 7 }}>
                    <Checkbox
                      checked={v.required !== false}
                      disabled={readOnly}
                      onCheckedChange={(value) => onChange(v.name, { required: value === true })}
                    >
                      {t('editor.variable.required', 'Required')}
                    </Checkbox>
                  </Box>
                </Grid.Item>
              </Grid.Root>
            </Box>
          ))}
        </Flex>
      )}
    </SectionCard>
  );
};
