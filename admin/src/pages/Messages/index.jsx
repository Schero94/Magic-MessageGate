import { useCallback, useState } from 'react';
import { Button, Flex } from '@strapi/design-system';
import { ArrowClockwise, Cross, Download, Message, PaperPlane } from '@strapi/icons';
import { Pagination, useQueryParams } from '@strapi/strapi/admin';

import { Notice } from '../../components/ui/Notice';
import { SectionFrame } from '../../components/ui/SectionFrame';
import { EmptyState, ErrorState, LoadingState } from '../../components/ui/States';
import { useApi } from '../../hooks/useApi';
import { useLoad } from '../../hooks/useLoad';
import { useMgRBAC } from '../../hooks/useMgRBAC';
import { useReturnFocus } from '../../hooks/useReturnFocus';
import { useT } from '../../hooks/useT';
import { contactName, phoneFilter } from '../../utils/contacts.mjs';
import { rangeFor } from '../../utils/format.mjs';
import { messageFilters, messageId } from '../../utils/messages.mjs';
import { MessageDetailModal } from './MessageDetailModal';
import { MessageFilters, RANGES } from './MessageFilters';
import { MessageList } from './MessageList';
import { SendMessageModal } from './SendMessageModal';
import { useMessageExport } from './useMessageExport';

const NO_FILTERS = {
  status: undefined,
  channel: undefined,
  phone: undefined,
  contactId: undefined,
  template: undefined,
  replies: undefined,
  range: undefined,
};

/**
 * Message log: who got which message, how far it came and whether the
 * contact answered. The open message is part of the URL (`?message=…`), so
 * it can be linked.
 *
 * @returns {JSX.Element} Messages section.
 */
export const MessagesPage = () => {
  const t = useT();
  const focus = useReturnFocus();
  const api = useApi();
  const rbac = useMgRBAC();
  const [{ query }, setQuery] = useQueryParams({ page: 1, pageSize: 25 });
  const [sendOpen, setSendOpen] = useState(false);
  // Remounts the filter bar on reset, which clears the typed number.
  const [resets, setResets] = useState(0);
  const { busy: exporting, exportCsv } = useMessageExport();

  const { status, channel, contactId, template, replies } = query;
  const phone = phoneFilter(query.phone);
  const range = RANGES.includes(query.range) ? query.range : '30d';
  const page = Number(query.page) || 1;
  const pageSize = Number(query.pageSize) || 25;
  const openId = messageId(query.message);

  const filters = useCallback(
    () =>
      messageFilters(
        { status, channel, phone, contactId, template, replies },
        range === 'all' ? undefined : rangeFor(range).from
      ),
    [status, channel, phone, contactId, template, replies, range]
  );
  const loader = useCallback(
    () => api.get('/messages', { page, pageSize, ...filters() }),
    [api, page, pageSize, filters]
  );
  const { data, error, isLoading, reload } = useLoad(loader);

  const results = data?.results || [];
  const filtered = Object.keys(messageFilters(query)).length > 0 || range !== '30d';
  const open = (id) => {
    if (!openId) focus.remember();
    setQuery({ message: id });
  };
  const openSend = () => {
    focus.remember();
    setSendOpen(true);
  };
  const reset = () => {
    setResets((n) => n + 1);
    setQuery({ ...NO_FILTERS, page: 1 });
  };

  return (
    <SectionFrame
      title={t('messages.title', 'Messages')}
      subtitle={t(
        'messages.subtitle',
        'Who got which message, whether it arrived and what they answered. Open one for the full history.'
      )}
      busy={isLoading}
      primaryAction={
        rbac.messages.send ? (
          <Button startIcon={<PaperPlane />} onClick={openSend}>
            {t('messages.send', 'Send message')}
          </Button>
        ) : null
      }
      secondaryAction={
        <Flex gap={2} wrap="wrap">
          <Button variant="tertiary" startIcon={<ArrowClockwise />} onClick={reload} loading={isLoading}>
            {t('common.refresh', 'Refresh')}
          </Button>
          {rbac.contacts.export ? (
            <Button
              variant="tertiary"
              startIcon={<Download />}
              onClick={() => exportCsv(filters())}
              loading={exporting}
              disabled={!results.length}
            >
              {t('messages.export', 'Export CSV')}
            </Button>
          ) : null}
        </Flex>
      }
    >
      <MessageFilters key={resets} query={query} onChange={(patch) => setQuery({ ...patch, page: 1 })} />

      {contactId ? (
        <Notice
          action={
            <Button
              variant="tertiary"
              size="S"
              startIcon={<Cross />}
              onClick={() => setQuery({ contactId: undefined, page: 1 })}
            >
              {t('messages.contactFilter.clear', 'Show all contacts')}
            </Button>
          }
        >
          {contactName(results[0]?.recipient)
            ? t('messages.contactFilter.named', 'Only messages to {contact}.', {
                contact: contactName(results[0].recipient),
              })
            : t('messages.contactFilter', 'Only messages to one contact.')}
        </Notice>
      ) : null}

      {error && !data ? (
        <ErrorState error={error} onRetry={reload} />
      ) : !data ? (
        <LoadingState />
      ) : results.length === 0 ? (
        <EmptyState
          icon={<Message width="6.4rem" height="6.4rem" aria-hidden />}
          content={
            filtered
              ? t('messages.empty.filtered', 'No message matches these filters.')
              : t(
                  'messages.empty',
                  'No messages yet. Send a test message, or send from your code with strapi.plugin("magic-messagegate").service("messages").send().'
                )
          }
          action={
            filtered ? (
              <Button variant="secondary" onClick={reset}>
                {t('messages.empty.reset', 'Reset filters')}
              </Button>
            ) : rbac.messages.send ? (
              <Button startIcon={<PaperPlane />} onClick={openSend}>
                {t('messages.sendTest', 'Send a test message')}
              </Button>
            ) : undefined
          }
        />
      ) : (
        <Flex direction="column" alignItems="stretch" gap={4}>
          <MessageList messages={results} onOpen={open} />
          <Pagination.Root pageCount={data.pagination.pageCount} total={data.pagination.total} defaultPageSize={25}>
            <Pagination.PageSize />
            <Pagination.Links />
          </Pagination.Root>
        </Flex>
      )}

      {openId ? (
        <MessageDetailModal
          key={openId}
          id={openId}
          onOpen={open}
          onClose={() => {
            setQuery({ message: undefined });
            focus.restore();
          }}
          onChanged={reload}
        />
      ) : null}
      {sendOpen ? (
        <SendMessageModal
          onClose={() => {
            setSendOpen(false);
            focus.restore();
          }}
          onSent={reload}
        />
      ) : null}
    </SectionFrame>
  );
};

export default MessagesPage;
