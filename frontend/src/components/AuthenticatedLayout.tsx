import { ReactNode, useLayoutEffect, useRef, useState } from 'react';
import AppShell from './AppShell';
import Sidebar from './Sidebar';
import Header from './Header';
import UnverifiedEmailBanner from './UnverifiedEmailBanner';
import { useFocusTrap } from './Modal';

interface AuthenticatedLayoutProps {
  children: ReactNode;
}

/**
 * Composes AppShell + Sidebar + Header for every authenticated page that
 * uses the standard dashboard shell, so pages don't each re-assemble the
 * same three pieces. Also owns the mobile sidebar drawer — AppShell itself
 * stays unaware of it; this is the one place that needs the open/close state.
 */
export default function AuthenticatedLayout({ children }: AuthenticatedLayoutProps) {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const closeDrawer = () => setDrawerOpen(false);
  const drawerRef = useRef<HTMLDivElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);

  // The closed drawer is only slid off-screen (so it can animate), so it must also leave the
  // tab order and the accessibility tree: `inert` while closed (QA-BL-177). Opening moves focus
  // into the drawer; closing returns it to the control that opened it.
  useLayoutEffect(() => {
    const drawer = drawerRef.current;
    if (!drawer) return;
    drawer.inert = !drawerOpen;
    if (drawerOpen) {
      returnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      drawer.querySelector<HTMLElement>('button[aria-label="Close menu"]')?.focus();
    } else if (returnFocusRef.current) {
      const target = returnFocusRef.current;
      returnFocusRef.current = null;
      if (target.isConnected) target.focus();
    }
  }, [drawerOpen]);

  // QA-BL-287: while open, the drawer is modal (backdrop over the page), so Tab and Shift+Tab stay inside it and
  // Escape closes it. Declared after the effect above, which has already moved focus to "Close menu".
  useFocusTrap(drawerRef, drawerOpen, { onEscape: closeDrawer });

  return (
    <>
      {/* Mobile sidebar drawer — always mounted so the slide/fade actually animates both ways. */}
      <div ref={drawerRef} className={`fixed inset-0 z-40 md:hidden ${drawerOpen ? '' : 'pointer-events-none'}`} aria-hidden={!drawerOpen}>
        <div
          className={`absolute inset-0 bg-black/50 transition-opacity duration-200 ${
            drawerOpen ? 'opacity-100' : 'opacity-0'
          }`}
          onClick={closeDrawer}
        />
        <div
          className={`absolute inset-y-0 left-0 w-[85vw] max-w-[280px] bg-white dark:bg-future-sidebar shadow-card-hover dark:shadow-future-card transition-transform duration-200 ease-out ${
            drawerOpen ? 'translate-x-0' : '-translate-x-full'
          }`}
        >
          <Sidebar onNavigate={closeDrawer} onClose={closeDrawer} />
        </div>
      </div>

      <AppShell sidebar={<Sidebar />} header={<Header onMenuClick={() => setDrawerOpen(true)} />}>
        <UnverifiedEmailBanner />
        {children}
      </AppShell>
    </>
  );
}
