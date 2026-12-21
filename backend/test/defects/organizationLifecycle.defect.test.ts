/**
 * Organization lifecycle defects found by the QA Phase 1 API suites.
 * Each test asserts the correct behaviour and FAILS until fixed. Do not weaken them.
 */
jest.mock('express-rate-limit', () => require('../api/helpers/rateLimitPassthrough'));

import { api } from '../api/helpers/app';
import { createOrganization, tokenFor, authHeader } from '../api/helpers/factories';
import { OrganizationStatus } from '../../src/constants/organization';
import Organization from '../../src/models/Organization.model';

describe('Archived organizations are read-only', () => {
  it('[TC-ORG-ARCH-001] PUT /organizations/:id on an ARCHIVED organization is refused with 409 and changes nothing (QA-BL-007)', async () => {
    const { organization, owner } = await createOrganization({ status: OrganizationStatus.ARCHIVED, name: 'QA Archived Org' });
    const token = await tokenFor(owner);
    const res = await api().put(`/api/v1/organizations/${organization._id}`).set(authHeader(token)).send({ name: 'Renamed After Archive' });
    expect(res.status).toBe(409);
    expect((await Organization.findById(organization._id))!.name).toBe('QA Archived Org');
  });
});
