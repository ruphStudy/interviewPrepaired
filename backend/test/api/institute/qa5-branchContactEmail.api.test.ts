/**
 * QA Phase 5 (E2E workstream E5) — QA-BL-350: the institute branch form sends every blank optional field as '',
 * and the API refused a branch with no contact email (400 "contactEmail must be a valid email"), so a branch could
 * only be created by inventing an email. Found by TC-E2E-P0-07. Same rule as the organization contact email
 * (QA-BL-159): '' means "not provided" (create) or "clear it" (update); any other value must still be an email.
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import InstituteBranch from '../../../src/models/InstituteBranch.model';
import { as, createInstituteWorld } from './fixtures';

/** Exactly what InstituteBranchesPage submits when only the name (and a city) are filled in. */
const formPayload = (overrides: Record<string, string> = {}) => ({
  name: 'Pune Main Campus',
  code: '',
  addressLine1: '',
  addressLine2: '',
  city: 'Pune',
  state: '',
  country: '',
  postalCode: '',
  contactEmail: '',
  contactPhone: '',
  ...overrides,
});

describe('QA-BL-350: a blank branch contact email is "not provided"', () => {
  it('[TC-QA5-E5-001] the branch form payload with a blank contact email creates the branch (201) and stores no contact email', async () => {
    const world = await createInstituteWorld();
    const res = await as(world.owner.token).post(`${world.base}/branches`, formPayload());
    expect(res.status).toBe(201);
    const saved = await InstituteBranch.findById(res.body.data.branch.id).lean();
    expect(saved).toMatchObject({ name: 'Pune Main Campus', city: 'Pune' });
    expect(saved!.contactEmail).toBeUndefined();
  });

  it('[TC-QA5-E5-002] editing with a blank contact email clears it; a real email is saved lower-cased', async () => {
    const world = await createInstituteWorld();
    const created = await as(world.owner.token).post(`${world.base}/branches`, formPayload({ contactEmail: 'Pune.Office@QA.example.com' }));
    expect(created.status).toBe(201);
    const id = created.body.data.branch.id;
    expect((await InstituteBranch.findById(id).lean())!.contactEmail).toBe('pune.office@qa.example.com');

    const cleared = await as(world.owner.token).put(`${world.base}/branches/${id}`, formPayload());
    expect(cleared.status).toBe(200);
    expect((await InstituteBranch.findById(id).lean())!.contactEmail).toBeUndefined();
  });

  it('[TC-QA5-E5-003] validation is not loosened: an invalid email or a non-string is still 400 and nothing is saved', async () => {
    const world = await createInstituteWorld();
    const bad = await as(world.owner.token).post(`${world.base}/branches`, formPayload({ contactEmail: 'not-an-email' }));
    expect(bad.status).toBe(400);
    expect(JSON.stringify(bad.body.errors)).toContain('contactEmail must be a valid email');
    const wrongType = await as(world.owner.token).post(`${world.base}/branches`, { name: 'Nashik Campus', contactEmail: 42 });
    expect(wrongType.status).toBe(400);
    expect(await InstituteBranch.countDocuments({ organizationId: world.organization._id })).toBe(0);
  });

  it('[TC-QA5-E5-004] authorization is unchanged: a trainer sending the same payload is refused (403)', async () => {
    const world = await createInstituteWorld();
    const res = await as(world.trainer.token).post(`${world.base}/branches`, formPayload());
    expect(res.status).toBe(403);
  });
});
