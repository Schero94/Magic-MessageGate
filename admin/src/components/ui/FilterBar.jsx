import { useState } from 'react';
import { Box, Button, Field, Grid, SingleSelect, SingleSelectOption, TextInput } from '@strapi/design-system';
import { Filter, Search } from '@strapi/icons';
import { useTheme } from 'styled-components';

import { useMediaQuery } from '../../hooks/useMediaQuery';
import { useT } from '../../hooks/useT';

/**
 * One select of a filter bar.
 *
 * @param {{ name: string, label: string, value: string, options: Array<[string, string]>, onChange: (value: string) => void, col?: number }} props - Props; `col` is the desktop width in grid columns.
 * @returns {JSX.Element} Grid item.
 */
export const FilterSelect = ({ name, label, value, options, onChange, col = 4 }) => (
  <Grid.Item col={col} s={6} xs={12} direction="column" alignItems="stretch">
    <Field.Root name={name}>
      <Field.Label>{label}</Field.Label>
      <SingleSelect value={value} onChange={(next) => onChange(String(next))}>
        {options.map(([key, text]) => (
          <SingleSelectOption key={key} value={key}>
            {text}
          </SingleSelectOption>
        ))}
      </SingleSelect>
    </Field.Root>
  </Grid.Item>
);

/**
 * Filter bar of a list: a phone number search and, optionally,
 * `FilterSelect` children. Below the medium breakpoint the selects stay
 * folded until they are asked for, so the list stays in view; the button
 * says how many of them are active.
 *
 * @param {{ phone: string, onPhone: (value: string) => void, label?: string, hint?: string, active?: number, searchCol?: number, children?: import('react').ReactNode }} props - `phone` is the number the list is filtered by, `onPhone` gets a new one on Enter and an empty string once the field is cleared, `active` is the number of selects that filter.
 * @returns {JSX.Element} Filter bar.
 */
export const FilterBar = ({ phone, onPhone, label, hint, active = 0, searchCol = 4, children }) => {
  const t = useT();
  const roomy = useMediaQuery(useTheme().breakpoints.medium);
  const [expanded, setExpanded] = useState(false);
  const [typed, setTyped] = useState(phone);
  const [applied, setApplied] = useState(phone);
  // The filter changed elsewhere (back button, "Reset filters"): show the number that applies now.
  if (applied !== phone) {
    setApplied(phone);
    setTyped(phone);
  }
  const apply = (value) => {
    if (value !== phone) onPhone(value);
  };

  return (
    <Box background="neutral0" hasRadius shadow="filterShadow" padding={4}>
      <Grid.Root gap={4}>
        <Grid.Item col={searchCol} s={searchCol === 12 ? 12 : 6} xs={12} direction="column" alignItems="stretch">
          <form
            role="search"
            style={{ width: '100%' }}
            onSubmit={(event) => {
              event.preventDefault();
              apply(typed.trim());
            }}
          >
            <Field.Root name="phone" hint={hint}>
              <Field.Label>{label || t('filter.phone', 'Phone number')}</Field.Label>
              <TextInput
                type="search"
                value={typed}
                startAction={<Search aria-hidden />}
                placeholder={t('filter.phonePlaceholder', '+49 151 …, then Enter')}
                onChange={(event) => {
                  setTyped(event.target.value);
                  if (!event.target.value) apply('');
                }}
              />
              <Field.Hint />
            </Field.Root>
          </form>
        </Grid.Item>
        {roomy || !children ? null : (
          <Grid.Item col={12} xs={12} direction="column" alignItems="stretch">
            <Button
              variant="tertiary"
              startIcon={<Filter />}
              aria-expanded={expanded}
              onClick={() => setExpanded((open) => !open)}
            >
              {expanded
                ? t('filter.less', 'Fewer filters')
                : t('filter.more', '{count, plural, =0 {More filters} other {More filters (# active)}}', {
                    count: active,
                  })}
            </Button>
          </Grid.Item>
        )}
        {roomy || expanded ? children : null}
      </Grid.Root>
    </Box>
  );
};
