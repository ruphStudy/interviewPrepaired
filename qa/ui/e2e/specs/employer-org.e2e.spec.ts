/**
 * QA Phase 5, workstream E4: company organizations and their people, full stack.
 *
 * A signed-in individual user creates a company (organization + owner membership) and edits the employer profile;
 * the owner invites an admin from the Members page and the invitee (an existing, verified account) accepts the
 * emailed link; a recruiter joins through the Recruiters page and sees only what the recruiter role allows; an
 * ORG_MEMBER sees no hiring actions and the API refuses them. Every outcome is checked in this run's QA database.
 * (Super Admin provisioning P0-04 belongs to E3; cross-organization isolation and suspension in depth to E6.)
 */
import { test, expect, signIn, qaEmail, mailbox } from '../support/e2e';
import { secondDevice } from '../support/auth';
import {
  addInvitedMember,
  clickAndWait,
  companyOwner,
  inviteTokenOf,
  isApi,
  jobWithFinalizedJd,
  membership,
  navLabels,
  oid,
  userByEmail,
} from '../support/employer';

test.describe('Company organizations and roles (E4)', () => {
  test('[TC-E2E-EMP-001] An individual user creates a company (organization + owner membership) and edits the employer profile', async ({ page, api, db }) => {
    const user = await api.registerVerified('emp001', { name: 'Kavya Nair' });
    const orgName = `Lumen Fintech ${Date.now().toString(36)}`;
    await signIn(page, user.token);
    await page.goto('/organizations/new');
    await expect(page.getByRole('main').getByRole('heading', { name: 'Create Organization' })).toBeVisible();
    await page.getByRole('button', { name: 'Company' }).click();
    await page.getByLabel('Organization Name').fill(orgName);
    await page.getByLabel(/^Description/).fill('Payments infrastructure for Indian small businesses.');
    await page.getByLabel(/^Website/).fill('https://lumen.qa.example.com');
    await page.getByLabel(/^Contact Email/).fill(qaEmail('emp001contact'));
    await page.getByLabel(/^Industry/).fill('Financial Services');
    await page.getByLabel(/^Company Size/).selectOption({ index: 2 });
    const created = await clickAndWait(page, 'Create Organization', '/organizations', 'POST', 201);
    const orgId = String((await created.json()).data.organization.id);
    await expect(page).toHaveURL(new RegExp(`/organizations/${orgId}/dashboard$`));

    const org = await db.collection('organizations').findOne({ _id: oid(orgId) });
    expect(org).toMatchObject({ name: orgName, type: 'company', status: 'active', website: 'https://lumen.qa.example.com' });
    expect(String(org!.ownerUserId)).toBe(user.id);
    expect(org!.companyProfile).toMatchObject({ industry: 'Financial Services' });
    expect(org!.companyProfile.companySize).toBeTruthy();
    const owner = await membership(db, orgId, user.id);
    expect(owner).toMatchObject({ role: 'owner', status: 'active' });
    expect(await db.collection('organization_members').countDocuments({ organizationId: oid(orgId) })).toBe(1);

    // The company navigation is offered, and the employer profile is editable by the owner.
    const labels = await navLabels(page);
    expect(labels).toEqual(expect.arrayContaining(['Employer Profile', 'Jobs', 'Candidates', 'Recruiters', 'Members']));
    expect(labels).not.toContain('Branches');
    await page.goto(`/organizations/${orgId}/employer/profile`);
    await page.getByRole('button', { name: 'Edit' }).click();
    await page.getByLabel('Official Name').fill(`${orgName} Private Limited`);
    await page.getByLabel('Headquarters').fill('Bengaluru, Karnataka');
    await page.getByLabel('Established Year').fill('2019');
    const hiringEmail = qaEmail('emp001hiring');
    await page.getByLabel('Hiring Email').fill(hiringEmail);
    await clickAndWait(page, 'Save Changes', `/organizations/${orgId}/company-profile`, 'PUT', 200);
    await expect(page.getByText('Bengaluru, Karnataka')).toBeVisible();
    const edited = await db.collection('organizations').findOne({ _id: oid(orgId) });
    expect(edited!.companyProfile).toMatchObject({
      officialName: `${orgName} Private Limited`,
      headquarters: 'Bengaluru, Karnataka',
      establishedYear: 2019,
      hiringEmail,
      industry: 'Financial Services',
    });
    // Reload shows the saved values (read back from the server).
    await page.reload();
    await expect(page.getByText(hiringEmail)).toBeVisible();
  });

  test('[TC-E2E-EMP-002] The owner invites an admin from the Members page; the invitee (existing account) accepts the emailed link and joins as admin', async ({ page, api, db, browser, baseURL }) => {
    const { owner, orgId } = await companyOwner(api, 'emp002owner', 'Arjun Menon', `Northwind Analytics ${Date.now().toString(36)}`);
    const invitee = await api.registerVerified('emp002admin', { name: 'Sneha Kulkarni' });
    await signIn(page, owner.token, { activeOrganizationId: orgId });
    await page.goto(`/organizations/${orgId}/members`);
    await page.getByRole('button', { name: 'Invitations' }).click();
    await page.getByRole('button', { name: 'Invite by Email' }).click();
    await page.getByLabel('Email').fill(invitee.email);
    await page.getByLabel('Role').selectOption('admin');
    const since = new Date().toISOString();
    await clickAndWait(page, 'Create Invitation', `/organizations/${orgId}/invitations`, 'POST', 201);
    await expect(page.getByRole('region', { name: 'Invitations' })).toContainText(invitee.email);
    const pending = await db.collection('organization_invitations').findOne({ organizationId: oid(orgId), email: invitee.email });
    expect(pending).toMatchObject({ role: 'admin', status: 'pending' });

    // The invitee opens the link from the captured email in their own signed-in browser.
    const mail = await mailbox.waitFor(invitee.email, /invited to join/i, { since });
    const link = mailbox.linkIn(mail, '/accept-invite/');
    const device = await secondDevice(browser, baseURL!);
    const ip = device.page;
    await signIn(ip, invitee.token);
    await ip.goto(link);
    await expect(ip.getByRole('heading', { name: "You've been invited" })).toBeVisible();
    await expect(ip.getByText(/Join .* as a/)).toContainText('admin');
    const accepted = ip.waitForResponse(isApi(`/organization-invitations/${encodeURIComponent(inviteTokenOf(link))}/accept`, 'POST'));
    await ip.getByRole('button', { name: 'Accept Invitation' }).click();
    expect((await accepted).status()).toBe(200);
    await expect(ip).toHaveURL(new RegExp(`/organizations/${orgId}/dashboard$`));
    expect(device.blocked).toEqual([]);
    await device.context.close();

    const member = await membership(db, orgId, invitee.id);
    expect(member).toMatchObject({ role: 'admin', status: 'active' });
    expect((await db.collection('organization_invitations').findOne({ _id: pending!._id }))!.status).toBe('accepted');
    // The owner now sees the admin on the Members tab.
    await page.reload();
    await expect(page.getByRole('region', { name: 'Members' })).toContainText('Sneha Kulkarni');
    await expect(page.getByRole('region', { name: 'Members' }).getByRole('row').filter({ hasText: 'Sneha Kulkarni' })).toContainText('admin');
  });

  test('[TC-E2E-EMP-003] A recruiter invited from the Recruiters page accepts while signed in and sees only recruiter navigation and actions; the API refuses admin actions', async ({ page, api, db, browser, baseURL }) => {
    const { owner, orgId } = await companyOwner(api, 'emp003owner', 'Farah Siddiqui', `Cobalt Hiring ${Date.now().toString(36)}`);
    const recruiter = await api.registerVerified('emp003rec', { name: 'Vikram Rao' });
    await signIn(page, owner.token, { activeOrganizationId: orgId });
    await page.goto(`/organizations/${orgId}/employer/recruiters`);
    await page.getByRole('button', { name: 'Invite Recruiter' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Name (optional)').fill('Vikram Rao');
    await dialog.getByLabel('Email').fill(recruiter.email);
    const since = new Date().toISOString();
    await clickAndWait(page, dialog.getByRole('button', { name: 'Send Invite' }), `/organizations/${orgId}/recruiters/invite`, 'POST', [200, 201]);
    await expect(page.getByText(recruiter.email)).toBeVisible();

    const mail = await mailbox.waitFor(recruiter.email, /invited to join/i, { since });
    const link = mailbox.linkIn(mail, '/accept-invite/');
    const device = await secondDevice(browser, baseURL!);
    const rp = device.page;
    await signIn(rp, recruiter.token);
    await rp.goto(link);
    await rp.getByRole('button', { name: 'Accept Invitation' }).click();
    await expect(rp).toHaveURL(new RegExp(`/organizations/${orgId}/dashboard$`));
    const member = await membership(db, orgId, recruiter.id);
    expect(member).toMatchObject({ role: 'recruiter', status: 'active' });

    // Recruiter navigation: hiring screens yes; nothing institute-only, no Admin.
    const labels = await navLabels(rp);
    expect(labels).toEqual(expect.arrayContaining(['Employer Profile', 'Jobs', 'Candidates', 'Recruiters', 'Knowledge Base']));
    for (const hidden of ['Branches', 'Students', 'Trainer Dashboard', 'Admin', 'Interview Templates']) expect(labels).not.toContain(hidden);
    // ...and no administrative actions on those screens.
    await rp.goto(`/organizations/${orgId}/employer/recruiters`);
    await expect(rp.getByRole('heading', { name: 'Recruiters', level: 1 })).toBeVisible();
    await expect(rp.getByRole('button', { name: 'Invite Recruiter' })).toHaveCount(0);
    await rp.goto(`/organizations/${orgId}/members`);
    await expect(rp.getByRole('region', { name: 'Members' })).toContainText('Vikram Rao');
    // members:view only: the member list, without the invitations tab or any invite / role / remove control.
    await expect(rp.getByRole('button', { name: 'Invitations' })).toHaveCount(0);
    await expect(rp.getByRole('button', { name: 'Invite by Email' })).toHaveCount(0);
    await expect(rp.getByRole('button', { name: 'Remove member' })).toHaveCount(0);
    await expect(rp.getByRole('combobox', { name: /^Role for / })).toHaveCount(0);
    await rp.goto(`/organizations/${orgId}/employer/profile`);
    await expect(rp.getByRole('heading', { name: /Employer Profile/ }).first()).toBeVisible();
    await expect(rp.getByRole('button', { name: 'Edit' })).toHaveCount(0);
    // Hiring actions are offered.
    await rp.goto(`/organizations/${orgId}/employer/jobs`);
    await expect(rp.getByRole('button', { name: 'New Job' }).first()).toBeVisible();
    expect(device.blocked).toEqual([]);
    await device.context.close();

    // The API agrees: members:manage and organization:update are refused (403), and nothing changed.
    const invite = await api.call('POST', `/organizations/${orgId}/invitations`, { token: recruiter.token, data: { email: qaEmail('emp003x'), role: 'member' } });
    expect(invite.status).toBe(403);
    const profile = await api.call('PUT', `/organizations/${orgId}/company-profile`, { token: recruiter.token, data: { headquarters: 'Mumbai' } });
    expect(profile.status).toBe(403);
    const recInvite = await api.call('POST', `/organizations/${orgId}/recruiters/invite`, { token: recruiter.token, data: { email: qaEmail('emp003y') } });
    expect(recInvite.status).toBe(403);
    expect(await db.collection('organization_invitations').countDocuments({ organizationId: oid(orgId), status: 'pending' })).toBe(0);
    expect((await db.collection('organizations').findOne({ _id: oid(orgId) }))!.companyProfile?.headquarters).not.toBe('Mumbai');
    void owner;
  });

  test('[TC-E2E-EMP-004] An ORG_MEMBER of a company sees jobs read-only: no candidate, member or hiring actions in the UI, and the API refuses them (403)', async ({ page, api, db }) => {
    const { owner, orgId } = await companyOwner(api, 'emp004owner', 'Rahul Bose', `Saffron Logistics ${Date.now().toString(36)}`);
    const jobId = await jobWithFinalizedJd(api, owner.token, orgId, 'Warehouse Operations Lead');
    const member = await addInvitedMember(api, owner, orgId, 'member', 'Tanvi Shah');
    expect(await membership(db, orgId, member.id)).toMatchObject({ role: 'member', status: 'active' });
    await signIn(page, member.token, { activeOrganizationId: orgId });
    await page.goto(`/organizations/${orgId}/dashboard`);

    const labels = await navLabels(page);
    expect(labels).toEqual(expect.arrayContaining(['Employer Profile', 'Jobs']));
    for (const hidden of ['Candidates', 'Members', 'Recruiters', 'Knowledge Base', 'Talent Skills']) expect(labels).not.toContain(hidden);

    await page.goto(`/organizations/${orgId}/employer/jobs`);
    await expect(page.getByText('Warehouse Operations Lead')).toBeVisible();
    await expect(page.getByRole('button', { name: 'New Job' })).toHaveCount(0);
    await page.goto(`/organizations/${orgId}/employer/jobs/${jobId}`);
    await expect(page.getByRole('heading', { name: 'Warehouse Operations Lead' })).toBeVisible();
    await expect(page.getByText('Status Actions')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Add Candidate' })).toHaveCount(0);

    const before = await db.collection('employer_jobs').countDocuments({ organizationId: oid(orgId) });
    expect((await api.call('POST', `/organizations/${orgId}/jobs`, { token: member.token, data: { title: 'Should Not Exist' } })).status).toBe(403);
    expect((await api.call('POST', `/organizations/${orgId}/jobs/${jobId}/status`, { token: member.token, data: { status: 'closed' } })).status).toBe(403);
    expect((await api.call('GET', `/organizations/${orgId}/candidates`, { token: member.token })).status).toBe(403);
    expect((await api.call('POST', `/organizations/${orgId}/candidates`, { token: member.token, data: { firstName: 'No', lastName: 'Body', email: qaEmail('emp004x') } })).status).toBe(403);
    expect(await db.collection('employer_jobs').countDocuments({ organizationId: oid(orgId) })).toBe(before);
    expect((await db.collection('employer_jobs').findOne({ _id: oid(jobId) }))!.status).toBe('open');
    expect(await userByEmail(db, member.email)).toBeTruthy();
  });
});
