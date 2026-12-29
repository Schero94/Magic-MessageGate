import { useCallback } from 'react';
import { Button, Flex, LinkButton, Table, Tbody, Td, Th, Thead, Tr, Typography } from '@strapi/design-system';
import { ArrowClockwise, Mail } from '@strapi/icons';
import { Pagination, useQueryParams } from '@strapi/strapi/admin';
import { NavLink, useNavigate } from 'react-router-dom';
import { useTheme } from 'styled-components';

import { CardItem, CardList, Wrap } from '../../components/ui/CardList';
import { FilterBar, FilterSelect } from '../../components/ui/FilterBar';
import { RelativeTime } from '../../components/ui/RelativeTime';
import { SectionFrame } from '../../components/ui/SectionFrame';
import { EmptyState, ErrorState, LoadingState } from '../../components/ui/States';
import { ToneBadge } from '../../components/ui/StatusBadge';
import { useApi } from '../../hooks/useApi';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { useT } from '../../hooks/useT';
import { PLUGIN_ID } from '../../pluginId';
import { CHANNELS, channelLabels } from '../../utils/channels';
import { contactName, phoneFilter } from '../../utils/contacts.mjs';
import { INBOUND_KINDS, excerpt, inboundParams } from '../../utils/inbox.mjs';
import { InboundPreview } from './InboundPreview';
import { kindLabels } from './labels';
import { useSilentLoad } from './useSilentLoad';

const POLL_MS = 15_000;
const LIST_PATH = `/plugins/${PLUGIN_ID}/inbox`;

/**
 * Processing and read state badges. The read state is shown when the
 * server reports it (`seenAt`) or when the "Unread only" filter is active.
 *
 * @param {{ m: object, unreadFilter: boolean }} props - Props.
 * @returns {JSX.Element} Badges.
 */
const StateBadges = ({ m, unreadFilter }) => {
  const t = useT();
  const unread = m.seenAt === null || (m.seenAt === undefined && unreadFilter);
  return (
    <Flex gap={2} wrap="wrap">
      {unread ? <ToneBadge tone="primary">{t('inbox.state.unread', 'Unread')}</ToneBadge> : null}
      {m.processedAt ? (
        <ToneBadge tone="success">{t('inbox.state.processed', 'Processed')}</ToneBadge>
      ) : (
        <ToneBadge>{t('inbox.state.open', 'Not processed')}</ToneBadge>
      )}
    </Flex>
  );
};

/**
 * The sent message an inbound one answers. Without a quote by the contact
 * the last message before it is assumed, and the line says so.
 *
 * @param {{ m: object }} props - Inbound DTO.
 * @returns {JSX.Element | null} Line, null when it answers nothing known.
 */
const AnswerTo = ({ m }) => {
  const t = useT();
  const sent = m.repliedMessage;
  if (!sent) return null;
  const message = excerpt(sent.text, 60) || sent.templateKey || t('messages.freeText', 'Free text');
  return (
    <Wrap variant="pi" textColor="neutral600">
      {m.replyMatch === 'recent'
        ? t('inbox.answer.recent', 'Probably answers: {message}', { message })
        : t('inbox.answer.quoted', 'Answers: {message}', { message })}
    </Wrap>
  );
};

/**
 * Contact cell: a link to the conversation, or a note for erased contacts.
 *
 * @param {{ m: object }} props - Inbound DTO.
 * @returns {JSX.Element} Contact.
 */
const ContactLink = ({ m }) => {
  const t = useT();
  const phone = contactName(m.contact) || t('inbox.contact.unknown', 'Unknown contact');
  if (!m.contactId)
    return <Typography textColor="neutral600">{t('inbox.contact.erased', 'Erased contact')}</Typography>;
  return (
    <LinkButton
      tag={NavLink}
      variant="tertiary"
      size="S"
      maxWidth="100%"
      to={`${LIST_PATH}/${encodeURIComponent(m.contactId)}`}
      onClick={(event) => event.stopPropagation()}
      aria-label={t('inbox.openConversation', 'Open the conversation with {phone}', { phone })}
      title={phone}
    >
      {/* Long WhatsApp usernames are cut with an ellipsis inside the button (full name in title and label). */}
      <Typography ellipsis textColor="inherit" fontWeight="inherit" display="block" maxWidth="24rem">
        {phone}
      </Typography>
    </LinkButton>
  );
};

/**
 * Inbox list: every inbound message, newest first, with channel, kind,
 * processing state and read state filters. A table from the DS large
 * breakpoint, stacked cards below it. Refreshes every 15 seconds.
 *
 * @returns {JSX.Element} Inbox section.
 */
export const InboxList = () => {
  const t = useT();
  const api = useApi();
  const theme = useTheme();
  const navigate = useNavigate();
  const wide = useMediaQuery(theme.breakpoints.large);
  const [{ query }, setQuery] = useQueryParams({ page: 1, pageSize: 25 });

  const channel = query.channel || 'all';
  const kind = query.kind || 'all';
  const state = query.state || 'all';
  const read = query.read || 'all';
  const phone = phoneFilter(query.phone);
  const page = Number(query.page) || 1;
  const pageSize = Number(query.pageSize) || 25;

  const loader = useCallback(
    () => api.get('/inbound', inboundParams({ page, pageSize, channel, kind, state, read, phone })),
    [api, page, pageSize, channel, kind, state, read, phone]
  );
  const { data, error, isLoading, reload } = useSilentLoad(loader, POLL_MS);

  const setFilter = (key, value) => setQuery({ [key]: value === 'all' ? undefined : value, page: 1 });
  const channels = channelLabels(t);
  const kinds = kindLabels(t);
  const results = data?.results || [];
  const filtered = channel !== 'all' || kind !== 'all' || state !== 'all' || read !== 'all' || Boolean(phone);
  const unreadFilter = read === 'unread';
  const open = (m) => {
    if (m.contactId) navigate(`${LIST_PATH}/${encodeURIComponent(m.contactId)}`);
  };

  return (
    <SectionFrame
      title={t('inbox.title', 'Inbox')}
      subtitle={t(
        'inbox.subtitle',
        'Messages, button replies, files and locations from your contacts. Open one to see the conversation and reply.'
      )}
      busy={isLoading}
      secondaryAction={
        <Button variant="tertiary" startIcon={<ArrowClockwise />} onClick={reload} loading={isLoading}>
          {t('common.refresh', 'Refresh')}
        </Button>
      }
    >
      <FilterBar
        phone={phone}
        onPhone={(value) => setFilter('phone', value || 'all')}
        active={[channel, kind, state, read].filter((value) => value !== 'all').length}
        searchCol={12}
      >
        <FilterSelect
          col={3}
          name="channel"
          label={t('inbox.filter.channel', 'Channel')}
          value={channel}
          onChange={(value) => setFilter('channel', value)}
          options={[['all', t('inbox.filter.allChannels', 'All channels')], ...CHANNELS.map((c) => [c, channels[c]])]}
        />
        <FilterSelect
          col={3}
          name="kind"
          label={t('inbox.filter.kind', 'Type')}
          value={kind}
          onChange={(value) => setFilter('kind', value)}
          options={[['all', t('inbox.filter.allKinds', 'All types')], ...INBOUND_KINDS.map((k) => [k, kinds[k]])]}
        />
        <FilterSelect
          col={3}
          name="state"
          label={t('inbox.filter.state', 'Processing')}
          value={state}
          onChange={(value) => setFilter('state', value)}
          options={[
            ['all', t('inbox.filter.allStates', 'All')],
            ['open', t('inbox.state.open', 'Not processed')],
            ['processed', t('inbox.state.processed', 'Processed')],
          ]}
        />
        <FilterSelect
          col={3}
          name="read"
          label={t('inbox.filter.read', 'Read status')}
          value={read}
          onChange={(value) => setFilter('read', value)}
          options={[
            ['all', t('inbox.filter.allRead', 'Read and unread')],
            ['unread', t('inbox.filter.unread', 'Unread only')],
          ]}
        />
      </FilterBar>

      {error && !data ? (
        <ErrorState error={error} onRetry={reload} />
      ) : !data ? (
        <LoadingState />
      ) : results.length === 0 ? (
        <EmptyState
          icon={<Mail width="6.4rem" height="6.4rem" aria-hidden />}
          content={
            filtered
              ? t('inbox.empty.filtered', 'No inbound message matches these filters.')
              : t(
                  'inbox.empty',
                  'No inbound messages yet. Replies, button taps, files and locations from contacts appear here once the provider webhooks are set up.'
                )
          }
          action={
            filtered ? (
              <Button
                variant="secondary"
                onClick={() =>
                  setQuery({
                    page: 1,
                    channel: undefined,
                    kind: undefined,
                    state: undefined,
                    read: undefined,
                    phone: undefined,
                  })
                }
              >
                {t('inbox.empty.reset', 'Reset filters')}
              </Button>
            ) : undefined
          }
        />
      ) : (
        <Flex direction="column" alignItems="stretch" gap={4}>
          {wide ? (
            <Table colCount={6} rowCount={results.length + 1}>
              <Thead>
                <Tr>
                  <Th>
                    <Typography variant="sigma">{t('inbox.col.received', 'Received')}</Typography>
                  </Th>
                  <Th>
                    <Typography variant="sigma">{t('inbox.col.contact', 'Contact')}</Typography>
                  </Th>
                  <Th>
                    <Typography variant="sigma">{t('inbox.col.channel', 'Channel')}</Typography>
                  </Th>
                  <Th>
                    <Typography variant="sigma">{t('inbox.col.kind', 'Type')}</Typography>
                  </Th>
                  <Th>
                    <Typography variant="sigma">{t('inbox.col.message', 'Message')}</Typography>
                  </Th>
                  <Th>
                    <Typography variant="sigma">{t('inbox.col.state', 'State')}</Typography>
                  </Th>
                </Tr>
              </Thead>
              <Tbody>
                {results.map((m) => (
                  <Tr key={m.id} onClick={() => open(m)} style={m.contactId ? { cursor: 'pointer' } : undefined}>
                    <Td>
                      <Typography textColor="neutral800">
                        <RelativeTime value={m.receivedAt} />
                      </Typography>
                    </Td>
                    <Td>
                      <ContactLink m={m} />
                    </Td>
                    <Td>
                      <ToneBadge tone="secondary">{channels[m.channel] || m.channel}</ToneBadge>
                    </Td>
                    <Td>
                      <Typography textColor="neutral800">{kinds[m.kind] || m.kind}</Typography>
                    </Td>
                    <Td>
                      <Flex direction="column" alignItems="flex-start" gap={1} maxWidth="40rem">
                        <InboundPreview m={m} />
                        <AnswerTo m={m} />
                      </Flex>
                    </Td>
                    <Td>
                      <StateBadges m={m} unreadFilter={unreadFilter} />
                    </Td>
                  </Tr>
                ))}
              </Tbody>
            </Table>
          ) : (
            <CardList label={t('inbox.listLabel', 'Inbound messages')}>
              {results.map((m) => (
                <CardItem key={m.id}>
                  <Flex justifyContent="space-between" alignItems="flex-start" gap={2} wrap="wrap">
                    <ContactLink m={m} />
                    <Typography variant="pi" textColor="neutral600">
                      <RelativeTime value={m.receivedAt} />
                    </Typography>
                  </Flex>
                  <InboundPreview m={m} />
                  <AnswerTo m={m} />
                  <Flex gap={2} wrap="wrap" alignItems="center">
                    <ToneBadge tone="secondary">{channels[m.channel] || m.channel}</ToneBadge>
                    <ToneBadge>{kinds[m.kind] || m.kind}</ToneBadge>
                    <StateBadges m={m} unreadFilter={unreadFilter} />
                  </Flex>
                </CardItem>
              ))}
            </CardList>
          )}
          <Pagination.Root pageCount={data.pagination.pageCount} total={data.pagination.total} defaultPageSize={25}>
            <Pagination.PageSize />
            <Pagination.Links />
          </Pagination.Root>
        </Flex>
      )}
    </SectionFrame>
  );
};
