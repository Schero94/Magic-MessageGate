import { Box, Button, Flex, Tabs, Typography } from '@strapi/design-system';
import { Information } from '@strapi/icons';

import { Notice } from '../../components/ui/Notice';
import { SectionCard } from '../../components/ui/SectionCard';
import { SectionTabsList } from '../../components/ui/SectionTabsList';
import { useT } from '../../hooks/useT';
import { channelLabels } from '../../utils/channels';
import { noteText } from '../../utils/composeNotes';
import { previewFor } from '../../utils/composition.mjs';
import { TemplatePreview } from './TemplatePreview';

/**
 * The message as each channel shows it, one tab per channel in the order
 * they are tried, with a sentence for everything that is different there.
 *
 * @param {object} props - Props.
 * @param {object} props.draft - Draft for all channels.
 * @param {string} props.channel - Open tab.
 * @param {(channel: string) => void} props.onChannel - Opens a tab.
 * @param {((channel: string) => void) | null} props.onOwnText - Adds a text of its own for the channel; null when that is not possible.
 * @returns {JSX.Element} Section.
 */
export const ComposePreview = ({ draft, channel, onChannel, onOwnText }) => {
  const t = useT();
  const labels = channelLabels(t);
  const title = t('editor.preview', 'Preview');
  if (!draft.channels.length)
    return (
      <SectionCard title={title}>
        <Typography textColor="neutral600">{t('compose.preview.none', 'Choose at least one channel.')}</Typography>
      </SectionCard>
    );
  const current = draft.channels.includes(channel) ? channel : draft.channels[0];
  const { template, notes, tooLong } = previewFor(draft, current);
  const sentences = notes.map((note) => noteText(t, note)).filter(Boolean);
  return (
    <SectionCard title={title} subtitle={t('compose.preview.subtitle', 'In the order the channels are tried.')}>
      <Tabs.Root value={current} onValueChange={onChannel} hasError={tooLong ? current : undefined}>
        <SectionTabsList
          value={current}
          label={t('compose.preview.channels', 'Preview by channel')}
          previousLabel={t('compose.preview.previous', 'Show previous channels')}
          nextLabel={t('compose.preview.next', 'Show more channels')}
        >
          {draft.channels.map((c) => (
            <Tabs.Trigger key={c} value={c}>
              {labels[c]}
            </Tabs.Trigger>
          ))}
        </SectionTabsList>
        <Tabs.Content value={current}>
          <Flex direction="column" alignItems="stretch" gap={4} paddingTop={4}>
            {tooLong ? (
              <Notice
                variant="danger"
                title={t('compose.preview.tooLong', 'Too long for {channel}', { channel: labels[current] })}
                action={
                  onOwnText && draft.message.texts?.[current] === undefined ? (
                    <Button variant="secondary" size="S" onClick={() => onOwnText(current)}>
                      {t('compose.preview.ownText', 'Write a shorter text for {channel}', {
                        channel: labels[current],
                      })}
                    </Button>
                  ) : null
                }
              >
                {t('compose.preview.tooLong.body', '{length} characters with everything that is added; {max} fit.', {
                  length: tooLong.length,
                  max: tooLong.max,
                })}
              </Notice>
            ) : null}
            <TemplatePreview draft={template} rcsFallback={false} />
            {sentences.length ? (
              <Flex
                tag="ul"
                direction="column"
                alignItems="stretch"
                gap={2}
                aria-label={t('compose.preview.notes', 'What is different on {channel}', { channel: labels[current] })}
              >
                {sentences.map((sentence) => (
                  <Flex tag="li" key={sentence} gap={2} alignItems="flex-start">
                    <Box paddingTop="0.2rem" shrink={0}>
                      <Information fill="neutral500" aria-hidden />
                    </Box>
                    <Typography variant="pi" textColor="neutral700">
                      {sentence}
                    </Typography>
                  </Flex>
                ))}
              </Flex>
            ) : null}
          </Flex>
        </Tabs.Content>
      </Tabs.Root>
    </SectionCard>
  );
};
