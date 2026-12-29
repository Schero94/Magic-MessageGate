import { useCallback } from 'react';

import { FilterBar, FilterSelect } from '../../components/ui/FilterBar';
import { useApi } from '../../hooks/useApi';
import { useLoad } from '../../hooks/useLoad';
import { useMgRBAC } from '../../hooks/useMgRBAC';
import { useT } from '../../hooks/useT';
import { CHANNELS, MESSAGE_STATUSES, channelLabels, statusLabels } from '../../utils/channels';
import { phoneFilter } from '../../utils/contacts.mjs';

export const RANGES = ['today', '7d', '30d', 'all'];
const ALL = 'all';
/** Query keys of the selects, counted on the folded bar of small screens. */
const SELECTS = ['replies', 'status', 'template', 'channel', 'range'];

/**
 * Filters of the message list. Values live in the URL, so a filtered list
 * can be bookmarked and the back button works.
 *
 * @param {{ query: Record<string, string | undefined>, onChange: (patch: Record<string, string | undefined>) => void }} props - URL query and its setter.
 * @returns {JSX.Element} Filter bar.
 */
export const MessageFilters = ({ query, onChange }) => {
  const t = useT();
  const api = useApi();
  const rbac = useMgRBAC();
  const loader = useCallback(() => api.get('/templates'), [api]);
  const { data: templates } = useLoad(loader, { enabled: rbac.templates.read });

  const channels = channelLabels(t);
  const statuses = statusLabels(t);
  const set = (key) => (value) => onChange({ [key]: value === ALL ? undefined : value });
  const active = SELECTS.filter((key) => query[key]).length;
  // One entry per key; a key filtered by URL stays selectable after its template was deleted.
  const names = new Map((templates || []).map((tpl) => [tpl.key, tpl.name || tpl.key]));
  if (query.template && !names.has(query.template)) names.set(query.template, query.template);

  return (
    <FilterBar
      phone={phoneFilter(query.phone)}
      onPhone={(value) => onChange({ phone: value || undefined })}
      active={active}
    >
      <FilterSelect
        name="replies"
        label={t('messages.filter.replies', 'Replies')}
        value={query.replies || ALL}
        onChange={set('replies')}
        options={[
          [ALL, t('messages.filter.allReplies', 'With and without')],
          ['yes', t('messages.filter.replied', 'With a reply')],
          ['no', t('messages.filter.notReplied', 'No reply yet')],
        ]}
      />
      <FilterSelect
        name="status"
        label={t('messages.filter.status', 'Status')}
        value={query.status || ALL}
        onChange={set('status')}
        options={[
          [ALL, t('messages.filter.allStatuses', 'All statuses')],
          ...MESSAGE_STATUSES.map((s) => [s, statuses[s]]),
        ]}
      />
      <FilterSelect
        name="template"
        label={t('messages.filter.template', 'Template')}
        value={query.template || ALL}
        onChange={set('template')}
        options={[[ALL, t('messages.filter.allTemplates', 'All templates')], ...names]}
      />
      <FilterSelect
        name="channel"
        label={t('messages.filter.channel', 'Channel')}
        value={query.channel || ALL}
        onChange={set('channel')}
        options={[[ALL, t('messages.filter.allChannels', 'All channels')], ...CHANNELS.map((c) => [c, channels[c]])]}
      />
      <FilterSelect
        name="range"
        label={t('messages.filter.range', 'Created')}
        value={query.range || '30d'}
        // "All time" is a value of its own here: the default is 30 days.
        onChange={(value) => onChange({ range: value })}
        options={[
          ['today', t('range.today', 'Today')],
          ['7d', t('range.7d', 'Last 7 days')],
          ['30d', t('range.30d', 'Last 30 days')],
          [ALL, t('range.all', 'All time')],
        ]}
      />
    </FilterBar>
  );
};
