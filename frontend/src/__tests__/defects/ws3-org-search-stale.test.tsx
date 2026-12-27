// QA-BL-158: the Organizations search fires one request per keystroke and applies whichever response
// arrives last. If an earlier, shorter query answers after a later one, the table shows results for
// the stale text (e.g. everything matching "A") while the box says "Acme".
import { describe, expect, it } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import { http } from 'msw';
import OrganizationsAdminPage from '../../pages/OrganizationsAdminPage';
import { renderWithProviders } from '../../test/render';
import { API, SESSIONS, ok, server } from '../../test/fakeBackend';
import { deferred } from '../ws3/helpers';

const org = (name: string) => ({
  id: `org-${name}`,
  name,
  slug: name.toLowerCase(),
  type: 'company',
  status: 'active',
  owner: { id: 'o1' },
  createdAt: '2026-12-01T00:00:00.000Z',
});
const ALL = [org('Acme Hiring'), org('Apex Labs'), org('Aurora Tech'), org('Beta Corp')];

describe('QA-BL-158 stale organization search results', () => {
  it('[TC-FE-ADM-075] a slow response for an older query never replaces the results of the newest query', async () => {
    SESSIONS.SUPER_ADMIN();
    const slowA = deferred();
    server.use(
      http.get(`${API}/admin/organizations`, async ({ request }) => {
        const search = new URL(request.url).searchParams.get('search') ?? '';
        if (search === 'A') await slowA.promise;
        const list = ALL.filter((o) => o.name.toLowerCase().startsWith(search.toLowerCase()));
        return ok({ organizations: list, pagination: { page: 1, limit: 10, total: list.length, pages: 1 } });
      })
    );
    const { user } = renderWithProviders(<OrganizationsAdminPage />, { path: '/admin/organizations' });
    await screen.findByText('Beta Corp', { selector: 'td' });
    await user.type(screen.getByRole('textbox', { name: 'Search organizations by name' }), 'Acme');
    await screen.findByText('Total: 1');
    slowA.resolve();
    await new Promise((r) => setTimeout(r, 50));
    await waitFor(() => expect(screen.getByText('Total: 1')).toBeInTheDocument());
    expect(screen.queryByText('Apex Labs', { selector: 'td' })).not.toBeInTheDocument();
  });
});
