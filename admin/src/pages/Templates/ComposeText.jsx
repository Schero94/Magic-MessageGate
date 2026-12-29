import { useRef } from 'react';
import {
  Box,
  Button,
  Field,
  Flex,
  Grid,
  IconButton,
  MenuItem,
  SimpleMenu,
  SingleSelect,
  SingleSelectOption,
  Textarea,
  TextInput,
} from '@strapi/design-system';
import { Plus, Trash } from '@strapi/icons';

import { SectionCard } from '../../components/ui/SectionCard';
import { useT } from '../../hooks/useT';
import { channelLabels } from '../../utils/channels';
import { COMPOSE_LIMITS } from '../../utils/composition.mjs';
import { MEDIA_HEADER_FORMATS } from '../../utils/templates.mjs';
import { HeaderSampleField } from './HeaderSampleField';
import { InsertVariable } from './InsertVariable';

/**
 * @param {string} value - Text.
 * @param {number} max - Limit.
 * @returns {string} "12 / 60".
 */
const count = (value, max) => `${String(value || '').length} / ${max}`;

/**
 * Focuses a field or button after React has rendered it.
 *
 * @param {string} selector - CSS selector.
 * @returns {void}
 */
export const focusSoon = (selector) =>
  setTimeout(() => {
    document.querySelector(selector)?.focus();
  }, 50);

/**
 * Text area with the "Insert variable" menu, which inserts at the cursor.
 *
 * @param {object} props - Props.
 * @param {string} props.name - Field path.
 * @param {string} props.label - Label.
 * @param {boolean} [props.required] - Required marker.
 * @param {string} [props.error] - Error message.
 * @param {string} props.hint - Hint.
 * @param {string} props.value - Text.
 * @param {boolean} props.disabled - Read-only.
 * @param {string[]} props.used - Variables in the message.
 * @param {() => string} props.nextName - Next free variable name.
 * @param {(text: string, variable?: {name: string, example: string}) => void} props.onChange - New text, and the example of a common variable that was inserted.
 * @param {JSX.Element} [props.action] - Action next to the menu.
 * @returns {JSX.Element} Field.
 */
const VariableTextarea = ({
  name,
  label,
  required,
  error,
  hint,
  value,
  disabled,
  used,
  nextName,
  onChange,
  action,
}) => {
  const ref = useRef(null);
  const cursorSeen = useRef(false);
  const insert = (chosen, example) => {
    const variable = chosen || nextName();
    const token = `{{${variable}}}`;
    const el = ref.current;
    // Browsers report position 0 for a field that never had the cursor: append there instead.
    const at = cursorSeen.current && el ? el.selectionStart : value.length;
    const gap = !cursorSeen.current && /\S$/.test(value) ? ' ' : '';
    onChange(
      `${value.slice(0, at)}${gap}${token}${value.slice(at)}`,
      example ? { name: variable, example } : undefined
    );
    // After the menu has returned focus to its trigger.
    setTimeout(() => {
      if (!el?.isConnected) return;
      el.focus();
      const end = at + gap.length + token.length;
      el.setSelectionRange(end, end);
    }, 50);
  };
  return (
    <Field.Root name={name} required={required} error={error} hint={hint}>
      <Flex justifyContent="space-between" alignItems="flex-end" gap={2}>
        <Field.Label>{label}</Field.Label>
        {!disabled ? (
          <Flex gap={2} alignItems="center">
            <InsertVariable used={used} positional={false} onInsert={insert} />
            {action}
          </Flex>
        ) : null}
      </Flex>
      <Textarea
        ref={ref}
        name={name}
        value={value}
        maxLength={COMPOSE_LIMITS.text}
        disabled={disabled}
        onFocus={() => {
          cursorSeen.current = true;
        }}
        onChange={(event) => onChange(event.target.value)}
      />
      <Field.Hint />
      <Field.Error />
    </Field.Root>
  );
};

/**
 * Single-line part of a message that can be removed again.
 *
 * @param {object} props - Props.
 * @param {string} props.name - Field path.
 * @param {string} props.label - Label.
 * @param {string} [props.error] - Error message.
 * @param {string} props.value - Text.
 * @param {number} props.max - Limit.
 * @param {boolean} props.disabled - Read-only.
 * @param {string} props.removeLabel - Label of the remove action.
 * @param {(value: string) => void} props.onChange - Change handler.
 * @param {() => void} props.onRemove - Removes the part.
 * @returns {JSX.Element} Field.
 */
const PartField = ({ name, label, error, value, max, disabled, removeLabel, onChange, onRemove }) => (
  <Flex gap={2} alignItems="flex-start">
    <Box flex="1" minWidth={0}>
      <Field.Root name={name} error={error} hint={count(value, max)}>
        <Field.Label>{label}</Field.Label>
        <TextInput
          name={name}
          value={value}
          maxLength={max}
          disabled={disabled}
          onChange={(event) => onChange(event.target.value)}
        />
        <Field.Hint />
        <Field.Error />
      </Field.Root>
    </Box>
    {!disabled ? (
      <Box paddingTop={6} shrink={0}>
        <IconButton label={removeLabel} variant="ghost" onClick={onRemove}>
          <Trash />
        </IconButton>
      </Box>
    ) : null}
  </Flex>
);

/**
 * The message itself: the text, and on demand a title, a file, a closing
 * line and a text of its own for single channels.
 *
 * @param {object} props - Props.
 * @param {object} props.message - Message of the draft.
 * @param {string[]} props.channels - Selected channels.
 * @param {string[]} props.used - Variables in the message.
 * @param {() => string} props.nextName - Next free variable name.
 * @param {Record<string, string>} props.errors - Error messages by path.
 * @param {boolean} props.readOnly - No changes allowed.
 * @param {(patch: object, variable?: {name: string, example: string}) => void} props.onChange - Changes parts of the message.
 * @returns {JSX.Element} Section.
 */
export const ComposeText = ({ message, channels, used, nextName, errors, readOnly, onChange }) => {
  const t = useT();
  const labels = channelLabels(t);
  const shared = { used, nextName, disabled: readOnly };
  const own = channels.filter((channel) => message.texts?.[channel] !== undefined);
  const free = channels.filter((channel) => message.texts?.[channel] === undefined);
  const text = String(message.text || '');

  const add = (part, value) => {
    onChange({ [part]: value });
    focusSoon(`[name="message.${part}"]`);
  };
  const remove = (part) => {
    onChange({ [part]: undefined });
    focusSoon(`[data-add="${part}"]`);
  };
  const setOwn = (channel, value, variable) => {
    const texts = { ...message.texts, [channel]: value };
    if (value === undefined) delete texts[channel];
    onChange({ texts: Object.keys(texts).length ? texts : undefined }, variable);
  };
  const addButton = (part, value, label) =>
    message[part] === undefined ? (
      <Button data-add={part} variant="tertiary" size="S" startIcon={<Plus />} onClick={() => add(part, value)}>
        {label}
      </Button>
    ) : null;

  return (
    <SectionCard
      title={t('compose.text.title', 'Message')}
      subtitle={t('compose.text.subtitle', 'Written once for all channels. *Bold* and _italic_ work as on WhatsApp.')}
    >
      {message.title !== undefined ? (
        <PartField
          name="message.title"
          label={t('compose.part.title', 'Title')}
          error={errors['message.title']}
          value={message.title}
          max={COMPOSE_LIMITS.title}
          disabled={readOnly}
          removeLabel={t('compose.part.title.remove', 'Remove the title')}
          onChange={(title) => onChange({ title })}
          onRemove={() => remove('title')}
        />
      ) : null}
      {message.media ? (
        <Flex gap={2} alignItems="flex-start">
          <Box flex="1" minWidth={0}>
            <Grid.Root gap={4}>
              <Grid.Item col={4} xs={12} direction="column" alignItems="stretch">
                <Field.Root name="message.media">
                  <Field.Label>{t('compose.media.format', 'Kind of file')}</Field.Label>
                  <SingleSelect
                    name="message.media"
                    value={message.media.format}
                    disabled={readOnly}
                    onChange={(format) => onChange({ media: { format } })}
                  >
                    {MEDIA_HEADER_FORMATS.map((format) => (
                      <SingleSelectOption key={format} value={format}>
                        {
                          {
                            IMAGE: t('editor.header.IMAGE', 'Image'),
                            DOCUMENT: t('editor.header.DOCUMENT', 'Document'),
                            VIDEO: t('editor.header.VIDEO', 'Video'),
                          }[format]
                        }
                      </SingleSelectOption>
                    ))}
                  </SingleSelect>
                </Field.Root>
              </Grid.Item>
              <Grid.Item col={8} xs={12} direction="column" alignItems="stretch">
                <HeaderSampleField
                  name="message.media.fileId"
                  label={t('compose.media.file', 'File (ID in the media library)')}
                  hint={t(
                    'compose.media.hint',
                    'JPEG or PNG, PDF or MP4, up to 16 MB. An SMS gets a link to the file.'
                  )}
                  format={message.media.format}
                  value={message.media.fileId}
                  error={errors['message.media.fileId']}
                  disabled={readOnly}
                  onChange={(fileId) => onChange({ media: { ...message.media, fileId } })}
                />
              </Grid.Item>
            </Grid.Root>
          </Box>
          {!readOnly ? (
            <Box paddingTop={6} shrink={0}>
              <IconButton
                label={t('compose.media.remove', 'Remove the file')}
                variant="ghost"
                onClick={() => remove('media')}
              >
                <Trash />
              </IconButton>
            </Box>
          ) : null}
        </Flex>
      ) : null}

      <VariableTextarea
        {...shared}
        name="message.text"
        label={t('editor.text', 'Text')}
        required={message.answers?.kind !== 'poll'}
        error={errors['message.text']}
        hint={count(text, COMPOSE_LIMITS.text)}
        value={text}
        onChange={(value, variable) => onChange({ text: value }, variable)}
      />

      {message.footer !== undefined ? (
        <PartField
          name="message.footer"
          label={t('compose.part.footer', 'Closing line')}
          error={errors['message.footer']}
          value={message.footer}
          max={COMPOSE_LIMITS.footer}
          disabled={readOnly}
          removeLabel={t('compose.part.footer.remove', 'Remove the closing line')}
          onChange={(footer) => onChange({ footer })}
          onRemove={() => remove('footer')}
        />
      ) : null}

      {own.map((channel) => {
        const value = message.texts[channel];
        return (
          <VariableTextarea
            {...shared}
            key={channel}
            name={`message.texts.${channel}`}
            label={t('compose.own.label', 'Text for {channel} only', { channel: labels[channel] })}
            error={errors[`message.texts.${channel}`]}
            hint={t('compose.own.hint', '{count}. Replaces the text above on this channel.', {
              count: count(value, COMPOSE_LIMITS.text),
            })}
            value={value}
            onChange={(next, variable) => setOwn(channel, next, variable)}
            action={
              <IconButton
                label={t('compose.own.remove', 'Remove the text for {channel}', { channel: labels[channel] })}
                variant="ghost"
                onClick={() => {
                  setOwn(channel, undefined);
                  focusSoon('[name="message.text"]');
                }}
              >
                <Trash />
              </IconButton>
            }
          />
        );
      })}

      {!readOnly ? (
        <Flex gap={2} wrap="wrap">
          {addButton('title', '', t('compose.part.title', 'Title'))}
          {addButton('media', { format: 'IMAGE' }, t('compose.media.add', 'Image or file'))}
          {addButton('footer', '', t('compose.part.footer', 'Closing line'))}
          {free.length ? (
            <SimpleMenu
              label={t('compose.own.add', 'Text for one channel')}
              variant="tertiary"
              size="S"
              startIcon={<Plus />}
            >
              {free.map((channel) => (
                <MenuItem
                  key={channel}
                  onSelect={() => {
                    setOwn(channel, '');
                    focusSoon(`[name="message.texts.${channel}"]`);
                  }}
                >
                  {labels[channel]}
                </MenuItem>
              ))}
            </SimpleMenu>
          ) : null}
        </Flex>
      ) : null}
    </SectionCard>
  );
};
