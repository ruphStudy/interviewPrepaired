/**
 * QA-6C round 2 (QA-BL-452, QA-BL-460): static guarantees of the shipped deployment files. The runtime behaviour
 * (start-up as non-root, healthcheck, worker, Chromium PDF rendering) was verified by building and running the image
 * on an isolated Docker network; these tests stop the files from silently regressing.
 */
import fs from 'fs';
import path from 'path';

const backendRoot = path.join(__dirname, '..', '..', '..');
const read = (name: string): string => fs.readFileSync(path.join(backendRoot, name), 'utf8');

describe('QA-BL-452 docker-compose.yml ships no credentials and no database port', () => {
  const compose = read('docker-compose.yml');
  const mongoService = compose.split(/\n {2}backend:\n/)[0];

  it('[TC-QA6C2-DEP-001] MongoDB root credentials, the API connection strings (MONGODB_URI and MONGODB_URI_PROD) and JWT_SECRET are required interpolations, never literals', () => {
    expect(compose).not.toMatch(/admin:password|MONGO_INITDB_ROOT_PASSWORD:\s*password\b/);
    expect(compose).toMatch(/MONGO_INITDB_ROOT_USERNAME: \$\{MONGO_ROOT_USERNAME:\?/);
    expect(compose).toMatch(/MONGO_INITDB_ROOT_PASSWORD: \$\{MONGO_ROOT_PASSWORD:\?/);
    const uris = [...compose.matchAll(/^\s+MONGODB_URI:\s*(.+)$/gm)].map((m) => m[1].trim());
    expect(uris.length).toBeGreaterThanOrEqual(2);
    for (const uri of uris) expect(uri).toBe('${MONGODB_URI:?set MONGODB_URI}');
    const prodUris = [...compose.matchAll(/^\s+MONGODB_URI_PROD:\s*(.+)$/gm)].map((m) => m[1].trim());
    expect(prodUris).toHaveLength(uris.length); // production reads MONGODB_URI_PROD (environment.ts)
    for (const uri of prodUris) expect(uri).toBe('${MONGODB_URI:?set MONGODB_URI}');
    const secrets = [...compose.matchAll(/^\s+JWT_SECRET:\s*(.+)$/gm)].map((m) => m[1].trim());
    expect(secrets.length).toBeGreaterThanOrEqual(2);
    for (const secret of secrets) expect(secret).toBe('${JWT_SECRET:?set JWT_SECRET}');
  });

  it('[TC-QA6C2-DEP-002] the MongoDB service publishes no host port, and logs use a named volume (not a root-owned host bind mount)', () => {
    expect(mongoService).toContain('mongodb:');
    expect(mongoService).not.toMatch(/^\s+ports:/m);
    expect(compose).not.toMatch(/27017:27017/);
    expect(compose).not.toMatch(/\.\/logs:\/app\/logs/);
    expect(compose).toMatch(/- backend_logs:\/app\/logs/);
  });
});

describe('QA-BL-460 backend Dockerfile', () => {
  const dockerfile = read('Dockerfile');
  const finalStage = dockerfile.slice(dockerfile.lastIndexOf('\nFROM '));

  it('[TC-QA6C2-DEP-003] both stages use a supported Node.js LTS line on Debian (not Alpine, not Node 18/20)', () => {
    const bases = [...dockerfile.matchAll(/^FROM\s+(\S+)/gm)].map((m) => m[1]);
    expect(bases).toHaveLength(2);
    for (const base of bases) {
      expect(base).toMatch(/^node:(24|26)-(trixie|bookworm)-slim\b/);
    }
  });

  it('[TC-QA6C2-DEP-004] the runtime runs as the non-root node user, has a healthcheck and a node-owned logs directory', () => {
    expect(finalStage).toMatch(/^USER node$/m);
    expect(finalStage).toMatch(/^HEALTHCHECK /m);
    expect(finalStage).toMatch(/chown node:node \/app\/logs/);
    expect(finalStage.indexOf('USER node')).toBeGreaterThan(finalStage.indexOf('chown node:node /app/logs'));
    expect(finalStage).toMatch(/^CMD \["node", "dist\/server\.js"\]$/m);
  });

  it('[TC-QA6C2-DEP-005] PDFs use the distribution Chromium with its sandbox enabled; puppeteer never downloads a browser at build time', () => {
    expect(dockerfile).toMatch(/PUPPETEER_SKIP_DOWNLOAD=true/);
    expect(finalStage).toMatch(/PUPPETEER_EXECUTABLE_PATH=\/usr\/bin\/chromium/);
    expect(finalStage).toMatch(/apt-get install[^\n]*\bchromium\b/);
    const instructions = dockerfile.split('\n').filter((line) => !line.trimStart().startsWith('#')).join('\n');
    expect(instructions).not.toMatch(/PDF_CHROMIUM_DISABLE_SANDBOX|--no-sandbox/);
    expect(finalStage).toMatch(/npm ci --omit=dev/);
  });
});
