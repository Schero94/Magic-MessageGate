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

import { CardItem, CardList } from '../../components/ui/CardList';
import { ContactName } from '../../components/ui/ContactName';
import { RelativeTime } from '../../components/ui/RelativeTime';
import { ReachabilityBadge, ToneBadge } from '../../components/ui/StatusBadge';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { useT } from '../../hooks/useT';
import { CHANNELS, channelLabels } from '../../utils/channels';
import { contactName, lastActivityAt } from '../../utils/contacts.mjs';
import { NumberCheck, RcsBadge } from './NumberCheck';

/**
 * Channels a contact can be reached on.
 *
 * @param {{ contact: object }} props - Contact DTO.
 * @returns {JSX.Element} Badges.
 */
const Reachability = ({ contact }) => {
  const t = useT();
  return (
    <Flex gap={2} wrap="wrap">
      <ReachabilityBadge value={contact.whatsapp?.reachability} />
      <RcsBadge value={contact.rcs?.capability} />
      {contact.telegramLinked ? <ToneBadge tone="secondary">{channelLabels(t).telegram}</ToneBadge> : null}
    </Flex>
  );
};

/**
 * Channels with granted consent.
 *
 * @param {{ contact: object }} props - Contact DTO.
 * @returns {JSX.Element} Channel names or "None".
 */
const Consent = ({ contact }) => {
  const t = useT();
  const channels = channelLabels(t);
  const granted = CHANNELS.filter((ch) => contact.consent?.[ch]?.status === 'granted');
  return (
    // DS table cells do not wrap; a list of channels may, when the table is tight.
    <Typography textColor={granted.length ? 'neutral800' : 'neutral600'} style={{ whiteSpace: 'normal' }}>
      {granted.length ? granted.map((ch) => channels[ch]).join(', ') : t('contacts.consent.none', 'None')}
    </Typography>
  );
};

/**
 * @param {{ contact: object }} props - Contact DTO.
 * @returns {JSX.Element} Time of the last message in either direction.
 */
const Activity = ({ contact }) => {
  const t = useT();
  const last = lastActivityAt(contact);
  return (
    <Typography textColor="neutral800">
      {last ? <RelativeTime value={last} /> : t('contacts.activity.none', 'No activity yet')}
    </Typography>
  );
};

/**
 * Label and value of a card line.
 *
 * @param {{ label: string, children: import('react').ReactNode }} props - Props.
 * @returns {JSX.Element} Line.
 */
const Line = ({ label, children }) => (
  <Flex justifyContent="space-between" alignItems="flex-start" gap={3} wrap="wrap">
    <Typography variant="pi" textColor="neutral600">
      {label}
    </Typography>
    {children}
  </Flex>
);

/**
 * Contacts as a table from the large breakpoint, as cards below it.
 *
 * @param {{ contacts: object[], onOpen: (id: string) => void }} props - Contact DTOs and the detail handler.
 * @returns {JSX.Element} List.
 */
export const ContactList = ({ contacts, onOpen }) => {
  const t = useT();
  const wide = useMediaQuery(useTheme().breakpoints.large);
  const unreadable = t('contacts.unreadable', 'Unreadable');
  const nameOf = (c) => contactName(c) || unreadable;
  const labels = {
    contact: t('contacts.col.contact', 'Contact'),
    reach: t('contacts.col.reach', 'Reachability'),
    number: t('contacts.col.number', 'Number check'),
    consent: t('contacts.col.consent', 'Consent'),
    activity: t('contacts.col.activity', 'Last activity'),
  };

  if (!wide)
    return (
      <CardList label={t('contacts.title', 'Contacts')}>
        {contacts.map((c) => (
          <CardItem key={c.id}>
            <ContactName contact={c} fallback={unreadable} />
            <Reachability contact={c} />
            <Line label={labels.number}>
              <NumberCheck contact={c} />
            </Line>
            <Line label={labels.consent}>
              <Consent contact={c} />
            </Line>
            <Line label={labels.activity}>
              <Activity contact={c} />
            </Line>
            <Box>
              <Button
                variant="tertiary"
                startIcon={<Eye />}
                aria-label={t('common.actionFor', '{action}: {name}', {
                  action: t('contacts.open', 'Open contact'),
                  name: nameOf(c),
                })}
                onClick={() => onOpen(c.id)}
              >
                {t('contacts.open', 'Open contact')}
              </Button>
            </Box>
          </CardItem>
        ))}
      </CardList>
    );

  return (
    <Table colCount={6} rowCount={contacts.length + 1}>
      <Thead>
        <Tr>
          {Object.entries(labels).map(([key, label]) => (
            <Th key={key}>
              <Typography variant="sigma">{label}</Typography>
            </Th>
          ))}
          <Th>
            <VisuallyHidden>{t('common.actions', 'Actions')}</VisuallyHidden>
          </Th>
        </Tr>
      </Thead>
      <Tbody>
        {contacts.map((c) => (
          <Tr key={c.id} onClick={() => onOpen(c.id)} style={{ cursor: 'pointer' }}>
            <Td>
              <ContactName contact={c} fallback={unreadable} />
            </Td>
            <Td>
              <Reachability contact={c} />
            </Td>
            <Td>
              <NumberCheck contact={c} />
            </Td>
            <Td>
              <Consent contact={c} />
            </Td>
            <Td>
              <Activity contact={c} />
            </Td>
            <Td onClick={(event) => event.stopPropagation()}>
              <Flex justifyContent="flex-end">
                <IconButton
                  label={t('contacts.openNamed', 'Open {contact}', { contact: nameOf(c) })}
                  variant="ghost"
                  onClick={() => onOpen(c.id)}
                >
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
