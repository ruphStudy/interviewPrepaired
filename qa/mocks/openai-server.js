#!/usr/bin/env node
/**
 * Deterministic local OpenAI-compatible mock server (QA Phase 1).
 *
 * The backend's OpenAI SDK honours OPENAI_BASE_URL, and the QA safety guard pins
 * that to loopback, so every AI call in a QA run lands here instead of the paid
 * API. Same request in, same response out: responses depend only on the request
 * body and the registered fixtures, never on time or randomness.
 *
 * Endpoints: POST /v1/chat/completions, POST /v1/embeddings,
 *            POST /v1/audio/transcriptions, POST /v1/audio/speech, GET /v1/models.
 *
 * Programmatic use (tests):
 *   const mock = await startOpenAIMock();          // random loopback port
 *   process.env.OPENAI_BASE_URL = mock.baseURL;
 *   mock.addFixture({ match: /welcome message/i, content: '{"message":"Hi"}' });
 *   mock.addFixture({ match: 'rate me', status: 429, error: 'Rate limit reached' });
 *   mock.calls  // every request received (method, path, body)
 *   await mock.close();
 *
 * Standalone (for `npm run qa:backend`): node qa/mocks/openai-server.js [port]  (default 4010)
 *
 * No dependencies. Listens on 127.0.0.1 only.
 */
'use strict';

const http = require('http');
const crypto = require('crypto');

const DEFAULT_TEXT = 'This is a deterministic mock response from the EnterSkill QA OpenAI mock.';
const FIXED_CREATED = 1767225600; // 2026-01-01T00:00:00Z, so responses never depend on the clock

function sha(value) {
  return crypto.createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex');
}

/** Deterministic unit-length embedding derived from the input text. */
function embeddingFor(text, dimensions) {
  const out = new Array(dimensions);
  let seed = sha(text);
  for (let i = 0; i < dimensions; i++) {
    if (i % 32 === 0 && i > 0) seed = sha(seed);
    out[i] = (parseInt(seed.slice((i % 32) * 2, (i % 32) * 2 + 2), 16) - 127.5) / 127.5;
  }
  const norm = Math.sqrt(out.reduce((a, v) => a + v * v, 0)) || 1;
  return out.map((v) => Number((v / norm).toFixed(6)));
}

function lastUserText(body) {
  const messages = Array.isArray(body && body.messages) ? body.messages : [];
  const text = (m) => (typeof m.content === 'string' ? m.content : Array.isArray(m.content) ? m.content.map((p) => p.text || '').join(' ') : '');
  return messages.map(text).join('\n');
}

function wantsJson(body) {
  const rf = body && body.response_format;
  return Boolean(rf && (rf.type === 'json_object' || rf.type === 'json_schema'));
}

function createOpenAIMockServer() {
  const fixtures = [];
  const calls = [];

  const matches = (fixture, text, path) => {
    if (fixture.path && fixture.path !== path) return false;
    if (!fixture.match) return true;
    return fixture.match instanceof RegExp ? fixture.match.test(text) : text.includes(fixture.match);
  };

  function send(res, status, payload, headers = {}) {
    const body = Buffer.isBuffer(payload) ? payload : Buffer.from(JSON.stringify(payload));
    res.writeHead(status, {
      'content-type': Buffer.isBuffer(payload) ? 'audio/mpeg' : 'application/json',
      'content-length': body.length,
      'x-request-id': `req_mock_${sha(body).slice(0, 16)}`,
      ...headers,
    });
    res.end(body);
  }

  function errorFor(fixture) {
    const status = fixture.status;
    const type = status === 429 ? 'rate_limit_exceeded' : status === 401 ? 'invalid_api_key' : status >= 500 ? 'server_error' : 'invalid_request_error';
    return { error: { message: fixture.error || `Mock error ${status}`, type, code: type, param: null } };
  }

  function chatCompletion(body) {
    const text = lastUserText(body);
    const fixture = fixtures.find((f) => matches(f, text, '/v1/chat/completions'));
    if (fixture && fixture.status && fixture.status >= 400) return { status: fixture.status, payload: errorFor(fixture) };
    let content = fixture ? (typeof fixture.content === 'function' ? fixture.content(body) : fixture.content) : undefined;
    if (content === undefined) content = wantsJson(body) ? JSON.stringify({ mock: true }) : DEFAULT_TEXT;
    if (typeof content !== 'string') content = JSON.stringify(content);
    const id = `chatcmpl-mock-${sha(body).slice(0, 24)}`;
    const promptTokens = Math.ceil(text.length / 4);
    const completionTokens = Math.ceil(content.length / 4);
    return {
      status: 200,
      payload: {
        id,
        object: 'chat.completion',
        created: FIXED_CREATED,
        model: (body && body.model) || 'gpt-4o-mini',
        choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop', logprobs: null }],
        usage: { prompt_tokens: promptTokens, completion_tokens: completionTokens, total_tokens: promptTokens + completionTokens },
        system_fingerprint: 'fp_qa_mock',
      },
    };
  }

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks);
      let body = null;
      if ((req.headers['content-type'] || '').includes('application/json') && raw.length) {
        try {
          body = JSON.parse(raw.toString('utf8'));
        } catch {
          return send(res, 400, { error: { message: 'Invalid JSON body', type: 'invalid_request_error' } });
        }
      }
      const path = (req.url || '').split('?')[0];
      calls.push({ method: req.method, path, body, authorization: req.headers.authorization ? 'present' : 'absent' });

      if (req.method === 'GET' && path === '/v1/models') {
        return send(res, 200, { object: 'list', data: [{ id: 'gpt-4o-mini', object: 'model', created: FIXED_CREATED, owned_by: 'qa-mock' }] });
      }
      if (req.method === 'POST' && path === '/v1/chat/completions') {
        if (body && body.stream) return send(res, 400, { error: { message: 'Streaming is not supported by the QA mock', type: 'invalid_request_error' } });
        const { status, payload } = chatCompletion(body);
        return send(res, status, payload);
      }
      if (req.method === 'POST' && path === '/v1/embeddings') {
        const inputs = Array.isArray(body && body.input) ? body.input : [body && body.input];
        const dims = (body && body.dimensions) || 1536;
        // Like the real API: encoding_format "base64" returns little-endian float32 bytes (the official SDK asks for this by default).
        const encode = (vector) =>
          body && body.encoding_format === 'base64' ? Buffer.from(new Float32Array(vector).buffer).toString('base64') : vector;
        return send(res, 200, {
          object: 'list',
          model: (body && body.model) || 'text-embedding-3-small',
          data: inputs.map((input, index) => ({ object: 'embedding', index, embedding: encode(embeddingFor(String(input ?? ''), dims)) })),
          usage: { prompt_tokens: inputs.join(' ').length, total_tokens: inputs.join(' ').length },
        });
      }
      if (req.method === 'POST' && path === '/v1/audio/transcriptions') {
        const fixture = fixtures.find((f) => f.path === path);
        return send(res, 200, { text: fixture ? fixture.content : 'Deterministic mock transcription.' });
      }
      if (req.method === 'POST' && path === '/v1/audio/speech') {
        // A few bytes of a valid MPEG frame header; enough for clients that only store or forward audio.
        return send(res, 200, Buffer.from('fffb904400000000000000000000000000000000', 'hex'));
      }
      return send(res, 404, { error: { message: `QA OpenAI mock: no handler for ${req.method} ${path}`, type: 'invalid_request_error' } });
    });
  });

  return {
    server,
    calls,
    addFixture(fixture) {
      fixtures.push(fixture);
      return this;
    },
    clearFixtures() {
      fixtures.length = 0;
    },
    reset() {
      fixtures.length = 0;
      calls.length = 0;
    },
  };
}

/** Start on 127.0.0.1 (port 0 = random). Resolves to { baseURL, port, calls, addFixture, clearFixtures, reset, close }. */
async function startOpenAIMock({ port = 0 } = {}) {
  const mock = createOpenAIMockServer();
  await new Promise((resolve, reject) => {
    mock.server.once('error', reject);
    mock.server.listen(port, '127.0.0.1', resolve);
  });
  const actualPort = mock.server.address().port;
  return {
    baseURL: `http://127.0.0.1:${actualPort}/v1`,
    port: actualPort,
    calls: mock.calls,
    addFixture: (f) => mock.addFixture(f),
    clearFixtures: () => mock.clearFixtures(),
    reset: () => mock.reset(),
    close: () => new Promise((resolve) => mock.server.close(() => resolve())),
  };
}

module.exports = { startOpenAIMock, embeddingFor, DEFAULT_TEXT };

if (require.main === module) {
  const port = Number(process.argv[2] || process.env.QA_OPENAI_MOCK_PORT || 4010);
  startOpenAIMock({ port }).then((m) => {
    console.log(`[qa:openai-mock] listening on ${m.baseURL} (deterministic, no network access)`);
  });
}
