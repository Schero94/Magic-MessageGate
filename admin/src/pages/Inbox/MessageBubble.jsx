import { Box, Flex, Link, LinkButton, Typography, VisuallyHidden } from '@strapi/design-system';
import { Cursor, Paperclip, Pin } from '@strapi/icons';
import { useIntl } from 'react-intl';
import { NavLink } from 'react-router-dom';
import styled from 'styled-components';

import { FormattedText } from '../../components/ui/FormattedText';
import { useT } from '../../hooks/useT';
import { PLUGIN_ID } from '../../pluginId';
import { channelLabels } from '../../utils/channels';
import { deliveryMark } from '../../utils/chat.mjs';
import { coordinates, excerpt, osmUrl, plainMessage } from '../../utils/inbox.mjs';
import { DeliveryMark } from './DeliveryMark';
import { InboundMedia } from './InboundMedia';

/*
 * Chat bubble: grey on the left for the contact, the Design System's button
 * blue on the right for us (white on it is 5.9:1 in both themes). The corner
 * next to the edge is sharp at the end of a group, like a speech bubble.
 */
const Bubble = styled(Box)`
  max-width: 100%;
  min-width: 0;
  border-radius: 1.6rem;
  ${({ $own, $tail }) => ($tail ? `border-bottom-${$own ? 'right' : 'left'}-radius: 0.4rem;` : '')}
`;

/** Bubbles never touch the other side, so the direction stays visible. */
const Column = styled(Flex)`
  max-width: 85%;
  min-width: 0;

  ${({ theme }) => theme.breakpoints.medium} {
    max-width: 70%;
  }
`;

/** Message text keeps the sender's line breaks and wraps long words and links. */
const MessageText = styled(Typography)`
  white-space: pre-wrap;
  overflow-wrap: anywhere;
`;

/** A larger area to tap that does not move the line it stands in. */
const WhyLink = styled(Link)`
  padding: 0.8rem;
  margin: -0.8rem;
`;

/**
 * Shared location: name, address, coordinates and an OpenStreetMap link.
 *
 * @param {{ location: {latitude: number, longitude: number, name?: string, address?: string} }} props - Location.
 * @returns {JSX.Element} Location block.
 */
const LocationView = ({ location }) => {
  const t = useT();
  const { formatNumber } = useIntl();
  const c = coordinates(location);
  const href = osmUrl(location);
  const fmt = (value) => formatNumber(value, { maximumFractionDigits: 6 });
  return (
    <Flex direction="column" alignItems="flex-start" gap={1} minWidth={0}>
      <Flex gap={2} alignItems="center">
        <Pin aria-hidden />
        <Typography textColor="neutral800" fontWeight="semiBold">
          {location?.name || t('inbox.location.shared', 'Shared location')}
        </Typography>
      </Flex>
      {location?.address ? <MessageText textColor="neutral800">{location.address}</MessageText> : null}
      <Typography variant="pi" textColor="neutral700">
        {c
          ? t('inbox.location.coordinates', 'Latitude {lat}, longitude {lon}', { lat: fmt(c.lat), lon: fmt(c.lon) })
          : t('inbox.location.invalid', 'No valid coordinates')}
      </Typography>
      {href ? (
        <LinkButton href={href} isExternal variant="tertiary" size="S">
          {t('inbox.location.open', 'Open in OpenStreetMap')}
        </LinkButton>
      ) : null}
    </Flex>
  );
};

/**
 * Content of an inbound message by kind: text, tapped button, stored file,
 * location or an unsupported type.
 *
 * @param {{ item: object }} props - Conversation item.
 * @returns {JSX.Element} Content.
 */
const InboundContent = ({ item }) => {
  const t = useT();
  if (item.kind === 'button')
    return (
      <Flex direction="column" alignItems="flex-start" gap={1}>
        <Flex gap={2} alignItems="center">
          <Cursor aria-hidden />
          <MessageText textColor="neutral800" fontWeight="semiBold">
            {item.buttonTitle || item.buttonPayload}
          </MessageText>
        </Flex>
        <Typography variant="pi" textColor="neutral700">
          {item.channel === 'sms' && item.text
            ? t('chat.answer.typed', 'Answered with "{text}"', { text: excerpt(item.text, 40) })
            : t('inbox.button.tapped', 'Tapped a button')}
        </Typography>
      </Flex>
    );
  if (item.kind === 'location' && item.location) return <LocationView location={item.location} />;
  if (item.kind === 'media' && item.media) {
    return (
      <Flex direction="column" alignItems="stretch" gap={2} minWidth={0}>
        <InboundMedia id={item.id} media={item.media} />
        {item.media.caption ? <MessageText textColor="neutral800">{item.media.caption}</MessageText> : null}
        {item.text && item.text !== item.media.caption ? (
          <MessageText textColor="neutral800">{item.text}</MessageText>
        ) : null}
      </Flex>
    );
  }
  if (item.text)
    return (
      <MessageText textColor="neutral800">
        <FormattedText text={item.text} channel={item.channel} />
      </MessageText>
    );
  return (
    <Typography textColor="neutral700">
      {item.kind === 'other'
        ? t('inbox.other', 'This message type cannot be shown here. It is stored with the message.')
        : t('inbox.noText', 'No text stored.')}
    </Typography>
  );
};

/**
 * Content of a sent message: the file, the text and the buttons it offered.
 * Without a kept text (one-time codes, storing switched off) the template
 * key or a note is shown.
 *
 * @param {{ item: object }} props - Conversation item.
 * @returns {JSX.Element} Content.
 */
const OutboundContent = ({ item }) => {
  const t = useT();
  return (
    <Flex direction="column" alignItems="stretch" gap={2} minWidth={0}>
      {item.attachment ? (
        <Flex gap={2} alignItems="center" minWidth={0}>
          <Paperclip aria-hidden fill="buttonNeutral0" />
          <MessageText textColor="buttonNeutral0">
            {item.attachment.filename || item.attachment.mimeType || t('inbox.media.file', 'File')}
          </MessageText>
        </Flex>
      ) : null}
      {item.text ? (
        <MessageText textColor="buttonNeutral0">
          <FormattedText text={item.text} channel={item.channel} />
        </MessageText>
      ) : item.attachment && !item.templateKey ? null : (
        <Box>
          {item.templateKey ? (
            <Typography tag="p" textColor="buttonNeutral0" fontWeight="semiBold">
              {t('inbox.outbound.template', 'Template {key}', { key: item.templateKey })}
            </Typography>
          ) : null}
          <Typography tag="p" variant="pi" textColor="buttonNeutral0">
            {t('inbox.outbound.removed', 'The text was not kept.')}
          </Typography>
        </Box>
      )}
      {item.buttons?.length ? (
        <Flex tag="ul" gap={2} wrap="wrap" aria-label={t('chat.buttons', 'Buttons in this message')}>
          {item.buttons.map((label, i) => (
            <Box
              tag="li"
              key={`${i}-${label}`}
              borderColor="buttonNeutral0"
              borderRadius="1.6rem"
              paddingLeft={3}
              paddingRight={3}
              paddingTop={1}
              paddingBottom={1}
            >
              <Typography variant="pi" fontWeight="semiBold" textColor="buttonNeutral0">
                {label}
              </Typography>
            </Box>
          ))}
        </Flex>
      ) : null}
    </Flex>
  );
};

/**
 * One message of a chat: the contact on the left, we on the right. The time
 * and the delivery state stand below the last bubble of a group.
 *
 * @param {object} props - Props.
 * @param {object} props.item - Conversation item (`direction`, `id`, `channel`, `kind`, `text`, `media`, `status`, `at`, …).
 * @param {object} [props.answered] - Sent item this message quotes, when it is part of the conversation.
 * @param {boolean} props.first - Starts a group.
 * @param {boolean} props.last - Ends a group.
 * @param {boolean} props.showChannel - The conversation runs over several channels.
 * @param {boolean} props.newestSent - The last message we sent: its state is written out.
 * @param {boolean} props.linkDetails - The admin may open the message log.
 * @returns {JSX.Element} List item.
 */
export const MessageBubble = ({ item, answered, first, last, showChannel, newestSent, linkDetails }) => {
  const t = useT();
  const { formatDate, formatTime } = useIntl();
  const inbound = item.direction === 'inbound';
  const problem = !inbound && ['error', 'warning'].includes(deliveryMark(item.status));

  return (
    <Flex
      tag="li"
      justifyContent={inbound ? 'flex-start' : 'flex-end'}
      paddingTop={first ? 3 : 1}
      minWidth={0}
      width="100%"
    >
      <Column direction="column" alignItems={inbound ? 'flex-start' : 'flex-end'} gap={1}>
        <Bubble
          $own={!inbound}
          $tail={last}
          background={inbound ? 'neutral150' : 'buttonPrimary600'}
          paddingLeft={4}
          paddingRight={4}
          paddingTop={3}
          paddingBottom={3}
        >
          {first ? (
            <VisuallyHidden>
              {inbound ? t('chat.from.contact', 'From the contact') : t('chat.from.us', 'From us')}
            </VisuallyHidden>
          ) : null}
          {inbound && item.replyTo && item.replyMatch !== 'recent' ? (
            <Box
              background="neutral0"
              hasRadius
              borderColor="primary600"
              borderStyle="none none none solid"
              borderWidth="0.3rem"
              padding={2}
              marginBottom={2}
            >
              <MessageText variant="pi" textColor="neutral600">
                {excerpt(answered && plainMessage(answered), 120) ||
                  answered?.templateKey ||
                  t('inbox.replyTo', 'Answer to a message sent from MessageGate')}
              </MessageText>
            </Box>
          ) : null}
          {inbound ? <InboundContent item={item} /> : <OutboundContent item={item} />}
        </Bubble>
        {last ? (
          <Flex gap={2} wrap="wrap" alignItems="center" paddingLeft={1} paddingRight={1}>
            <Typography
              tag="time"
              variant="pi"
              textColor="neutral600"
              dateTime={new Date(item.at).toISOString()}
              title={formatDate(item.at, { dateStyle: 'medium', timeStyle: 'medium' })}
            >
              {formatTime(item.at, { timeStyle: 'short' })}
            </Typography>
            {showChannel ? (
              <Typography variant="pi" textColor="neutral600">
                {channelLabels(t)[item.channel] || item.channel}
              </Typography>
            ) : null}
            {inbound ? null : <DeliveryMark status={item.status} showLabel={newestSent} />}
            {problem && linkDetails ? (
              <WhyLink tag={NavLink} to={`/plugins/${PLUGIN_ID}?message=${encodeURIComponent(item.id)}`}>
                {t('chat.why', 'Why?')}
              </WhyLink>
            ) : null}
          </Flex>
        ) : null}
      </Column>
    </Flex>
  );
};
