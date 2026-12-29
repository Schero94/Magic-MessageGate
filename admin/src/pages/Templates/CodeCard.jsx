import { Box, Button, Flex, Typography } from '@strapi/design-system';
import { Duplicate } from '@strapi/icons';
import styled from 'styled-components';

import { SectionCard } from '../../components/ui/SectionCard';
import { useCopy } from '../../hooks/useCopy';
import { useT } from '../../hooks/useT';
import { curlSnippet, serviceSnippet } from '../../utils/snippets.mjs';

/** Code keeps its lines and scrolls inside its own box; focusable for keyboard scrolling. */
const Pre = styled(Box)`
  margin: 0;
  overflow-x: auto;
  font-family: monospace;
  font-size: ${({ theme }) => theme.fontSizes[1]};
  line-height: ${({ theme }) => theme.lineHeights[4]};

  &:focus-visible {
    outline: none;
    box-shadow: ${({ theme }) => theme.shadows.focus};
  }
`;

/**
 * @param {{ title: string, code: string }} props - Heading and code.
 * @returns {JSX.Element} Code sample with a copy button.
 */
const Sample = ({ title, code }) => {
  const t = useT();
  const copy = useCopy();
  return (
    <Flex direction="column" alignItems="stretch" gap={2} minWidth={0}>
      <Flex justifyContent="space-between" alignItems="center" gap={2} wrap="wrap">
        <Typography variant="sigma" textColor="neutral600" tag="h3">
          {title}
        </Typography>
        <Button
          variant="tertiary"
          size="S"
          startIcon={<Duplicate />}
          aria-label={t('common.copyLabel', 'Copy {label}', { label: title })}
          onClick={() => copy(code)}
        >
          {t('common.copy', 'Copy')}
        </Button>
      </Flex>
      <Pre tag="pre" background="neutral100" color="neutral800" hasRadius padding={4} tabIndex={0} aria-label={title}>
        <code>{code}</code>
      </Pre>
    </Flex>
  );
};

/**
 * How to send the saved template from the project and over HTTP, with its
 * key, language and example values filled in.
 *
 * @param {{ template: object, sendUrl?: string }} props - Saved template and send address (a path when `server.url` is not set).
 * @returns {JSX.Element} Section.
 */
export const CodeCard = ({ template, sendUrl }) => {
  const t = useT();
  const url = new URL(
    sendUrl || '/api/magic-messagegate/messages',
    window.strapi?.backendURL || window.location.origin
  ).toString();
  return (
    <SectionCard
      title={t('editor.code', 'Send it from code')}
      subtitle={t(
        'editor.code.subtitle',
        'The same message with the example values. The HTTP call needs an API token with the permission to send messages.'
      )}
    >
      <Sample title={t('editor.code.service', 'In your Strapi project')} code={serviceSnippet(template)} />
      <Sample title={t('editor.code.http', 'From another service')} code={curlSnippet(template, url)} />
    </SectionCard>
  );
};
