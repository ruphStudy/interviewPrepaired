/**
 * QA-3A (QA-BL-159): the clearing values the edit forms now send are accepted by the real backend and
 * actually clear the field. The bodies mirror the frontend edit payloads: the organization profile's
 * handleSave, jobFormToUpdatePayload (job edit) and candidateFormToUpdatePayload (candidate edit) send a
 * cleared optional text field as '' next to every other form field, instead of dropping it.
 * Real Express app in process, in-memory MongoDB; no network, email or AI.
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import { api } from '../helpers/app';
import Organization from '../../../src/models/Organization.model';
import EmployerJob from '../../../src/models/EmployerJob.model';
import EmployerCandidate from '../../../src/models/EmployerCandidate.model';
import { as, companyWithStaff, createCandidateViaApi, createJobViaApi, testEmail } from './fixtures';

describe('QA-BL-159 clearing optional fields on edit', () => {
  it('[TC-QA3A-CLR-001] organization profile edit: description, website and contactPhone sent as \'\' are cleared', async () => {
    const c = await companyWithStaff();
    const seeded = await api()
      .put(c.base)
      .set(as(c.staff.owner))
      .send({ name: 'QA Clear Co', description: 'We hire engineers', website: 'https://qa.example.com', contactPhone: '+91 99999 00000' });
    expect(seeded.status).toBe(200);

    const res = await api().put(c.base).set(as(c.staff.owner)).send({ name: 'QA Clear Co', description: '', website: '', contactPhone: '' });
    expect(res.status).toBe(200);
    const stored = await Organization.findById(c.organization._id).lean();
    expect(stored?.description).toBeUndefined();
    expect(stored?.website).toBeUndefined();
    expect(stored?.contactPhone).toBeUndefined();
    expect(stored?.name).toBe('QA Clear Co');
  });

  it('[TC-QA3A-CLR-002] job edit: jobCode, department, location, description and salaryCurrency sent as \'\' are cleared', async () => {
    const c = await companyWithStaff();
    const jobId = await createJobViaApi(c, {
      jobCode: 'QA-1',
      department: 'Engineering',
      location: 'Pune',
      description: 'Build services',
      salaryCurrency: 'INR',
      openings: 2,
    });

    const res = await api()
      .put(`${c.base}/jobs/${jobId}`)
      .set(as(c.staff.owner))
      .send({
        title: 'QA Backend Engineer',
        jobCode: '',
        department: '',
        location: '',
        description: '',
        salaryCurrency: '',
        openings: 2,
        responsibilities: [],
        requiredSkills: [],
        preferredSkills: [],
      });
    expect(res.status).toBe(200);
    const stored = await EmployerJob.findById(jobId).lean();
    expect(stored).toMatchObject({ title: 'QA Backend Engineer', openings: 2 });
    for (const field of ['jobCode', 'department', 'location', 'description', 'salaryCurrency'] as const) {
      expect(stored?.[field]).toBeUndefined();
    }
  });

  it('[TC-QA3A-CLR-003] candidate edit: phone, headline, currentCompany, currentTitle, location, salaryCurrency and notes sent as \'\' are cleared', async () => {
    const c = await companyWithStaff();
    const email = testEmail('qa3a-clr-cand');
    const candidateId = await createCandidateViaApi(c, {
      email,
      phone: '+91 98888 00000',
      headline: 'Backend engineer',
      currentCompany: 'Globex',
      currentTitle: 'SDE',
      location: 'Pune',
      salaryCurrency: 'INR',
      notes: 'Strong on APIs',
    });

    const res = await api()
      .put(`${c.base}/candidates/${candidateId}`)
      .set(as(c.staff.owner))
      .send({
        firstName: 'Quinn',
        lastName: 'Applicant',
        email,
        phone: '',
        headline: '',
        currentCompany: '',
        currentTitle: '',
        location: '',
        salaryCurrency: '',
        notes: '',
        tags: [],
      });
    expect(res.status).toBe(200);
    const stored = await EmployerCandidate.findById(candidateId).lean();
    expect(stored).toMatchObject({ firstName: 'Quinn', lastName: 'Applicant', email });
    for (const field of ['phone', 'headline', 'currentCompany', 'currentTitle', 'location', 'salaryCurrency', 'notes'] as const) {
      expect(stored?.[field]).toBeUndefined();
    }
  });

  it('[TC-QA3A-CLR-004] contactEmail, applicationDeadline and candidate profile URLs sent as \'\' are cleared; invalid non-empty values are still refused', async () => {
    const c = await companyWithStaff();
    expect((await api().put(c.base).set(as(c.staff.owner)).send({ contactEmail: 'hr@qa.example.com' })).status).toBe(200);
    expect((await api().put(c.base).set(as(c.staff.owner)).send({ contactEmail: '' })).status).toBe(200);
    expect((await Organization.findById(c.organization._id).lean())?.contactEmail).toBeUndefined();
    for (const contactEmail of ['not-an-email', 12345, null]) {
      expect((await api().put(c.base).set(as(c.staff.owner)).send({ contactEmail })).status).toBe(400);
    }

    const jobId = await createJobViaApi(c, { applicationDeadline: '2027-01-31' });
    expect((await EmployerJob.findById(jobId).lean())?.applicationDeadline).toBeInstanceOf(Date);
    expect((await api().put(`${c.base}/jobs/${jobId}`).set(as(c.staff.owner)).send({ applicationDeadline: '' })).status).toBe(200);
    expect((await EmployerJob.findById(jobId).lean())?.applicationDeadline).toBeUndefined();
    expect((await api().put(`${c.base}/jobs/${jobId}`).set(as(c.staff.owner)).send({ applicationDeadline: 'next week' })).status).toBe(400);

    const urls = { linkedinUrl: 'https://linkedin.com/in/qa', portfolioUrl: 'https://qa.example.com', githubUrl: 'https://github.com/qa' };
    const candidateId = await createCandidateViaApi(c, { email: testEmail('qa3a-clr-url'), ...urls });
    const cleared = await api().put(`${c.base}/candidates/${candidateId}`).set(as(c.staff.owner)).send({ linkedinUrl: '', portfolioUrl: '', githubUrl: '' });
    expect(cleared.status).toBe(200);
    const stored = await EmployerCandidate.findById(candidateId).lean();
    for (const field of Object.keys(urls) as Array<keyof typeof urls>) expect(stored?.[field]).toBeUndefined();
    expect((await api().put(`${c.base}/candidates/${candidateId}`).set(as(c.staff.owner)).send({ githubUrl: 'not a url' })).status).toBe(400);
  });
});
