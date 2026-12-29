import { Flex, LinkButton, Typography } from '@strapi/design-system';
import { Plus } from '@strapi/icons';
import { useIntl } from 'react-intl';
import { NavLink } from 'react-router-dom';

import { SectionCard } from '../../components/ui/SectionCard';
import { ApprovalBadge } from '../../components/ui/StatusBadge';
import { useT } from '../../hooks/useT';
import { PLUGIN_ID } from '../../pluginId';
import { channelLabels } from '../../utils/channels';
import { languageLabel } from '../../utils/languages.mjs';

const BASE = `/plugins/${PLUGIN_ID}/templates`;

/**
 * Every version of a template (same key, other language or channel) with
 * the way to add another one.
 *
 * @param {{ template: object, versions: object[], canAdd: boolean }} props - Open template, all versions with its key, manage permission.
 * @returns {JSX.Element} Section.
 */
export const VersionsCard = ({ template, versions, canAdd }) => {
  const t = useT();
  const { locale } = useIntl();
  const channels = channelLabels(t);
  return (
    <SectionCard
      title={t('editor.versions', 'Languages and channels')}
      subtitle={t(
        'editor.versions.subtitle',
        'Your code sends one key. MessageGate picks the version for the channel and the language of the contact.'
      )}
      action={
        canAdd ? (
          <Flex gap={2} wrap="wrap">
            {!versions.some((v) => v.compositionId && v.language === template.language) ? (
              <LinkButton
                tag={NavLink}
                to={`${BASE}/new?channel=all&from=${encodeURIComponent(template.id)}`}
                variant="secondary"
              >
                {t('editor.versions.all', 'Use on all channels')}
              </LinkButton>
            ) : null}
            <LinkButton
              tag={NavLink}
              to={`${BASE}/new?from=${encodeURIComponent(template.id)}&as=variant`}
              variant="secondary"
              startIcon={<Plus />}
            >
              {t('editor.versions.add', 'Add version')}
            </LinkButton>
          </Flex>
        ) : null
      }
    >
      <Flex tag="ul" direction="column" alignItems="stretch" gap={2}>
        {versions.map((v) => (
          <Flex tag="li" key={v.id} justifyContent="space-between" alignItems="center" gap={3} wrap="wrap">
            <Flex gap={3} wrap="wrap" alignItems="center">
              <Typography fontWeight={v.id === template.id ? 'bold' : undefined} textColor="neutral800">
                {`${channels[v.channel] || v.channel} · ${languageLabel(v.language, locale)}`}
              </Typography>
              <ApprovalBadge status={v.approvalStatus} />
            </Flex>
            {v.id === template.id ? (
              <Typography variant="pi" textColor="neutral600">
                {t('editor.versions.current', 'Open now')}
              </Typography>
            ) : (
              <LinkButton
                tag={NavLink}
                to={`${BASE}/${v.id}`}
                variant="tertiary"
                size="S"
                aria-label={t('editor.versions.openNamed', 'Open {channel}, {language}', {
                  channel: channels[v.channel] || v.channel,
                  language: languageLabel(v.language, locale),
                })}
              >
                {t('editor.versions.open', 'Open')}
              </LinkButton>
            )}
          </Flex>
        ))}
      </Flex>
    </SectionCard>
  );
};
