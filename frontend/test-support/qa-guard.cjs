/**
 * QA safety for frontend tests (QA Phase 3). Loaded before every test file.
 * Reuses the repository guard (qa/safety/guard.js) and is stricter than the
 * backend runs: jsdom tests need no sockets at all, so every TCP connection,
 * loopback included, is refused. That keeps a local dev backend and its
 * database out of reach even if a request somehow bypasses the MSW fake backend.
 */
const net = require('node:net');
const { QaSafetyError } = require('../../qa/safety/guard.js');

const FLAG = Symbol.for('enterskill.qa.frontendNoSockets');
const proto = net.Socket.prototype;
if (!proto[FLAG]) {
  const original = proto.connect;
  proto.connect = function refuseConnect(...args) {
    let first = args[0];
    if (Array.isArray(first)) first = first[0];
    const ipc = (first && typeof first === 'object' && first.path) || (typeof first === 'string' && !/^\d+$/.test(first));
    if (ipc) return original.apply(this, args);
    const where = first && typeof first === 'object' ? `${first.host}:${first.port}` : `${args[1]}:${first}`;
    throw new QaSafetyError(`Frontend tests may not open network connections (attempted ${where}).`);
  };
  Object.defineProperty(proto, FLAG, { value: true });
}
if (!String(process.env.VITE_API_BASE_URL || '').includes('.invalid')) {
  throw new QaSafetyError('Frontend tests must use the reserved .invalid API host (see vitest.config.ts).');
}
