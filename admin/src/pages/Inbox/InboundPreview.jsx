import { Flex, Typography } from '@strapi/design-system';
import { Paperclip, Pin } from '@strapi/icons';

import { Wrap } from '../../components/ui/CardList';
import { ToneBadge } from '../../components/ui/StatusBadge';
import { useT } from '../../hooks/useT';
import { coordinates, excerpt, mediaPresentation } from '../../utils/inbox.mjs';
import { MediaStateBadge } from './InboundMedia';
import { mediaTypeLabels } from './labels';

/**
 * Short preview of an inbound message for lists: text excerpt, tapped
 * button payload, file type with its state, or the location name.
 *
 * @param {{ m: object, max?: number }} props - Inbound DTO and the length of the text excerpt.
 * @returns {JSX.Element} Preview.
 */
export const InboundPreview = ({ m, max = 100 }) => {
  const t = useT();
  if (m.kind === 'button')
    return (
      <Flex gap={2} wrap="wrap" alignItems="center">
        {m.buttonPayload ? <ToneBadge tone="primary">{m.buttonPayload}</ToneBadge> : null}
        {m.buttonTitle ? <Wrap textColor="neutral800">{excerpt(m.buttonTitle, 60)}</Wrap> : null}
      </Flex>
    );
  if (m.kind === 'media' && m.media) {
    const type = mediaTypeLabels(t)[mediaPresentation(m.media.mime)];
    return (
      <Flex gap={2} wrap="wrap" alignItems="center">
        <Paperclip aria-hidden />
        <Wrap textColor="neutral800">
          {m.media.filename
            ? t('inbox.media.named', '{type}: {name}', { type, name: excerpt(m.media.filename, 40) })
            : type}
        </Wrap>
        {m.media.status !== 'ready' ? <MediaStateBadge status={m.media.status} code={m.media.code} /> : null}
      </Flex>
    );
  }
  if (m.kind === 'location') {
    const c = coordinates(m.location);
    return (
      <Flex gap={2} alignItems="center">
        <Pin aria-hidden />
        <Wrap textColor="neutral800">
          {m.location?.name ||
            (c
              ? t('inbox.location.short', 'Location {lat}, {lon}', { lat: c.lat.toFixed(4), lon: c.lon.toFixed(4) })
              : t('inbox.location.shared', 'Shared location'))}
        </Wrap>
      </Flex>
    );
  }
  if (m.text) return <Wrap textColor="neutral800">{excerpt(m.text, max)}</Wrap>;
  return <Typography textColor="neutral600">{t('inbox.noText', 'No text stored.')}</Typography>;
};
