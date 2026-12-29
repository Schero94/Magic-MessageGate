import {
  Box,
  Button,
  Flex,
  IconButton,
  Table,
  Tbody,
  Td,
  Th,
  Thead,
  Tr,
  Typography,
  VisuallyHidden,
} from '@strapi/design-system';
import { Eye } from '@strapi/icons';
import { useTheme } from 'styled-components';

import { CardItem, CardList, Wrap } from '../../components/ui/CardList';
import { ContactName } from '../../components/ui/ContactName';
import { RelativeTime } from '../../components/ui/RelativeTime';
import { MessageStatusBadge, ToneBadge } from '../../components/ui/StatusBadge';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { useT } from '../../hooks/useT';
import { channelLabels } from '../../utils/channels';
import { contactName } from '../../utils/contacts.mjs';
import { excerpt, plainMessage } from '../../utils/inbox.mjs';

/** Statuses after which a reply can be expected. */
const REACHED = ['sent', 'delivered', 'read'];

/**
 * What was sent: text excerpt, then channel and template.
 *
 * @param {{ m: object }} props - Log entry.
 * @returns {JSX.Element} Summary.
 */
const Summary = ({ m }) => {
  const t = useT();
  const text = excerpt(m.content && plainMessage({ ...m.content, channel: m.channel }), 90);
  const source = m.templateKey || t('messages.freeText', 'Free text');
  const meta = [channelLabels(t)[m.channel] || m.channel];
  if (text) meta.push(source);
  if (m.fallbackOf) meta.push(t('messages.fallback', 'fallback'));
  return (
    <Flex direction="column" alignItems="flex-start" gap={1} minWidth={0}>
      <Wrap textColor="neutral800">{text || source}</Wrap>
      <Wrap variant="pi" textColor="neutral600">
        {meta.join(' · ')}
      </Wrap>
    </Flex>
  );
};

/**
 * @param {{ m: object }} props - Log entry.
 * @returns {JSX.Element} Status with the reason code.
 */
const Status = ({ m }) => (
  <Flex gap={2} wrap="wrap">
    <MessageStatusBadge status={m.status} />
    {m.errorCode ? (
      <Wrap variant="pi" textColor="neutral600">
        {m.errorCode}
      </Wrap>
    ) : null}
  </Flex>
);

/**
 * Whether and when the contact answered.
 *
 * @param {{ m: object }} props - Log entry.
 * @returns {JSX.Element} Reply state.
 */
const Replies = ({ m }) => {
  const t = useT();
  const count = m.replies?.count || 0;
  if (count)
    return (
      <Flex direction="column" alignItems="flex-start" gap={1}>
        <ToneBadge tone="success">
          {t('messages.replies', '{count, plural, one {# reply} other {# replies}}', { count })}
        </ToneBadge>
        <Typography variant="pi" textColor="neutral600">
          <RelativeTime value={m.replies.lastAt} />
        </Typography>
      </Flex>
    );
  return (
    <Typography textColor="neutral600">
      {REACHED.includes(m.status) ? t('messages.noReply', 'No reply yet') : '–'}
    </Typography>
  );
};

/**
 * Messages as a table from the large breakpoint, as cards below it.
 *
 * @param {{ messages: object[], onOpen: (id: string) => void }} props - Log entries and the detail handler.
 * @returns {JSX.Element} List.
 */
export const MessageList = ({ messages, onOpen }) => {
  const t = useT();
  const wide = useMediaQuery(useTheme().breakpoints.large);
  const erased = t('messages.erased', 'Erased contact');
  const openLabel = (m) =>
    t('messages.openNamed', 'Open details of the message to {contact}', {
      contact: contactName(m.recipient) || erased,
    });

  if (!wide)
    return (
      <CardList label={t('messages.title', 'Messages')}>
        {messages.map((m) => (
          <CardItem key={m.id}>
            <Flex justifyContent="space-between" alignItems="flex-start" gap={2} wrap="wrap">
              <ContactName contact={m.recipient} fallback={erased} />
              <Typography variant="pi" textColor="neutral600">
                <RelativeTime value={m.createdAt} />
              </Typography>
            </Flex>
            <Summary m={m} />
            <Flex justifyContent="space-between" alignItems="flex-start" gap={3} wrap="wrap">
              <Status m={m} />
              <Replies m={m} />
            </Flex>
            <Box>
              <Button
                variant="tertiary"
                startIcon={<Eye />}
                aria-label={t('common.actionFor', '{action}: {name}', {
                  action: t('messages.open', 'Open details'),
                  name: contactName(m.recipient) || erased,
                })}
                onClick={() => onOpen(m.id)}
              >
                {t('messages.open', 'Open details')}
              </Button>
            </Box>
          </CardItem>
        ))}
      </CardList>
    );

  return (
    <Table colCount={6} rowCount={messages.length + 1}>
      <Thead>
        <Tr>
          <Th>
            <Typography variant="sigma">{t('messages.col.recipient', 'Recipient')}</Typography>
          </Th>
          <Th>
            <Typography variant="sigma">{t('messages.col.message', 'Message')}</Typography>
          </Th>
          <Th>
            <Typography variant="sigma">{t('messages.col.status', 'Status')}</Typography>
          </Th>
          <Th>
            <Typography variant="sigma">{t('messages.col.reply', 'Reply')}</Typography>
          </Th>
          <Th>
            <Typography variant="sigma">{t('messages.col.created', 'Created')}</Typography>
          </Th>
          <Th>
            <VisuallyHidden>{t('common.actions', 'Actions')}</VisuallyHidden>
          </Th>
        </Tr>
      </Thead>
      <Tbody>
        {messages.map((m) => (
          <Tr key={m.id} onClick={() => onOpen(m.id)} style={{ cursor: 'pointer' }}>
            <Td>
              <ContactName contact={m.recipient} fallback={erased} />
            </Td>
            <Td>
              <Box maxWidth="46rem">
                <Summary m={m} />
              </Box>
            </Td>
            <Td>
              <Box maxWidth="20rem">
                <Status m={m} />
              </Box>
            </Td>
            <Td>
              <Replies m={m} />
            </Td>
            <Td>
              <Typography textColor="neutral800">
                <RelativeTime value={m.createdAt} />
              </Typography>
            </Td>
            <Td onClick={(event) => event.stopPropagation()}>
              <Flex justifyContent="flex-end">
                <IconButton label={openLabel(m)} variant="ghost" onClick={() => onOpen(m.id)}>
                  <Eye />
                </IconButton>
              </Flex>
            </Td>
          </Tr>
        ))}
      </Tbody>
    </Table>
  );
};
