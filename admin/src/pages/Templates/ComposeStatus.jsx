import { Flex, Grid, LinkButton, Typography } from '@strapi/design-system';
import { Cloud, PaperPlane } from '@strapi/icons';
import { NavLink } from 'react-router-dom';

import { ConfirmAction } from '../../components/ui/ConfirmAction';
import { SectionCard } from '../../components/ui/SectionCard';
import { ApprovalBadge, ToneBadge } from '../../components/ui/StatusBadge';
import { useMgRBAC } from '../../hooks/useMgRBAC';
import { useT } from '../../hooks/useT';
import { PLUGIN_ID } from '../../pluginId';
import { channelLabels } from '../../utils/channels';
import { SubmitAction } from './SubmitAction';

const BASE = `/plugins/${PLUGIN_ID}`;

/** Channels whose templates a provider has to accept first, and that provider. */
const REVIEWED = { whatsapp: 'meta', rcs: 'twilio' };

/**
 * State of one channel: ready, waiting for a step, or a version of its own.
 *
 * @param {object} props - Props.
 * @param {string} props.channel - Channel.
 * @param {string} props.label - Channel name.
 * @param {object | null} props.template - Template of this channel.
 * @param {boolean} props.dirty - Unsaved changes.
 * @param {object[]} props.accounts - Active accounts, the default one first.
 * @param {(channel: string, accountId: string) => Promise<void>} props.onSubmit - Hands the template to its provider.
 * @param {(channel: string) => Promise<void>} props.onReplace - Overwrites the independent version.
 * @returns {JSX.Element} Grid item.
 */
const ChannelState = ({ channel, label, template, dirty, accounts, onSubmit, onReplace }) => {
  const t = useT();
  const rbac = useMgRBAC();
  const provider = REVIEWED[channel];
  const own = template && !template.linked;
  const waiting = template && !own && provider && ['DRAFT', 'REJECTED'].includes(template.approvalStatus);
  const usable = accounts.filter((a) => a.provider === provider);

  let text = null;
  if (own) text = t('compose.status.own', 'Has a version of its own. Changes here do not reach it.');
  else if (template?.rejectionReason) text = template.rejectionReason;
  else if (template && !template.isActive) text = t('compose.status.inactive', 'Switched off.');
  else if (waiting && dirty) text = t('compose.status.saveFirst', 'Save first.');
  else if (waiting && rbac.accounts.read && !usable.length)
    text =
      channel === 'whatsapp'
        ? t('compose.status.noMeta', 'Connect a WhatsApp account first.')
        : t('compose.status.noTwilio', 'Connect an RCS account first.');
  else if (template?.approvalStatus === 'PENDING') text = t('compose.status.pending', 'Meta is reviewing it.');

  let action = null;
  if (own)
    action = (
      <Flex gap={2} wrap="wrap">
        <LinkButton tag={NavLink} to={`${BASE}/templates/${template.id}`} variant="tertiary" size="S">
          {t('compose.status.open', 'Open')}
        </LinkButton>
        {rbac.templates.manage ? (
          <ConfirmAction
            label={t('compose.status.replace', 'Replace')}
            triggerVariant="secondary"
            variant="default"
            size="S"
            title={t('compose.status.replace.title', 'Replace the version for {channel}?', { channel: label })}
            body={t(
              'compose.status.replace.body',
              'The template is saved, and its text takes the place of the separate version for {channel}. An approval has to be requested again.',
              { channel: label }
            )}
            confirmLabel={t('compose.status.replace.confirm', 'Replace version')}
            onConfirm={() => onReplace(channel)}
          />
        ) : null}
      </Flex>
    );
  else if (waiting && usable.length && rbac.templates.submit)
    action = (
      <SubmitAction
        size="S"
        accounts={usable}
        disabled={dirty}
        icon={channel === 'whatsapp' ? <PaperPlane /> : <Cloud />}
        labels={
          channel === 'whatsapp'
            ? {
                trigger: t('editor.submit', 'Submit to Meta'),
                title: t('editor.submit.title', 'Submit this template to Meta for review?'),
                body: t(
                  'editor.submit.body',
                  'Meta usually decides within minutes, sometimes up to 24 hours. The status updates here by webhook or with "Sync templates".'
                ),
                confirm: t('editor.submit.confirm', 'Submit'),
                account: t('editor.submit.account', 'WhatsApp account'),
              }
            : {
                trigger: t('editor.createTwilio', 'Create on Twilio'),
                title: t('editor.createTwilio.title', 'Create this card as a Twilio Content template?'),
                body: t(
                  'editor.createTwilio.body',
                  'Twilio stores the rich card and a text version for phones without RCS. The template can be sent right after.'
                ),
                confirm: t('editor.createTwilio.confirm', 'Create'),
                account: t('editor.createTwilio.account', 'Twilio account'),
              }
        }
        onSubmit={(accountId) => onSubmit(channel, accountId)}
      />
    );

  return (
    <Grid.Item col={3} s={6} xs={12} tag="li" direction="column" alignItems="stretch">
      <Flex
        direction="column"
        alignItems="flex-start"
        gap={2}
        background="neutral100"
        hasRadius
        padding={4}
        height="100%"
        minWidth={0}
      >
        <Flex gap={2} wrap="wrap" alignItems="center">
          <Typography fontWeight="semiBold" textColor="neutral800">
            {label}
          </Typography>
          {own ? (
            <ToneBadge tone="warning">{t('compose.status.ownBadge', 'Own version')}</ToneBadge>
          ) : template ? (
            <ApprovalBadge status={template.approvalStatus} />
          ) : null}
        </Flex>
        {text ? (
          <Typography variant="pi" textColor="neutral600" style={{ overflowWrap: 'anywhere' }}>
            {text}
          </Typography>
        ) : null}
        {action}
      </Flex>
    </Grid.Item>
  );
};

/**
 * Channels of a saved template with their state and the next step: Meta
 * reviews WhatsApp templates, Twilio stores RCS cards, Telegram and SMS are
 * ready at once.
 *
 * @param {object} props - Props.
 * @param {string[]} props.channels - Saved channels.
 * @param {Record<string, object | null>} props.templates - Template per channel.
 * @param {boolean} props.dirty - Unsaved changes.
 * @param {object[]} props.accounts - Active accounts, default ones first.
 * @param {(channel: string, accountId: string) => Promise<void>} props.onSubmit - Hands a template to its provider.
 * @param {(channel: string) => Promise<void>} props.onReplace - Overwrites an independent version.
 * @returns {JSX.Element} Section.
 */
export const ComposeStatus = ({ channels, templates, ...rest }) => {
  const t = useT();
  const labels = channelLabels(t);
  const ready = channels.filter((c) => templates[c]?.approvalStatus === 'APPROVED' && templates[c].isActive).length;
  return (
    <SectionCard
      title={t('compose.status.title', 'Ready on {ready} of {total} channels', { ready, total: channels.length })}
      subtitle={t(
        'compose.status.subtitle',
        'Channels that are not ready are skipped when sending. Meta has to approve WhatsApp templates, Twilio stores RCS cards.'
      )}
    >
      <Grid.Root gap={4} tag="ul">
        {channels.map((channel) => (
          <ChannelState
            key={channel}
            channel={channel}
            label={labels[channel]}
            template={templates[channel]}
            {...rest}
          />
        ))}
      </Grid.Root>
    </SectionCard>
  );
};
