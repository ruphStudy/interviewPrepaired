/**
 * QA Phase 4: public and guest screens (M01) — sign-in, registration, password recovery, legal pages
 * and the not-found screen, as a signed-out visitor.
 */
import { screenSuite } from '../support/screens';

screenSuite('Public and guest screens', [
  { id: 'TC-UI-PUB-001', title: 'Login', path: '/login', role: 'GUEST', visual: true },
  { id: 'TC-UI-PUB-002', title: 'Register', path: '/register', role: 'GUEST', visual: true },
  { id: 'TC-UI-PUB-003', title: 'Forgot password', path: '/forgot-password', role: 'GUEST', visual: true },
  { id: 'TC-UI-PUB-004', title: 'Terms of service', path: '/terms', role: 'GUEST' },
  { id: 'TC-UI-PUB-005', title: 'Privacy policy', path: '/privacy', role: 'GUEST' },
  { id: 'TC-UI-PUB-006', title: 'Not found', path: '/no-such-page', role: 'GUEST', visual: true },
]);
