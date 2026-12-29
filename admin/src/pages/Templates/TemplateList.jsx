import {
  Box,
  Flex,
  IconButton,
  LinkButton,
  Table,
  Tbody,
  Td,
  Th,
  Thead,
  Tr,
  Typography,
  VisuallyHidden,
} from '@strapi/design-system';
import { Duplicate, Eye, Pencil, Trash } from '@strapi/icons';
import { useIntl } from 'react-intl';
import { NavLink, useNavigate } from 'react-router-dom';
import { useTheme } from 'styled-components';

import { CardItem, CardList, Wrap } from '../../components/ui/CardList';
import { ConfirmAction } from '../../components/ui/ConfirmAction';
import { ApprovalBadge } from '../../components/ui/StatusBadge';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { useMgRBAC } from '../../hooks/useMgRBAC';
import { useT } from '../../hooks/useT';
import { PLUGIN_ID } from '../../pluginId';
import { channelLabels } from '../../utils/channels';
import { excerpt } from '../../utils/inbox.mjs';
import { languageLabel } from '../../utils/languages.mjs';

const BASE = `/plugins/${PLUGIN_ID}`;

/**
 * @param {{ tpl: object }} props - Template DTO.
 * @returns {JSX.Element} Name with the start of the text and the key used in code.
 */
const Name = ({ tpl }) => (
  <Flex direction="column" alignItems="flex-start" gap={1} minWidth={0}>
    <Wrap fontWeight="semiBold" textColor="neutral800">
      {tpl.name}
    </Wrap>
    <Wrap textColor="neutral600">{excerpt(tpl.content?.body ?? tpl.content?.text, 90)}</Wrap>
    <Wrap variant="pi" textColor="neutral600">
      {tpl.key}
    </Wrap>
  </Flex>
);

/**
 * @param {{ tpl: object }} props - Template DTO.
 * @returns {JSX.Element} Channel and language.
 */
const ChannelLanguage = ({ tpl }) => {
  const t = useT();
  const { locale } = useIntl();
  return (
    <Flex direction="column" alignItems="flex-start" gap={1}>
      <Typography textColor="neutral800">{channelLabels(t)[tpl.channel] || tpl.channel}</Typography>
      <Typography variant="pi" textColor="neutral600">
        {languageLabel(tpl.language, locale)}
      </Typography>
    </Flex>
  );
};

/**
 * @param {{ tpl: object }} props - Template DTO.
 * @returns {JSX.Element} Approval state, and a note when switched off.
 */
const Status = ({ tpl }) => {
  const t = useT();
  return (
    <Flex gap={2} wrap="wrap">
      <ApprovalBadge status={tpl.approvalStatus} />
      {!tpl.isActive ? (
        <Typography variant="pi" textColor="neutral600">
          {t('templates.inactive', 'inactive')}
        </Typography>
      ) : null}
    </Flex>
  );
};

/**
 * Sent messages and replies of the last 30 days, with the way to them.
 *
 * @param {{ tpl: object }} props - Template DTO with `usage`.
 * @returns {JSX.Element} Usage.
 */
const Usage = ({ tpl }) => {
  const t = useT();
  const rbac = useMgRBAC();
  const { sent = 0, replied = 0 } = tpl.usage || {};
  if (!sent) return <Typography textColor="neutral600">{t('templates.usage.none', 'Not sent')}</Typography>;
  const text = t('templates.usage.sent', '{count, number} sent', { count: sent });
  const replies = t('templates.usage.replied', '{count, number} with a reply', {
    count: replied,
  });
  return (
    <Flex direction="column" alignItems="flex-start" gap={1}>
      {rbac.messages.read ? (
        <LinkButton
          tag={NavLink}
          variant="tertiary"
          size="S"
          to={`${BASE}?template=${encodeURIComponent(tpl.key)}&channel=${encodeURIComponent(tpl.channel)}`}
          onClick={(event) => event.stopPropagation()}
          aria-label={t('templates.usage.open', 'Show the messages sent with {name}', { name: tpl.name })}
        >
          {text}
        </LinkButton>
      ) : (
        <Typography textColor="neutral800">{text}</Typography>
      )}
      <Typography variant="pi" textColor="neutral600">
        {replies}
      </Typography>
    </Flex>
  );
};

/**
 * Row actions: edit or view, duplicate, delete.
 *
 * @param {{ tpl: object, onOpen: (id: string) => void, onDelete: (tpl: object) => Promise<void> }} props - Props.
 * @returns {JSX.Element} Buttons.
 */
const Actions = ({ tpl, onOpen, onDelete }) => {
  const t = useT();
  const rbac = useMgRBAC();
  const navigate = useNavigate();
  // Read-only roles and WhatsApp authentication templates (managed in WhatsApp Manager)
  // open the editor read-only, so the action says "View".
  const editable = rbac.templates.manage && !(tpl.channel === 'whatsapp' && tpl.category === 'AUTHENTICATION');
  return (
    // A DS grid cell with two buttons swallows Enter and Space (preventDefault in the
    // cell's key handler); stop them here so every row action works by keyboard.
    <Flex
      justifyContent="flex-end"
      gap={1}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') event.stopPropagation();
      }}
    >
      {editable ? (
        <>
          <IconButton
            variant="ghost"
            label={t('templates.edit', 'Edit {name}', { name: tpl.name })}
            onClick={() => onOpen(tpl.id)}
          >
            <Pencil />
          </IconButton>
          <IconButton
            variant="ghost"
            label={t('templates.duplicate', 'Duplicate {name}', { name: tpl.name })}
            onClick={() => navigate(`${BASE}/templates/new?from=${encodeURIComponent(tpl.id)}`)}
          >
            <Duplicate />
          </IconButton>
        </>
      ) : (
        <IconButton
          variant="ghost"
          label={t('templates.view', 'View {name}', { name: tpl.name })}
          onClick={() => onOpen(tpl.id)}
        >
          <Eye />
        </IconButton>
      )}
      {rbac.templates.manage ? (
        <ConfirmAction
          iconOnly
          label={t('templates.deleteNamed', 'Delete {name}', { name: tpl.name })}
          startIcon={<Trash />}
          title={t('templates.delete.title', 'Delete "{name}"?', { name: tpl.name })}
          body={t(
            'templates.delete.body',
            'Code that sends this template key fails afterwards. The template stays at Meta. This cannot be undone.'
          )}
          confirmLabel={t('templates.delete.confirm', 'Delete template')}
          onConfirm={() => onDelete(tpl)}
        />
      ) : null}
    </Flex>
  );
};

/**
 * Templates as a table from the large breakpoint, as cards below it.
 *
 * @param {{ templates: object[], onOpen: (id: string) => void, onDelete: (tpl: object) => Promise<void> }} props - Props.
 * @returns {JSX.Element} List.
 */
export const TemplateList = ({ templates, onOpen, onDelete }) => {
  const t = useT();
  const wide = useMediaQuery(useTheme().breakpoints.large);
  if (!wide)
    return (
      <CardList label={t('templates.title', 'Templates')}>
        {templates.map((tpl) => (
          <CardItem key={tpl.id}>
            <Name tpl={tpl} />
            <Flex justifyContent="space-between" alignItems="flex-start" gap={3} wrap="wrap">
              <ChannelLanguage tpl={tpl} />
              <Status tpl={tpl} />
            </Flex>
            <Flex justifyContent="space-between" alignItems="flex-end" gap={3} wrap="wrap">
              <Usage tpl={tpl} />
              <Actions tpl={tpl} onOpen={onOpen} onDelete={onDelete} />
            </Flex>
          </CardItem>
        ))}
      </CardList>
    );
  return (
    <Table colCount={5} rowCount={templates.length + 1}>
      <Thead>
        <Tr>
          <Th>
            <Typography variant="sigma">{t('templates.col.name', 'Name')}</Typography>
          </Th>
          <Th>
            <Typography variant="sigma">{t('templates.col.channel', 'Channel')}</Typography>
          </Th>
          <Th>
            <Typography variant="sigma">{t('templates.col.status', 'Status')}</Typography>
          </Th>
          <Th>
            <Typography variant="sigma">{t('templates.col.usage', 'Last 30 days')}</Typography>
          </Th>
          <Th>
            <VisuallyHidden>{t('common.actions', 'Actions')}</VisuallyHidden>
          </Th>
        </Tr>
      </Thead>
      <Tbody>
        {templates.map((tpl) => (
          <Tr key={tpl.id} onClick={() => onOpen(tpl.id)} style={{ cursor: 'pointer' }}>
            <Td>
              <Box maxWidth="40rem" paddingTop={3} paddingBottom={3}>
                <Name tpl={tpl} />
              </Box>
            </Td>
            <Td>
              <ChannelLanguage tpl={tpl} />
            </Td>
            <Td>
              <Status tpl={tpl} />
            </Td>
            <Td>
              <Usage tpl={tpl} />
            </Td>
            <Td onClick={(event) => event.stopPropagation()}>
              <Actions tpl={tpl} onOpen={onOpen} onDelete={onDelete} />
            </Td>
          </Tr>
        ))}
      </Tbody>
    </Table>
  );
};
