import { MenuItem, SimpleMenu } from '@strapi/design-system';
import { Plus } from '@strapi/icons';

import { useT } from '../../hooks/useT';
import { COMMON_VARIABLES } from '../../utils/starters.mjs';

/**
 * Menu that inserts a variable at the cursor: the ones already used, common
 * ones with an example value, or a new one.
 *
 * @param {{ used: string[], positional: boolean, onInsert: (name: string | null, example?: string) => void }} props - Names in the content, variable style and handler (`null` asks for the next free name).
 * @returns {JSX.Element} Menu.
 */
export const InsertVariable = ({ used, positional, onInsert }) => {
  const t = useT();
  const common = positional ? [] : COMMON_VARIABLES.filter((v) => !used.includes(v.name));
  return (
    <SimpleMenu
      label={t('editor.insertVariable', 'Insert variable')}
      variant="tertiary"
      size="S"
      startIcon={<Plus />}
      popoverPlacement="bottom-end"
    >
      {used.map((name) => (
        <MenuItem key={name} onSelect={() => onInsert(name)}>{`{{${name}}}`}</MenuItem>
      ))}
      {common.map((v) => (
        <MenuItem key={v.name} onSelect={() => onInsert(v.name, v.example)}>
          {`{{${v.name}}}`}
        </MenuItem>
      ))}
      <MenuItem startIcon={<Plus />} onSelect={() => onInsert(null)}>
        {t('editor.insertVariable.new', 'New variable')}
      </MenuItem>
    </SimpleMenu>
  );
};
