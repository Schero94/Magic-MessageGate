import { useState } from 'react';
import {
  Box,
  Button,
  Checkbox,
  Field,
  Flex,
  Grid,
  IconButton,
  SingleSelect,
  SingleSelectOption,
  Typography,
} from '@strapi/design-system';
import { ArrowDown, ArrowUp, Plus, Trash } from '@strapi/icons';

import { SectionCard } from '../../components/ui/SectionCard';
import { useT } from '../../hooks/useT';
import {
  ACTION_FIELD,
  ANSWER_KINDS,
  COMPOSE_LIMITS,
  addOption,
  defaultListLabel,
  defaultPrompt,
  updateOption,
} from '../../utils/composition.mjs';
import { moveInChain } from '../../utils/settings.mjs';
import { TextField } from './ButtonFields';
import { focusSoon } from './ComposeText';

/**
 * One answer: its title, actions to move and remove it and, with the details
 * open, what code receives and a description.
 *
 * @param {object} props - Props.
 * @param {{title: string, payload: string, description?: string}} props.option - Answer.
 * @param {number} props.index - Position.
 * @param {number} props.total - Number of answers.
 * @param {boolean} props.details - Show value and description.
 * @param {Record<string, string>} props.errors - Error messages by path.
 * @param {boolean} props.readOnly - No changes allowed.
 * @param {(patch: object) => void} props.onChange - Changes the answer.
 * @param {(direction: -1 | 1) => void} props.onMove - Moves it.
 * @param {() => void} props.onRemove - Removes it.
 * @returns {JSX.Element} List item.
 */
const Option = ({ option, index, total, details, errors, readOnly, onChange, onMove, onRemove }) => {
  const t = useT();
  const path = `message.answers.options.${index}`;
  const n = index + 1;
  // An error in a closed detail must not stay invisible.
  const open = details || errors[`${path}.payload`] || errors[`${path}.description`];
  return (
    <Flex
      tag="li"
      background={open ? 'neutral100' : undefined}
      padding={open ? 4 : 0}
      hasRadius
      direction="column"
      alignItems="stretch"
      gap={3}
    >
      <Flex gap={2} alignItems="flex-start">
        <Box flex="1" minWidth={0}>
          <TextField
            name={`${path}.title`}
            label={t('compose.answer', 'Answer {n}', { n })}
            required
            error={errors[`${path}.title`]}
            value={option.title}
            maxLength={COMPOSE_LIMITS.answerTitle}
            disabled={readOnly}
            onChange={(title) => onChange({ title })}
          />
        </Box>
        {!readOnly ? (
          <Flex paddingTop={6} gap={0} shrink={0}>
            <IconButton
              label={t('compose.answer.up', 'Move answer {n} up', { n })}
              variant="ghost"
              disabled={index === 0}
              onClick={() => onMove(-1)}
            >
              <ArrowUp />
            </IconButton>
            <IconButton
              label={t('compose.answer.down', 'Move answer {n} down', { n })}
              variant="ghost"
              disabled={index === total - 1}
              onClick={() => onMove(1)}
            >
              <ArrowDown />
            </IconButton>
            <IconButton
              label={t('compose.answer.remove', 'Remove answer {n}', { n })}
              variant="ghost"
              onClick={onRemove}
            >
              <Trash />
            </IconButton>
          </Flex>
        ) : null}
      </Flex>
      {open ? (
        <Grid.Root gap={3}>
          <Grid.Item col={5} xs={12} direction="column" alignItems="stretch">
            <TextField
              name={`${path}.payload`}
              label={t('compose.answer.payload', 'Value for code')}
              required
              error={errors[`${path}.payload`]}
              value={option.payload}
              maxLength={64}
              disabled={readOnly}
              onChange={(payload) => onChange({ payload })}
            />
          </Grid.Item>
          <Grid.Item col={7} xs={12} direction="column" alignItems="stretch">
            <TextField
              name={`${path}.description`}
              label={t('compose.answer.description', 'Description (optional)')}
              error={errors[`${path}.description`]}
              value={option.description}
              maxLength={COMPOSE_LIMITS.answerDescription}
              disabled={readOnly}
              onChange={(description) => onChange({ description })}
            />
          </Grid.Item>
        </Grid.Root>
      ) : null}
    </Flex>
  );
};

/**
 * What the contact can answer: buttons, a list or a question. Every channel
 * uses its own form, and every answer comes back with the same value.
 *
 * @param {object} props - Props.
 * @param {object} props.message - Message of the draft.
 * @param {string} props.language - Language of the text, for the default wording.
 * @param {Record<string, string>} props.errors - Error messages by path.
 * @param {boolean} props.readOnly - No changes allowed.
 * @param {(patch: object) => void} props.onChange - Changes parts of the message.
 * @returns {JSX.Element} Section.
 */
export const ComposeAnswers = ({ message, language, errors, readOnly, onChange }) => {
  const t = useT();
  const [details, setDetails] = useState(false);
  // Choosing "None" by mistake must not lose the answers.
  const [kept, setKept] = useState(null);
  const answers = message.answers;
  const kinds = {
    none: t('compose.answers.none', 'No answers'),
    buttons: t('compose.answers.buttons', 'Buttons'),
    list: t('compose.answers.list', 'List to choose from'),
    poll: t('compose.answers.poll', 'Question (poll)'),
  };
  const hints = {
    none: t('compose.answers.none.hint', 'The contact can still write back.'),
    buttons: t('compose.answers.buttons.hint', 'Up to three fit everywhere. An SMS gets numbers instead.'),
    list: t(
      'compose.answers.list.hint',
      'For four to ten choices. WhatsApp opens a list within 24 hours of a message from the contact; elsewhere they are buttons or numbers.'
    ),
    poll: t(
      'compose.answers.poll.hint',
      'A real poll on Telegram, whose vote is assigned to the contact. Buttons or numbers elsewhere.'
    ),
  };
  const set = (next) => onChange({ answers: next });
  const options = answers?.options || [];

  const choose = (kind) => {
    if (kind === 'none') {
      setKept(answers);
      set(undefined);
      return;
    }
    const base = answers || kept || addOption({ options: [] });
    const next = { ...base, kind };
    set(kind === 'poll' && next.options.length < 2 ? addOption(next) : next);
  };

  return (
    <SectionCard
      title={t('compose.answers.title', 'Answers')}
      subtitle={t(
        'compose.answers.subtitle',
        'A tap, a vote and a number in an SMS arrive as the same answer, in the inbox and in code.'
      )}
    >
      <Field.Root name="message.answers.kind" hint={hints[answers?.kind || 'none']}>
        <Field.Label>{t('compose.answers.kind', 'How the contact answers')}</Field.Label>
        <SingleSelect value={answers?.kind || 'none'} disabled={readOnly} onChange={(value) => choose(String(value))}>
          {['none', ...ANSWER_KINDS].map((kind) => (
            <SingleSelectOption key={kind} value={kind}>
              {kinds[kind]}
            </SingleSelectOption>
          ))}
        </SingleSelect>
        <Field.Hint />
      </Field.Root>

      {answers ? (
        <>
          {answers.kind === 'poll' ? (
            <>
              <TextField
                name="message.answers.question"
                label={t('compose.answers.question', 'Question')}
                required
                error={errors['message.answers.question']}
                value={answers.question}
                maxLength={COMPOSE_LIMITS.question}
                disabled={readOnly}
                onChange={(question) => set({ ...answers, question })}
              />
              <Checkbox
                checked={Boolean(answers.multiple)}
                disabled={readOnly}
                onCheckedChange={(value) => set({ ...answers, multiple: value === true })}
              >
                {t('compose.answers.multiple', 'Several answers allowed')}
              </Checkbox>
            </>
          ) : null}
          <Flex tag="ul" direction="column" alignItems="stretch" gap={3}>
            {options.map((option, index) => (
              <Option
                key={index}
                option={option}
                index={index}
                total={options.length}
                details={details}
                errors={errors}
                readOnly={readOnly}
                onChange={(patch) => set(updateOption(answers, index, patch))}
                onMove={(direction) => set({ ...answers, options: moveInChain(options, index, direction) })}
                onRemove={() => {
                  set({ ...answers, options: options.filter((_, i) => i !== index) });
                  focusSoon('[data-add="answer"]');
                }}
              />
            ))}
          </Flex>
          {errors['message.answers.options'] ? (
            <Typography variant="pi" textColor="danger600" role="alert">
              {errors['message.answers.options']}
            </Typography>
          ) : null}
          <Flex gap={2} wrap="wrap">
            {!readOnly && options.length < COMPOSE_LIMITS.answers ? (
              <Button
                data-add="answer"
                variant="secondary"
                startIcon={<Plus />}
                onClick={() => {
                  set(addOption(answers));
                  focusSoon(`[name="message.answers.options.${options.length}.title"]`);
                }}
              >
                {t('compose.answer.add', 'Add answer')}
              </Button>
            ) : null}
            <Button variant="tertiary" aria-expanded={details} onClick={() => setDetails(!details)}>
              {details
                ? t('compose.answers.lessDetails', 'Hide details')
                : t('compose.answers.details', 'Values and descriptions')}
            </Button>
          </Flex>
          {details || errors['message.answers.prompt'] || errors['message.answers.label'] ? (
            <Grid.Root gap={4}>
              <Grid.Item col={answers.kind === 'list' ? 7 : 12} xs={12} direction="column" alignItems="stretch">
                <TextField
                  name="message.answers.prompt"
                  label={t('compose.answers.prompt', 'Line below the numbers in an SMS')}
                  error={errors['message.answers.prompt']}
                  value={answers.prompt}
                  placeholder={defaultPrompt(language, answers.kind === 'poll' && answers.multiple)}
                  maxLength={COMPOSE_LIMITS.prompt}
                  disabled={readOnly}
                  onChange={(prompt) => set({ ...answers, prompt })}
                />
              </Grid.Item>
              {answers.kind === 'list' ? (
                <Grid.Item col={5} xs={12} direction="column" alignItems="stretch">
                  <TextField
                    name="message.answers.label"
                    label={t('compose.answers.label', 'Button that opens the list')}
                    error={errors['message.answers.label']}
                    value={answers.label}
                    placeholder={defaultListLabel(language)}
                    maxLength={COMPOSE_LIMITS.listLabel}
                    disabled={readOnly}
                    onChange={(label) => set({ ...answers, label })}
                  />
                </Grid.Item>
              ) : null}
            </Grid.Root>
          ) : null}
        </>
      ) : null}
    </SectionCard>
  );
};

/**
 * Buttons that do something on the phone: open a page, call, copy a code.
 *
 * @param {object} props - Props.
 * @param {object[]} props.actions - Actions of the message.
 * @param {Record<string, string>} props.errors - Error messages by path.
 * @param {boolean} props.readOnly - No changes allowed.
 * @param {(actions: object[]) => void} props.onChange - Replaces the list.
 * @returns {JSX.Element} Section.
 */
export const ComposeActions = ({ actions, errors, readOnly, onChange }) => {
  const t = useT();
  const types = {
    link: t('editor.button.URL', 'Link'),
    phone: t('editor.button.PHONE_NUMBER', 'Call'),
    copy: t('editor.button.COPY_CODE', 'Copy code'),
  };
  const target = {
    link: {
      label: t('editor.button.url', 'Address'),
      hint: t('editor.button.url.hint', 'May end with one variable, e.g. {example}.', {
        example: 'https://shop.example/orders/{{order_id}}',
      }),
      type: 'url',
      placeholder: 'https://shop.example/orders',
      maxLength: 1500,
    },
    phone: {
      label: t('editor.button.phone', 'Phone number'),
      hint: t('editor.button.phone.hint', 'International format with country code.'),
      type: 'tel',
      placeholder: '+4930123456789',
      maxLength: 17,
    },
    copy: {
      label: t('compose.action.code', 'Code'),
      hint: t('compose.action.code.hint', 'A fixed code or a variable, e.g. {example}.', {
        example: '{{coupon_code}}',
      }),
      placeholder: 'SAVE10',
      maxLength: COMPOSE_LIMITS.copyValue,
    },
  };
  const update = (index, patch) => onChange(actions.map((a, i) => (i === index ? { ...a, ...patch } : a)));
  return (
    <SectionCard
      title={t('compose.actions.title', 'Links, calls and codes')}
      subtitle={t(
        'compose.actions.subtitle',
        'Buttons that open a page, call a number or copy a code. Where a channel has no such button, it is written in the text.'
      )}
    >
      {actions.length ? (
        <Flex tag="ul" direction="column" alignItems="stretch" gap={3}>
          {actions.map((action, index) => {
            const path = `message.actions.${index}`;
            const field = ACTION_FIELD[action.type];
            const { label, ...input } = target[action.type];
            return (
              <Flex tag="li" key={index} background="neutral100" hasRadius padding={4} gap={3} alignItems="flex-start">
                <Box flex="1" minWidth={0}>
                  <Grid.Root gap={3}>
                    <Grid.Item col={5} xs={12} direction="column" alignItems="stretch">
                      <Field.Root name={`${path}.type`}>
                        <Field.Label>{t('editor.button.type', 'Type')}</Field.Label>
                        <SingleSelect
                          value={action.type}
                          disabled={readOnly}
                          onChange={(type) => update(index, { type: String(type) })}
                        >
                          {Object.keys(ACTION_FIELD).map((type) => (
                            <SingleSelectOption key={type} value={type}>
                              {types[type]}
                            </SingleSelectOption>
                          ))}
                        </SingleSelect>
                      </Field.Root>
                    </Grid.Item>
                    <Grid.Item col={7} xs={12} direction="column" alignItems="stretch">
                      <TextField
                        name={`${path}.title`}
                        label={t('editor.button.text', 'Label')}
                        required
                        error={errors[`${path}.title`]}
                        value={action.title}
                        maxLength={COMPOSE_LIMITS.actionTitle}
                        disabled={readOnly}
                        onChange={(title) => update(index, { title })}
                      />
                    </Grid.Item>
                    <Grid.Item col={12} direction="column" alignItems="stretch">
                      <TextField
                        {...input}
                        name={`${path}.${field}`}
                        label={label}
                        required
                        error={errors[`${path}.${field}`]}
                        value={action[field]}
                        disabled={readOnly}
                        onChange={(value) => update(index, { [field]: value })}
                      />
                    </Grid.Item>
                  </Grid.Root>
                </Box>
                {!readOnly ? (
                  <Box paddingTop={6} shrink={0}>
                    <IconButton
                      label={t('editor.button.remove', 'Remove button {n}', { n: index + 1 })}
                      variant="ghost"
                      onClick={() => {
                        onChange(actions.filter((_, i) => i !== index));
                        focusSoon('[data-add="action"]');
                      }}
                    >
                      <Trash />
                    </IconButton>
                  </Box>
                ) : null}
              </Flex>
            );
          })}
        </Flex>
      ) : null}
      {!readOnly && actions.length < COMPOSE_LIMITS.actions ? (
        <Box>
          <Button
            data-add="action"
            variant="secondary"
            startIcon={<Plus />}
            onClick={() => {
              onChange([...actions, { type: 'link', title: '' }]);
              focusSoon(`[name="message.actions.${actions.length}.title"]`);
            }}
          >
            {t('editor.button.add', 'Add button')}
          </Button>
        </Box>
      ) : null}
    </SectionCard>
  );
};
