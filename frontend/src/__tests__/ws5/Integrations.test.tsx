/**
 * QA-3 WS5: Employer integrations settings (M13 integrations).
 * Page: pages/employer/EmployerIntegrationsPage.tsx
 */
import { describe, expect, it } from 'vitest';
import { screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import EmployerIntegrationsPage from '../../pages/employer/EmployerIntegrationsPage';
import type { EmployerIntegrationConnection, EmployerIntegrationDelivery } from '../../api/employerApi';
import { renderWithProviders } from '../../test/render';
import { fail } from '../../test/fakeBackend';
import {
  API,
  ARCHIVED_COMPANY,
  NOW,
  ORG,
  answerConfirm,
  captureRequests,
  ok,
  server,
  settle,
  sidebarNotificationsHandler,
  signInAs,
  signInInstituteOwner,
  INSTITUTE,
} from './helpers';

const ROUTE = '/organizations/:organizationId/employer/integrations';

const connection = (overrides: Partial<EmployerIntegrationConnection> = {}): EmployerIntegrationConnection => ({
  id: 'conn-1',
  type: 'webhook',
  provider: 'generic',
  name: 'Slack notifier',
  status: 'active',
  config: { baseUrl: 'https://hooks.qa.example.com/enterskill', enabledEventTypes: ['report_ready'] },
  hasSigningSecret: true,
  connectionVersion: 'v1',
  lastValidatedAt: NOW,
  createdAt: NOW,
  updatedAt: NOW,
  ...overrides,
});

const delivery = (overrides: Partial<EmployerIntegrationDelivery> = {}): EmployerIntegrationDelivery => ({
  id: 'del-1',
  connectionId: 'conn-1',
  eventType: 'report_ready',
  status: 'delivered',
  attemptCount: 1,
  lastAttemptAt: NOW,
  deliveredAt: NOW,
  responseStatus: 200,
  createdAt: NOW,
  ...overrides,
});

let store: EmployerIntegrationConnection[] = [];
function integrations(list: EmployerIntegrationConnection[]) {
  store = list;
  server.use(
    sidebarNotificationsHandler(),
    http.get(`${API}/organizations/:organizationId/integrations`, () => ok({ connections: store }))
  );
}

async function renderPage(org = ORG) {
  const r = renderWithProviders(<EmployerIntegrationsPage />, { path: `/organizations/${org}/employer/integrations`, route: ROUTE });
  await settle();
  return r;
}

const card = (name: string) => screen.getByText(name).closest('.surface-muted') as HTMLElement;

describe('EmployerIntegrationsPage', () => {
  it('[TC-FE-INTEG-001] groups connections into Webhooks / ATS / Calendar with empty states per section', async () => {
    signInAs('COMPANY_OWNER');
    integrations([connection(), connection({ id: 'c2', type: 'ats', provider: 'custom', name: 'In-house ATS', mappingCount: 3 })]);
    await renderPage();
    expect(screen.getByRole('heading', { name: 'Webhooks' })).toBeInTheDocument();
    expect(screen.getByText('Slack notifier')).toBeInTheDocument();
    expect(screen.getByText('In-house ATS')).toBeInTheDocument();
    expect(screen.getByText('3 entity mapping(s)')).toBeInTheDocument();
    expect(screen.getByText('No calendar connections yet.')).toBeInTheDocument();
    expect(screen.queryByText('No webhooks connections yet.')).not.toBeInTheDocument();
  });

  it('[TC-FE-INTEG-002] never displays a stored secret; shows endpoint, status and last error', async () => {
    signInAs('COMPANY_OWNER');
    integrations([connection({ status: 'error', lastError: 'HTTP 500 from endpoint' })]);
    await renderPage();
    const c = card('Slack notifier');
    expect(within(c).getByText('error')).toBeInTheDocument();
    expect(within(c).getByText('https://hooks.qa.example.com/enterskill')).toBeInTheDocument();
    expect(within(c).getByText(/HTTP 500 from endpoint/)).toBeInTheDocument();
    expect(screen.queryByText(/Signing secret/)).not.toBeInTheDocument();
  });

  it('[TC-FE-INTEG-003] unsupported providers are labelled "not yet implemented" and offer no Test or deliveries', async () => {
    signInAs('COMPANY_OWNER');
    integrations([connection({ id: 'c3', type: 'ats', provider: 'greenhouse', name: 'Greenhouse', config: {} })]);
    await renderPage();
    const c = card('Greenhouse');
    expect(within(c).getByText(/not yet implemented/)).toBeInTheDocument();
    expect(within(c).queryByRole('button', { name: 'Test' })).not.toBeInTheDocument();
    expect(within(c).queryByRole('button', { name: 'Recent Deliveries' })).not.toBeInTheDocument();
    expect(within(c).getByRole('button', { name: 'Validate' })).toBeInTheDocument();
  });

  it.each([
    ['TC-FE-INTEG-004', 'COMPANY_OWNER', true],
    ['TC-FE-INTEG-020', 'COMPANY_ADMIN', true],
    ['TC-FE-INTEG-021', 'RECRUITER', false],
    ['TC-FE-INTEG-022', 'ORG_MEMBER', false],
  ] as const)('[%s] %s: integration write controls follow organization:update (allowed=%s)', async (_id, role, allowed) => {
    signInAs(role);
    integrations([connection()]);
    await renderPage();
    expect(screen.getByText('Slack notifier')).toBeInTheDocument();
    expect(!!screen.queryByRole('button', { name: 'Add Integration' })).toBe(allowed);
    expect(!!screen.queryByRole('button', { name: 'Disable' })).toBe(allowed);
    expect(!!screen.queryByRole('button', { name: 'Validate' })).toBe(allowed);
  });

  it('[TC-FE-INTEG-005] an archived organization is read-only even for the owner', async () => {
    signInAs('COMPANY_OWNER', ARCHIVED_COMPANY);
    integrations([connection()]);
    await renderPage();
    expect(screen.getByText('Slack notifier')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add Integration' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Disable' })).not.toBeInTheDocument();
  });

  it('[TC-FE-INTEG-006] Create is disabled until a non-blank name is entered', async () => {
    signInAs('COMPANY_OWNER');
    integrations([]);
    const { user } = await renderPage();
    await user.click(screen.getByRole('button', { name: 'Add Integration' }));
    const create = screen.getByRole('button', { name: 'Create' });
    expect(create).toBeDisabled();
    await user.type(screen.getByPlaceholderText('e.g. Slack notifier'), '   ');
    expect(create).toBeDisabled();
    await user.type(screen.getByPlaceholderText('e.g. Slack notifier'), 'Ops hook');
    expect(create).toBeEnabled();
  });

  it('[TC-FE-INTEG-007] creates a webhook with URL and selected events, shows the signing secret once, and reloads', async () => {
    signInAs('COMPANY_OWNER');
    integrations([]);
    let sent: unknown = null;
    server.use(
      http.post(`${API}/organizations/:organizationId/integrations`, async ({ request }) => {
        sent = await request.json();
        const created = connection({ id: 'conn-new', name: 'Ops hook' });
        store = [created];
        return ok({ ...created, signingSecret: 'whsec_qa_only_123' }, 201);
      })
    );
    const { user } = await renderPage();
    await user.click(screen.getByRole('button', { name: 'Add Integration' }));
    await user.type(screen.getByPlaceholderText('e.g. Slack notifier'), 'Ops hook');
    await user.type(screen.getByPlaceholderText('https://example.com/webhooks/enterskill'), 'https://hooks.qa.example.com/x');
    await user.click(screen.getByRole('checkbox', { name: 'report ready' }));
    await user.click(screen.getByRole('checkbox', { name: 'interview completed' }));
    await user.click(screen.getByRole('button', { name: 'Create' }));
    await settle();
    expect(sent).toEqual({
      type: 'webhook',
      provider: 'generic',
      name: 'Ops hook',
      config: { baseUrl: 'https://hooks.qa.example.com/x', enabledEventTypes: ['report_ready', 'interview_completed'] },
    });
    expect(screen.getByText(/Signing secret \(shown once/)).toBeInTheDocument();
    expect(screen.getByText('whsec_qa_only_123')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Create' })).not.toBeInTheDocument();
  });

  it('[TC-FE-INTEG-008] leaving events empty subscribes to all (no enabledEventTypes, no baseUrl sent)', async () => {
    signInAs('COMPANY_OWNER');
    integrations([]);
    let sent: { config?: Record<string, unknown> } | null = null;
    server.use(
      http.post(`${API}/organizations/:organizationId/integrations`, async ({ request }) => {
        sent = (await request.json()) as { config?: Record<string, unknown> };
        return ok(connection({ id: 'c9' }), 201);
      })
    );
    const { user } = await renderPage();
    await user.click(screen.getByRole('button', { name: 'Add Integration' }));
    await user.type(screen.getByPlaceholderText('e.g. Slack notifier'), 'All events');
    await user.click(screen.getByRole('button', { name: 'Create' }));
    await settle();
    expect(sent).not.toBeNull();
    expect(sent!.config).toEqual({});
  });

  it('[TC-FE-INTEG-009] switching type resets the provider list; unsupported calendar providers hide URL and events', async () => {
    signInAs('COMPANY_OWNER');
    integrations([]);
    const { user } = await renderPage();
    await user.click(screen.getByRole('button', { name: 'Add Integration' }));
    const [typeSelect, providerSelect] = screen.getAllByRole('combobox');
    await user.selectOptions(typeSelect, 'calendar');
    expect(providerSelect).toHaveValue('google_calendar');
    expect(within(providerSelect).getAllByRole('option').map((o) => o.textContent?.trim())).toEqual([
      'google calendar (not yet implemented)',
      'microsoft calendar (not yet implemented)',
    ]);
    expect(screen.queryByPlaceholderText('https://example.com/webhooks/enterskill')).not.toBeInTheDocument();
    await user.selectOptions(typeSelect, 'ats');
    expect(providerSelect).toHaveValue('custom');
    expect(screen.getByPlaceholderText('https://example.com/webhooks/enterskill')).toBeInTheDocument();
  });

  it('[TC-FE-INTEG-010] a rejected create (e.g. invalid URL) shows the backend message and keeps the form open', async () => {
    signInAs('COMPANY_OWNER');
    integrations([]);
    server.use(http.post(`${API}/organizations/:organizationId/integrations`, () => fail(400, 'baseUrl must be a valid https URL')));
    const { user } = await renderPage();
    await user.click(screen.getByRole('button', { name: 'Add Integration' }));
    await user.type(screen.getByPlaceholderText('e.g. Slack notifier'), 'Bad');
    await user.type(screen.getByPlaceholderText('https://example.com/webhooks/enterskill'), 'ftp://nope');
    await user.click(screen.getByRole('button', { name: 'Create' }));
    await settle();
    expect(screen.getByText('baseUrl must be a valid https URL')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create' })).toBeEnabled();
    expect(screen.getByPlaceholderText('e.g. Slack notifier')).toHaveValue('Bad');
  });

  it('[TC-FE-INTEG-011] closing the form discards the draft', async () => {
    signInAs('COMPANY_OWNER');
    integrations([]);
    const { user } = await renderPage();
    await user.click(screen.getByRole('button', { name: 'Add Integration' }));
    await user.type(screen.getByPlaceholderText('e.g. Slack notifier'), 'Draft');
    const heading = screen.getByRole('heading', { name: 'Add Integration' });
    await user.click(within(heading.parentElement as HTMLElement).getByRole('button'));
    await user.click(screen.getByRole('button', { name: 'Add Integration' }));
    expect(screen.getByPlaceholderText('e.g. Slack notifier')).toHaveValue('');
  });

  it('[TC-FE-INTEG-012] Disable asks for confirmation; cancelling sends nothing', async () => {
    signInAs('COMPANY_OWNER');
    integrations([connection()]);
    const confirm = answerConfirm(false);
    const cap = captureRequests();
    const { user } = await renderPage();
    await user.click(screen.getByRole('button', { name: 'Disable' }));
    await settle();
    expect(confirm).toHaveBeenCalledWith('Disable this integration? It will stop receiving events.');
    expect(cap.find('POST', '/disable')).toHaveLength(0);
    cap.stop();
  });

  it('[TC-FE-INTEG-013] confirmed Disable posts to the connection and the reloaded card hides Disable', async () => {
    signInAs('COMPANY_OWNER');
    integrations([connection()]);
    answerConfirm(true);
    let disabledId = '';
    server.use(
      http.post(`${API}/organizations/:organizationId/integrations/:connectionId/disable`, ({ params }) => {
        disabledId = String(params.connectionId);
        store = [connection({ status: 'disabled' })];
        return ok(store[0]);
      })
    );
    const { user } = await renderPage();
    await user.click(screen.getByRole('button', { name: 'Disable' }));
    await settle();
    expect(disabledId).toBe('conn-1');
    expect(within(card('Slack notifier')).getByText('disabled')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Disable' })).not.toBeInTheDocument();
  });

  it('[TC-QA6C-POL-003] QA-BL-420: a disabled connection offers Enable; a failed validation shows the server message, a successful enable reloads the card as active', async () => {
    signInAs('COMPANY_OWNER');
    integrations([connection({ status: 'disabled' })]);
    let calls = 0;
    server.use(
      http.post(`${API}/organizations/:organizationId/integrations/:connectionId/enable`, () => {
        calls += 1;
        if (calls === 1) return fail(422, 'Integration validation failed: not_configured', 'INTEGRATION_VALIDATION_FAILED');
        store = [connection({ status: 'active' })];
        return ok({ ...store[0], available: true, reason: 'ok' });
      })
    );
    const { user } = await renderPage();
    expect(screen.queryByRole('button', { name: 'Disable' })).not.toBeInTheDocument();
    await user.click(within(card('Slack notifier')).getByRole('button', { name: 'Enable' }));
    await settle();
    expect(within(card('Slack notifier')).getByText('Integration validation failed: not_configured')).toBeInTheDocument();
    expect(within(card('Slack notifier')).getByText('disabled')).toBeInTheDocument();
    await user.click(within(card('Slack notifier')).getByRole('button', { name: 'Enable' }));
    await settle();
    expect(calls).toBe(2);
    expect(within(card('Slack notifier')).getByText('active')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Enable' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Disable' })).toBeInTheDocument();
  });

  it('[TC-QA6C-POL-004] QA-BL-420: creating a connection for a provider with a disabled connection shows the 409 server message', async () => {
    signInAs('COMPANY_OWNER');
    integrations([connection({ status: 'disabled' })]);
    const message = 'A disabled generic integration connection ("Slack notifier") already exists in this organization. Re-enable that connection instead of creating a new one.';
    server.use(http.post(`${API}/organizations/:organizationId/integrations`, () => fail(409, message, 'INTEGRATION_PROVIDER_DISABLED')));
    const { user } = await renderPage();
    await user.click(screen.getByRole('button', { name: 'Add Integration' }));
    await user.type(screen.getByPlaceholderText('e.g. Slack notifier'), 'Another');
    await user.click(screen.getByRole('button', { name: 'Create' }));
    await settle();
    expect(screen.getByText(message)).toBeInTheDocument();
  });

  it('[TC-FE-INTEG-014] Test reports a failed test event inline (success:false body)', async () => {
    signInAs('COMPANY_OWNER');
    integrations([connection()]);
    server.use(
      http.post(`${API}/organizations/:organizationId/integrations/:connectionId/test`, () =>
        ok({ success: false, responseStatus: 404, errorMessage: 'Endpoint returned HTTP 404' })
      )
    );
    const { user } = await renderPage();
    await user.click(screen.getByRole('button', { name: 'Test' }));
    await settle();
    expect(within(card('Slack notifier')).getByText('Endpoint returned HTTP 404')).toBeInTheDocument();
  });

  it('[TC-FE-INTEG-015] Validate failure is shown on that connection only', async () => {
    signInAs('COMPANY_OWNER');
    integrations([connection(), connection({ id: 'c2', name: 'Second hook' })]);
    server.use(
      http.post(`${API}/organizations/:organizationId/integrations/:connectionId/validate`, ({ params }) =>
        params.connectionId === 'conn-1' ? fail(409, 'Endpoint unreachable') : ok({ ...connection(), available: true })
      )
    );
    const { user } = await renderPage();
    await user.click(within(card('Slack notifier')).getByRole('button', { name: 'Validate' }));
    await settle();
    expect(within(card('Slack notifier')).getByText('Endpoint unreachable')).toBeInTheDocument();
    expect(within(card('Second hook')).queryByText('Endpoint unreachable')).not.toBeInTheDocument();
  });

  it('[TC-FE-INTEG-016] Recent Deliveries lists deliveries; Retry appears only for failed/dead-letter rows and re-fetches', async () => {
    signInAs('COMPANY_OWNER');
    integrations([connection()]);
    let deliveries = [delivery(), delivery({ id: 'del-2', status: 'failed', responseStatus: 500, deliveredAt: undefined, attemptCount: 3 })];
    let retried = '';
    server.use(
      http.get(`${API}/organizations/:organizationId/integrations/:connectionId/deliveries`, () => ok({ deliveries })),
      http.post(`${API}/organizations/:organizationId/integrations/:connectionId/deliveries/:deliveryId/retry`, ({ params }) => {
        retried = String(params.deliveryId);
        deliveries = [delivery(), delivery({ id: 'del-2', status: 'pending', attemptCount: 3 })];
        return ok(deliveries[1]);
      })
    );
    const { user } = await renderPage();
    await user.click(screen.getByRole('button', { name: 'Recent Deliveries' }));
    await settle();
    const rows = screen.getAllByRole('row').slice(1);
    expect(rows).toHaveLength(2);
    expect(within(rows[0]).queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
    expect(within(rows[1]).getByText('failed')).toBeInTheDocument();
    await user.click(within(rows[1]).getByRole('button', { name: 'Retry' }));
    await settle();
    expect(retried).toBe('del-2');
    expect(within(screen.getAllByRole('row')[2]).getByText('pending')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Hide Deliveries' }));
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('[TC-FE-INTEG-017] empty delivery history reads "No deliveries yet."', async () => {
    signInAs('COMPANY_OWNER');
    integrations([connection()]);
    server.use(http.get(`${API}/organizations/:organizationId/integrations/:connectionId/deliveries`, () => ok({ deliveries: [] })));
    const { user } = await renderPage();
    await user.click(screen.getByRole('button', { name: 'Recent Deliveries' }));
    await settle();
    expect(screen.getByText('No deliveries yet.')).toBeInTheDocument();
  });

  it('[TC-FE-INTEG-018] list failure shows the error with Try Again', async () => {
    signInAs('COMPANY_OWNER');
    server.use(sidebarNotificationsHandler(), http.get(`${API}/organizations/:organizationId/integrations`, () => fail(500, 'Integrations unavailable')));
    const { user } = await renderPage();
    expect(screen.getByText('Integrations unavailable')).toBeInTheDocument();
    integrations([connection()]);
    await user.click(screen.getByRole('button', { name: 'Try Again' }));
    await settle();
    expect(screen.getByText('Slack notifier')).toBeInTheDocument();
  });

  it('[TC-QA6C2-POL-025] QA-BL-442: Disconnect asks for confirmation in a dialog; Cancel sends nothing; confirming shows the server message and the card as disconnected without actions', async () => {
    signInAs('COMPANY_OWNER');
    integrations([connection()]);
    const calls: string[] = [];
    server.use(
      http.post(`${API}/organizations/:organizationId/integrations/:connectionId/disconnect`, ({ params }) => {
        calls.push(String(params.connectionId));
        store = [connection({ status: 'disconnected', config: {}, hasSigningSecret: false, lastValidatedAt: undefined, disconnectedAt: NOW })];
        return HttpResponse.json({ success: true, message: 'Integration connection disconnected. Its stored credentials were removed.', data: { ...store[0], previousStatus: 'active' } });
      })
    );
    const { user } = await renderPage();
    const opener = within(card('Slack notifier')).getByRole('button', { name: 'Disconnect' });
    await user.click(opener);
    const dialog = screen.getByRole('alertdialog', { name: 'Disconnect Slack notifier?' });
    expect(dialog).toHaveAccessibleDescription(/stored signing secret and connection settings are permanently removed/);
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(opener).toHaveFocus();
    expect(calls).toEqual([]);

    await user.click(opener);
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Disconnect' }));
    await settle();
    expect(calls).toEqual(['conn-1']);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Integration connection disconnected. Its stored credentials were removed.');
    const disconnected = card('Slack notifier');
    expect(within(disconnected).getByText('disconnected')).toBeInTheDocument();
    expect(within(disconnected).getByText(/its stored credentials were removed\. Add a new integration to connect again\./)).toBeInTheDocument();
    for (const name of ['Validate', 'Test', 'Disable', 'Enable', 'Disconnect']) {
      expect(within(disconnected).queryByRole('button', { name })).not.toBeInTheDocument();
    }
    expect(within(disconnected).queryByText('https://hooks.qa.example.com/enterskill')).not.toBeInTheDocument();
  });

  it('[TC-QA6C2-POL-026] QA-BL-442: a refused disconnect keeps the dialog open with the server message; disabled connections can be disconnected; members without organization:update see no Disconnect', async () => {
    signInAs('COMPANY_OWNER');
    integrations([connection({ status: 'disabled' })]);
    server.use(
      http.post(`${API}/organizations/:organizationId/integrations/:connectionId/disconnect`, () =>
        fail(409, 'This integration connection is already disconnected', 'INTEGRATION_ALREADY_DISCONNECTED')
      )
    );
    const { user, unmount } = await renderPage();
    await user.click(within(card('Slack notifier')).getByRole('button', { name: 'Disconnect' }));
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Disconnect' }));
    await settle();
    const dialog = screen.getByRole('alertdialog');
    expect(within(dialog).getByText('This integration connection is already disconnected')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    unmount();

    signInAs('RECRUITER');
    integrations([connection()]);
    await renderPage();
    expect(screen.getByText('Slack notifier')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Disconnect' })).not.toBeInTheDocument();
  });

  it('[TC-FE-INTEG-019] non-company organization is refused without listing integrations', async () => {
    signInInstituteOwner();
    server.use(sidebarNotificationsHandler());
    const cap = captureRequests();
    await renderPage(INSTITUTE.id);
    expect(screen.getByText("You don't have access to integrations.")).toBeInTheDocument();
    expect(cap.find('GET', '/integrations')).toHaveLength(0);
    cap.stop();
  });
});
