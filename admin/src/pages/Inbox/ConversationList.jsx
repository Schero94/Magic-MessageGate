import { useCallback, useEffect, useState } from 'react';
import {
  Badge,
  Box,
  Button,
  Field,
  Flex,
  SingleSelect,
  SingleSelectOption,
  TextInput,
  Typography,
  VisuallyHidden,
} from '@strapi/design-system';
import { Mail, Search } from '@strapi/icons';
import { useQueryParams } from '@strapi/strapi/admin';
import { useIntl } from 'react-intl';
import { NavLink, useLocation } from 'react-router-dom';
import styled from 'styled-components';

import { EmptyState, ErrorState, LoadingState } from '../../components/ui/States';
import { useApi } from '../../hooks/useApi';
import { useT } from '../../hooks/useT';
import { PLUGIN_ID } from '../../pluginId';
import { CHANNELS, channelLabels } from '../../utils/channels';
import { conversationParams, daysAgo } from '../../utils/chat.mjs';
import { contactName, phoneFilter } from '../../utils/contacts.mjs';
import { mediaPresentation, plainMessage } from '../../utils/inbox.mjs';
import { ContactAvatar } from './ContactAvatar';
import { DeliveryMark } from './DeliveryMark';
import { mediaTypeLabels } from './labels';
import { INBOX_SEEN_EVENT } from './useInboxUnread';
import { useSilentLoad } from './useSilentLoad';

const POLL_MS = 15_000;
const STEP = 30;
/** Most conversations the server returns at once. */
const MAX = 200;

/** Row of the list: the whole row is the link, the open conversation is tinted. */
const Row = styled(NavLink)`
  display: flex;
  align-items: center;
  gap: ${({ theme }) => theme.spaces[3]};
  padding: ${({ theme }) => `${theme.spaces[3]} ${theme.spaces[4]}`};
  color: inherit;
  text-decoration: none;

  &:hover {
    background: ${({ theme }) => theme.colors.neutral100};
  }

  &[aria-current] {
    background: ${({ theme }) => theme.colors.primary100};
    box-shadow: inset 0.3rem 0 0 ${({ theme }) => theme.colors.primary600};
  }

  &:focus-visible {
    outline: 0.2rem solid ${({ theme }) => theme.colors.primary600};
    outline-offset: -0.2rem;
  }
`;

/**
 * What the last message said, in a few words.
 *
 * @param {(id: string, def: string, values?: object) => string} t - Translator.
 * @param {object} last - Last message of the conversation.
 * @returns {string} Preview.
 */
function previewText(t, last) {
  if (last.kind === 'media' && last.media)
    return last.media.caption || mediaTypeLabels(t)[mediaPresentation(last.media.mime)];
  if (last.kind === 'location') return last.location?.name || t('inbox.location.shared', 'Shared location');
  if (last.kind === 'button')
    return last.buttonTitle || last.buttonPayload || t('inbox.button.tapped', 'Tapped a button');
  if (last.text) return plainMessage(last);
  if (last.attachment) return last.attachment.filename || t('inbox.media.file', 'File');
  if (last.templateKey) return t('inbox.outbound.template', 'Template {key}', { key: last.templateKey });
  return t('inbox.noText', 'No text stored.');
}

/**
 * Time of the last message, as short as it can be: the time today, then
 * "Yesterday", the weekday, and the date after a week.
 *
 * @param {{ at: number }} props - Epoch milliseconds.
 * @returns {JSX.Element} Time.
 */
const ShortTime = ({ at }) => {
  const t = useT();
  const { formatDate, formatTime } = useIntl();
  const ago = daysAgo(at);
  return (
    <Typography
      tag="time"
      variant="pi"
      textColor="neutral600"
      dateTime={new Date(at).toISOString()}
      title={formatDate(at, { dateStyle: 'medium', timeStyle: 'short' })}
    >
      {ago <= 0
        ? formatTime(at, { timeStyle: 'short' })
        : ago === 1
          ? t('chat.yesterday', 'Yesterday')
          : ago < 7
            ? formatDate(at, { weekday: 'short' })
            : formatDate(at, { dateStyle: 'short' })}
    </Typography>
  );
};

/**
 * One conversation: who, when, the last message and how many are unread.
 *
 * @param {{ c: object, search: string }} props - Conversation and the filters to keep in the URL.
 * @returns {JSX.Element} List item.
 */
const Conversation = ({ c, search }) => {
  const t = useT();
  const name = contactName(c.contact) || t('inbox.contact.unknown', 'Unknown contact');
  const own = c.last.direction === 'outbound';
  const weight = c.unread ? 'bold' : 'regular';
  return (
    <Box tag="li" borderColor="neutral150" borderStyle="none none solid none" borderWidth="1px">
      <Row to={{ pathname: `/plugins/${PLUGIN_ID}/inbox/${encodeURIComponent(c.contactId)}`, search }}>
        <ContactAvatar id={c.contactId} name={name} />
        <Flex direction="column" alignItems="stretch" gap={1} flex="1 1 0" minWidth={0}>
          <Flex gap={2} justifyContent="space-between" alignItems="center">
            <Typography ellipsis fontWeight={c.unread ? 'bold' : 'semiBold'} textColor="neutral800" title={name}>
              {name}
            </Typography>
            <Flex gap={1} shrink={0}>
              <Typography variant="pi" textColor="neutral600">
                {channelLabels(t)[c.last.channel] || c.last.channel}
                {' · '}
              </Typography>
              <ShortTime at={c.last.at} />
            </Flex>
          </Flex>
          <Flex gap={2} justifyContent="space-between" alignItems="center">
            <Flex gap={1} alignItems="center" minWidth={0} flex="1 1 0">
              {own ? <DeliveryMark status={c.last.status} showLabel={false} /> : null}
              <Typography ellipsis textColor={c.unread ? 'neutral800' : 'neutral600'} fontWeight={weight}>
                {previewText(t, c.last)}
              </Typography>
            </Flex>
            {c.unread ? (
              <>
                <Badge aria-hidden backgroundColor="buttonPrimary600" textColor="buttonNeutral0">
                  {c.unread > 99 ? '99+' : c.unread}
                </Badge>
                <VisuallyHidden>
                  {t('chat.unread', '{count, plural, one {# unread message} other {# unread messages}}', {
                    count: c.unread,
                  })}
                </VisuallyHidden>
              </>
            ) : null}
          </Flex>
        </Flex>
      </Row>
    </Box>
  );
};

/**
 * Conversations of the inbox, the latest first, with a search by phone
 * number and two filters. The filters live in the URL and stay when a
 * conversation opens.
 *
 * @returns {JSX.Element} List panel.
 */
export const ConversationList = () => {
  const t = useT();
  const api = useApi();
  const { search } = useLocation();
  const [{ query }, setQuery] = useQueryParams();
  const show = ['unread', 'open'].includes(query?.show) ? query.show : 'all';
  const channel = CHANNELS.includes(query?.channel) ? query.channel : 'all';
  const phone = phoneFilter(query?.phone);
  const [typed, setTyped] = useState(phone);
  const [applied, setApplied] = useState(phone);
  const [limit, setLimit] = useState(STEP);
  // The filter changed elsewhere (back button, reset): show the number that applies now.
  if (applied !== phone) {
    setApplied(phone);
    setTyped(phone);
  }

  const loader = useCallback(
    () => api.get('/conversations', conversationParams({ show, channel, phone }, limit)),
    [api, show, channel, phone, limit]
  );
  const { data, error, reload, refresh } = useSilentLoad(loader, POLL_MS);

  // An opened or answered conversation changes its unread count and preview.
  useEffect(() => {
    window.addEventListener(INBOX_SEEN_EVENT, refresh);
    return () => window.removeEventListener(INBOX_SEEN_EVENT, refresh);
  }, [refresh]);

  const channels = channelLabels(t);
  const results = data?.results || [];
  const filtered = show !== 'all' || channel !== 'all' || Boolean(phone);
  const setFilter = (key, value) => setQuery({ [key]: value === 'all' || !value ? undefined : value });

  return (
    <Flex direction="column" alignItems="stretch" height="100%" minWidth={0}>
      <Flex
        direction="column"
        alignItems="stretch"
        gap={2}
        shrink={0}
        padding={{ initial: 3, medium: 4 }}
        borderColor="neutral150"
        borderStyle="none none solid none"
        borderWidth="1px"
      >
        <form
          role="search"
          onSubmit={(event) => {
            event.preventDefault();
            setFilter('phone', typed.trim());
          }}
        >
          <Field.Root name="phone">
            <VisuallyHidden>
              <Field.Label>{t('contacts.search', 'Find by phone number')}</Field.Label>
            </VisuallyHidden>
            <TextInput
              type="search"
              value={typed}
              startAction={<Search aria-hidden />}
              placeholder={t('filter.phonePlaceholder', '+49 151 …, then Enter')}
              onChange={(event) => {
                setTyped(event.target.value);
                if (!event.target.value && phone) setFilter('phone', '');
              }}
            />
          </Field.Root>
        </form>
        <Flex gap={2} alignItems="stretch">
          <Box flex="1 1 0" minWidth={0}>
            <SingleSelect
              aria-label={t('chat.show', 'Show')}
              value={show}
              onChange={(value) => setFilter('show', String(value))}
            >
              <SingleSelectOption value="all">{t('chat.show.all', 'All')}</SingleSelectOption>
              <SingleSelectOption value="unread">{t('inbox.state.unread', 'Unread')}</SingleSelectOption>
              <SingleSelectOption value="open">{t('inbox.state.open', 'Not done')}</SingleSelectOption>
            </SingleSelect>
          </Box>
          <Box flex="1 1 0" minWidth={0}>
            <SingleSelect
              aria-label={t('inbox.filter.channel', 'Channel')}
              value={channel}
              onChange={(value) => setFilter('channel', String(value))}
            >
              <SingleSelectOption value="all">{t('inbox.filter.allChannels', 'All channels')}</SingleSelectOption>
              {CHANNELS.map((c) => (
                <SingleSelectOption key={c} value={c}>
                  {channels[c]}
                </SingleSelectOption>
              ))}
            </SingleSelect>
          </Box>
        </Flex>
      </Flex>

      {/* Positioned, so the hidden texts for screen readers scroll with the list. */}
      <Box position="relative" flex="1 1 0" minHeight={0} overflow="auto">
        {error && !data ? (
          <ErrorState error={error} onRetry={reload} />
        ) : !data ? (
          <LoadingState />
        ) : results.length === 0 ? (
          <EmptyState
            icon={<Mail width="6.4rem" height="6.4rem" aria-hidden />}
            content={
              filtered
                ? t('chat.empty.filtered', 'No conversation matches these filters.')
                : t(
                    'inbox.empty',
                    'No inbound messages yet. Replies, button taps, files and locations from contacts appear here once the provider webhooks are set up.'
                  )
            }
            action={
              filtered ? (
                <Button
                  variant="secondary"
                  onClick={() => {
                    setTyped('');
                    setQuery({ show: undefined, channel: undefined, phone: undefined });
                  }}
                >
                  {t('inbox.empty.reset', 'Reset filters')}
                </Button>
              ) : undefined
            }
          />
        ) : (
          <>
            <Box tag="ul" aria-label={t('chat.list', 'Conversations')}>
              {results.map((c) => (
                <Conversation key={c.contactId} c={c} search={search} />
              ))}
            </Box>
            {data.hasMore ? (
              <Flex justifyContent="center" padding={4}>
                {limit < MAX ? (
                  <Button variant="tertiary" onClick={() => setLimit((n) => Math.min(n + STEP, MAX))}>
                    {t('chat.more', 'Show older conversations')}
                  </Button>
                ) : (
                  <Typography variant="pi" textColor="neutral600">
                    {t('chat.more.search', 'Older conversations can be found by phone number.')}
                  </Typography>
                )}
              </Flex>
            ) : null}
          </>
        )}
      </Box>
    </Flex>
  );
};
