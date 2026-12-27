import { describe, expect, it } from 'vitest';
import { waitFor } from '@testing-library/react';
import { http } from 'msw';
import InstituteProfilePage from '../../pages/institute/InstituteProfilePage';
import { renderWithProviders } from '../../test/render';
import { API, COMPANY, SESSIONS, fail, ok, server } from '../../test/fakeBackend';
import type { InstituteProfile } from '../../api/instituteApi';
import { ARCHIVED_INSTITUTE, INST, field, instPath, instituteSession, page, recorder, settle, trackNetwork, type InstituteRole } from './helpers';

trackNetwork();

const ROUTE = '/organizations/:organizationId/institute/profile';
const PROFILE: InstituteProfile = {
  instituteKind: 'training-institute',
  officialName: 'Sunrise Institute of Technology',
  instituteCode: 'SIT-01',
  affiliation: 'State Board',
  establishedYear: 2004,
  studentCount: 850,
  website: 'https://sunrise.qa.example.com',
  placementEmail: 'placements@sunrise.qa.example.com',
};
const ORG_REF = { id: INST, name: 'Sunrise Institute', slug: 'sunrise-institute', status: 'active' };

function setup(opts: { role?: InstituteRole; archived?: boolean; profile?: InstituteProfile } = {}) {
  instituteSession(opts.role ?? 'owner', opts.archived ? { organization: ARCHIVED_INSTITUTE } : {});
  const rec = recorder();
  let current = opts.profile ?? PROFILE;
  server.use(
    http.get(`${API}/organizations/:id/institute-profile`, async ({ request }) => {
      await rec.record(request);
      return ok({ organization: ORG_REF, profile: current });
    }),
    http.put(`${API}/organizations/:id/institute-profile`, async ({ request }) => {
      const c = await rec.record(request);
      current = { ...current, ...(c.body as InstituteProfile) };
      return ok({ organization: ORG_REF, profile: current });
    })
  );
  const view = renderWithProviders(<InstituteProfilePage />, { path: instPath('/institute/profile'), route: ROUTE });
  return { ...view, rec };
}

describe('InstituteProfilePage (M07)', () => {
  it('[TC-FE-INST-040] shows the stored profile with the institute type label and dashes for empty fields', async () => {
    setup();
    await settle();
    const p = page();
    expect(p.getByText('Training Institute')).toBeInTheDocument();
    expect(p.getByText('Sunrise Institute of Technology')).toBeInTheDocument();
    expect(p.getByText('2004')).toBeInTheDocument();
    expect(p.getByText('850')).toBeInTheDocument();
    const accreditation = p.getByText('Accreditation').nextElementSibling as HTMLElement;
    expect(accreditation).toHaveTextContent('—');
  });

  it('[TC-FE-INST-041] an owner edits and saves the profile; the PUT carries the edited fields and the view shows the saved values', async () => {
    const { user, rec } = setup();
    await settle();
    await user.click(page().getByRole('button', { name: /Edit/ }));
    await user.selectOptions(field<HTMLSelectElement>('Institute Type'), 'college');
    await user.clear(field('Student Count'));
    await user.type(field('Student Count'), '900');
    await user.type(field('Accreditation'), 'NAAC A+');
    await user.click(page().getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(rec.find('PUT', `/organizations/${INST}/institute-profile`)).toHaveLength(1));
    expect(rec.find('PUT', `/organizations/${INST}/institute-profile`)[0].body).toMatchObject({
      instituteKind: 'college',
      studentCount: 900,
      accreditation: 'NAAC A+',
      officialName: 'Sunrise Institute of Technology',
    });
    expect(await page().findByText('Institute profile saved.')).toBeInTheDocument();
    expect(page().getByText('College')).toBeInTheDocument();
    expect(page().getByText('NAAC A+')).toBeInTheDocument();
  });

  it('[TC-FE-INST-042] cancel discards unsaved edits and sends nothing', async () => {
    const { user, rec } = setup();
    await settle();
    await user.click(page().getByRole('button', { name: /Edit/ }));
    await user.clear(field('Official Name'));
    await user.type(field('Official Name'), 'Typo Institute');
    await user.click(page().getByRole('button', { name: 'Cancel' }));
    expect(page().getByText('Sunrise Institute of Technology')).toBeInTheDocument();
    expect(page().queryByText('Typo Institute')).not.toBeInTheDocument();
    expect(rec.find('PUT', `/organizations/${INST}/institute-profile`)).toHaveLength(0);
  });

  it('[TC-FE-INST-043] a rejected save keeps the editor open and shows the server validation message', async () => {
    const { user } = setup();
    server.use(http.put(`${API}/organizations/:id/institute-profile`, () => fail(400, 'establishedYear must be between 1800 and 2026')));
    await settle();
    await user.click(page().getByRole('button', { name: /Edit/ }));
    await user.clear(field('Established Year'));
    await user.type(field('Established Year'), '3000');
    await user.click(page().getByRole('button', { name: 'Save Changes' }));
    expect(await page().findByRole('alert')).toHaveTextContent('establishedYear must be between 1800 and 2026');
    expect(field('Established Year')).toHaveValue(3000);
  });

  // QA-5 (QA-BL-293, approved): a cleared optional number is sent as null — the API's explicit clear value, which it
  // accepts for optional fields — and is never sent as 0. Previously it was omitted, so the old value silently stayed.
  it('[TC-FE-INST-044] a cleared numeric field is sent as null (never 0) and the saved profile shows it empty', async () => {
    const { user, rec } = setup();
    await settle();
    await user.click(page().getByRole('button', { name: /Edit/ }));
    await user.clear(field('Student Count'));
    await user.click(page().getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(rec.find('PUT', `/organizations/${INST}/institute-profile`)).toHaveLength(1));
    const body = rec.find('PUT', `/organizations/${INST}/institute-profile`)[0].body as Record<string, unknown>;
    expect(body).toHaveProperty('studentCount', null);
    expect(await page().findByText('Institute profile saved.')).toBeInTheDocument();
    expect(page().queryByText('850')).not.toBeInTheDocument();
  });

  it('[TC-FE-INST-045] load failure shows the error and retries', async () => {
    const { user } = setup();
    let attempts = 0;
    server.use(
      http.get(`${API}/organizations/:id/institute-profile`, () => {
        attempts += 1;
        return attempts <= 2 ? fail(500, 'Profile service down') : ok({ organization: ORG_REF, profile: PROFILE });
      })
    );
    await settle();
    expect(page().getByText("Couldn't load institute profile")).toBeInTheDocument();
    await user.click(page().getByRole('button', { name: 'Try Again' }));
    expect(await page().findByText('Sunrise Institute of Technology')).toBeInTheDocument();
  });

  it.each([
    ['TC-FE-INST-046', 'trainer'],
    ['TC-FE-INST-047', 'member'],
  ] as const)('[%s] an institute %s without organization:update can view but not edit the profile', async (_id, role) => {
    setup({ role });
    await settle();
    expect(page().getByText('Sunrise Institute of Technology')).toBeInTheDocument();
    expect(page().queryByRole('button', { name: /Edit/ })).not.toBeInTheDocument();
  });

  it('[TC-FE-INST-048] an archived institute shows the read-only notice and no Edit button to its owner', async () => {
    setup({ archived: true });
    await settle();
    expect(page().getByText('This organization is archived. Its institute profile is read-only.')).toBeInTheDocument();
    expect(page().queryByRole('button', { name: /Edit/ })).not.toBeInTheDocument();
  });

  it('[TC-FE-INST-049] a company owner sees that the institute profile is unavailable', async () => {
    SESSIONS.COMPANY_OWNER();
    renderWithProviders(<InstituteProfilePage />, { path: `/organizations/${COMPANY.id}/institute/profile`, route: ROUTE });
    await settle();
    expect(page().getByText('The institute profile is only available for institute organizations.')).toBeInTheDocument();
  });
});
