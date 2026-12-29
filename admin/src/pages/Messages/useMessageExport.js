import { useState } from 'react';
import { useNotification } from '@strapi/strapi/admin';
import { useIntl } from 'react-intl';

import { useAction } from '../../hooks/useAction';
import { useApi } from '../../hooks/useApi';
import { useT } from '../../hooks/useT';
import { MESSAGE_COLUMNS, csvSeparator, toCsv } from '../../utils/csv.mjs';
import { downloadText } from '../../utils/download';

/**
 * Exports the filtered message log, with the last reply, as a CSV file.
 *
 * @returns {{ busy: boolean, exportCsv: (filters: object) => Promise<void> }} Export action.
 */
export function useMessageExport() {
  const t = useT();
  const api = useApi();
  const act = useAction();
  const { locale, formatNumber } = useIntl();
  const { toggleNotification } = useNotification();
  const [busy, setBusy] = useState(false);
  const titles = {
    created: t('messages.csv.created', 'Created'),
    recipient: t('messages.csv.recipient', 'Recipient'),
    channel: t('messages.csv.channel', 'Channel'),
    account: t('messages.csv.account', 'Sent through'),
    template: t('messages.csv.template', 'Template'),
    text: t('messages.csv.text', 'Text'),
    status: t('messages.csv.status', 'Status'),
    sent: t('messages.csv.sent', 'Sent'),
    delivered: t('messages.csv.delivered', 'Delivered'),
    read: t('messages.csv.read', 'Read'),
    error: t('messages.csv.error', 'Error'),
    replies: t('messages.csv.replies', 'Replies'),
    lastReplyAt: t('messages.csv.lastReplyAt', 'Last reply at'),
    lastReply: t('messages.csv.lastReply', 'Last reply'),
    id: t('messages.csv.id', 'Message ID'),
  };

  const exportCsv = async (filters) => {
    setBusy(true);
    try {
      const data = await act(() => api.get('/messages/export', filters));
      const csv = toCsv(
        MESSAGE_COLUMNS.map(([id]) => titles[id]),
        data.results.map((m) => MESSAGE_COLUMNS.map(([, value]) => value(m))),
        csvSeparator(locale)
      );
      downloadText(csv, `messagegate-messages-${new Date().toISOString().slice(0, 10)}.csv`, 'text/csv;charset=utf-8');
      toggleNotification(
        data.truncated
          ? {
              type: 'warning',
              message: t(
                'messages.export.truncated',
                'The file holds the newest {count} of {total} messages. Narrow the filters to export the rest.',
                { count: formatNumber(data.results.length), total: formatNumber(data.total) }
              ),
            }
          : {
              type: 'success',
              message: t('messages.export.done', '{count, plural, one {# message} other {# messages}} exported.', {
                count: data.results.length,
              }),
            }
      );
    } catch {
      // notified by useAction
    } finally {
      setBusy(false);
    }
  };
  return { busy, exportCsv };
}
