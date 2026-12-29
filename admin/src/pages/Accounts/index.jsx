import { useCallback, useState } from 'react';
import { Box, Button, Flex, Grid, Status, Typography } from '@strapi/design-system';
import { ArrowClockwise, Cross, Lightning, Pencil, Phone, Plus, Trash } from '@strapi/icons';
import { useNotification } from '@strapi/strapi/admin';

import { ConfirmAction } from '../../components/ui/ConfirmAction';
import { CopyField } from '../../components/ui/CopyField';
import { Notice } from '../../components/ui/Notice';
import { RelativeTime } from '../../components/ui/RelativeTime';
import { SectionFrame } from '../../components/ui/SectionFrame';
import { EmptyState, ErrorState, LoadingState } from '../../components/ui/States';
import { useAction } from '../../hooks/useAction';
import { useApi } from '../../hooks/useApi';
import { useLoad } from '../../hooks/useLoad';
import { useMgRBAC } from '../../hooks/useMgRBAC';
import { useReturnFocus } from '../../hooks/useReturnFocus';
import { ToneBadge } from '../../components/ui/StatusBadge';
import { useT } from '../../hooks/useT';
import { CHANNELS, channelLabels, providerLabels } from '../../utils/channels';
import { webhookHint, webhookRegistrationView, whatsappSenderNotice } from '../../utils/providers.mjs';
import { reasonText } from '../../utils/reasons';
import { AccountWizard } from './AccountWizard';

/**
 * seven.io webhook registration of an account: state, what it means and
 * the "Remove webhook" action for hooks MessageGate created (issue #17).
 *
 * @param {object} props - Props.
 * @param {object} props.account - Account DTO (`webhookRegistration`).
 * @param {boolean} props.canManage - accounts.manage permission.
 * @param {() => Promise<void>} props.onChanged - Reload.
 * @returns {JSX.Element} Webhook block.
 */
const SevenWebhook = ({ account, canManage, onChanged }) => {
  const t = useT();
  const api = useApi();
  const act = useAction();
  const { toggleNotification } = useNotification();
  const view = webhookRegistrationView(t, account.webhookRegistration, (code) => reasonText(t, code));
  const titleId = `account-${account.id}-webhook`;

  const remove = async () => {
    const result = await act(() => api.del(`/accounts/${account.id}/webhook`));
    if (result?.failed) {
      toggleNotification({
        type: 'warning',
        message: t('accounts.webhook.remove.partial', 'seven.io did not delete every webhook: {reason}', {
          reason: reasonText(t, result.code) || result.code || '-',
        }),
      });
    } else {
      toggleNotification({
        type: 'success',
        message: t(
          'accounts.webhook.remove.done',
          '{count, plural, one {# webhook} other {# webhooks}} removed at seven.io.',
          {
            count: result?.removed ?? 0,
          }
        ),
      });
    }
    await onChanged();
  };

  return (
    <Box tag="section" aria-labelledby={titleId} background="neutral100" hasRadius borderColor="neutral200" padding={4}>
      <Flex direction="column" alignItems="stretch" gap={2}>
        <Flex justifyContent="space-between" alignItems="center" gap={2} wrap="wrap">
          <Typography id={titleId} variant="omega" fontWeight="semiBold" tag="h3">
            {t('accounts.webhook.title', 'Webhook at seven.io')}
          </Typography>
          <ToneBadge tone={view.tone}>{view.label}</ToneBadge>
        </Flex>
        <Typography variant="pi" textColor="neutral600">
          {view.detail}
        </Typography>
        {view.conflict ? <Notice variant="warning">{view.conflict}</Notice> : null}
        {account.webhookRegistration?.at ? (
          <Typography variant="pi" textColor="neutral600">
            {t('accounts.health.checked', 'Checked')} <RelativeTime value={account.webhookRegistration.at} />
          </Typography>
        ) : null}
        {canManage && view.canRemove ? (
          <Box>
            <ConfirmAction
              label={t('accounts.webhook.remove', 'Remove webhook')}
              startIcon={<Cross />}
              triggerVariant="danger-light"
              size="S"
              title={t('accounts.webhook.remove.title', 'Remove the webhook at seven.io?')}
              body={t(
                'accounts.webhook.remove.body',
                'MessageGate deletes the webhooks it registered for this account at seven.io. Webhooks created elsewhere stay. Status reports and inbound SMS stop arriving until "Test connection" registers them again.'
              )}
              confirmLabel={t('accounts.webhook.remove.confirm', 'Remove webhook')}
              onConfirm={remove}
            />
          </Box>
        ) : null}
      </Flex>
    </Box>
  );
};
const HEALTH_VARIANT = { ok: 'success', error: 'danger', unknown: 'neutral' };

/**
 * How fast the outbox sends through an account, so the pacing is visible:
 * the account `perSecond` limit (Business App numbers connected through
 * Embedded Signup get Meta's fixed 20 per second), and Telegram's defaults
 * from the Bot FAQ (30 per second per bot, 1 per second per chat). Messages
 * over the limit wait a second without counting as a failed attempt.
 *
 * @param {(id: string, def: string, values?: object) => string} t - Translator.
 * @param {{provider: string, limits?: {perSecond?: number}}} account - Account DTO.
 * @returns {string | null} Line, or null without a limit.
 */
const sendRate = (t, account) => {
  const perSecond = account.limits?.perSecond;
  if (account.provider === 'telegram')
    return t('accounts.rate.telegram', 'Sends up to {count} messages per second, 1 per second to each chat.', {
      count: perSecond || 30,
    });
  if (perSecond) return t('accounts.rate', 'Sends up to {count} messages per second.', { count: perSecond });
  return null;
};

/**
 * One connected account: provider, health, webhook URL and actions.
 *
 * @param {object} props - Props.
 * @param {object} props.account - Account DTO.
 * @param {object} props.rbac - Capabilities.
 * @param {() => void} props.onEdit - Opens the wizard in edit mode.
 * @param {() => Promise<void>} props.onChanged - Reload.
 * @returns {JSX.Element} Card.
 */
const AccountCard = ({ account, rbac, onEdit, onChanged }) => {
  const t = useT();
  const api = useApi();
  const act = useAction();
  const { toggleNotification } = useNotification();
  const [testing, setTesting] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const channels = channelLabels(t);
  const providers = providerLabels(t);
  const health = account.health?.status || 'unknown';
  const senderNotice = account.webhookUrl ? whatsappSenderNotice(t, account.whatsappSender) : null;
  // Both providers hand WhatsApp templates to Meta for review.
  const canSync = rbac.templates.manage && account.channel === 'whatsapp';
  const healthLabel = {
    ok: t('accounts.health.ok', 'Connected'),
    error: t('accounts.health.error', 'Connection problem'),
    unknown: t('accounts.health.unknown', 'Not tested yet'),
  }[health];

  const test = async () => {
    setTesting(true);
    try {
      const result = await act(() => api.post(`/accounts/${account.id}/test`));
      const webhookFailed = account.provider === 'seven' && result?.ok && result?.info?.webhook !== 'registered';
      toggleNotification(
        webhookFailed
          ? {
              type: 'warning',
              message: t(
                'accounts.test.webhookFailed',
                'The connection works, but the webhook is not registered at seven.io: {reason}',
                { reason: reasonText(t, result.info.webhookCode) || result.info.webhookCode || '-' }
              ),
            }
          : result?.ok
            ? {
                type: 'success',
                message:
                  account.provider === 'seven'
                    ? t('accounts.test.ok.seven', 'The connection works. The webhook is registered at seven.io.')
                    : t('accounts.test.ok', 'The connection works.'),
              }
            : {
                type: 'danger',
                message: t('accounts.test.failed', 'The provider refused the connection: {reason}', {
                  reason: reasonText(t, result?.code) || result?.code || '-',
                }),
              }
      );
    } catch {
      // notified by useAction
    } finally {
      await onChanged();
      setTesting(false);
    }
  };

  const sync = async () => {
    setSyncing(true);
    try {
      const result = await act(() => api.post(`/accounts/${account.id}/sync-templates`));
      toggleNotification({
        type: 'success',
        message: result?.imported
          ? t(
              'accounts.sync.doneImported',
              '{updated} template statuses updated, {imported} authentication templates imported.',
              { updated: result?.updated ?? 0, imported: result.imported }
            )
          : t('accounts.sync.done', '{updated} template statuses updated.', {
              updated: result?.updated ?? 0,
            }),
      });
    } catch {
      // notified by useAction
    } finally {
      setSyncing(false);
    }
  };

  const remove = () =>
    act(() => api.del(`/accounts/${account.id}`), t('accounts.delete.done', 'The account was removed.')).then(
      onChanged
    );

  return (
    <Box
      tag="article"
      aria-labelledby={`account-${account.id}`}
      background="neutral0"
      hasRadius
      shadow="filterShadow"
      paddingTop={{ initial: 4, medium: 6 }}
      paddingBottom={{ initial: 4, medium: 6 }}
      paddingLeft={{ initial: 4, medium: 7 }}
      paddingRight={{ initial: 4, medium: 7 }}
      height="100%"
    >
      <Flex direction="column" alignItems="stretch" gap={4} height="100%">
        <Flex justifyContent="space-between" alignItems="flex-start" gap={3} wrap="wrap">
          <Flex direction="column" alignItems="flex-start" gap={1} minWidth={0}>
            <Typography id={`account-${account.id}`} variant="delta" tag="h2" style={{ overflowWrap: 'anywhere' }}>
              {account.name}
            </Typography>
            <Typography variant="pi" textColor="neutral600">
              {channels[account.channel]} · {providers[account.provider]}
            </Typography>
            {sendRate(t, account) ? (
              <Typography variant="pi" textColor="neutral600">
                {sendRate(t, account)}
              </Typography>
            ) : null}
          </Flex>
          <Flex gap={2} wrap="wrap">
            {account.isDefault ? <ToneBadge tone="primary">{t('accounts.default', 'Default')}</ToneBadge> : null}
            {!account.isActive ? <ToneBadge>{t('accounts.inactive', 'Inactive')}</ToneBadge> : null}
            {account.config?.coexistence ? (
              <ToneBadge tone="secondary">{t('accounts.coexistence', 'Business App')}</ToneBadge>
            ) : null}
          </Flex>
        </Flex>

        <Status variant={HEALTH_VARIANT[health] || 'neutral'} size="S">
          <Flex direction="column" alignItems="flex-start" gap={1}>
            <Typography fontWeight="semiBold">{healthLabel}</Typography>
            {account.health?.code ? (
              <Typography variant="pi">
                {account.health.code}
                {reasonText(t, account.health.code) ? ` · ${reasonText(t, account.health.code)}` : ''}
              </Typography>
            ) : null}
            {account.health?.at ? (
              <Typography variant="pi" textColor="neutral600">
                {t('accounts.health.checked', 'Checked')} <RelativeTime value={account.health.at} />
              </Typography>
            ) : null}
          </Flex>
        </Status>

        {account.webhookUrl ? (
          <CopyField
            name={`webhook-${account.id}`}
            label={t('accounts.webhookUrl', 'Webhook URL')}
            value={account.webhookUrl}
            hint={
              account.provider === 'telegram'
                ? t('accounts.webhookUrl.telegram', 'Registered with Telegram automatically on "Test connection".')
                : webhookHint(t, account.provider, account.channel)
            }
          />
        ) : (
          <Typography variant="pi" textColor="neutral600">
            {t(
              'accounts.webhookUrl.missing',
              'No public URL configured (server.url), so no webhook URL can be shown. Delivery receipts need it.'
            )}
          </Typography>
        )}

        {account.provider === 'telegram' && account.webhookUrl && !account.receivesPolls ? (
          <Notice title={t('accounts.telegram.polls', 'Polls need one more step')}>
            {t(
              'accounts.telegram.polls.body',
              'Run "Test connection" once, so Telegram also reports votes. Until then, questions are sent with buttons.'
            )}
          </Notice>
        ) : null}

        {senderNotice ? (
          <Notice variant={senderNotice.variant} title={senderNotice.title}>
            {senderNotice.text}
          </Notice>
        ) : null}

        {account.provider === 'seven' ? (
          <SevenWebhook account={account} canManage={rbac.accounts.manage} onChanged={onChanged} />
        ) : null}

        {rbac.accounts.manage || canSync ? (
          <Flex gap={2} wrap="wrap" marginTop="auto" paddingTop={2}>
            {rbac.accounts.manage ? (
              <Button variant="secondary" startIcon={<Lightning />} onClick={test} loading={testing}>
                {t('accounts.test', 'Test connection')}
              </Button>
            ) : null}
            {canSync ? (
              <Button variant="tertiary" startIcon={<ArrowClockwise />} onClick={sync} loading={syncing}>
                {t('accounts.sync', 'Sync templates')}
              </Button>
            ) : null}
            {rbac.accounts.manage ? (
              <>
                <Button variant="tertiary" startIcon={<Pencil />} onClick={onEdit}>
                  {t('common.edit', 'Edit')}
                </Button>
                <ConfirmAction
                  label={t('common.delete', 'Delete')}
                  startIcon={<Trash />}
                  title={t('accounts.delete.title', 'Delete "{name}"?', { name: account.name })}
                  body={
                    account.webhookRegistration?.managed
                      ? t(
                          'accounts.delete.body.seven',
                          'Messages can no longer be sent with this account and its credentials are erased. MessageGate also deletes the webhooks it registered at seven.io. Queued messages use another account of the channel or fail. This cannot be undone.'
                        )
                      : t(
                          'accounts.delete.body',
                          'Messages can no longer be sent with this account and its credentials are erased. Queued messages use another account of the channel or fail. This cannot be undone.'
                        )
                  }
                  confirmLabel={t('accounts.delete.confirm', 'Delete account')}
                  size="S"
                  onConfirm={remove}
                />
              </>
            ) : null}
          </Flex>
        ) : null}
      </Flex>
    </Box>
  );
};

/**
 * Channel accounts (WhatsApp numbers, Telegram bots, SMS providers) with a
 * guided wizard to connect new ones.
 *
 * @returns {JSX.Element} Accounts section.
 */
export const AccountsPage = () => {
  const t = useT();
  const api = useApi();
  const rbac = useMgRBAC();
  const [wizard, setWizard] = useState(null);
  const focus = useReturnFocus();
  const loader = useCallback(() => api.get('/accounts'), [api]);
  const { data, error, isLoading, reload } = useLoad(loader);

  const connect = rbac.accounts.manage ? (
    <Button
      startIcon={<Plus />}
      onClick={() => {
        focus.remember();
        setWizard({ mode: 'create' });
      }}
    >
      {t('accounts.connect', 'Connect a channel')}
    </Button>
  ) : null;

  return (
    <SectionFrame
      title={t('accounts.title', 'Accounts')}
      subtitle={t('accounts.subtitle', 'WhatsApp numbers, Telegram bots and SMS providers that send your messages.')}
      busy={isLoading}
      primaryAction={connect}
    >
      {error && !data ? (
        <ErrorState error={error} onRetry={reload} />
      ) : !data ? (
        <LoadingState />
      ) : data.length === 0 ? (
        <EmptyState
          icon={<Phone width="6.4rem" height="6.4rem" aria-hidden />}
          content={t(
            'accounts.empty',
            'No channel connected yet. Connect WhatsApp, Telegram or SMS to start sending. It takes about two minutes.'
          )}
          action={connect}
        />
      ) : (
        <Grid.Root gap={4}>
          {[...data]
            .sort((a, b) => CHANNELS.indexOf(a.channel) - CHANNELS.indexOf(b.channel) || a.priority - b.priority)
            .map((account) => (
              <Grid.Item key={account.id} col={6} xs={12} direction="column" alignItems="stretch">
                <AccountCard
                  account={account}
                  rbac={rbac}
                  onEdit={() => {
                    focus.remember();
                    setWizard({ mode: 'edit', account });
                  }}
                  onChanged={reload}
                />
              </Grid.Item>
            ))}
        </Grid.Root>
      )}
      {wizard ? (
        <AccountWizard
          mode={wizard.mode}
          account={wizard.account}
          accounts={data || []}
          onClose={() => {
            setWizard(null);
            focus.restore();
          }}
          onSaved={reload}
        />
      ) : null}
    </SectionFrame>
  );
};

export default AccountsPage;
