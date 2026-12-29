import { Flex, Typography, VisuallyHidden } from '@strapi/design-system';
import { Check, Clock, WarningCircle } from '@strapi/icons';
import styled from 'styled-components';

import { useT } from '../../hooks/useT';
import { statusLabels } from '../../utils/channels';
import { deliveryMark } from '../../utils/chat.mjs';

/** The second tick overlaps the first one, as in messengers. */
const SecondCheck = styled(Check)`
  margin-left: -0.8rem;
`;

/**
 * Delivery state of a sent message: clock, one tick, two ticks, coloured
 * ticks once read, or a warning. The word is always there for screen
 * readers and shown when it matters.
 *
 * @param {{ status: string, showLabel: boolean }} props - Message status, and whether to show the word.
 * @returns {JSX.Element} Mark.
 */
export const DeliveryMark = ({ status, showLabel }) => {
  const t = useT();
  const mark = deliveryMark(status);
  const label = status === 'failed' ? t('chat.failed', 'Not delivered') : statusLabels(t)[status] || status;
  const problem = mark === 'error' || mark === 'warning';
  const fill = mark === 'error' ? 'danger600' : mark === 'read' ? 'primary600' : 'neutral600';
  return (
    <Flex tag="span" gap={1} alignItems="center" title={label}>
      {mark === 'clock' ? <Clock aria-hidden fill={fill} width="1.2rem" height="1.2rem" /> : null}
      {problem ? <WarningCircle aria-hidden fill={fill} width="1.2rem" height="1.2rem" /> : null}
      {['check', 'double', 'read'].includes(mark) ? (
        <Flex tag="span" aria-hidden>
          <Check fill={fill} width="1.2rem" height="1.2rem" />
          {mark === 'check' ? null : <SecondCheck fill={fill} width="1.2rem" height="1.2rem" />}
        </Flex>
      ) : null}
      {showLabel || problem ? (
        <Typography variant="pi" textColor={mark === 'error' ? 'danger600' : 'neutral600'}>
          {label}
        </Typography>
      ) : (
        <VisuallyHidden>{label}</VisuallyHidden>
      )}
    </Flex>
  );
};
