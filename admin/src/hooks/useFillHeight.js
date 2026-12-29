import { useLayoutEffect, useState } from 'react';

/**
 * Height from the top edge of an element to the bottom of the window, for
 * panels that scroll inside (chats). It is measured, because Strapi shows
 * banners and a mobile top bar above the page.
 *
 * @param {import('react').RefObject<HTMLElement>} ref - Element that gets the height.
 * @returns {string | undefined} CSS height, undefined until measured.
 */
export function useFillHeight(ref) {
  const [top, setTop] = useState(null);

  useLayoutEffect(() => {
    const measure = () => {
      const el = ref.current;
      if (!el) return;
      let scrolled = window.scrollY || 0;
      for (let node = el.parentElement; node && node !== document.documentElement; node = node.parentElement)
        scrolled += node === document.body ? 0 : node.scrollTop;
      setTop(Math.round(el.getBoundingClientRect().top + scrolled));
    };
    measure();
    window.addEventListener('resize', measure);
    // Content above the panel can appear later (banners, the tab strip on small screens).
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(document.body);
    if (ref.current?.parentElement?.parentElement) observer?.observe(ref.current.parentElement.parentElement);
    return () => {
      window.removeEventListener('resize', measure);
      observer?.disconnect();
    };
  }, [ref]);

  return top === null ? undefined : `calc(100dvh - ${top}px)`;
}
