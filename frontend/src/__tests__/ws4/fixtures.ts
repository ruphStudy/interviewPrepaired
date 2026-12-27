/** WS4 (QA-3) employer fixtures typed with the app's own API types. */
import type { EmployerCandidate, EmployerJob } from '../../api/employerApi';
import { ORG } from './helpers';

const T = '2026-12-01T10:00:00.000Z';

export const makeJob = (overrides: Partial<EmployerJob> = {}): EmployerJob => ({
  id: 'job-1',
  organizationId: ORG,
  title: 'Senior Backend Engineer',
  jobCode: 'BE-101',
  department: 'Engineering',
  location: 'Pune',
  workplaceType: 'hybrid',
  employmentType: 'full_time',
  experienceMinYears: 4,
  experienceMaxYears: 8,
  openings: 2,
  description: 'Build hiring APIs',
  responsibilities: ['Design services', 'Review code'],
  requiredSkills: ['Node.js', 'MongoDB'],
  preferredSkills: ['AWS'],
  salaryMin: 2000000,
  salaryMax: 3500000,
  salaryCurrency: 'INR',
  applicationDeadline: '2027-01-31T00:00:00.000Z',
  status: 'open',
  createdByMembershipId: 'mem-owner',
  createdAt: T,
  updatedAt: T,
  ...overrides,
});

export const makeCandidate = (overrides: Partial<EmployerCandidate> = {}): EmployerCandidate => ({
  id: 'cand-1',
  organizationId: ORG,
  firstName: 'Kabir',
  lastName: 'Mehta',
  email: 'kabir@qa.example.com',
  phone: '+91 98888 77777',
  headline: 'Backend engineer',
  currentCompany: 'Globex',
  currentTitle: 'SDE II',
  location: 'Bengaluru',
  totalExperienceYears: 5,
  source: 'referral',
  status: 'active',
  createdByMembershipId: 'mem-owner',
  createdAt: T,
  updatedAt: T,
  ...overrides,
});
