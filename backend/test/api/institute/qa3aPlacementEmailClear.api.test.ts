/**
 * QA-BL-171: the institute profile page sends placementEmail: '' when the field is
 * cleared, and the validator rejected it ("must be a valid email"), so the email
 * could never be removed. Over real HTTP against the in-memory database.
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import Organization from '../../../src/models/Organization.model';
import { as, createInstituteWorld, InstituteWorld } from './fixtures';

describe('QA-BL-171 — clearing the institute placement email', () => {
  let world: InstituteWorld;
  beforeAll(async () => {
    world = await createInstituteWorld();
  });

  const put = (body: Record<string, unknown>) => as(world.owner.token).put(`${world.base}/institute-profile`, body);
  const stored = async () => (await Organization.findById(world.orgId).lean())!.instituteProfile;

  it('[TC-INST-ORG-030] an empty string (what the profile page sends) clears a stored placement email; other fields are untouched', async () => {
    expect((await put({ placementEmail: 'Placements@QA.Example.com', placementPhone: '+91 80000 00000' })).status).toBe(200);
    expect(await stored()).toMatchObject({ placementEmail: 'placements@qa.example.com' });

    const cleared = await put({ placementEmail: '', placementPhone: '+91 80000 00000' });
    expect(cleared.status).toBe(200);
    expect(cleared.body.data.profile.placementEmail).toBeUndefined();
    const after = await stored();
    expect(after!.placementEmail).toBeUndefined();
    expect(after).toMatchObject({ placementPhone: '+91 80000 00000' });

    const read = await as(world.owner.token).get(`${world.base}/institute-profile`);
    expect(read.status).toBe(200);
    expect(read.body.data.profile.placementEmail).toBeUndefined();
  });

  it('[TC-INST-ORG-031] a blank (whitespace-only) value also clears it', async () => {
    expect((await put({ placementEmail: 'tpo@qa.example.com' })).status).toBe(200);
    expect((await put({ placementEmail: '   ' })).status).toBe(200);
    expect((await stored())!.placementEmail).toBeUndefined();
  });

  it('[TC-INST-ORG-032] invalid values are still refused with a field error and change nothing: a non-email, null, a number, an over-long address', async () => {
    expect((await put({ placementEmail: 'keep@qa.example.com' })).status).toBe(200);
    for (const placementEmail of ['not-an-email', null, 42, `${'a'.repeat(250)}@qa.example.com`]) {
      const res = await put({ placementEmail });
      expect(res.status).toBe(400);
      expect(res.body.errors.map((e: { field: string }) => e.field)).toContain('placementEmail');
    }
    expect((await stored())!.placementEmail).toBe('keep@qa.example.com');
  });

  it('[TC-INST-ORG-033] clearing is still limited to owner/admin', async () => {
    const res = await as(world.trainer.token).put(`${world.base}/institute-profile`, { placementEmail: '' });
    expect(res.status).toBe(403);
    expect((await stored())!.placementEmail).toBe('keep@qa.example.com');
  });
});
