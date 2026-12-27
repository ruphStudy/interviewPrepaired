/**
 * QA Phase 2, group A: Super Admin visibility of transactional email deliveries, privacy audit entries and the
 * object-storage orphan diagnostic, over real HTTP. Emails go through the real TransactionalEmailService into the
 * capture sink; storage uses the QA-only local provider in a temporary directory.
 */
import { api } from '../helpers/app';
import { createUser, authHeader, testEmail } from '../helpers/factories';
import { captureEmails, EmailSink } from '../helpers/emailSink';
import { transactionalEmailService } from '../../../src/services/TransactionalEmailService';
import { EmailTemplateCode } from '../../../src/constants/email';
import { EmailDelivery } from '../../../src/models/EmailDelivery.model';
import { PrivacyActionAudit } from '../../../src/models/PrivacyActionAudit.model';
import EmployerCandidateResumeSource from '../../../src/models/EmployerCandidateResumeSource.model';
import OrganizationKnowledgeDocument from '../../../src/models/OrganizationKnowledgeDocument.model';
import { getObjectStorageProvider } from '../../../src/storage';
import { ADMIN_BASE, createSuperAdmin, oid } from './fixtures';
import { Types } from 'mongoose';

let mail: EmailSink;
beforeEach(() => {
  mail = captureEmails();
});
afterEach(() => mail.restore());

async function sendQaEmail(to: string, templateCode: EmailTemplateCode, label: string) {
  return transactionalEmailService.sendTransactionalEmail({
    to,
    templateCode,
    subject: `QA ${label}`,
    html: `<p>Secret link https://qa.example.com/reset-password/QA-SECRET-TOKEN-${label}</p>`,
    text: `Secret link https://qa.example.com/reset-password/QA-SECRET-TOKEN-${label}`,
    idempotencyKey: `qa-admin-email:${label}`,
  });
}

describe('Email delivery visibility', () => {
  it('[TC-ADM-EML-001] deliveries are listed with a masked recipient and never the body, token or full address; filters and paging work', async () => {
    const { token } = await createSuperAdmin();
    const alice = testEmail('mailbox-alice');
    const bob = testEmail('mailbox-bob');
    const sentRows = [
      await sendQaEmail(alice, EmailTemplateCode.PASSWORD_RESET, 'reset-a'),
      await sendQaEmail(bob, EmailTemplateCode.EMAIL_VERIFICATION, 'verify-b'),
      await sendQaEmail(bob, EmailTemplateCode.PASSWORD_RESET, 'reset-b'),
    ];
    expect(mail.messages).toHaveLength(3);
    // Distinct creation times, so "newest first" has exactly one right answer.
    for (const [i, d] of sentRows.entries()) {
      await EmailDelivery.collection.updateOne({ _id: d._id }, { $set: { createdAt: new Date(Date.now() - (3 - i) * 60_000) } });
    }

    const res = await api().get(`${ADMIN_BASE}/email-deliveries`).set(authHeader(token));
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ page: 1, limit: 20, total: 3 });
    const body = JSON.stringify(res.body);
    expect(body).not.toContain('QA-SECRET-TOKEN');
    expect(body).not.toContain(alice);
    expect(body).not.toContain(bob);
    expect(body).not.toMatch(/pendingContent|recipientHash|idempotencyKey/);
    const first = res.body.data.deliveries[0];
    expect(first).toMatchObject({ templateCode: 'PASSWORD_RESET', status: 'sent', provider: 'dev-console', subjectSnapshot: 'QA reset-b', attemptCount: 1 });
    expect(first.recipientMasked).toMatch(/^m\*+@qa\.example\.com$/);

    const resets = await api().get(`${ADMIN_BASE}/email-deliveries?templateCode=PASSWORD_RESET`).set(authHeader(token));
    expect(resets.body.data.total).toBe(2);
    const sent = await api().get(`${ADMIN_BASE}/email-deliveries?status=sent&limit=1&page=3`).set(authHeader(token));
    expect(sent.body.data).toMatchObject({ page: 3, limit: 1, total: 3 });
    expect(sent.body.data.deliveries).toHaveLength(1);
    expect(sent.body.data.deliveries[0].subjectSnapshot).toBe('QA reset-a');
    const none = await api().get(`${ADMIN_BASE}/email-deliveries?status=bounced`).set(authHeader(token));
    expect(none.body.data).toMatchObject({ total: 0, deliveries: [] });
  });

  it('[TC-ADM-EML-002] the delivery detail is the same masked shape; unknown is 404 and malformed ids or paging are 400', async () => {
    const { token } = await createSuperAdmin();
    const to = testEmail('detail-mail');
    const delivery = await sendQaEmail(to, EmailTemplateCode.ACCOUNT_SETUP, 'setup-detail');
    const res = await api().get(`${ADMIN_BASE}/email-deliveries/${delivery._id}`).set(authHeader(token));
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ id: delivery._id.toString(), templateCode: 'ACCOUNT_SETUP', status: 'sent', maxAttempts: 5 });
    expect(JSON.stringify(res.body)).not.toContain(to);
    expect(JSON.stringify(res.body)).not.toContain('QA-SECRET-TOKEN');
    // The rendered content is dropped from the database once the delivery is terminal.
    const stored = await EmailDelivery.findById(delivery._id).select('+pendingContent');
    expect(stored!.pendingContent).toBeUndefined();

    expect((await api().get(`${ADMIN_BASE}/email-deliveries/${oid()}`).set(authHeader(token))).status).toBe(404);
    expect((await api().get(`${ADMIN_BASE}/email-deliveries/nope`).set(authHeader(token))).status).toBe(400);
    expect((await api().get(`${ADMIN_BASE}/email-deliveries?limit=101`).set(authHeader(token))).status).toBe(400);
  });

  it('[TC-ADM-EML-003] the same business event (idempotency key) is delivered and recorded once, even when sent twice at the same time', async () => {
    const to = testEmail('idem-mail');
    const [a, b] = await Promise.all([sendQaEmail(to, EmailTemplateCode.PASSWORD_RESET, 'idem'), sendQaEmail(to, EmailTemplateCode.PASSWORD_RESET, 'idem')]);
    expect(a._id.toString()).toBe(b._id.toString());
    expect(await EmailDelivery.countDocuments({ idempotencyKey: 'qa-admin-email:idem' })).toBe(1);
    expect(mail.to(to)).toHaveLength(1);
  });
});

describe('Privacy audit visibility', () => {
  it('[TC-ADM-PRV-001] privacy audit entries are listed newest first with safe fields only (no metadata), filterable and paged', async () => {
    const { user: admin, token } = await createSuperAdmin();
    const subject = await createUser({ label: 'privacy-subject' });
    const del = await api().delete(`${ADMIN_BASE}/users/${subject._id}`).set(authHeader(token));
    expect(del.status).toBe(202);
    const exportAudit = await PrivacyActionAudit.create({ action: 'export_requested', actorUserId: admin._id, subjectUserId: admin._id, status: 'completed', metadata: { note: 'QA-PRIVATE-METADATA' } });
    await PrivacyActionAudit.collection.updateOne({ _id: exportAudit._id }, { $set: { createdAt: new Date(Date.now() + 60_000) } });

    const res = await api().get(`${ADMIN_BASE}/privacy-audit`).set(authHeader(token));
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ page: 1, limit: 20, total: 2, pages: 1 });
    expect(res.body.data.entries.map((e: { action: string }) => e.action)).toEqual(['export_requested', 'deletion_requested']);
    expect(JSON.stringify(res.body)).not.toMatch(/metadata|QA-PRIVATE-METADATA/);
    const deletion = res.body.data.entries[1];
    expect(deletion).toMatchObject({ status: 'processing', actorUserId: admin._id.toString(), subjectUserId: subject._id.toString() });

    const filtered = await api().get(`${ADMIN_BASE}/privacy-audit?action=deletion_requested&status=processing`).set(authHeader(token));
    expect(filtered.body.data.entries).toHaveLength(1);
    expect(filtered.body.data.total).toBe(1);
    const paged = await api().get(`${ADMIN_BASE}/privacy-audit?limit=1&page=2`).set(authHeader(token));
    expect(paged.body.data).toMatchObject({ page: 2, limit: 1, total: 2, pages: 2 });
    expect(paged.body.data.entries[0].action).toBe('deletion_requested');
    expect((await api().get(`${ADMIN_BASE}/privacy-audit?page=0`).set(authHeader(token))).status).toBe(400);
  });
});

describe('Object storage orphan diagnostic', () => {
  it('[TC-ADM-STO-001] the scan reports rows whose stored object is missing, ignores present objects, and deletes nothing', async () => {
    const { token } = await createSuperAdmin();
    const provider = getObjectStorageProvider();
    expect(provider?.name).toBe('local');
    const presentKey = `qa-phase2-admin/${new Types.ObjectId()}/present.pdf`;
    const missingResume = `qa-phase2-admin/${new Types.ObjectId()}/missing-resume.pdf`;
    const missingDoc = `qa-phase2-admin/${new Types.ObjectId()}/missing-doc.txt`;
    await provider!.uploadObject({ objectKey: presentKey, body: Buffer.from('%PDF-1.4 QA'), contentType: 'application/pdf' });
    try {
      const resumeRow = (key: string) => ({ organizationId: new Types.ObjectId(), candidateId: new Types.ObjectId(), version: 1, storageProvider: 'local', storedFileName: key, createdAt: new Date() });
      const present = await EmployerCandidateResumeSource.collection.insertOne(resumeRow(presentKey));
      const orphanResume = await EmployerCandidateResumeSource.collection.insertOne(resumeRow(missingResume));
      const orphanDoc = await OrganizationKnowledgeDocument.collection.insertOne({ storageProvider: 'local', storedFileName: missingDoc, createdAt: new Date() });
      await OrganizationKnowledgeDocument.collection.insertOne({ sourceType: 'text', createdAt: new Date() });

      const res = await api().get(`${ADMIN_BASE}/storage/orphan-scan`).set(authHeader(token));
      expect(res.status).toBe(200);
      expect(res.body.data.providerAvailable).toBe(true);
      expect(res.body.data.sampledResumes).toBe(2);
      expect(res.body.data.sampledKnowledgeDocuments).toBe(1);
      expect(res.body.data.orphanedMetadata).toEqual(
        expect.arrayContaining([
          { collection: 'EmployerCandidateResumeSource', id: orphanResume.insertedId.toString(), objectKey: missingResume },
          { collection: 'OrganizationKnowledgeDocument', id: orphanDoc.insertedId.toString(), objectKey: missingDoc },
        ])
      );
      expect(res.body.data.orphanedMetadata).toHaveLength(2);
      expect(res.body.data.orphanedMetadata.some((o: { id: string }) => o.id === present.insertedId.toString())).toBe(false);
      expect(await EmployerCandidateResumeSource.collection.countDocuments()).toBe(2);
      expect((await provider!.headObject(presentKey)).exists).toBe(true);
    } finally {
      await provider!.deleteObject(presentKey);
    }
  });
});
