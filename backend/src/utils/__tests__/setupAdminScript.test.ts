/**
 * QA-BL-003 — backend/setup-admin.js takes credentials only from the operator, rejects weak passwords and production,
 * and never prints the password. Only the pure configuration layer is exercised: no database is ever contacted.
 */
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { validateAdminPassword, readConfig, redactUri, SetupAdminError } = require('../../../setup-admin.js');

const STRONG = 'Vq7#mLp2!xRt9z';
const baseEnv = {
  SETUP_ADMIN_EMAIL: 'ops-lead@example.com',
  SETUP_ADMIN_PASSWORD: STRONG,
  SETUP_ADMIN_MONGODB_URI: 'mongodb://127.0.0.1:27017/local_admin_qa',
};
const argv = ['node', 'setup-admin.js'];

function configError(env: Record<string, string>, args: string[] = argv): string {
  try {
    readConfig(env, args);
  } catch (error) {
    expect(error).toBeInstanceOf(SetupAdminError);
    return (error as Error).message;
  }
  throw new Error('expected readConfig to refuse');
}

describe('setup-admin.js configuration (QA-BL-003)', () => {
  it('[TC-ADM-SETUP-001] the email, password and database come only from the operator; nothing is defaulted', () => {
    expect(configError({ ...baseEnv, SETUP_ADMIN_EMAIL: '' })).toMatch(/SETUP_ADMIN_EMAIL is required/);
    expect(configError({ ...baseEnv, SETUP_ADMIN_PASSWORD: '' })).toMatch(/SETUP_ADMIN_PASSWORD/);
    expect(configError({ ...baseEnv, SETUP_ADMIN_MONGODB_URI: '' })).toMatch(/SETUP_ADMIN_MONGODB_URI is required/);
    expect(configError({ ...baseEnv, SETUP_ADMIN_MONGODB_URI: 'mongodb://127.0.0.1:27017' })).toMatch(/must name the database/);
    expect(configError({ ...baseEnv, SETUP_ADMIN_EMAIL: 'not-an-email' })).toMatch(/not a valid email/);
    const config = readConfig(baseEnv, [...argv, '--name', 'Ops Lead']);
    expect(config).toMatchObject({ email: 'ops-lead@example.com', dbName: 'local_admin_qa', name: 'Ops Lead', promoteExisting: false });
  });

  it.each([
    ['the old hardcoded password', 'password123'],
    ['too short', 'Ab1!xyz'],
    ['no upper case', 'vq7#mlp2!xrt9z'],
    ['no digit', 'Vqa#mLpb!xRtcz'],
    ['no symbol', 'Vq7mLp2xRt9zKw'],
    ['a common word', 'Admin#2026Strong'],
    ['contains the email local part', 'Ops-lead#2026X'],
  ])('[TC-ADM-SETUP-002] a weak password (%s) is refused and never echoed back', (_label, password) => {
    const message = configError({ ...baseEnv, SETUP_ADMIN_PASSWORD: password });
    expect(message).not.toContain(password);
    expect(validateAdminPassword(STRONG, baseEnv.SETUP_ADMIN_EMAIL)).toEqual([]);
  });

  it('[TC-ADM-SETUP-003] refuses production, refuses a password on the command line, and redacts credentials from the URI it logs', () => {
    expect(configError({ ...baseEnv, NODE_ENV: 'production' })).toMatch(/production/);
    expect(configError(baseEnv, [...argv, `--password=${STRONG}`])).toMatch(/never accepted on the command line/);
    expect(configError(baseEnv, [...argv, '--force'])).toMatch(/Unknown argument/);
    expect(redactUri('mongodb://qa-fake-user:qa-fake-password@db.example.com:27017/app')).toBe('mongodb://db.example.com:27017/app');
  });
});
