import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Box,
  Button,
  Checkbox,
  Field,
  Flex,
  Grid,
  SingleSelect,
  SingleSelectOption,
  TextInput,
  Typography,
} from '@strapi/design-system';
import { Check, Message } from '@strapi/icons';
import { BackButton, Layouts, Page, useNotification } from '@strapi/strapi/admin';
import { useIntl } from 'react-intl';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';

import { BooleanField } from '../../components/ui/BooleanField';
import { Notice } from '../../components/ui/Notice';
import { SectionCard } from '../../components/ui/SectionCard';
import { ErrorState, LoadingState } from '../../components/ui/States';
import { UnsavedBlocker } from '../../components/ui/UnsavedBlocker';
import { useAction } from '../../hooks/useAction';
import { useApi } from '../../hooks/useApi';
import { useLoad } from '../../hooks/useLoad';
import { useMgRBAC } from '../../hooks/useMgRBAC';
import { useReturnFocus } from '../../hooks/useReturnFocus';
import { useT } from '../../hooks/useT';
import { PLUGIN_ID } from '../../pluginId';
import { apiError } from '../../utils/apiError';
import { channelLabels } from '../../utils/channels';
import { composeErrors } from '../../utils/composeNotes';
import {
  CHANNEL_ORDER,
  compositionPayload,
  compositionVariables,
  copyComposition,
  emptyComposition,
  fromTemplate,
  nextCompositionVariable,
  previewFor,
  renameCompositionVariable,
  starterComposition,
  validateComposition,
} from '../../utils/composition.mjs';
import { languageLabel } from '../../utils/languages.mjs';
import { STARTER_KEYS, STARTER_LANGUAGES, starterLanguage } from '../../utils/starters.mjs';
import { keyFromName, templateVariables } from '../../utils/templatePreview.mjs';
import { SendMessageModal } from '../Messages/SendMessageModal';
import { CodeCard } from './CodeCard';
import { ComposeActions, ComposeAnswers } from './ComposeAnswers';
import { ComposePreview } from './ComposePreview';
import { ComposeStatus } from './ComposeStatus';
import { ComposeText, focusSoon } from './ComposeText';
import { LanguageSelect } from './LanguageSelect';
import { starterNames } from './StarterPicker';
import { VariablesCard } from './VariablesCard';

const BASE = `/plugins/${PLUGIN_ID}/templates`;

/**
 * Name, key, language and channels. The key follows the name until it is
 * edited by hand.
 *
 * @param {object} props - Props.
 * @param {object} props.draft - Draft.
 * @param {Record<string, string>} props.errors - Error messages by path.
 * @param {boolean} props.isNew - Key and language can still be set.
 * @param {boolean} props.keyGiven - The key belongs to an existing template and does not follow the name.
 * @param {boolean} props.readOnly - No changes allowed.
 * @param {(patch: object) => void} props.onUpdate - Changes draft fields.
 * @returns {JSX.Element} Section.
 */
const Basics = ({ draft, errors, isNew, keyGiven, readOnly, onUpdate }) => {
  const t = useT();
  const labels = channelLabels(t);
  const [keyTouched, setKeyTouched] = useState(keyGiven);
  const toggle = (channel, on) =>
    onUpdate({ channels: CHANNEL_ORDER.filter((c) => (c === channel ? on : draft.channels.includes(c))) });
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
              onChange={(event) => {
                const name = event.target.value;
                onUpdate(isNew && !keyTouched ? { name, key: keyFromName(name) } : { name });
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
              disabled={!isNew || readOnly}
              onChange={(event) => {
                setKeyTouched(true);
                onUpdate({ key: event.target.value });
              }}
            />
            <Field.Hint />
            <Field.Error />
          </Field.Root>
        </Grid.Item>
        <Grid.Item col={6} xs={12} direction="column" alignItems="stretch">
          <Field.Root
            name="language"
            required
            error={errors.language}
            hint={
              isNew
                ? t('compose.language.hint', 'One template per language; all of them share the key.')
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
        {draft.channels.includes('whatsapp') ? (
          <Grid.Item col={6} xs={12} direction="column" alignItems="stretch">
            <Field.Root
              name="category"
              hint={t(
                'compose.category.hint',
                'For WhatsApp. Utility: updates the contact expects. Marketing: offers.'
              )}
            >
              <Field.Label>{t('editor.category', 'Category')}</Field.Label>
              <SingleSelect
                value={draft.category}
                disabled={readOnly}
                onChange={(category) => onUpdate({ category: String(category) })}
              >
                <SingleSelectOption value="UTILITY">{t('editor.category.UTILITY', 'Utility')}</SingleSelectOption>
                <SingleSelectOption value="MARKETING">{t('editor.category.MARKETING', 'Marketing')}</SingleSelectOption>
              </SingleSelect>
              <Field.Hint />
            </Field.Root>
          </Grid.Item>
        ) : null}
        <Grid.Item col={12} direction="column" alignItems="stretch">
          <Flex
            role="group"
            aria-labelledby="compose-channels"
            aria-describedby="compose-channels-hint"
            direction="column"
            alignItems="stretch"
            gap={2}
          >
            <Typography id="compose-channels" variant="pi" fontWeight="bold" textColor="neutral800">
              {t('compose.channels', 'Channels')}
            </Typography>
            <Flex gap={5} wrap="wrap">
              {CHANNEL_ORDER.map((channel) => (
                <Checkbox
                  key={channel}
                  checked={draft.channels.includes(channel)}
                  disabled={readOnly}
                  onCheckedChange={(value) => toggle(channel, value === true)}
                >
                  {labels[channel]}
                </Checkbox>
              ))}
            </Flex>
            <Typography
              id="compose-channels-hint"
              variant="pi"
              textColor={errors.channels ? 'danger600' : 'neutral600'}
            >
              {errors.channels ||
                t(
                  'compose.channels.hint',
                  'With channel "auto" they are tried in the order from the settings until one reaches the contact.'
                )}
            </Typography>
          </Flex>
        </Grid.Item>
      </Grid.Root>
      {!isNew ? (
        <BooleanField
          name="isActive"
          label={t('editor.active', 'Active')}
          hint={t('editor.active.hint', 'Inactive templates cannot be sent.')}
          checked={draft.isActive}
          disabled={readOnly}
          onCheckedChange={(isActive) => onUpdate({ isActive })}
        />
      ) : null}
    </SectionCard>
  );
};

/**
 * Editor of a template for all channels: one message, a preview per channel
 * and the state of every channel. A new one starts from a starter text
 * (`?starter=…`), from a template of one channel (`?from=<id>`) or from a
 * copy (`?copy=<id>`).
 *
 * @returns {JSX.Element} Editor page.
 */
export const AllChannelsEditorPage = () => {
  const t = useT();
  const api = useApi();
  const act = useAction();
  const rbac = useMgRBAC();
  const navigate = useNavigate();
  const { toggleNotification } = useNotification();
  const { locale } = useIntl();
  const { messageId } = useParams();
  const [params] = useSearchParams();
  const labels = channelLabels(t);
  const messages = composeErrors(t);
  const focus = useReturnFocus();

  const isNew = !messageId;
  const from = isNew ? params.get('from') : null;
  const copy = isNew ? params.get('copy') : null;
  const starter = STARTER_KEYS.includes(params.get('starter')) ? params.get('starter') : 'blank';
  const language = STARTER_LANGUAGES.includes(params.get('language'))
    ? params.get('language')
    : starterLanguage(locale);

  const path = from
    ? `/templates/${encodeURIComponent(from)}`
    : messageId || copy
      ? `/compositions/${encodeURIComponent(messageId || copy)}`
      : null;
  const loader = useCallback(() => (path ? api.get(path) : Promise.resolve(null)), [api, path]);
  const { data: loaded, error, reload, setData: setLoaded } = useLoad(loader);
  const accountsLoader = useCallback(() => api.get('/accounts'), [api]);
  const { data: accountList } = useLoad(accountsLoader, { enabled: rbac.accounts.read && !isNew });
  const accounts = (accountList || [])
    .filter((a) => a.isActive)
    .sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || String(a.name).localeCompare(String(b.name)))
    .map((a) => ({ ...a, name: a.provider === 'twilio' ? `${a.name} · ${labels[a.channel]}` : a.name }))
    // RCS and SMS accounts on Twilio share the credentials; RCS ones first.
    .sort((a, b) => Number(b.channel === 'rcs') - Number(a.channel === 'rcs'));

  const [saved, setSaved] = useState(null);
  const [draft, setDraft] = useState(null);
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(false);
  const [createdId, setCreatedId] = useState(null);
  const [tab, setTab] = useState('rcs');
  const [testOpen, setTestOpen] = useState(false);

  // Fill the form when another template or starting point is opened (state
  // derived from changing input is set during render, as React recommends).
  const source = path
    ? loaded?.id === (messageId || from || copy) && `${path}:${loaded.version ?? ''}`
    : `${starter}:${language}`;
  const [seen, setSeen] = useState(null);
  if (source && source !== seen) {
    setSeen(source);
    let next = loaded;
    if (from) next = fromTemplate(loaded);
    else if (copy)
      next = copyComposition(loaded, { name: t('editor.copyName', 'Copy of {name}', { name: loaded.name }) });
    else if (isNew)
      next =
        starter === 'blank'
          ? emptyComposition(language)
          : starterComposition(starter, { name: starterNames(t)[starter], language });
    setSaved(next);
    setDraft(next);
    setErrors({});
  }

  // The redirect runs in an effect, after React removed the UnsavedBlocker
  // below, so nobody is asked whether to leave the page.
  useEffect(() => {
    if (createdId) navigate(`${BASE}/message/${createdId}`, { replace: true });
  }, [createdId, navigate]);

  const variables = useMemo(() => (draft ? compositionVariables(draft) : []), [draft]);
  // Only what would be sent counts as a change, not an empty field that was opened.
  const savedBody = useMemo(() => (saved ? compositionPayload(saved, true) : null), [saved]);
  const draftBody = useMemo(() => (draft ? compositionPayload(draft, true) : null), [draft]);

  if (error && !loaded)
    return (
      <Layouts.Content>
        <Box paddingTop={8}>
          <ErrorState error={error} onRetry={reload} />
        </Box>
      </Layouts.Content>
    );
  if (!draft) return <LoadingState />;

  const readOnly = !rbac.templates.manage;
  const dirty = JSON.stringify(draftBody) !== JSON.stringify(savedBody);
  const templates = saved.templates || {};
  const sendable = Object.values(templates).some((tpl) => tpl?.approvalStatus === 'APPROVED' && tpl.isActive);

  const clearErrors = (match) =>
    setErrors((prev) => Object.fromEntries(Object.entries(prev).filter(([key]) => !match(key))));
  const update = (patch) => {
    setDraft((prev) => ({ ...prev, ...patch }));
    clearErrors((key) => key in patch || key.startsWith('channel.'));
  };
  const updateVariable = (name, patch) => {
    setDraft((prev) => ({
      ...prev,
      variables: compositionVariables(prev).map((v) => (v.name === name ? { ...v, ...patch } : v)),
    }));
    clearErrors((key) => Object.keys(patch).some((field) => key === `variables.${name}.${field}`));
  };
  const updateMessage = (patch, variable) => {
    setDraft((prev) => {
      const message = { ...prev.message, ...patch };
      for (const part of Object.keys(patch)) if (message[part] === undefined) delete message[part];
      const next = { ...prev, message };
      if (!variable) return next;
      const known = compositionVariables(next).map((v) => (v.name === variable.name ? { ...v, ...variable } : v));
      return { ...next, variables: known };
    });
    // Moving or removing entries shifts indexes, so all errors of a changed part go.
    clearErrors(
      (key) => key.startsWith('channel.') || Object.keys(patch).some((part) => key.startsWith(`message.${part}`))
    );
  };
  const rename = (name, to) => {
    const { draft: next, error: code } = renameCompositionVariable(draft, name, to);
    if (!code) setDraft(next);
    return code;
  };

  const showErrors = (found) => {
    setErrors(
      Object.fromEntries(Object.entries(found).map(([key, code]) => [key, messages[code] || messages.invalid]))
    );
    const [first] = Object.keys(found);
    const channel = first.startsWith('channel.') ? first.slice('channel.'.length) : null;
    if (channel) setTab(channel);
    focusSoon(`[name="${channel ? 'message.text' : first}"]`);
    toggleNotification({
      type: 'warning',
      message: channel
        ? t('compose.error.channel', 'The text is too long for {channel}.', { channel: labels[channel] })
        : t('editor.error.fix', 'Fix the highlighted fields first.'),
    });
  };

  const save = async (replace = []) => {
    const found = validateComposition(draft);
    if (Object.keys(found).length) return showErrors(found);
    setBusy(true);
    try {
      const body = compositionPayload(draft, isNew, replace);
      const result = await act(
        () => (isNew ? api.post('/compositions', body) : api.put(`/compositions/${messageId}`, body)),
        t('editor.saved', 'The template was saved.')
      );
      if (isNew) {
        setSaved(draft);
        setCreatedId(result.id);
      } else {
        // The new version fills the form again (see `source` above); the answer has no `sendUrl`.
        setLoaded({ ...loaded, ...result });
      }
    } catch (err) {
      const { code, details } = apiError(err);
      if (code === 'STATE_CHANGED') reload();
      if (code === 'CONFIG_INVALID' && details.field) {
        if (details.channel) setTab(details.channel);
        setErrors({ [details.field]: messages[details.reason] || messages.invalid });
        focusSoon(`[name="${details.field}"]`);
      }
      throw err;
    } finally {
      setBusy(false);
    }
  };

  const submit = async (channel, accountId) => {
    if (channel === 'whatsapp') {
      // Only the variables of the WhatsApp version count for the review.
      const used = templateVariables(previewFor(draft, channel).template);
      const missing = variables.filter((v) => used.includes(v.name) && !String(v.example || '').trim());
      if (missing.length)
        return showErrors(Object.fromEntries(missing.map((v) => [`variables.${v.name}.example`, 'example'])));
    }
    await act(
      () => api.post(`/templates/${templates[channel].id}/submit`, { accountId }),
      channel === 'rcs'
        ? t('editor.createTwilio.done', 'Created on Twilio. The template can be sent now.')
        : t('editor.submitted', 'Submitted. Meta reviews the template now.')
    );
    const fresh = await api.get(`/compositions/${messageId}`);
    return setSaved((prev) => ({ ...prev, templates: fresh.templates }));
  };

  const title = isNew ? t('editor.newTitle', 'New template') : saved.name;
  const kept = from && loaded ? labels[loaded.channel] : null;
  // A new template needs its name first; later the message is what people come for.
  const basics = (
    <Basics
      key={seen}
      draft={draft}
      errors={errors}
      isNew={isNew}
      keyGiven={Boolean(from)}
      readOnly={readOnly}
      onUpdate={update}
    />
  );

  return (
    <>
      <Page.Title>{`${title} | MessageGate`}</Page.Title>
      <Layouts.Header
        navigationAction={<BackButton fallback={BASE} />}
        title={title}
        subtitle={
          isNew
            ? t('compose.subtitle', 'Written once, sent in the form each channel does best.')
            : `${saved.channels.map((c) => labels[c]).join(', ')} · ${languageLabel(saved.language, locale)} · ${saved.key}`
        }
        primaryAction={
          readOnly ? null : (
            <Button
              startIcon={<Check />}
              onClick={() => save().catch(() => {})}
              loading={busy}
              disabled={!dirty && !isNew}
            >
              {t('common.save', 'Save')}
            </Button>
          )
        }
        secondaryAction={
          !isNew && sendable && rbac.messages.send ? (
            <Button
              variant="secondary"
              startIcon={<Message />}
              disabled={dirty}
              onClick={() => {
                focus.remember();
                setTestOpen(true);
              }}
            >
              {t('editor.test', 'Send a test')}
            </Button>
          ) : null
        }
      />
      <Layouts.Content>
        <Flex direction="column" alignItems="stretch" gap={6}>
          {kept ? (
            <Notice title={t('compose.from.title', 'The template for {channel} stays as it is', { channel: kept })}>
              {t(
                'compose.from.body',
                'Saving adds the other channels under the same key, so code that sends it reaches them too. The existing version can be replaced afterwards.'
              )}
            </Notice>
          ) : null}
          {!isNew ? (
            <ComposeStatus
              channels={saved.channels}
              templates={templates}
              dirty={dirty}
              accounts={accounts}
              onSubmit={submit}
              onReplace={(channel) => save([channel])}
            />
          ) : null}
          <Grid.Root gap={6}>
            <Grid.Item col={7} xs={12} s={12} direction="column" alignItems="stretch">
              <Flex direction="column" alignItems="stretch" gap={6}>
                {isNew ? basics : null}
                <ComposeText
                  message={draft.message}
                  channels={draft.channels}
                  used={variables.map((v) => v.name)}
                  nextName={() => nextCompositionVariable(draft)}
                  errors={errors}
                  readOnly={readOnly}
                  onChange={updateMessage}
                />
                <ComposeAnswers
                  message={draft.message}
                  language={draft.language}
                  errors={errors}
                  readOnly={readOnly}
                  onChange={updateMessage}
                />
                <ComposeActions
                  actions={draft.message.actions || []}
                  errors={errors}
                  readOnly={readOnly}
                  onChange={(actions) => updateMessage({ actions: actions.length ? actions : undefined })}
                />
                <VariablesCard
                  variables={variables}
                  errors={errors}
                  readOnly={readOnly}
                  canRename
                  onChange={updateVariable}
                  onRename={rename}
                />
                {isNew ? null : basics}
                {!isNew && loaded ? (
                  <CodeCard
                    template={{ key: saved.key, channel: 'auto', language: saved.language, variables: saved.variables }}
                    sendUrl={loaded.sendUrl}
                  />
                ) : null}
              </Flex>
            </Grid.Item>
            <Grid.Item col={5} xs={12} s={12} direction="column" alignItems="stretch">
              <Box position="sticky" top={11} width="100%">
                <ComposePreview
                  draft={draft}
                  channel={tab}
                  onChannel={setTab}
                  onOwnText={
                    readOnly
                      ? null
                      : (channel) => {
                          updateMessage({ texts: { ...draft.message.texts, [channel]: draft.message.text } });
                          focusSoon(`[name="message.texts.${channel}"]`);
                        }
                  }
                />
              </Box>
            </Grid.Item>
          </Grid.Root>
        </Flex>
      </Layouts.Content>
      {!readOnly && !createdId ? <UnsavedBlocker saved={savedBody} draft={draftBody} /> : null}
      {testOpen ? (
        <SendMessageModal
          initial={{
            template: saved.key,
            channel: 'auto',
            language: saved.language,
            variables: Object.fromEntries(variables.map((v) => [v.name, v.example || ''])),
          }}
          onClose={() => {
            setTestOpen(false);
            focus.restore();
          }}
          onSent={() => {}}
        />
      ) : null}
    </>
  );
};

export default AllChannelsEditorPage;
