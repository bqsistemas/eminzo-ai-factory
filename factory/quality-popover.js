// The Calidad popover of the dashboard header: an icon button that opens a dialog. Escape and a click outside close it. Plain
// DOM calls only, so a stub element can drive it in tests; the page decides what the dialog holds.

/**
 * Wires `button` to `pop`. `close` is the dialog's own close button, which takes the focus on open (the dialog is reachable
 * and operable from the keyboard, and Escape or the button returns the focus to where it came from). `onOpen` runs just
 * before it shows, so the content is current. Returns `{ open, close, isOpen }`.
 */
export function bindQualityPopover({ button, pop, close, doc, onOpen }) {
  const isOpen = () => !pop.hidden;

  function open() {
    if (isOpen()) return;
    onOpen?.();
    pop.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    (close ?? pop).focus();
  }

  function shut({ restoreFocus = true } = {}) {
    if (!isOpen()) return;
    pop.hidden = true;
    button.setAttribute('aria-expanded', 'false');
    if (restoreFocus) button.focus();
  }

  button.addEventListener('click', () => (isOpen() ? shut() : open()));
  close?.addEventListener('click', () => shut());
  doc.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !isOpen()) return;
    e.preventDefault(); // handled here: the drawer or the guide behind it stays as it is
    shut();
  });
  doc.addEventListener('click', (e) => {
    if (!isOpen() || pop.contains(e.target) || button.contains(e.target)) return;
    shut({ restoreFocus: false }); // the click already moved the focus where the person pointed
  });
  return { open, close: shut, isOpen };
}
