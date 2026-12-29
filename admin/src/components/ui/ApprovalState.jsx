import { Flex, Typography } from '@strapi/design-system';

import { ApprovalBadge } from './StatusBadge';

/**
 * Approval of a template: one badge, or one per provider when Meta and
 * Twilio each keep a copy of a WhatsApp template.
 *
 * @param {object} props - Props.
 * @param {string} props.status - Status of the template as a whole.
 * @param {Array<{ key: string, name: string, status: string, reason: string | null }>} [props.copies] - From `whatsappCopies`.
 * @returns {JSX.Element} Badges.
 */
export const ApprovalState = ({ status, copies = [] }) =>
  copies.length > 1 ? (
    <Flex tag="ul" gap={3} wrap="wrap">
      {copies.map((copy) => (
        <Flex key={copy.key} tag="li" gap={2} alignItems="center">
          <Typography variant="pi" textColor="neutral600">
            {copy.name}
          </Typography>
          <ApprovalBadge status={copy.status} />
        </Flex>
      ))}
    </Flex>
  ) : (
    <ApprovalBadge status={status} />
  );
