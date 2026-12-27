import { describe, expect, it } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import { Route } from 'react-router-dom';
import { http, HttpResponse } from 'msw';
import RegisterPage from '../../pages/RegisterPage';
import { API, fail, guestSession, makeUser, ok, server } from '../../test/fakeBackend';
import { currentLocation, renderWithProviders } from '../../test/render';
import { deferred } from './helpers';

const NEW_USER = makeUser({ id: 'u-new', name: 'Neha New', email: 'neha@qa.example.com', isVerified: false });

const extraRoutes = (
  <>
    <Route path="/dashboard" element={<p>Dashboard landing</p>} />
    <Route path="/login" element={<p>Login landing</p>} />
  </>
);

function setup(policy: { termsUrl: string | null; privacyPolicyUrl: string | null } | 'error' = { termsUrl: null, privacyPolicyUrl: null }) {
  guestSession();
  const bodies: unknown[] = [];
  server.use(
    http.get(`${API}/privacy/policy-config`, () => (policy === 'error' ? fail(500, 'down') : ok({ ...policy, termsVersion: '1.0', privacyPolicyVersion: '1.0' }))),
    http.post(`${API}/auth/register`, async ({ request }) => {
      bodies.push(await request.json());
      return ok({ token: 'tok-new', user: NEW_USER }, 201);
    })
  );
  const utils = renderWithProviders(<RegisterPage />, { path: '/register', route: '/register', extraRoutes });
  return { ...utils, bodies };
}

const field = (label: string) => screen.getByLabelText(label);
const submit = () => screen.getByRole('button', { name: /create account|creating account/i });
const termsBox = () => screen.getByRole('checkbox', { name: /terms of service/i });
const privacyBox = () => screen.getByRole('checkbox', { name: /privacy policy/i });

async function fillForm(user: ReturnType<typeof setup>['user'], password = 'Password123', confirm = password) {
  await user.type(field('Full Name'), 'Neha New');
  await user.type(field('Email Address'), 'neha@qa.example.com');
  await user.type(field('Password'), password);
  await user.type(field('Confirm Password'), confirm);
}

describe('RegisterPage', () => {
  it('[TC-FE-AUTH-020] registers with both consents: posts name, email, password and consent flags, stores the token and lands on /dashboard', async () => {
    const { user, bodies } = setup();
    await fillForm(user);
    await user.click(termsBox());
    await user.click(privacyBox());
    await user.click(submit());
    await waitFor(() => expect(currentLocation()).toBe('/dashboard'));
    expect(bodies).toEqual([
      { name: 'Neha New', email: 'neha@qa.example.com', password: 'Password123', acceptedTerms: true, acceptedPrivacyPolicy: true },
    ]);
    expect(localStorage.getItem('authToken')).toBe('tok-new');
  });

  it('[TC-FE-AUTH-021] "Create account" stays disabled until BOTH Terms and Privacy are accepted (unchecked by default)', async () => {
    const { user, bodies } = setup();
    await fillForm(user);
    expect(termsBox()).not.toBeChecked();
    expect(privacyBox()).not.toBeChecked();
    expect(submit()).toBeDisabled();
    await user.click(termsBox());
    expect(submit()).toBeDisabled();
    await user.click(termsBox());
    await user.click(privacyBox());
    expect(submit()).toBeDisabled();
    await user.click(termsBox());
    expect(submit()).toBeEnabled();
    // Unchecking one again disables it.
    await user.click(privacyBox());
    expect(submit()).toBeDisabled();
    expect(bodies).toHaveLength(0);
  });

  it('[TC-FE-AUTH-022] mismatched passwords show "Passwords do not match" and send nothing', async () => {
    const { user, bodies } = setup();
    await fillForm(user, 'Password123', 'Password124');
    await user.click(termsBox());
    await user.click(privacyBox());
    await user.click(submit());
    expect(await screen.findByRole('alert')).toHaveTextContent('Passwords do not match');
    expect(bodies).toHaveLength(0);
    expect(currentLocation()).toBe('/register');
  });

  it('[TC-FE-AUTH-023] a 7-character password is rejected locally; exactly 8 characters is accepted (boundary)', async () => {
    const { user, bodies } = setup();
    await fillForm(user, 'Pass123', 'Pass123');
    await user.click(termsBox());
    await user.click(privacyBox());
    await user.click(submit());
    expect(await screen.findByRole('alert')).toHaveTextContent('Password must be at least 8 characters');
    expect(bodies).toHaveLength(0);

    await user.clear(field('Password'));
    await user.clear(field('Confirm Password'));
    await user.type(field('Password'), 'Pass1234');
    await user.type(field('Confirm Password'), 'Pass1234');
    await user.click(submit());
    await waitFor(() => expect(currentLocation()).toBe('/dashboard'));
    expect(bodies).toHaveLength(1);
  });

  it('[TC-FE-AUTH-024] an already-registered email shows the server message and stays on /register', async () => {
    const { user } = setup();
    server.use(http.post(`${API}/auth/register`, () => fail(400, 'User already exists with this email')));
    await fillForm(user);
    await user.click(termsBox());
    await user.click(privacyBox());
    await user.click(submit());
    expect(await screen.findByRole('alert')).toHaveTextContent('User already exists with this email');
    expect(currentLocation()).toBe('/register');
    expect(localStorage.getItem('authToken')).toBeNull();
  });

  it('[TC-FE-AUTH-025] a rate-limited registration (429) shows the rate-limit message', async () => {
    const { user } = setup();
    server.use(
      http.post(`${API}/auth/register`, () =>
        fail(429, 'Too many accounts created. Please try again in 1 hour.', 'RATE_LIMITED', { retryAfterSeconds: 3600 })
      )
    );
    await fillForm(user);
    await user.click(termsBox());
    await user.click(privacyBox());
    await user.click(submit());
    expect(await screen.findByRole('alert')).toHaveTextContent('Too many accounts created. Please try again in 1 hour.');
  });

  it('[TC-FE-AUTH-026] while creating the account the button reads "Creating account..." and is disabled', async () => {
    const { user } = setup();
    const release = deferred();
    server.use(
      http.post(`${API}/auth/register`, async () => {
        await release.promise;
        return ok({ token: 'tok-new', user: NEW_USER }, 201);
      })
    );
    await fillForm(user);
    await user.click(termsBox());
    await user.click(privacyBox());
    await user.click(submit());
    expect(await screen.findByRole('button', { name: 'Creating account...' })).toBeDisabled();
    release.resolve();
    await waitFor(() => expect(currentLocation()).toBe('/dashboard'));
  });

  it('[TC-FE-AUTH-027] configured Terms and Privacy URLs render as new-tab links with noopener', async () => {
    setup({ termsUrl: 'https://legal.qa.example.com/terms', privacyPolicyUrl: 'https://legal.qa.example.com/privacy' });
    const terms = await screen.findByRole('link', { name: 'Terms of Service' });
    const privacy = screen.getByRole('link', { name: 'Privacy Policy' });
    expect(terms).toHaveAttribute('href', 'https://legal.qa.example.com/terms');
    expect(privacy).toHaveAttribute('href', 'https://legal.qa.example.com/privacy');
    for (const link of [terms, privacy]) {
      expect(link).toHaveAttribute('target', '_blank');
      expect(link).toHaveAttribute('rel', expect.stringContaining('noopener'));
    }
  });

  it('[TC-FE-AUTH-028] with no policy URLs configured (or the lookup failing) consent labels are plain text, never broken links, and registration still works', async () => {
    const { user, bodies } = setup('error');
    await fillForm(user);
    expect(screen.queryByRole('link', { name: 'Terms of Service' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Privacy Policy' })).not.toBeInTheDocument();
    await user.click(termsBox());
    await user.click(privacyBox());
    await user.click(submit());
    await waitFor(() => expect(bodies).toHaveLength(1));
  });

  it('[TC-FE-AUTH-029] required fields and a malformed email block submission before any request', async () => {
    const { user, bodies } = setup();
    await user.click(termsBox());
    await user.click(privacyBox());
    await user.click(submit());
    expect(field('Full Name')).toBeInvalid();
    await user.type(field('Full Name'), 'Neha New');
    await user.type(field('Email Address'), 'neha-at-example');
    await user.type(field('Password'), 'Password123');
    await user.type(field('Confirm Password'), 'Password123');
    await user.click(submit());
    expect(field('Email Address')).toBeInvalid();
    expect(bodies).toHaveLength(0);
  });

  it('[TC-FE-AUTH-030] "Sign in" link returns to /login', async () => {
    const { user } = setup();
    await user.click(screen.getByRole('link', { name: 'Sign in' }));
    expect(currentLocation()).toBe('/login');
  });

  it('[TC-FE-AUTH-031] a network failure during registration shows an error and keeps the entered data', async () => {
    const { user } = setup();
    server.use(http.post(`${API}/auth/register`, () => HttpResponse.error()));
    await fillForm(user);
    await user.click(termsBox());
    await user.click(privacyBox());
    await user.click(submit());
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(field('Email Address')).toHaveValue('neha@qa.example.com');
    expect(submit()).toBeEnabled();
  });
});
