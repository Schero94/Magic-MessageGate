import { richParts } from '../../utils/templatePreview.mjs';

/**
 * CSS of a formatted passage.
 *
 * @param {{bold?: boolean, italic?: boolean, struck?: boolean, code?: boolean}} part - Passage.
 * @returns {object} Inline style.
 */
export const passageStyle = ({ bold, italic, struck, code }) => ({
  ...(bold ? { fontWeight: 600 } : {}),
  ...(italic ? { fontStyle: 'italic' } : {}),
  ...(struck ? { textDecoration: 'line-through' } : {}),
  ...(code ? { fontFamily: 'monospace' } : {}),
});

/**
 * Text of a logged message as the recipient sees it: `*bold*` on WhatsApp is
 * bold. The log keeps the other channels as plain text.
 *
 * @param {{ text: string, channel: string }} props - Logged text and its channel.
 * @returns {JSX.Element} Text.
 */
export const FormattedText = ({ text, channel }) =>
  channel === 'whatsapp' ? (
    <>
      {richParts(text, channel).map((passage, i) => (
        <span key={i} style={passageStyle(passage)}>
          {passage.text}
        </span>
      ))}
    </>
  ) : (
    <>{text}</>
  );
