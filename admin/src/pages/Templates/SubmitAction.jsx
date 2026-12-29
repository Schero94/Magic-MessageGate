import { useState } from 'react';
import { Button, Dialog, Field, Flex, SingleSelect, SingleSelectOption } from '@strapi/design-system';
import { ConfirmDialog } from '@strapi/strapi/admin';

/**
 * Texts of "Submit to Meta", the same for an account at Meta and at Twilio:
 * Meta decides in both cases.
 *
 * @param {(id: string, def: string) => string} t - Translator.
 * @param {boolean} several - More than one provider keeps a copy.
 * @returns {{ trigger: string, title: string, body: string, confirm: string, account: string }} Labels.
 */
export const metaReviewLabels = (t, several) => ({
  trigger: t('editor.submit', 'Submit to Meta'),
  title: t('editor.submit.title', 'Submit this template to Meta for review?'),
  body: several
    ? t(
        'editor.submit.body.several',
        'Meta usually decides within minutes, sometimes up to 24 hours. Each provider keeps its own copy, so submit the template once for each. One can then take over when another fails.'
      )
    : t(
        'editor.submit.body',
        'Meta usually decides within minutes, sometimes up to 24 hours. The status updates here by itself.'
      ),
  confirm: t('editor.submit.confirm', 'Submit'),
  account: t('editor.submit.account', 'WhatsApp account'),
});

/**
 * Texts of "Create on Twilio" for an RCS card.
 *
 * @param {(id: string, def: string) => string} t - Translator.
 * @returns {{ trigger: string, title: string, body: string, confirm: string, account: string }} Labels.
 */
export const twilioCardLabels = (t) => ({
  trigger: t('editor.createTwilio', 'Create on Twilio'),
  title: t('editor.createTwilio.title', 'Create this card as a Twilio Content template?'),
  body: t(
    'editor.createTwilio.body',
    'Twilio stores the rich card and a text version for phones without RCS. The template can be sent right after.'
  ),
  confirm: t('editor.createTwilio.confirm', 'Create'),
  account: t('editor.createTwilio.account', 'Twilio account'),
});

/**
 * Header action that hands a saved template to its provider: "Submit to
 * Meta" for WhatsApp, "Create on Twilio" for RCS rich cards. Opens a dialog
 * with the account choice (shown when there is more than one) and keeps it
 * open while the request runs and after an error.
 *
 * @param {object} props - Props.
 * @param {object[]} props.accounts - Accounts that can take the template; the first default one is preselected.
 * @param {boolean} props.disabled - Disabled (unsaved changes).
 * @param {JSX.Element} props.icon - Trigger icon.
 * @param {'S' | 'M'} [props.size] - Trigger size.
 * @param {{ trigger: string, title: string, body: string, confirm: string, account: string }} props.labels - Translated texts.
 * @param {(accountId: string) => Promise<void>} props.onSubmit - Runs the request; throws to keep the dialog open.
 * @returns {JSX.Element} Trigger and dialog.
 */
export const SubmitAction = ({ accounts, disabled, icon, size = 'M', labels, onSubmit }) => {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [chosen, setChosen] = useState(null);
  // The list changes when a copy was handed in: then the next one is preselected.
  const accountId = (accounts.find((a) => a.id === chosen) || accounts.find((a) => a.isDefault) || accounts[0])?.id;
  const run = async () => {
    setBusy(true);
    try {
      await onSubmit(accountId);
      setOpen(false);
    } catch {
      // notified
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog.Root open={open} onOpenChange={(next) => !busy && setOpen(next)}>
      <Dialog.Trigger>
        <Button variant="secondary" size={size} startIcon={icon} disabled={disabled}>
          {labels.trigger}
        </Button>
      </Dialog.Trigger>
      <ConfirmDialog
        title={labels.title}
        variant="default"
        endAction={
          <Button fullWidth onClick={run} loading={busy} disabled={!accountId}>
            {labels.confirm}
          </Button>
        }
      >
        <Flex direction="column" alignItems="stretch" gap={4}>
          <Dialog.Description>{labels.body}</Dialog.Description>
          {accounts.length > 1 ? (
            <Field.Root name="accountId">
              <Field.Label>{labels.account}</Field.Label>
              <SingleSelect value={accountId} onChange={setChosen}>
                {accounts.map((a) => (
                  <SingleSelectOption key={a.id} value={a.id}>
                    {a.name}
                  </SingleSelectOption>
                ))}
              </SingleSelect>
            </Field.Root>
          ) : null}
        </Flex>
      </ConfirmDialog>
    </Dialog.Root>
  );
};
