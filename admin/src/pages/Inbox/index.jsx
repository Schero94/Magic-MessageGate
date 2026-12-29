import { useRef } from 'react';
import { Box, Flex, Typography, VisuallyHidden } from '@strapi/design-system';
import { Message } from '@strapi/icons';
import { useParams } from 'react-router-dom';
import { useTheme } from 'styled-components';

import { useFillHeight } from '../../hooks/useFillHeight';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { useT } from '../../hooks/useT';
import { Chat } from './Chat';
import { ConversationList } from './ConversationList';

/**
 * Inbox as a messenger: the conversations on the left, the open one on the
 * right. Below the DS large breakpoint one of them fills the page, `inbox`
 * the list and `inbox/:contactId` the chat. Access is gated by
 * `rbac.inbound.read` in App; writing needs `rbac.messages.send` and "Mark
 * as done" needs `rbac.inbound.manage`.
 *
 * @returns {JSX.Element} Inbox section.
 */
export const InboxPage = () => {
  const t = useT();
  const { contactId } = useParams();
  const wide = useMediaQuery(useTheme().breakpoints.large);
  const panel = useRef(null);
  const height = useFillHeight(panel);
  // Unsent texts survive switching between conversations.
  const drafts = useRef(new Map());

  return (
    <Box
      ref={panel}
      paddingLeft={{ initial: 4, medium: 6, large: 10 }}
      paddingRight={{ initial: 4, medium: 6, large: 10 }}
      paddingTop={4}
      paddingBottom={{ initial: 4, large: 6 }}
      minHeight="42rem"
      style={{ height }}
    >
      <VisuallyHidden>
        <h1>{t('inbox.title', 'Inbox')}</h1>
      </VisuallyHidden>
      <Flex alignItems="stretch" height="100%" background="neutral0" hasRadius shadow="tableShadow" overflow="hidden">
        {wide || !contactId ? (
          <Box
            width={wide ? '36rem' : '100%'}
            shrink={0}
            height="100%"
            borderColor="neutral150"
            borderStyle={wide ? 'none solid none none' : 'none'}
            borderWidth="1px"
          >
            <ConversationList />
          </Box>
        ) : null}
        {contactId ? (
          // The key resets the scroll position and the text field when another contact opens.
          <Chat key={contactId} contactId={contactId} wide={wide} drafts={drafts} />
        ) : wide ? (
          <Flex direction="column" justifyContent="center" gap={4} flex="1 1 0" minWidth={0} padding={6}>
            <Message width="6.4rem" height="6.4rem" fill="neutral300" aria-hidden />
            <Typography textColor="neutral600">
              {t('chat.choose', 'Choose a conversation to read and answer it.')}
            </Typography>
          </Flex>
        ) : null}
      </Flex>
    </Box>
  );
};

export default InboxPage;
