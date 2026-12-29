/**
 * Offers a text as a file download.
 *
 * @param {string} text - File content.
 * @param {string} name - File name.
 * @param {string} type - Media type.
 * @returns {void}
 * @sideeffect Clicks a temporary link; the object URL is released afterwards.
 */
export function downloadText(text, name, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
