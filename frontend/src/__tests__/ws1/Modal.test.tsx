/**
 * QA-5 A-2: shared Modal component (frontend/src/components/Modal.tsx) — dialog semantics, keyboard focus
 * trapping, Escape/backdrop dismissal and focus restoration.
 */
import { StrictMode, useRef, useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import Modal from '../../components/Modal';

function Harness({
  dismissible = true,
  autoFocusName = false,
  withInitialFocus = false,
  onCloseSpy,
}: {
  dismissible?: boolean;
  autoFocusName?: boolean;
  withInitialFocus?: boolean;
  onCloseSpy?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const emailRef = useRef<HTMLInputElement>(null);
  const close = () => {
    onCloseSpy?.();
    setOpen(false);
  };
  return (
    <div>
      <button type="button">Before</button>
      <button type="button" onClick={() => setOpen(true)}>
        Open dialog
      </button>
      <button type="button">After</button>
      {open && (
        <Modal labelledBy="t-title" describedBy="t-desc" onClose={close} dismissible={dismissible} initialFocus={withInitialFocus ? emailRef : undefined}>
          <h2 id="t-title">Invite someone</h2>
          <p id="t-desc">We will email them.</p>
          <button type="button" aria-label="Close" onClick={close}>
            x
          </button>
          <label htmlFor="t-name">Name</label>
          <input id="t-name" autoFocus={autoFocusName} />
          <label htmlFor="t-email">Email</label>
          <input id="t-email" ref={emailRef} />
          <button type="button" disabled>
            Disabled action
          </button>
          <button type="button" onClick={close}>
            Cancel
          </button>
        </Modal>
      )}
    </div>
  );
}

const openDialog = async (user: ReturnType<typeof userEvent.setup>) => {
  const opener = screen.getByRole('button', { name: 'Open dialog' });
  await user.click(opener);
  return { opener, dialog: screen.getByRole('dialog') };
};

describe('Modal (QA-5 shared dialog)', () => {
  it('[TC-QA5A-SHELL-010] renders a named, described modal dialog and moves focus to its first control', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const { dialog } = await openDialog(user);
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(screen.getByRole('dialog', { name: 'Invite someone' })).toHaveAccessibleDescription('We will email them.');
    expect(screen.getByRole('button', { name: 'Close' })).toHaveFocus();
  });

  it('[TC-QA5A-SHELL-011] an autoFocus field keeps focus on open, and initialFocus wins when given', async () => {
    const user = userEvent.setup();
    const { unmount } = render(<Harness autoFocusName />);
    await openDialog(user);
    expect(screen.getByLabelText('Name')).toHaveFocus();
    unmount();
    render(<Harness withInitialFocus />);
    await openDialog(user);
    expect(screen.getByLabelText('Email')).toHaveFocus();
  });

  it('[TC-QA5A-SHELL-012] Tab from the last control wraps to the first, Shift+Tab from the first wraps to the last, skipping disabled controls', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await openDialog(user);
    const close = screen.getByRole('button', { name: 'Close' });
    const cancel = screen.getByRole('button', { name: 'Cancel' });
    await user.tab();
    expect(screen.getByLabelText('Name')).toHaveFocus();
    await user.tab();
    expect(screen.getByLabelText('Email')).toHaveFocus();
    await user.tab();
    expect(cancel).toHaveFocus();
    await user.tab();
    expect(close).toHaveFocus();
    await user.tab({ shift: true });
    expect(cancel).toHaveFocus();
    // The page behind the dialog is never reached.
    for (let i = 0; i < 6; i += 1) {
      await user.tab();
      expect(screen.getByRole('dialog')).toContainElement(document.activeElement as HTMLElement);
    }
  });

  it('[TC-QA5A-SHELL-013] focus that escapes to the page behind is pulled back into the dialog', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await openDialog(user);
    screen.getByRole('button', { name: 'After' }).focus();
    expect(screen.getByRole('dialog')).toContainElement(document.activeElement as HTMLElement);
  });

  it('[TC-QA5A-SHELL-014] Escape closes the dialog and focus returns to the button that opened it (also with an autoFocus field)', async () => {
    const user = userEvent.setup();
    const spy = vi.fn();
    const { unmount } = render(<Harness onCloseSpy={spy} />);
    const { opener } = await openDialog(user);
    await user.keyboard('{Escape}');
    expect(spy).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => expect(opener).toHaveFocus());
    unmount();
    render(<Harness autoFocusName />);
    const second = await openDialog(user);
    expect(screen.getByLabelText('Name')).toHaveFocus();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(second.opener).toHaveFocus());
  });

  it('[TC-QA5A-SHELL-015] a backdrop click closes; a press that starts in the panel and ends on the backdrop does not', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const { dialog } = await openDialog(user);
    const backdrop = dialog.parentElement as HTMLElement;
    // Text selection drag: mousedown inside a field, release over the backdrop.
    fireEvent.mouseDown(screen.getByLabelText('Name'));
    fireEvent.mouseUp(backdrop);
    fireEvent.click(backdrop);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    // Clicks inside the panel never close it.
    await user.click(screen.getByText('We will email them.'));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    await user.click(backdrop);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('[TC-QA5A-SHELL-016] a non-dismissible dialog (request in flight) ignores Escape and backdrop clicks but still traps focus', async () => {
    const user = userEvent.setup();
    const spy = vi.fn();
    render(<Harness dismissible={false} onCloseSpy={spy} />);
    const { dialog } = await openDialog(user);
    await user.keyboard('{Escape}');
    await user.click(dialog.parentElement as HTMLElement);
    expect(spy).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    await user.tab({ shift: true });
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus();
    // An explicit Cancel still works.
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('[TC-QA5A-SHELL-017] under React StrictMode focus stays in the dialog on open and still returns to the opener on close', async () => {
    const user = userEvent.setup();
    render(
      <StrictMode>
        <Harness autoFocusName />
      </StrictMode>
    );
    const { opener } = await openDialog(user);
    await waitFor(() => expect(screen.getByRole('dialog')).toContainElement(document.activeElement as HTMLElement));
    await user.keyboard('{Escape}');
    await waitFor(() => expect(opener).toHaveFocus());
  });

  it('[TC-QA5A-SHELL-018] the page behind does not scroll while the dialog is open', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await openDialog(user);
    expect(document.body.style.overflow).toBe('hidden');
    await user.keyboard('{Escape}');
    expect(document.body.style.overflow).toBe('');
  });

  it('[TC-QA5A-SHELL-019] in nested dialogs only the innermost handles Escape and Tab', async () => {
    const user = userEvent.setup();
    const outerClose = vi.fn();
    function Nested() {
      const [inner, setInner] = useState(false);
      return (
        <Modal labelledBy="outer-t" onClose={outerClose}>
          <h2 id="outer-t">Outer</h2>
          <button type="button" onClick={() => setInner(true)}>
            Review
          </button>
          {inner && (
            <Modal labelledBy="inner-t" role="alertdialog" onClose={() => setInner(false)}>
              <h2 id="inner-t">Confirm</h2>
              <button type="button">Yes</button>
              <button type="button">No</button>
            </Modal>
          )}
        </Modal>
      );
    }
    render(<Nested />);
    const review = screen.getByRole('button', { name: 'Review' });
    await user.click(review);
    const confirm = screen.getByRole('alertdialog', { name: 'Confirm' });
    expect(screen.getByRole('button', { name: 'Yes' })).toHaveFocus();
    await user.tab();
    await user.tab();
    expect(confirm).toContainElement(document.activeElement as HTMLElement);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(outerClose).not.toHaveBeenCalled();
    await waitFor(() => expect(review).toHaveFocus());
    await user.keyboard('{Escape}');
    expect(outerClose).toHaveBeenCalledTimes(1);
  });
});
