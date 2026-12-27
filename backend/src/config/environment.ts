import dotenv from 'dotenv';

dotenv.config();

export interface Environment {
  nodeEnv: string;
  port: number;
  mongodbUri: string;
  jwtSecret: string;
  jwtExpire: string;
  openaiApiKey: string;
  openaiModel: string;
  corsOrigin: string;
  rateLimitWindowMs: number;
  rateLimitMaxRequests: number;
  /**
   * QA-BL-132: where rate-limit counters live — 'memory' (per process; local development and tests) or 'mongo'
   * (shared by every API instance). RATE_LIMIT_STORE; defaults to 'mongo' in production and 'memory' elsewhere.
   */
  rateLimitStore: string;
  /** QA-BL-132: RATE_LIMIT_SINGLE_INSTANCE=true — explicit acknowledgement that production runs ONE API instance, the only case the memory store is allowed in production. */
  rateLimitSingleInstance: boolean;
  logLevel: string;
  logFile: string;
  paymentProvider: string;
  razorpayKeyId: string;
  razorpayKeySecret: string;
  razorpayWebhookSecret: string;
  /** Optional: the previous webhook secret, accepted alongside the current one only while a rotation is in progress (QA-BL-059). */
  razorpayWebhookSecretPrevious: string;
  /** Optional merchant display fields for receipts (PR-B2B-BILL) — never fabricated; blank unless genuinely configured. */
  billingLegalName: string;
  billingAddress: string;
  billingGstin: string;
  appBaseUrl: string;
  frontendUrl: string;
  emailProvider: string;
  emailFrom: string;
  emailFromName: string;
  emailReplyTo: string;
  resendApiKey: string;
  emailWebhookSecret: string;
  /** Optional: the previous Resend webhook secret, accepted only during a rotation (QA-BL-059). */
  emailWebhookSecretPrevious: string;
  /** Explicit, non-production-only opt-in for the console/dev email provider — see emails/index.ts. */
  emailDevMode: boolean;
  /**
   * QA-BL-042: local-development-only opt-in (DEV_EXPOSE_INVITATION_TOKENS=true) to return raw invitation tokens in API
   * responses. Honoured only by `canExposeInvitationTokens()` (utils/invitationTokenExposure.ts), which also requires a
   * development/test NODE_ENV and a loopback FRONTEND_URL. Refused at startup in production.
   */
  devExposeInvitationTokens: boolean;
  storageProvider: string;
  storageBucket: string;
  awsRegion: string;
  awsAccessKeyId: string;
  awsSecretAccessKey: string;
  storageEndpoint: string;
  storageForcePathStyle: boolean;
  storageSignedUrlTtlSeconds: number;
  localStoragePath: string;
  /** Express `trust proxy` setting (PR-OPS-6) — blank means "not set" (Express default: disabled). Only ever applied when explicitly configured; never forced on unconditionally. */
  trustProxy: string;
  /** When 'false', server.ts does NOT start the in-process email/job pollers — a separate `worker` process (src/worker.ts) is expected to run them instead. Defaults to true so single-process deployments/local dev are unchanged. */
  runJobsInProcess: boolean;
  /** Consent version labels (PR-PRIVACY-4) — just labels, never fabricated legal text. Bump when the actual Terms/Privacy Policy document changes. */
  termsVersion: string;
  privacyPolicyVersion: string;
  /**
   * Real legal document URLs. Default to this product's OWN real, routable
   * `/terms` and `/privacy` pages (TermsOfServicePage.tsx/PrivacyPolicyPage.tsx
   * — clearly marked placeholder content pending final legal review, never
   * fabricated legal text) rather than staying blank — a real, working link
   * to a real page, just with content still pending legal sign-off. An
   * operator may still override either via TERMS_URL/PRIVACY_POLICY_URL
   * once real externally-hosted legal documents exist.
   */
  termsUrl: string;
  privacyPolicyUrl: string;
  /** Hours a completed privacy data-export archive remains downloadable before the cleanup sweep deletes it (PR-PRIVACY-2). */
  privacyExportRetentionHours: number;
}

export const env: Environment = {
  nodeEnv: process.env.NODE_ENV || 'development',
  port: parseInt(process.env.PORT || '5000', 10),
  mongodbUri:
    process.env.NODE_ENV === 'production'
      ? process.env.MONGODB_URI_PROD || ''
      : process.env.MONGODB_URI || 'mongodb://localhost:27017/interview-coach',
  jwtSecret: process.env.JWT_SECRET || 'your-secret-key',
  jwtExpire: process.env.JWT_EXPIRE || '7d',
  openaiApiKey: process.env.OPENAI_API_KEY || '',
  // Matches OpenAIService.ts's own fallback exactly — that file still reads
  // process.env.OPENAI_MODEL directly (unmigrated); this is only for the new
  // ai/config.ts foundation to reference the same effective value centrally.
  openaiModel: process.env.OPENAI_MODEL || 'gpt-4o-mini',
  corsOrigin: process.env.CORS_ORIGIN || 'http://localhost:3000',
  rateLimitWindowMs: parseInt(process.env.RATE_LIMIT_WINDOW_MS || '900000', 10),
  rateLimitMaxRequests: parseInt(process.env.RATE_LIMIT_MAX_REQUESTS || '100', 10),
  rateLimitStore: (process.env.RATE_LIMIT_STORE || (process.env.NODE_ENV === 'production' ? 'mongo' : 'memory')).trim().toLowerCase(),
  rateLimitSingleInstance: process.env.RATE_LIMIT_SINGLE_INSTANCE === 'true',
  logLevel: process.env.LOG_LEVEL || 'info',
  logFile: process.env.LOG_FILE || 'logs/app.log',
  // Payment provider foundation (PR-BILL) — never defaulted to a real
  // value; an empty secret means the provider is treated as unconfigured
  // (PAYMENT_PROVIDER_UNAVAILABLE), never a silent fake-success path.
  paymentProvider: process.env.PAYMENT_PROVIDER || 'razorpay',
  razorpayKeyId: process.env.RAZORPAY_KEY_ID || '',
  razorpayKeySecret: process.env.RAZORPAY_KEY_SECRET || '',
  razorpayWebhookSecret: process.env.RAZORPAY_WEBHOOK_SECRET || '',
  razorpayWebhookSecretPrevious: process.env.RAZORPAY_WEBHOOK_SECRET_PREVIOUS || '',
  // Optional merchant display fields for organization billing receipts —
  // left blank unless a real, non-fabricated value is configured.
  billingLegalName: process.env.BILLING_LEGAL_NAME || '',
  billingAddress: process.env.BILLING_ADDRESS || '',
  billingGstin: process.env.BILLING_GSTIN || '',
  appBaseUrl: process.env.APP_BASE_URL || '',
  frontendUrl: process.env.FRONTEND_URL || process.env.CORS_ORIGIN || 'http://localhost:3000',
  // Transactional email foundation (PR-COMM) — leave RESEND_API_KEY blank in
  // any environment without a real provider; the send path then returns
  // EMAIL_PROVIDER_UNAVAILABLE (or uses the dev-console provider, but ONLY
  // when EMAIL_DEV_MODE=true AND NODE_ENV!=='production' — see emails/index.ts).
  emailProvider: process.env.EMAIL_PROVIDER || 'resend',
  emailFrom: process.env.EMAIL_FROM || '',
  emailFromName: process.env.EMAIL_FROM_NAME || 'EnterSkill',
  emailReplyTo: process.env.EMAIL_REPLY_TO || '',
  resendApiKey: process.env.RESEND_API_KEY || '',
  emailWebhookSecret: process.env.EMAIL_WEBHOOK_SECRET || '',
  emailWebhookSecretPrevious: process.env.EMAIL_WEBHOOK_SECRET_PREVIOUS || '',
  emailDevMode: process.env.EMAIL_DEV_MODE === 'true',
  devExposeInvitationTokens: process.env.DEV_EXPOSE_INVITATION_TOKENS === 'true',
  // Object storage foundation (PR-STORAGE) — 'local' writes under
  // LOCAL_STORAGE_PATH and is refused outright in production (see
  // storage/index.ts); a real deployment must set STORAGE_PROVIDER=s3 with
  // genuine bucket/credentials, or durable-file endpoints return
  // STORAGE_PROVIDER_UNAVAILABLE rather than silently falling back to disk.
  storageProvider: process.env.STORAGE_PROVIDER || 'local',
  storageBucket: process.env.STORAGE_BUCKET || '',
  awsRegion: process.env.AWS_REGION || '',
  awsAccessKeyId: process.env.AWS_ACCESS_KEY_ID || '',
  awsSecretAccessKey: process.env.AWS_SECRET_ACCESS_KEY || '',
  storageEndpoint: process.env.STORAGE_ENDPOINT || '',
  storageForcePathStyle: process.env.STORAGE_FORCE_PATH_STYLE === 'true',
  storageSignedUrlTtlSeconds: parseInt(process.env.STORAGE_SIGNED_URL_TTL_SECONDS || '600', 10),
  localStoragePath: process.env.LOCAL_STORAGE_PATH || './storage-dev',
  trustProxy: process.env.TRUST_PROXY || '',
  runJobsInProcess: process.env.RUN_JOBS_IN_PROCESS !== 'false',
  // Consent/privacy foundation (PR-PRIVACY-4) — versions are just labels
  // (default '1.0' is fine, it is not legal text). URLs default to this
  // product's own real /terms and /privacy pages (see the Environment
  // interface's doc comment above) rather than an external placeholder.
  termsVersion: process.env.TERMS_VERSION || '1.0',
  privacyPolicyVersion: process.env.PRIVACY_POLICY_VERSION || '1.0',
  termsUrl: process.env.TERMS_URL || `${(process.env.FRONTEND_URL || process.env.CORS_ORIGIN || 'http://localhost:3000').replace(/\/$/, '')}/terms`,
  privacyPolicyUrl:
    process.env.PRIVACY_POLICY_URL || `${(process.env.FRONTEND_URL || process.env.CORS_ORIGIN || 'http://localhost:3000').replace(/\/$/, '')}/privacy`,
  privacyExportRetentionHours: parseInt(process.env.PRIVACY_EXPORT_RETENTION_HOURS || '48', 10),
};

export const validateEnv = (): void => {
  const requiredEnvVars = ['MONGODB_URI', 'JWT_SECRET', 'OPENAI_API_KEY'];

  if (env.nodeEnv === 'production') {
    requiredEnvVars.push('MONGODB_URI_PROD');
  }

  const missingEnvVars = requiredEnvVars.filter(
    (envVar) => !process.env[envVar]
  );

  if (missingEnvVars.length > 0) {
    console.error(
      `Missing required environment variables: ${missingEnvVars.join(', ')}`
    );
    if (env.nodeEnv === 'production') {
      process.exit(1);
    }
  }
};

/** Known-insecure JWT secret defaults/placeholders that must never be used in production. */
const WEAK_JWT_SECRETS = new Set(['your-secret-key', 'secret', 'changeme', 'change-me']);
/**
 * QA-BL-450: shipped placeholders that are long enough to pass the length check — backend/.env.example
 * ("your-super-secret-jwt-key-change-this-in-production-min-32-chars", copied by setup.sh) and backend/docker-compose.yml
 * ("your-secret-key-change-in-production"). Any secret that reads like an instruction to replace it is refused.
 */
const PLACEHOLDER_JWT_SECRET_PATTERN = /change[-_ ]?(this|me|it)\b|change[-_ ]in[-_ ]production|your[-_ ](super[-_ ])?secret/i;
const MIN_JWT_SECRET_LENGTH = 32;

export interface ProductionSafetyCheckInput {
  nodeEnv: string;
  jwtSecret: string;
  storageProvider: string;
  emailDevMode: boolean;
  corsOrigin: string;
  devExposeInvitationTokens?: boolean;
  /** QA-BL-132 — optional so older callers/tests keep working; `env` always provides them. */
  rateLimitStore?: string;
  rateLimitSingleInstance?: boolean;
}

const RATE_LIMIT_STORES = new Set(['memory', 'mongo']);

/**
 * Pure validation logic (PR-OPS-6) — extracted from any `process.exit` side
 * effect so it can be unit tested with a mocked env-shaped object. Returns
 * an empty array for a safe config (or any non-production nodeEnv, which
 * this validator never blocks — `npm run dev` must never be affected).
 */
export function getProductionConfigProblems(input: ProductionSafetyCheckInput): string[] {
  const problems: string[] = [];
  if (input.nodeEnv !== 'production') {
    return problems;
  }

  const secret = input.jwtSecret || '';
  if (
    !secret ||
    WEAK_JWT_SECRETS.has(secret.toLowerCase()) ||
    PLACEHOLDER_JWT_SECRET_PATTERN.test(secret) ||
    secret.length < MIN_JWT_SECRET_LENGTH
  ) {
    problems.push(
      `JWT_SECRET is missing, a known-weak default, or shorter than ${MIN_JWT_SECRET_LENGTH} characters`
    );
  }

  if (input.storageProvider === 'local') {
    problems.push('STORAGE_PROVIDER=local is not permitted in production — configure a real object storage provider');
  }

  if (input.emailDevMode) {
    problems.push('EMAIL_DEV_MODE must not be true in production');
  }

  if (input.devExposeInvitationTokens) {
    problems.push('DEV_EXPOSE_INVITATION_TOKENS must not be true in production (raw invitation tokens would be returned by the API)');
  }

  if (input.rateLimitStore !== undefined) {
    if (!RATE_LIMIT_STORES.has(input.rateLimitStore)) {
      problems.push(`RATE_LIMIT_STORE must be "mongo" or "memory" (got "${input.rateLimitStore}")`);
    } else if (input.rateLimitStore === 'memory' && !input.rateLimitSingleInstance) {
      problems.push(
        'RATE_LIMIT_STORE=memory keeps rate limits per process (N instances allow N times every limit) — use RATE_LIMIT_STORE=mongo, or set RATE_LIMIT_SINGLE_INSTANCE=true only if exactly one API instance runs'
      );
    }
  }

  const corsOrigins = (input.corsOrigin || '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
  if (corsOrigins.includes('*')) {
    problems.push('CORS_ORIGIN=* is not permitted in production (invalid combined with credentials:true)');
  }

  return problems;
}

/**
 * Upgrades `validateEnv()`'s baseline "required vars present" check into a
 * production safety gate — called right after `validateEnv()` from
 * server.ts/worker.ts, before anything else starts. Never blocks
 * development/test.
 */
export const assertProductionSafety = (input: ProductionSafetyCheckInput = env): void => {
  const problems = getProductionConfigProblems(input);
  if (problems.length > 0) {
    console.error('Refusing to start — unsafe production configuration:');
    problems.forEach((problem) => console.error(`  - ${problem}`));
    process.exit(1);
  }
};
