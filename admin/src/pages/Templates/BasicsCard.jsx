import { useState } from 'react';
import { Field, Grid, SingleSelect, SingleSelectOption, TextInput } from '@strapi/design-system';

import { BooleanField } from '../../components/ui/BooleanField';
import { SectionCard } from '../../components/ui/SectionCard';
import { useT } from '../../hooks/useT';
import { CHANNELS, channelLabels } from '../../utils/channels';
import { keyFromName } from '../../utils/templatePreview.mjs';
import { CATEGORIES } from '../../utils/templates.mjs';
import { LanguageSelect } from './LanguageSelect';

/**
 * Name, key, channel, language and state of a template. The key follows the
 * name until it is edited by hand; a version of an existing template keeps
 * its key.
 *
 * @param {object} props - Props.
 * @param {object} props.draft - Draft.
 * @param {Record<string, string>} props.errors - Messages per field.
 * @param {boolean} props.isNew - Not saved yet: key, channel and language can be set.
 * @param {boolean} props.variant - New version of an existing template: the key is given.
 * @param {boolean} props.readOnly - No changes allowed.
 * @param {boolean} props.authFromMeta - WhatsApp authentication template imported from Meta.
 * @param {(patch: object) => void} props.onUpdate - Changes draft fields.
 * @param {(channel: string) => void} props.onChannel - Changes the channel and converts the content.
 * @returns {JSX.Element} Section.
 */
export const BasicsCard = ({ draft, errors, isNew, variant, readOnly, authFromMeta, onUpdate, onChannel }) => {
  const t = useT();
  const channels = channelLabels(t);
  const [keyTouched, setKeyTouched] = useState(false);
  const isWa = draft.channel === 'whatsapp';
  return (
    <SectionCard title={t('editor.basics', 'Basics')}>
      <Grid.Root gap={4}>
        <Grid.Item col={6} xs={12} direction="column" alignItems="stretch">
          <Field.Root name="name" required error={errors.name}>
            <Field.Label>{t('editor.name', 'Name')}</Field.Label>
            <TextInput
              name="name"
              value={draft.name}
              maxLength={160}
              disabled={readOnly}
              onChange={(e) => {
                const name = e.target.value;
                onUpdate(isNew && !variant && !keyTouched ? { name, key: keyFromName(name) } : { name });
              }}
            />
            <Field.Error />
          </Field.Root>
        </Grid.Item>
        <Grid.Item col={6} xs={12} direction="column" alignItems="stretch">
          <Field.Root
            name="key"
            required
            error={errors.key}
            hint={
              isNew
                ? t('editor.key.hint', 'Used in code. Lowercase letters, numbers and "_". Cannot change later.')
                : t('editor.key.fixed', 'Fixed after creation.')
            }
          >
            <Field.Label>{t('editor.key', 'Key')}</Field.Label>
            <TextInput
              name="key"
              value={draft.key}
              maxLength={120}
              disabled={!isNew || variant || readOnly}
              onChange={(e) => {
                setKeyTouched(true);
                onUpdate({ key: e.target.value });
              }}
            />
            <Field.Hint />
            <Field.Error />
          </Field.Root>
        </Grid.Item>
        <Grid.Item col={6} xs={12} direction="column" alignItems="stretch">
          <Field.Root name="channel">
            <Field.Label>{t('editor.channel', 'Channel')}</Field.Label>
            <SingleSelect value={draft.channel} disabled={!isNew || readOnly} onChange={onChannel}>
              {CHANNELS.map((ch) => (
                <SingleSelectOption key={ch} value={ch}>
                  {channels[ch]}
                </SingleSelectOption>
              ))}
            </SingleSelect>
          </Field.Root>
        </Grid.Item>
        <Grid.Item col={6} xs={12} direction="column" alignItems="stretch">
          <Field.Root
            name="language"
            required
            error={errors.language}
            hint={
              isNew
                ? t('editor.language.hint', 'One version per language and channel; all versions share the key.')
                : t('editor.key.fixed', 'Fixed after creation.')
            }
          >
            <Field.Label>{t('editor.language', 'Language')}</Field.Label>
            <LanguageSelect
              value={draft.language}
              disabled={!isNew || readOnly}
              onChange={(language) => onUpdate({ language })}
            />
            <Field.Hint />
            <Field.Error />
          </Field.Root>
        </Grid.Item>
        {isWa ? (
          <>
            <Grid.Item col={6} xs={12} direction="column" alignItems="stretch">
              <Field.Root
                name="category"
                hint={t(
                  'editor.category.hint',
                  'Utility: updates the contact expects. Marketing: offers. Authentication templates come from WhatsApp Manager or the Twilio Console through "Sync templates".'
                )}
              >
                <Field.Label>{t('editor.category', 'Category')}</Field.Label>
                <SingleSelect
                  value={draft.category}
                  disabled={readOnly}
                  onChange={(value) => onUpdate({ category: value })}
                >
                  {CATEGORIES.filter((cat) => cat !== 'AUTHENTICATION' || authFromMeta).map((cat) => (
                    <SingleSelectOption key={cat} value={cat}>
                      {
                        {
                          UTILITY: t('editor.category.UTILITY', 'Utility'),
                          MARKETING: t('editor.category.MARKETING', 'Marketing'),
                          AUTHENTICATION: t('editor.category.AUTHENTICATION', 'Authentication'),
                        }[cat]
                      }
                    </SingleSelectOption>
                  ))}
                </SingleSelect>
                <Field.Hint />
              </Field.Root>
            </Grid.Item>
            <Grid.Item col={6} xs={12} direction="column" alignItems="stretch">
              <Field.Root
                name="parameterFormat"
                hint={t('editor.format.hint', 'Named: {named}. Numbered: {numbered}.', {
                  named: '{{first_name}}',
                  numbered: '{{1}}',
                })}
              >
                <Field.Label>{t('editor.format', 'Variable style')}</Field.Label>
                <SingleSelect
                  value={draft.parameterFormat}
                  disabled={readOnly}
                  onChange={(value) => onUpdate({ parameterFormat: value })}
                >
                  <SingleSelectOption value="named">{t('editor.format.named', 'Named')}</SingleSelectOption>
                  <SingleSelectOption value="positional">
                    {t('editor.format.positional', 'Numbered')}
                  </SingleSelectOption>
                </SingleSelect>
                <Field.Hint />
              </Field.Root>
            </Grid.Item>
          </>
        ) : null}
      </Grid.Root>
      <BooleanField
        name="isActive"
        label={t('editor.active', 'Active')}
        hint={t('editor.active.hint', 'Inactive templates cannot be sent.')}
        checked={draft.isActive}
        disabled={readOnly}
        onCheckedChange={(value) => onUpdate({ isActive: value })}
      />
    </SectionCard>
  );
};
