import { Box, Button, Flex, Typography } from '@strapi/design-system';
import { Mail, Paperclip } from '@strapi/icons';

import { FormattedText } from '../../components/ui/FormattedText';
import { RelativeTime } from '../../components/ui/RelativeTime';
import { ToneBadge } from '../../components/ui/StatusBadge';
import { Wrap } from '../../components/ui/CardList';
import { useT } from '../../hooks/useT';
import { contactName } from '../../utils/contacts.mjs';
import { InboundPreview } from '../Inbox/InboundPreview';

/**
 * What the contact received: text, buttons and file, or a note that the
 * text was not kept.
 *
 * @param {{ m: object }} props - Log entry.
 * @returns {JSX.Element} Content section.
 */
export const SentContent = ({ m }) => {
  const t = useT();
  const { text, buttons = [], attachment } = m.content || {};
  return (
    <Flex direction="column" alignItems="stretch" gap={3}>
      <Typography variant="delta" tag="h3">
        {t('message.content', 'Message text')}
      </Typography>
      <Box background="primary100" borderColor="primary200" hasRadius padding={4}>
        <Flex direction="column" alignItems="flex-start" gap={3} minWidth={0}>
          {text ? (
            <Wrap textColor="neutral800" style={{ whiteSpace: 'pre-wrap' }}>
              <FormattedText text={text} channel={m.channel} />
            </Wrap>
          ) : attachment && !m.templateKey ? null : (
            <Typography textColor="neutral700">
              {t(
                'message.content.none',
                'The text was not kept: one-time codes never are, and storing texts can be switched off in the settings or per message.'
              )}
            </Typography>
          )}
          {attachment ? (
            <Flex gap={2} alignItems="center">
              <Paperclip aria-hidden />
              <Wrap textColor="neutral800">{attachment.filename || t('message.content.file', 'File')}</Wrap>
            </Flex>
          ) : null}
          {buttons.length ? (
            <Flex gap={2} wrap="wrap">
              {buttons.map((label, index) => (
                <ToneBadge key={index}>{label}</ToneBadge>
              ))}
            </Flex>
          ) : null}
        </Flex>
      </Box>
    </Flex>
  );
};

/**
 * One reply: which number answered, through which account it arrived, when,
 * and whether the channel named the original message or time decided.
 *
 * @param {{ reply: object }} props - Inbound DTO.
 * @returns {JSX.Element} List item.
 */
const Reply = ({ reply }) => {
  const t = useT();
  const account = reply.account;
  return (
    <Box tag="li" background="neutral100" borderColor="neutral200" hasRadius padding={4}>
      <Flex direction="column" alignItems="stretch" gap={2} minWidth={0}>
        <Flex justifyContent="space-between" alignItems="flex-start" gap={2} wrap="wrap">
          <Wrap fontWeight="semiBold" textColor="neutral800">
            {contactName(reply.contact) || t('messages.erased', 'Erased contact')}
          </Wrap>
          <Typography variant="pi" textColor="neutral600">
            <RelativeTime value={reply.receivedAt} />
          </Typography>
        </Flex>
        <InboundPreview m={reply} max={400} />
        <Flex gap={2} wrap="wrap" alignItems="center">
          {reply.replyMatch === 'recent' ? (
            <ToneBadge tone="warning">{t('message.reply.recent', 'Matched by time')}</ToneBadge>
          ) : (
            <ToneBadge tone="success">{t('message.reply.quoted', 'Answers this message')}</ToneBadge>
          )}
          {account ? (
            <Wrap variant="pi" textColor="neutral600">
              {t('message.reply.account', 'Received by {account}', {
                account: account.sender ? `${account.name} (${account.sender})` : account.name,
              })}
            </Wrap>
          ) : null}
        </Flex>
      </Flex>
    </Box>
  );
};

/**
 * Replies to a message, oldest first, with the way to the conversation.
 *
 * @param {{ m: object, onConversation?: () => void }} props - Log entry; the handler is missing without inbox permission.
 * @returns {JSX.Element} Replies section.
 */
export const Replies = ({ m, onConversation }) => {
  const t = useT();
  const { count = 0, items } = m.replies || {};
  return (
    <Flex direction="column" alignItems="stretch" gap={3}>
      <Flex justifyContent="space-between" alignItems="center" gap={2} wrap="wrap">
        <Typography variant="delta" tag="h3">
          {t('message.replies', 'Replies ({count})', { count })}
        </Typography>
        {onConversation ? (
          <Button variant="tertiary" size="S" startIcon={<Mail />} onClick={onConversation}>
            {t('message.conversation', 'Open conversation')}
          </Button>
        ) : null}
      </Flex>
      {!count ? (
        <Typography textColor="neutral600">{t('message.replies.none', 'No reply to this message yet.')}</Typography>
      ) : items ? (
        <>
          <Flex tag="ol" direction="column" alignItems="stretch" gap={2}>
            {items.map((reply) => (
              <Reply key={reply.id} reply={reply} />
            ))}
          </Flex>
          {items.some((reply) => reply.replyMatch === 'recent') ? (
            <Typography variant="pi" textColor="neutral600">
              {t(
                'message.reply.recentHint',
                'Matched by time: the contact quoted no message, and this was the last one sent to the number before the reply.'
              )}
            </Typography>
          ) : null}
        </>
      ) : (
        <Typography textColor="neutral600">
          {t('message.replies.noPermission', 'Reading replies needs the permission for the inbox.')}
        </Typography>
      )}
    </Flex>
  );
};
