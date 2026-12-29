import { Box, Button, Field, Flex, Grid, SingleSelect, SingleSelectOption, Typography } from '@strapi/design-system';
import { BackButton, Layouts, Page } from '@strapi/strapi/admin';
import { useIntl } from 'react-intl';
import { useSearchParams } from 'react-router-dom';

import { Wrap } from '../../components/ui/CardList';
import { useT } from '../../hooks/useT';
import { PLUGIN_ID } from '../../pluginId';
import { CHANNELS, channelLabels } from '../../utils/channels';
import { languageLabel } from '../../utils/languages.mjs';
import { STARTER_KEYS, STARTER_LANGUAGES, starterText } from '../../utils/starters.mjs';

/**
 * Names of the starter templates; also the name of the new template.
 *
 * @param {(id: string, def: string) => string} t - Translator.
 * @returns {Record<string, string>} Names by starter key.
 */
export const starterNames = (t) => ({
  order_shipped: t('starter.order_shipped', 'Order shipped'),
  appointment_reminder: t('starter.appointment_reminder', 'Appointment reminder'),
  payment_reminder: t('starter.payment_reminder', 'Payment reminder'),
  pickup_ready: t('starter.pickup_ready', 'Ready for pickup'),
  feedback_request: t('starter.feedback_request', 'Feedback request'),
});

/**
 * @param {{ title: string, text: string, action: string, label: string, onUse: () => void }} props - Card texts and handler.
 * @returns {JSX.Element} Starter card.
 */
const StarterCard = ({ title, text, action, label, onUse }) => (
  <Grid.Item col={4} s={6} xs={12} tag="li" direction="column" alignItems="stretch">
    <Flex
      direction="column"
      alignItems="stretch"
      justifyContent="space-between"
      gap={4}
      background="neutral0"
      hasRadius
      shadow="tableShadow"
      padding={6}
      height="100%"
    >
      <Flex direction="column" alignItems="flex-start" gap={2} minWidth={0}>
        <Typography variant="delta" tag="h2">
          {title}
        </Typography>
        <Wrap textColor="neutral600">{text}</Wrap>
      </Flex>
      <Box>
        <Button variant="secondary" aria-label={label} onClick={onUse}>
          {action}
        </Button>
      </Box>
    </Flex>
  </Grid.Item>
);

/**
 * First step of a new template: all channels or a single one, language and a
 * ready text to start from, or an empty template. The choice goes into the URL, so "Back" in
 * the editor returns here (channel and language replace the history entry).
 *
 * @param {{ channel: string, language: string }} props - Current choice; `all` is one template for every channel.
 * @returns {JSX.Element} Picker page.
 */
export const StarterPicker = ({ channel, language }) => {
  const t = useT();
  const [, setParams] = useSearchParams();
  const onChoose = (patch) => setParams({ channel, language, ...patch }, { replace: !patch.starter });
  const { locale } = useIntl();
  const channels = channelLabels(t);
  const names = starterNames(t);
  const title = t('editor.newTitle', 'New template');
  return (
    <>
      <Page.Title>{`${title} | MessageGate`}</Page.Title>
      <Layouts.Header
        navigationAction={<BackButton fallback={`/plugins/${PLUGIN_ID}/templates`} />}
        title={title}
        subtitle={t('starter.subtitle', 'Start with a ready text and adapt it, or with an empty template.')}
      />
      <Layouts.Content>
        <Flex direction="column" alignItems="stretch" gap={6}>
          <Box background="neutral0" hasRadius shadow="filterShadow" padding={4}>
            <Grid.Root gap={4}>
              <Grid.Item col={4} s={6} xs={12} direction="column" alignItems="stretch">
                <Field.Root
                  name="channel"
                  hint={
                    channel === 'all'
                      ? t(
                          'starter.channel.all.hint',
                          'Written once. Sending uses the first channel that reaches the contact.'
                        )
                      : t('starter.channel.one.hint', 'For wording that only this channel gets.')
                  }
                >
                  <Field.Label>{t('editor.channel', 'Channel')}</Field.Label>
                  <SingleSelect value={channel} onChange={(value) => onChoose({ channel: String(value) })}>
                    <SingleSelectOption value="all">
                      {t('messages.filter.allChannels', 'All channels')}
                    </SingleSelectOption>
                    {CHANNELS.map((c) => (
                      <SingleSelectOption key={c} value={c}>
                        {channels[c]}
                      </SingleSelectOption>
                    ))}
                  </SingleSelect>
                  <Field.Hint />
                </Field.Root>
              </Grid.Item>
              <Grid.Item col={4} s={6} xs={12} direction="column" alignItems="stretch">
                <Field.Root name="language">
                  <Field.Label>{t('starter.language', 'Language of the text')}</Field.Label>
                  <SingleSelect value={language} onChange={(value) => onChoose({ language: String(value) })}>
                    {STARTER_LANGUAGES.map((code) => (
                      <SingleSelectOption key={code} value={code}>
                        {languageLabel(code, locale)}
                      </SingleSelectOption>
                    ))}
                  </SingleSelect>
                </Field.Root>
              </Grid.Item>
            </Grid.Root>
          </Box>
          <Grid.Root gap={4} tag="ul">
            <StarterCard
              title={t('starter.blank', 'Empty template')}
              text={t('starter.blank.text', 'Write the message from scratch, in any language.')}
              action={t('starter.blank.use', 'Start empty')}
              label={t('starter.blank.use', 'Start empty')}
              onUse={() => onChoose({ starter: 'blank' })}
            />
            {STARTER_KEYS.map((key) => (
              <StarterCard
                key={key}
                title={names[key]}
                text={starterText(key, language)}
                action={t('starter.use', 'Use this text')}
                label={t('starter.useNamed', 'Use {name}', { name: names[key] })}
                onUse={() => onChoose({ starter: key })}
              />
            ))}
          </Grid.Root>
        </Flex>
      </Layouts.Content>
    </>
  );
};
