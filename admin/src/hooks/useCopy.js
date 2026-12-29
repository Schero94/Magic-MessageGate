import { useCallback } from 'react';
import { useClipboard, useNotification } from '@strapi/strapi/admin';

import { useT } from './useT';

/**
 * Copies a text and reports whether it worked.
 *
 * @returns {(text: string) => Promise<void>} Copy action.
 */
export function useCopy() {
  const t = useT();
  const { copy } = useClipboard();
  const { toggleNotification } = useNotification();
  return useCallback(
    async (text) => {
      const ok = await copy(text);
      toggleNotification({
        type: ok ? 'success' : 'warning',
        message: ok
          ? t('common.copied', 'Copied to the clipboard.')
          : t('common.copyFailed', 'Copying failed. Select the text and copy it by hand.'),
      });
    },
    [copy, t, toggleNotification]
  );
}
