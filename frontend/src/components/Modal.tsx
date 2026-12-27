import { useCallback, useEffect, useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react';

/**
 * Shared modal dialog (QA-5): one place for dialog semantics, keyboard focus trapping and focus restoration.
 *
 * - role="dialog", aria-modal and an accessible name (aria-labelledby) on the panel.
 * - On open, focus moves into the dialog: `initialFocus`, else an element that already took focus (autoFocus),
 *   else the first focusable control, else the panel itself.
 * - Tab and Shift+Tab cycle inside the dialog; focus that escapes (for example a click on the backdrop) is
 *   pulled back in.
 * - Escape and a backdrop click call onClose, unless `dismissible` is false (while a request is in flight). A press
 *   that starts inside the panel (e.g. selecting text) and ends on the backdrop does not close it.
 * - On close, focus returns to the element that had it before the dialog opened (the button that opened it),
 *   unless the user has already moved focus somewhere else.
 * - Nested dialogs: only the innermost one traps keys and focus.
 */

const FOCUSABLE = [
  'a[href]',
  'area[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'iframe',
  'audio[controls]',
  'video[controls]',
  '[contenteditable]:not([contenteditable="false"])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

export function focusableWithin(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (el) => !el.hasAttribute('inert') && !el.closest('[inert]') && el.getAttribute('aria-hidden') !== 'true' && el.tabIndex >= 0
  );
}

interface FocusTrapOptions {
  /** Called on Escape. */
  onEscape?: () => void;
  initialFocus?: RefObject<HTMLElement>;
}

/**
 * Active traps, innermost last. Only the innermost trap handles keys and stray focus, so a dialog opened from
 * inside another dialog (for example a confirmation) does not fight its parent.
 */
const trapStack: object[] = [];

/** Traps keyboard focus inside `containerRef` while `active`, and restores the previous focus afterwards. */
export function useFocusTrap(containerRef: RefObject<HTMLElement>, active: boolean, { onEscape, initialFocus }: FocusTrapOptions = {}) {
  const onEscapeRef = useRef(onEscape);
  onEscapeRef.current = onEscape;
  const activeRef = useRef(active);
  activeRef.current = active;

  // Remember the opener while rendering the activation, before children commit: a child with autoFocus takes
  // focus during the commit, i.e. before this hook's layout effect can see the opener.
  const openerRef = useRef<HTMLElement | null>(null);
  const wasActiveRef = useRef(false);
  if (active && !wasActiveRef.current) {
    openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  }
  wasActiveRef.current = active;

  useLayoutEffect(() => {
    if (!active) return;
    const container = containerRef.current;
    if (!container) return;
    const opener = openerRef.current;
    const token = {};
    trapStack.push(token);
    const isInnermost = () => trapStack[trapStack.length - 1] === token;

    if (initialFocus?.current) {
      initialFocus.current.focus();
    } else if (!container.contains(document.activeElement)) {
      const [first] = focusableWithin(container);
      (first || container).focus();
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (!isInnermost()) return;
      if (event.key === 'Escape') {
        if (onEscapeRef.current) {
          event.stopPropagation();
          onEscapeRef.current();
        }
        return;
      }
      if (event.key !== 'Tab') return;
      const items = focusableWithin(container);
      if (items.length === 0) {
        event.preventDefault();
        container.focus();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const current = document.activeElement;
      if (event.shiftKey && (current === first || current === container || !container.contains(current))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (current === last || !container.contains(current))) {
        event.preventDefault();
        first.focus();
      }
    };
    const onFocusIn = (event: FocusEvent) => {
      if (!isInnermost()) return;
      if (event.target instanceof Node && !container.contains(event.target)) {
        const [first] = focusableWithin(container);
        (first || container).focus();
      }
    };

    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('focusin', onFocusIn);
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('focusin', onFocusIn);
      const index = trapStack.lastIndexOf(token);
      if (index !== -1) trapStack.splice(index, 1);
      // Give focus back to the opener once the dialog has really closed (unmounted or deactivated). Checked after
      // the commit, so React StrictMode's simulated unmount/remount in development does not bounce focus out of
      // the dialog and back.
      queueMicrotask(() => {
        if (activeRef.current && container.isConnected) return;
        const focusIsLost = !document.activeElement || document.activeElement === document.body || container.contains(document.activeElement);
        if (opener && opener.isConnected && focusIsLost) opener.focus();
      });
    };
  }, [active, containerRef, initialFocus]);
}

interface ModalProps {
  /** Id of the element that names the dialog (usually its heading). */
  labelledBy: string;
  describedBy?: string;
  onClose: () => void;
  /** False while the dialog must stay open (a request in flight): Escape and backdrop clicks are ignored. */
  dismissible?: boolean;
  initialFocus?: RefObject<HTMLElement>;
  /** Classes for the dialog panel. */
  className?: string;
  /** Dialog role; use "alertdialog" for confirmations of destructive or financial actions. */
  role?: 'dialog' | 'alertdialog';
  /** Classes for the full-screen backdrop, when a page keeps its own overlay tint. */
  backdropClassName?: string;
  children: ReactNode;
}

export default function Modal({
  labelledBy,
  describedBy,
  onClose,
  dismissible = true,
  initialFocus,
  className = 'card max-w-md w-full',
  role = 'dialog',
  backdropClassName = 'fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4',
  children,
}: ModalProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const close = useCallback(() => {
    if (dismissible) onClose();
  }, [dismissible, onClose]);
  useFocusTrap(panelRef, true, { onEscape: close, initialFocus });
  // Only a click that both starts and ends on the backdrop closes the dialog: selecting text in a field and
  // releasing the mouse outside the panel must not throw away what was typed.
  const pressStartedOnBackdrop = useRef(false);

  // Keep the page behind the dialog from scrolling while it is open.
  useEffect(() => {
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previous;
    };
  }, []);

  return (
    <div
      className={backdropClassName}
      onMouseDown={(e) => {
        pressStartedOnBackdrop.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        const startedOnBackdrop = pressStartedOnBackdrop.current;
        pressStartedOnBackdrop.current = false;
        if (e.target === e.currentTarget && startedOnBackdrop) close();
      }}
    >
      <div
        ref={panelRef}
        // A panel that sets its own max height keeps it; otherwise it is capped to the viewport and scrolls.
        className={/(^|\s)max-h-/.test(className) ? className : `${className} max-h-[calc(100vh-2rem)] overflow-y-auto`}
        role={role}
        aria-modal="true"
        aria-labelledby={labelledBy}
        aria-describedby={describedBy}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        {children}
      </div>
    </div>
  );
}
