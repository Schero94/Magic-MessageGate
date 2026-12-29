import { useCallback, useState } from 'react';
import { Button, Flex } from '@strapi/design-system';
import { ListSearch, User } from '@strapi/icons';
import { Pagination, useQueryParams } from '@strapi/strapi/admin';

import { FilterBar } from '../../components/ui/FilterBar';
import { SectionFrame } from '../../components/ui/SectionFrame';
import { EmptyState, ErrorState, LoadingState } from '../../components/ui/States';
import { useApi } from '../../hooks/useApi';
import { useLoad } from '../../hooks/useLoad';
import { useReturnFocus } from '../../hooks/useReturnFocus';
import { useT } from '../../hooks/useT';
import { phoneFilter } from '../../utils/contacts.mjs';
import { ContactDetailModal } from './ContactDetailModal';
import { ContactList } from './ContactList';
import { LookupModal } from './LookupModal';

/**
 * Contacts: who can be reached on which channel, consent and last activity.
 *
 * @returns {JSX.Element} Contacts section.
 */
export const ContactsPage = () => {
  const t = useT();
  const focus = useReturnFocus();
  const api = useApi();
  const [{ query }, setQuery] = useQueryParams({ page: 1, pageSize: 25 });
  const [openId, setOpenId] = useState(null);
  const [lookupOpen, setLookupOpen] = useState(false);
  const page = Number(query.page) || 1;
  const pageSize = Number(query.pageSize) || 25;
  const phone = phoneFilter(query.phone);

  const loader = useCallback(
    () => api.get('/contacts', { page, pageSize, ...(phone ? { phone } : {}) }),
    [api, page, pageSize, phone]
  );
  const { data, error, isLoading, reload } = useLoad(loader);
  const results = data?.results || [];

  const lookupButton = (
    <Button
      startIcon={<ListSearch />}
      onClick={() => {
        focus.remember();
        setLookupOpen(true);
      }}
    >
      {t('contacts.lookup', 'Check a number')}
    </Button>
  );

  return (
    <SectionFrame
      title={t('contacts.title', 'Contacts')}
      subtitle={t(
        'contacts.subtitle',
        'Phone numbers and WhatsApp users MessageGate knows, with consent per channel and whether they are on WhatsApp.'
      )}
      busy={isLoading}
      primaryAction={lookupButton}
    >
      <FilterBar
        phone={phone}
        onPhone={(value) => setQuery({ phone: value || undefined, page: 1 })}
        label={t('contacts.search', 'Find by phone number')}
        hint={t('contacts.search.hint', 'Numbers are stored encrypted, so search needs the full number.')}
        searchCol={12}
      />

      {error && !data ? (
        <ErrorState error={error} onRetry={reload} />
      ) : !data ? (
        <LoadingState />
      ) : results.length === 0 ? (
        <EmptyState
          icon={<User width="6.4rem" height="6.4rem" aria-hidden />}
          content={
            phone
              ? t('contacts.empty.search', 'No contact has this number. Check it to see whether it can be reached.')
              : t(
                  'contacts.empty',
                  'No contacts yet. They are created on the first message, by consent from your app, or when you check a number.'
                )
          }
          action={lookupButton}
        />
      ) : (
        <Flex direction="column" alignItems="stretch" gap={4}>
          <ContactList
            contacts={results}
            onOpen={(id) => {
              focus.remember();
              setOpenId(id);
            }}
          />
          <Pagination.Root pageCount={data.pagination.pageCount} total={data.pagination.total} defaultPageSize={25}>
            <Pagination.PageSize />
            <Pagination.Links />
          </Pagination.Root>
        </Flex>
      )}

      {openId ? (
        <ContactDetailModal
          id={openId}
          onClose={() => {
            setOpenId(null);
            focus.restore();
          }}
          onChanged={reload}
        />
      ) : null}
      {lookupOpen ? (
        <LookupModal
          onClose={() => {
            setLookupOpen(false);
            focus.restore();
          }}
          onOpenContact={(id) => {
            setLookupOpen(false);
            setOpenId(id);
          }}
          onChanged={reload}
        />
      ) : null}
    </SectionFrame>
  );
};

export default ContactsPage;
