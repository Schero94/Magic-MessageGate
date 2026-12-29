import { Flex, Typography } from '@strapi/design-system';

import { useT } from '../../hooks/useT';
import { contactKind, contactName } from '../../utils/contacts.mjs';

/**
 * Second line for a contact without a phone number, or null.
 *
 * @param {(id: string, def: string) => string} t - Translator.
 * @param {object | null | undefined} contact - Contact or recipient DTO.
 * @returns {string | null} Explanation.
 */
export const contactKindText = (t, contact) => {
  const kind = contactKind(contact);
  if (kind === 'username') return t('contacts.kind.username', 'WhatsApp username, no phone number');
  if (kind === 'userId') return t('contacts.kind.userId', 'WhatsApp user ID, no phone number');
  return null;
};

/**
 * Contact name in tables and dialogs: the full phone number when the server
 * sent it, unless `masked` is set, else the masked one, else the WhatsApp handle (`@username` or a masked user ID) with a second line that
 * says what it is. Long usernames wrap instead of widening the table (DS
 * table cells are `white-space: nowrap`, so the block resets it and caps its
 * width between 160 and 280 px, so it neither squeezes nor widens the table).
 *
 * @param {object} props - Props.
 * @param {object | null | undefined} props.contact - Contact or recipient DTO.
 * @param {string} props.fallback - Text when neither is known (erased or unreadable).
 * @param {boolean} [props.showKind] - Show the second line (default true).
 * @param {boolean} [props.masked] - Never show the full number (contact list).
 * @returns {JSX.Element} Name.
 */
export const ContactName = ({ contact, fallback, showKind = true, masked = false }) => {
  const t = useT();
  const kind = showKind ? contactKindText(t, contact) : null;
  return (
    <Flex
      direction="column"
      alignItems="flex-start"
      gap={1}
      minWidth="16rem"
      maxWidth="28rem"
      style={{ whiteSpace: 'normal' }}
    >
      <Typography fontWeight="semiBold" textColor="neutral800" style={{ overflowWrap: 'anywhere' }}>
        {contactName(masked ? { ...contact, phone: null } : contact) || fallback}
      </Typography>
      {kind ? (
        <Typography variant="pi" textColor="neutral600">
          {kind}
        </Typography>
      ) : null}
    </Flex>
  );
};
