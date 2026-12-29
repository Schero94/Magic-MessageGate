import { Box, Flex, Grid, Table, Tbody, Td, Th, Thead, Tr, Typography } from '@strapi/design-system';
import { useIntl } from 'react-intl';
import styled, { useTheme } from 'styled-components';

import { Wrap } from '../../components/ui/CardList';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { useT } from '../../hooks/useT';
import { formatRate } from '../../utils/format.mjs';

/**
 * @param {number | null | undefined} percent - Percentage from the server.
 * @returns {number | null} Ratio for `formatRate`.
 */
export const ratio = (percent) => (typeof percent === 'number' ? percent / 100 : null);

/** Row of the narrow layout; a line separates it from the next one. */
const Row = styled(Box)`
  & + & {
    border-top: 1px solid ${({ theme }) => theme.colors.neutral150};
  }
`;

/**
 * Rate with a bar.
 *
 * @param {{ rate: number | null | undefined }} props - Rate in percent.
 * @returns {JSX.Element} Percentage and bar.
 */
const Rate = ({ rate }) => {
  const { locale } = useIntl();
  return (
    <Flex direction="column" alignItems="stretch" gap={1} minWidth="9rem" width="100%">
      <Typography textColor="neutral800">{formatRate(ratio(rate), locale)}</Typography>
      {typeof rate === 'number' ? (
        // Decorative bar; the percentage above is the accessible value.
        <Box background="neutral150" hasRadius height="0.6rem" width="100%" overflow="hidden" aria-hidden>
          <Box background="success500" height="100%" width={`${Math.max(0, Math.min(100, rate))}%`} />
        </Box>
      ) : null}
    </Flex>
  );
};

/**
 * @param {{ name: string, note?: string | null }} props - Row name and its second line.
 * @returns {JSX.Element} Name.
 */
const Name = ({ name, note }) => (
  <Flex direction="column" alignItems="flex-start" minWidth={0}>
    <Wrap fontWeight="semiBold" textColor="neutral800">
      {name}
    </Wrap>
    {note ? (
      <Typography variant="pi" textColor="neutral600">
        {note}
      </Typography>
    ) : null}
  </Flex>
);

/**
 * Messages and rates per channel or template: a table from the large
 * breakpoint, stacked rows with the same values below it.
 *
 * @param {object} props - Props.
 * @param {string} props.label - Accessible name of the stacked list.
 * @param {string} props.nameLabel - Header of the first column.
 * @param {Array<{ name: string, note?: string | null, total: number, failed: number, deliveryRate: number | null, readRate: number | null, replyRate?: number | null }>} props.rows - Rows.
 * @returns {JSX.Element} Table or list.
 */
export const RateTable = ({ label, nameLabel, rows }) => {
  const t = useT();
  const { formatNumber } = useIntl();
  const wide = useMediaQuery(useTheme().breakpoints.large);
  const columns = [
    {
      key: 'total',
      label: t('analytics.col.total', 'Messages'),
      cell: (row) => <Typography textColor="neutral800">{formatNumber(row.total)}</Typography>,
    },
    {
      key: 'delivery',
      label: t('analytics.col.delivery', 'Delivered'),
      cell: (row) => <Rate rate={row.deliveryRate} />,
    },
    { key: 'read', label: t('analytics.col.read', 'Read'), cell: (row) => <Rate rate={row.readRate} /> },
    { key: 'replied', label: t('analytics.col.replied', 'Replied'), cell: (row) => <Rate rate={row.replyRate} /> },
    {
      key: 'failed',
      label: t('analytics.col.failed', 'Failed'),
      cell: (row) => (
        <Typography textColor={row.failed ? 'danger600' : 'neutral800'}>{formatNumber(row.failed)}</Typography>
      ),
    },
  ];

  if (!wide)
    return (
      <Box tag="ul" aria-label={label}>
        {rows.map((row) => (
          <Row tag="li" key={row.name} paddingTop={4} paddingBottom={4}>
            <Name name={row.name} note={row.note} />
            <Box paddingTop={3}>
              <Grid.Root gap={4}>
                {columns.map((column) => (
                  <Grid.Item key={column.key} col={4} s={4} xs={6} direction="column" alignItems="stretch">
                    <Typography variant="pi" textColor="neutral600">
                      {column.label}
                    </Typography>
                    {column.cell(row)}
                  </Grid.Item>
                ))}
              </Grid.Root>
            </Box>
          </Row>
        ))}
      </Box>
    );

  return (
    <Table colCount={6} rowCount={rows.length + 1}>
      <Thead>
        <Tr>
          <Th>
            <Typography variant="sigma">{nameLabel}</Typography>
          </Th>
          {columns.map((column) => (
            <Th key={column.key}>
              <Typography variant="sigma">{column.label}</Typography>
            </Th>
          ))}
        </Tr>
      </Thead>
      <Tbody>
        {rows.map((row) => (
          <Tr key={row.name}>
            <Td>
              <Name name={row.name} note={row.note} />
            </Td>
            {columns.map((column) => (
              <Td key={column.key}>{column.cell(row)}</Td>
            ))}
          </Tr>
        ))}
      </Tbody>
    </Table>
  );
};
