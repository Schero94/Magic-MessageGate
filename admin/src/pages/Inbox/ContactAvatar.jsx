import { Flex, Typography } from '@strapi/design-system';

import { avatarText } from '../../utils/chat.mjs';

/** Tones without a meaning: green and red would read as a state. */
const TONES = ['primary', 'secondary', 'alternative', 'neutral'];

/**
 * Round sign for a contact. Contacts have no names or pictures here, so the
 * end of the number and a fixed colour per contact tell them apart. It only
 * repeats the name next to it, so it is hidden from screen readers.
 *
 * @param {{ id: string | null, name: string | null }} props - Contact id and its number or username.
 * @returns {JSX.Element} Avatar.
 */
export const ContactAvatar = ({ id, name }) => {
  const sum = [...String(id || '')].reduce((n, char) => n + char.charCodeAt(0), 0);
  const tone = TONES[sum % TONES.length];
  return (
    <Flex
      aria-hidden
      justifyContent="center"
      alignItems="center"
      shrink={0}
      width="4rem"
      height="4rem"
      borderRadius="50%"
      background={`${tone}100`}
      borderColor={`${tone}200`}
    >
      <Typography variant="omega" fontWeight="bold" textColor={`${tone}700`}>
        {avatarText(name)}
      </Typography>
    </Flex>
  );
};
