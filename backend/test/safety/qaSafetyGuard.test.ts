/**
 * [TC-QA-SAFETY-001..008] Verifies, inside a real Jest run, that the QA safety
 * guard installed by test/setup/qaSafety.setup.js is in force before any
 * application code loads. If any of these fail, no other backend test result
 * can be trusted to be isolated from development data or paid services.
 */
import http from 'http';
import https from 'https';
import { AddressInfo } from 'net';
import mongoose from 'mongoose';
import { env } from '../../src/config/environment';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const guard = require('../../../qa/safety/guard');

describe('QA safety guard (backend Jest)', () => {
  it('[TC-QA-SAFETY-001] loads the application config with a loopback QA database only', () => {
    expect(process.env.QA_SAFETY_GUARD).toBe('on');
    expect(env.nodeEnv).toBe('test');
    expect(env.mongodbUri).toMatch(/^mongodb:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/[A-Za-z0-9-]+_qa(_[A-Za-z0-9-]+)?$/);
    expect(env.mongodbUri).not.toMatch(/\/interview-coach$/);
    expect(process.env.MONGODB_URI_PROD).toBe('');
  });

  it('[TC-QA-SAFETY-002] never loads backend/.env (dotenv is inert)', () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const dotenv = require('dotenv');
    expect(dotenv.config()).toEqual({ parsed: {} });
  });

  it('[TC-QA-SAFETY-003] replaces any OpenAI key with the inert QA key and pins the SDK to loopback', () => {
    expect(env.openaiApiKey).toBe('sk-qa-offline-not-a-real-key');
    expect(process.env.OPENAI_BASE_URL).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/v1$/);
  });

  it('[TC-QA-SAFETY-004] clears payment, email, storage and monitoring credentials', () => {
    expect(env.razorpayKeyId).toBe('');
    expect(env.razorpayKeySecret).toBe('');
    expect(env.resendApiKey).toBe('');
    expect(env.emailDevMode).toBe(true);
    expect(env.storageProvider).toBe('local');
    expect(env.awsAccessKeyId).toBe('');
    expect(process.env.SENTRY_DSN).toBe('');
  });

  it('[TC-QA-SAFETY-005] blocks fetch to the OpenAI API', async () => {
    const err = await fetch('https://api.openai.com/v1/models').then(
      () => null,
      (e: Error & { cause?: Error }) => e
    );
    expect(err).not.toBeNull();
    // The guard, not DNS or the network, must be the reason the request failed.
    expect(String(err?.cause?.message ?? err?.message)).toMatch(/\[QA SAFETY\].*api\.openai\.com:443/);
  });

  it('[TC-QA-SAFETY-006] blocks http and https clients to external hosts (Razorpay, Resend)', () => {
    expect(() => https.request('https://api.razorpay.com/v1/orders')).toThrow(/\[QA SAFETY\].*api\.razorpay\.com:443/);
    expect(() => http.request('http://api.resend.com/emails')).toThrow(/\[QA SAFETY\].*api\.resend\.com:80/);
  });

  it('[TC-QA-SAFETY-007] blocks a MongoDB connection to a non-loopback host', async () => {
    const conn = mongoose.createConnection('mongodb://db.example.com:27017/enterskill_qa', {
      serverSelectionTimeoutMS: 2000,
    });
    await expect(conn.asPromise()).rejects.toThrow();
    await conn.close().catch(() => undefined);
    expect(guard.blockedConnections()).toContain('db.example.com:27017');
  });

  it('[TC-QA-SAFETY-008] still allows loopback HTTP (local test servers)', async () => {
    const server = http.createServer((_req, res) => res.end('ok'));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    try {
      const res = await fetch(`http://127.0.0.1:${port}/`);
      expect(await res.text()).toBe('ok');
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
