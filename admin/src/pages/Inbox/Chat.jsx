import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Box, Button, Flex, IconButton, Loader, Typography } from '@strapi/design-system';
import { ArrowDown, ArrowLeft, Check, User } from '@strapi/icons';
import { useIntl } from 'react-intl';
import { useLocation, useNavigate } from 'react-router-dom';
import styled, { useTheme } from 'styled-components';

import { ErrorState, LoadingState } from '../../components/ui/States';
import { ToneBadge } from '../../components/ui/StatusBadge';
import { useAction } from '../../hooks/useAction';
import { useApi } from '../../hooks/useApi';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { useMgRBAC } from '../../hooks/useMgRBAC';
import { useReturnFocus } from '../../hooks/useReturnFocus';
import { useT } from '../../hooks/useT';
import { PLUGIN_ID } from '../../pluginId';
import { channelLabels } from '../../utils/channels';
import { chatRows, daysAgo, isMixed, isSending, mergePages } from '../../utils/chat.mjs';
import { contactName } from '../../utils/contacts.mjs';
import { replyTarget } from '../../utils/inbox.mjs';
import { ContactDetailModal } from '../Contacts/ContactDetailModal';
import { Composer } from './Composer';
import { ContactAvatar } from './ContactAvatar';
import { MessageBubble } from './MessageBubble';
import { notifyInboxSeen } from './useInboxUnread';
import { usePoll } from './usePoll';
import { useSilentLoad } from './useSilentLoad';

const POLL_MS = 10_000;
/** While a message of ours is on its way, its tick should not lag behind. */
const POLL_SENDING_MS = 2_000;
/** Closer than this to the end counts as reading the newest message. */
const NEAR_PX = 80;
/** Older messages load by themselves this close to the top. */
const TOP_PX = 120;

/**
 * Scrolling part of the chat between the header and the text field. It is
 * positioned so that the hidden texts for screen readers scroll with it;
 * otherwise they would stretch the card around it.
 */
const Log = styled(Box)`
  position: relative;
  height: 100%;
  overflow-y: auto;
  overscroll-behavior: contain;

  &:focus-visible {
    outline: 0.2rem solid ${({ theme }) => theme.colors.primary600};
    outline-offset: -0.2rem;
  }
`;

/** Few messages start at the bottom, next to the text field. */
const Rows = styled(Flex)`
  min-height: 100%;
  margin: 0;
  padding: 0 0 ${({ theme }) => theme.spaces[4]};
  list-style: none;

  > :first-child {
    margin-top: auto;
  }
`;

const Jump = styled(Box)`
  position: absolute;
  inset-inline: 0;
  bottom: ${({ theme }) => theme.spaces[3]};
  display: flex;
  justify-content: center;
  pointer-events: none;

  > * {
    pointer-events: auto;
  }
`;

/** Small enough to fit between the two sides of the chat. */
const RoundButton = styled(IconButton)`
  border-radius: 50%;
  box-shadow: ${({ theme }) => theme.shadows.popupShadow};
`;

/**
 * Day between two messages: today, yesterday or the date.
 *
 * @param {{ at: number }} props - Time of the first message of the day.
 * @returns {JSX.Element} List item.
 */
const Day = ({ at }) => {
  const t = useT();
  const { formatDate } = useIntl();
  const ago = daysAgo(at);
  const thisYear = new Date(at).getFullYear() === new Date().getFullYear();
  return (
    <Flex tag="li" justifyContent="center" paddingTop={4} paddingBottom={1}>
      <Box
        background="neutral100"
        borderRadius="1.6rem"
        paddingLeft={3}
        paddingRight={3}
        paddingTop={1}
        paddingBottom={1}
      >
        <Typography variant="pi" fontWeight="semiBold" textColor="neutral600">
          {ago === 0
            ? t('chat.today', 'Today')
            : ago === 1
              ? t('chat.yesterday', 'Yesterday')
              : formatDate(at, {
                  weekday: 'long',
                  day: 'numeric',
                  month: 'long',
                  ...(thisYear ? {} : { year: 'numeric' }),
                })}
        </Typography>
      </Box>
    </Flex>
  );
};

/** @returns {JSX.Element} Line above the first message that was unread on opening. */
const UnreadLine = () => {
  const t = useT();
  return (
    <Flex tag="li" gap={3} alignItems="center" paddingTop={3}>
      <Box flex="1 1 0" height="1px" background="primary200" />
      <Typography variant="pi" fontWeight="semiBold" textColor="primary600">
        {t('chat.new', 'New')}
      </Typography>
      <Box flex="1 1 0" height="1px" background="primary200" />
    </Flex>
  );
};

/**
 * One conversation as a chat: the contact on top, the messages in the
 * middle, the text field at the bottom. Opening it marks the messages of the
 * contact as read on the server. New messages appear within ten seconds
 * while the browser tab is visible.
 *
 * @param {object} props - Props.
 * @param {string} props.contactId - Contact document id from the route.
 * @param {boolean} props.wide - The conversation list is next to the chat.
 * @param {import('react').MutableRefObject<Map<string, string>>} props.drafts - Unsent texts by contact.
 * @returns {JSX.Element} Chat.
 */
export const Chat = ({ contactId, wide, drafts }) => {
  const t = useT();
  const api = useApi();
  const act = useAction();
  const rbac = useMgRBAC();
  const theme = useTheme();
  const navigate = useNavigate();
  const { search } = useLocation();
  const { formatDate, formatTime } = useIntl();
  const focus = useReturnFocus();
  const roomy = useMediaQuery(theme.breakpoints.medium);
  const log = useRef(null);
  const list = useRef(null);
  const nearEnd = useRef(true);
  /** Distance of the view to the end, to hold the place when older messages come in on top. */
  const fromEnd = useRef(0);
  const newest = useRef(null);
  const oldest = useRef(null);
  const known = useRef(null);
  const loadingOlder = useRef(false);
  const [away, setAway] = useState(false);
  const [missed, setMissed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [older, setOlder] = useState('idle');
  const [detailsOpen, setDetailsOpen] = useState(false);
  // First unread message on opening; later loads find everything read.
  const [unreadFrom, setUnreadFrom] = useState(undefined);

  const url = `/conversations/${encodeURIComponent(contactId)}`;
  const loader = useCallback(async () => {
    const page = await api.get(url);
    known.current = mergePages(known.current, page);
    return { ...page, ...known.current };
  }, [api, url]);
  const { data, error, reload, refresh, setData } = useSilentLoad(loader, POLL_MS);
  if (data && unreadFrom === undefined) setUnreadFrom(data.unreadFrom ?? null);

  const items = useMemo(() => data?.items || [], [data]);
  usePoll(refresh, POLL_SENDING_MS, isSending(items));
  const rows = useMemo(() => chatRows(items, { unreadFrom }), [items, unreadFrom]);
  const sentById = useMemo(
    () => new Map(items.filter((i) => i.direction === 'outbound').map((i) => [i.id, i])),
    [items]
  );
  const contact = data?.contact || null;
  const name = contactName(contact) || t('inbox.contact.unknown', 'Unknown contact');
  // After many messages of ours the last one of the contact is on an older page.
  const target = replyTarget(items) || data?.newestInbound || null;
  const mixed = isMixed(items);
  const newestSent = items.findLast((i) => i.direction === 'outbound')?.id;
  const open = data?.open || 0;

  // Loading the conversation marked its messages as read: update the badge and the list.
  const loaded = Boolean(data);
  useEffect(() => {
    if (loaded) notifyInboxSeen();
  }, [loaded, items.length]);

  const toEnd = useCallback(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, []);

  const loadOlder = async () => {
    if (loadingOlder.current || !known.current?.hasMore) return;
    loadingOlder.current = true;
    setOlder('loading');
    try {
      const page = await api.get(url, { until: known.current.items[0].at });
      known.current = mergePages(known.current, page, { older: true });
      if (log.current) fromEnd.current = log.current.scrollHeight - log.current.scrollTop;
      setData((current) => ({ ...current, ...known.current }));
      setOlder('idle');
    } catch {
      setOlder('failed');
    } finally {
      loadingOlder.current = false;
    }
  };

  // Start at the newest message, follow new ones while the reader is at the
  // end, and hold the place when older messages were added on top.
  useLayoutEffect(() => {
    if (!items.length || !log.current) return;
    const last = items.at(-1);
    const grewOnTop = oldest.current !== items[0].id;
    oldest.current = items[0].id;
    if (last.id === newest.current) {
      if (grewOnTop) log.current.scrollTop = log.current.scrollHeight - fromEnd.current;
      return;
    }
    if (!newest.current || nearEnd.current || last.direction === 'outbound') toEnd();
    else setMissed(true);
    newest.current = last.id;
  }, [items, toEnd]);

  // Pictures get their height after loading, and the text field grows: stay at the end.
  useEffect(() => {
    if (!loaded || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => {
      if (nearEnd.current) toEnd();
    });
    if (list.current) observer.observe(list.current);
    if (log.current) observer.observe(log.current);
    return () => observer.disconnect();
  }, [loaded, toEnd]);

  const markDone = async () => {
    setBusy(true);
    try {
      await act(
        () => api.post(`/conversations/${encodeURIComponent(contactId)}/processed`, { upTo: target.at }),
        t('chat.done.toast', 'Conversation marked as done.')
      );
      await refresh();
      notifyInboxSeen();
      // The button is gone now; keep the keyboard focus in the chat.
      log.current?.focus();
    } catch {
      // useAction showed the reason; the button stays.
    } finally {
      setBusy(false);
    }
  };

  const jump = () => {
    toEnd();
    log.current?.focus();
  };

  const until = data?.windowClosesAt;
  const channel = target ? channelLabels(t)[target.channel] || target.channel : null;
  const subtitle = !target
    ? null
    : target.channel !== 'whatsapp' || !until
      ? channel
      : data.whatsappWindowOpen
        ? daysAgo(until) === 0
          ? t('chat.window.today', '{channel}, free text until {time}', {
              channel,
              time: formatTime(until, { timeStyle: 'short' }),
            })
          : t('chat.window.tomorrow', '{channel}, free text until tomorrow, {time}', {
              channel,
              time: formatTime(until, { timeStyle: 'short' }),
            })
        : t('chat.window.closed', '{channel}, free text ended on {date}', {
            channel,
            date: formatDate(until, { day: 'numeric', month: 'short' }),
          });

  return (
    <Flex
      tag="section"
      aria-label={t('inbox.conversation.title', 'Conversation with {phone}', { phone: name })}
      direction="column"
      alignItems="stretch"
      flex="1 1 0"
      minWidth={0}
      height="100%"
    >
      <Flex
        gap={{ initial: 2, medium: 3 }}
        alignItems="center"
        shrink={0}
        padding={{ initial: 3, medium: 4 }}
        borderColor="neutral150"
        borderStyle="none none solid none"
        borderWidth="1px"
      >
        {wide ? null : (
          <IconButton
            variant="ghost"
            label={t('inbox.back', 'Back to the inbox')}
            onClick={() => navigate({ pathname: `/plugins/${PLUGIN_ID}/inbox`, search })}
          >
            <ArrowLeft />
          </IconButton>
        )}
        {data && roomy ? <ContactAvatar id={contactId} name={name} /> : null}
        <Flex direction="column" alignItems="flex-start" flex="1 1 0" minWidth={0}>
          <Typography tag="h2" variant="delta" ellipsis maxWidth="100%" title={name}>
            {data ? name : t('inbox.conversation.loadingTitle', 'Conversation')}
          </Typography>
          {subtitle ? (
            <Typography variant="pi" textColor="neutral600">
              {subtitle}
            </Typography>
          ) : null}
        </Flex>
        {target && !open ? <ToneBadge tone="success">{t('inbox.state.processed', 'Done')}</ToneBadge> : null}
        {open && rbac.inbound.manage ? (
          roomy ? (
            <Button variant="tertiary" startIcon={<Check />} onClick={markDone} loading={busy}>
              {t('chat.done', 'Mark as done')}
            </Button>
          ) : (
            <IconButton variant="tertiary" label={t('chat.done', 'Mark as done')} onClick={markDone} disabled={busy}>
              <Check />
            </IconButton>
          )
        ) : null}
        {data && rbac.contacts.read ? (
          <IconButton
            variant="tertiary"
            label={t('chat.contact', 'Contact details')}
            onClick={() => {
              focus.remember();
              setDetailsOpen(true);
            }}
          >
            <User />
          </IconButton>
        ) : null}
      </Flex>

      <Box position="relative" flex="1 1 0" minHeight={0}>
        {error && !data ? (
          <ErrorState error={error} onRetry={reload} />
        ) : !data ? (
          <LoadingState />
        ) : (
          <Log
            ref={log}
            role="log"
            tabIndex={0}
            aria-label={t('inbox.conversation.log', 'Messages with {phone}', { phone: name })}
            paddingLeft={{ initial: 3, medium: 6 }}
            paddingRight={{ initial: 3, medium: 6 }}
            onScroll={(event) => {
              const el = event.currentTarget;
              nearEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_PX;
              setAway(!nearEnd.current);
              if (nearEnd.current) setMissed(false);
              else if (el.scrollTop < TOP_PX && older === 'idle') loadOlder();
            }}
          >
            <Rows ref={list} tag="ol" direction="column" alignItems="stretch">
              {data.hasMore ? (
                <Flex tag="li" justifyContent="center" paddingTop={4}>
                  {older === 'loading' ? (
                    <Loader small>{t('chat.older.loading', 'Loading older messages…')}</Loader>
                  ) : (
                    <Button
                      variant="tertiary"
                      onClick={() => {
                        // The button goes away while loading; the focus stays in the chat.
                        log.current?.focus();
                        loadOlder();
                      }}
                    >
                      {older === 'failed'
                        ? t('chat.older.retry', 'Try to load older messages again')
                        : t('chat.older', 'Show older messages')}
                    </Button>
                  )}
                </Flex>
              ) : null}
              {rows.length ? (
                rows.map((row) =>
                  row.type === 'day' ? (
                    <Day key={row.key} at={row.at} />
                  ) : row.type === 'unread' ? (
                    <UnreadLine key={row.key} />
                  ) : (
                    <MessageBubble
                      key={row.key}
                      item={row.item}
                      first={row.first}
                      last={row.last}
                      answered={sentById.get(row.item.replyTo)}
                      showChannel={mixed}
                      newestSent={row.item.id === newestSent}
                      linkDetails={rbac.messages.read}
                    />
                  )
                )
              ) : (
                <Flex tag="li" justifyContent="center" padding={6}>
                  <Typography textColor="neutral600">
                    {t('inbox.conversation.empty', 'No messages with this contact yet.')}
                  </Typography>
                </Flex>
              )}
            </Rows>
          </Log>
        )}
        {away && data ? (
          <Jump>
            {missed ? (
              <Button startIcon={<ArrowDown />} onClick={jump}>
                {t('chat.jump.new', 'New messages')}
              </Button>
            ) : (
              <RoundButton variant="tertiary" label={t('chat.jump', 'To the newest message')} onClick={jump}>
                <ArrowDown />
              </RoundButton>
            )}
          </Jump>
        ) : null}
      </Box>

      {data && rbac.messages.send ? (
        <Box borderColor="neutral150" borderStyle="solid none none none" borderWidth="1px" shrink={0}>
          <Composer
            target={target}
            whatsappWindowOpen={data.whatsappWindowOpen === true}
            phone={contact?.phone || null}
            draft={drafts.current.get(contactId) || ''}
            onDraft={(text) => drafts.current.set(contactId, text)}
            autoFocus={wide}
            onSent={refresh}
          />
        </Box>
      ) : null}

      {detailsOpen ? (
        <ContactDetailModal
          id={contactId}
          onClose={() => {
            setDetailsOpen(false);
            focus.restore();
          }}
          onChanged={refresh}
          onErased={() => {
            notifyInboxSeen();
            navigate({ pathname: `/plugins/${PLUGIN_ID}/inbox`, search });
          }}
        />
      ) : null}
    </Flex>
  );
};
