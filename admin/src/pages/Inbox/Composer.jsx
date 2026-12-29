import { useLayoutEffect, useRef, useState } from 'react';
import {
  Box,
  Button,
  Field,
  Flex,
  IconButton,
  LinkButton,
  Textarea,
  Typography,
  VisuallyHidden,
} from '@strapi/design-system';
import { Feather, PaperPlane } from '@strapi/icons';
import { useNotification } from '@strapi/strapi/admin';
import { NavLink } from 'react-router-dom';
import { useTheme } from 'styled-components';

import { useAction } from '../../hooks/useAction';
import { useApi } from '../../hooks/useApi';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { useMgRBAC } from '../../hooks/useMgRBAC';
import { useReturnFocus } from '../../hooks/useReturnFocus';
import { useT } from '../../hooks/useT';
import { PLUGIN_ID } from '../../pluginId';
import { channelLabels } from '../../utils/channels';
import { REPLY_MAX_LENGTH, canReplyFreeText } from '../../utils/inbox.mjs';
import { SendMessageModal } from '../Messages/SendMessageModal';

/** With a mouse there is a keyboard with Shift; on touch screens Enter starts a new line. */
const FINE_POINTER = '(pointer: fine)';

/**
 * Text field of a chat, at the bottom of the conversation. It answers the
 * newest message of the contact, on that message's channel and account. On
 * WhatsApp free text is only allowed within 24 hours after the contact
 * wrote; afterwards the field gives way to a template.
 *
 * @param {object} props - Props.
 * @param {{id: string, channel: string} | null} props.target - Newest inbound message, or null.
 * @param {boolean} props.whatsappWindowOpen - WhatsApp customer service window state.
 * @param {string | null} props.phone - Full number of the contact, null without the permission to see it.
 * @param {string} props.draft - Unsent text of this conversation.
 * @param {(text: string) => void} props.onDraft - Keeps the unsent text when another conversation opens.
 * @param {boolean} props.autoFocus - Put the cursor into the field.
 * @param {() => Promise<void> | void} props.onSent - Refreshes the conversation (after success and error).
 * @returns {JSX.Element} Composer.
 */
export const Composer = ({ target, whatsappWindowOpen, phone, draft, onDraft, autoFocus, onSent }) => {
  const t = useT();
  const api = useApi();
  const act = useAction();
  const rbac = useMgRBAC();
  const focus = useReturnFocus();
  const { toggleNotification } = useNotification();
  const keyboard = useMediaQuery(FINE_POINTER);
  const roomy = useMediaQuery(useTheme().breakpoints.medium);
  const field = useRef(null);
  const [text, setText] = useState(draft);
  const [sending, setSending] = useState(false);
  const [templateOpen, setTemplateOpen] = useState(false);

  const allowed = canReplyFreeText(target, whatsappWindowOpen);
  const empty = !text.trim();
  const channelName = target ? channelLabels(t)[target.channel] || target.channel : '';
  const canPick = Boolean(phone) && rbac.templates.read;

  const change = (value) => {
    setText(value);
    onDraft(value);
  };

  // The field grows with the text, up to about six lines.
  useLayoutEffect(() => {
    const el = field.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [text, allowed]);

  const send = async () => {
    if (!allowed || empty || sending) return;
    setSending(true);
    try {
      const result = await act(() =>
        api.post(`/inbound/${encodeURIComponent(target.id)}/reply`, { text: text.trim() })
      );
      // The new bubble confirms the send; only a repeated one needs words.
      if (result?.duplicate)
        toggleNotification({ type: 'info', message: t('inbox.reply.duplicate', 'This reply was already sent.') });
      change('');
    } catch {
      // useAction showed the reason; the text stays in the field.
    } finally {
      setSending(false);
      await onSent();
      field.current?.focus();
    }
  };

  const openTemplates = () => {
    focus.remember();
    setTemplateOpen(true);
  };

  const modal = templateOpen ? (
    <SendMessageModal
      initial={{ to: phone, ...(target ? { channel: target.channel } : {}) }}
      onClose={() => {
        setTemplateOpen(false);
        focus.restore();
      }}
      onSent={onSent}
    />
  ) : null;

  if (!allowed) {
    return (
      <Flex
        gap={3}
        padding={{ initial: 3, medium: 4 }}
        wrap="wrap"
        alignItems="center"
        justifyContent="space-between"
        background="neutral100"
        shrink={0}
      >
        <Box flex="1 1 24rem" minWidth={0}>
          <Typography tag="p" fontWeight="semiBold" textColor="neutral800">
            {target
              ? t('chat.closed.title', 'Only a template can be sent now')
              : t('chat.noTarget.title', 'This contact has not written yet')}
          </Typography>
          <Typography tag="p" variant="pi" textColor="neutral600">
            {target
              ? t(
                  'chat.closed.body',
                  'WhatsApp allows free text for 24 hours after the last message from the contact. A new message from the contact opens it again.'
                )
              : t('chat.noTarget.body', 'A template starts the conversation.')}
          </Typography>
        </Box>
        {canPick ? (
          <Button startIcon={<Feather />} onClick={openTemplates}>
            {t('inbox.reply.useTemplate', 'Send a template')}
          </Button>
        ) : (
          <LinkButton tag={NavLink} to={`/plugins/${PLUGIN_ID}`} variant="secondary">
            {t('inbox.reply.useTemplate', 'Send a template')}
          </LinkButton>
        )}
        {modal}
      </Flex>
    );
  }

  return (
    <Box
      tag="form"
      shrink={0}
      padding={{ initial: 3, medium: 4 }}
      background="neutral0"
      onSubmit={(event) => {
        event.preventDefault();
        send();
      }}
    >
      <Flex gap={2} alignItems="flex-end">
        {canPick ? (
          <IconButton
            type="button"
            variant="tertiary"
            size="L"
            label={t('inbox.reply.useTemplate', 'Send a template')}
            onClick={openTemplates}
          >
            <Feather />
          </IconButton>
        ) : null}
        <Box flex="1 1 0" minWidth={0}>
          <Field.Root name="reply">
            <VisuallyHidden>
              <Field.Label>{t('inbox.reply.label', 'Message')}</Field.Label>
            </VisuallyHidden>
            <Textarea
              ref={field}
              rows={1}
              minHeight={{ initial: '4.8rem', medium: '4rem' }}
              paddingTop={{ initial: 3, medium: 2 }}
              paddingBottom={{ initial: 2, medium: 2 }}
              paddingLeft={3}
              paddingRight={3}
              resizable={false}
              value={text}
              autoFocus={autoFocus}
              maxLength={REPLY_MAX_LENGTH}
              placeholder={t('chat.placeholder', 'Message on {channel}', { channel: channelName })}
              onChange={(event) => change(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
                if (event.metaKey || event.ctrlKey || (keyboard && !event.shiftKey)) {
                  event.preventDefault();
                  send();
                }
              }}
            />
          </Field.Root>
        </Box>
        {roomy ? (
          <Button type="submit" size="L" startIcon={<PaperPlane />} loading={sending} disabled={empty}>
            {t('chat.send', 'Send')}
          </Button>
        ) : (
          <IconButton
            type="submit"
            variant="default"
            size="L"
            label={t('chat.send', 'Send')}
            disabled={empty || sending}
          >
            <PaperPlane />
          </IconButton>
        )}
      </Flex>
      {text.length > REPLY_MAX_LENGTH * 0.9 ? (
        <Typography tag="p" variant="pi" textColor="neutral600" paddingTop={1}>
          {t('inbox.reply.count', '{count} of {max} characters', { count: text.length, max: REPLY_MAX_LENGTH })}
        </Typography>
      ) : keyboard && roomy ? (
        <Typography tag="p" variant="pi" textColor="neutral600" paddingTop={1}>
          {t('chat.shortcut', 'Enter sends, Shift + Enter starts a new line.')}
        </Typography>
      ) : null}
      {modal}
    </Box>
  );
};
