import { Box, Flex, Typography } from '@strapi/design-system';
import styled from 'styled-components';

/** Text that wraps inside its cell or card instead of widening the page. */
export const Wrap = styled(Typography)`
  white-space: normal;
  overflow-wrap: anywhere;
`;

/** Plain list of cards that replaces a table below the large breakpoint. */
const List = styled(Flex)`
  margin: 0;
  padding: 0;
  list-style: none;
`;

/**
 * @param {{ label: string, children: import('react').ReactNode }} props - Accessible name and cards.
 * @returns {JSX.Element} List.
 */
export const CardList = ({ label, children }) => (
  <List tag="ul" direction="column" alignItems="stretch" gap={3} aria-label={label}>
    {children}
  </List>
);

/**
 * @param {{ children: import('react').ReactNode }} props - Card content, stacked.
 * @returns {JSX.Element} List item.
 */
export const CardItem = ({ children }) => (
  <Box tag="li" background="neutral0" hasRadius shadow="tableShadow" padding={4} minWidth={0}>
    <Flex direction="column" alignItems="stretch" gap={3} minWidth={0}>
      {children}
    </Flex>
  </Box>
);
