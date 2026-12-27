/**
 * QA-BL-005 — the focused limiters for public assessment and AI interview routes, exercised with the real
 * express-rate-limit on a minimal app (the limits themselves, not the routes, are what is pinned here).
 */
import express from 'express';
import request from 'supertest';

function freshLimiters() {
  let mod: typeof import('../abuseRateLimits');
  jest.isolateModules(() => {
    mod = require('../abuseRateLimits');
  });
  return mod!;
}

describe('abuse rate limits (QA-BL-005)', () => {
  it('[TC-PLAT-RL-001] token guessing: 30 rejected token lookups per IP, then 429 RATE_LIMITED with Retry-After; valid-link requests are never counted', async () => {
    const { publicInvitationTokenGuessLimiter } = freshLimiters();
    const app = express();
    app.use(publicInvitationTokenGuessLimiter);
    app.get('/:token', (req, res) => res.status(req.params.token === 'valid' ? 200 : 404).json({}));

    for (let i = 0; i < 50; i++) await request(app).get('/valid').expect(200);
    for (let i = 0; i < 30; i++) await request(app).get(`/guess-${i}`).expect(404);
    const blocked = await request(app).get('/guess-final');
    expect(blocked.status).toBe(429);
    expect(blocked.body.code).toBe('RATE_LIMITED');
    expect(blocked.headers['retry-after']).toBeDefined();
  });

  it('[TC-PLAT-RL-002] public assessment actions are limited per invitation token (100 per window), independently for each token', async () => {
    const { publicAssessmentActionLimiter } = freshLimiters();
    const app = express();
    app.post('/:token/act', publicAssessmentActionLimiter, (_req, res) => res.status(200).json({}));
    for (let i = 0; i < 100; i++) await request(app).post('/token-a/act').expect(200);
    expect((await request(app).post('/token-a/act')).status).toBe(429);
    expect((await request(app).post('/token-b/act')).status).toBe(200);
  });

  it('[TC-PLAT-RL-003] AI practice interviews are limited per user: 20 starts per hour, 120 answers per 15 minutes; another user is unaffected', async () => {
    const { aiInterviewStartLimiter, aiInterviewAnswerLimiter } = freshLimiters();
    const app = express();
    app.use((req, _res, next) => {
      (req as any).user = { id: String(req.headers['x-user']) };
      next();
    });
    app.post('/start', aiInterviewStartLimiter, (_req, res) => res.status(201).json({}));
    app.post('/answer', aiInterviewAnswerLimiter, (_req, res) => res.status(200).json({}));

    for (let i = 0; i < 20; i++) await request(app).post('/start').set('x-user', 'u1').expect(201);
    expect((await request(app).post('/start').set('x-user', 'u1')).status).toBe(429);
    expect((await request(app).post('/start').set('x-user', 'u2')).status).toBe(201);

    for (let i = 0; i < 120; i++) await request(app).post('/answer').set('x-user', 'u1').expect(200);
    expect((await request(app).post('/answer').set('x-user', 'u1')).status).toBe(429);
    expect((await request(app).post('/answer').set('x-user', 'u2')).status).toBe(200);
  });
});
