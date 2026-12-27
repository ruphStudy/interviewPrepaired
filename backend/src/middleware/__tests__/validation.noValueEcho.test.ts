/**
 * QA-BL-176 (P0): validation errors must never echo a submitted value — not in the
 * response body and not in the logs. Unit level: validate() with real
 * express-validator chains, and the Mongoose ValidationError / CastError path of
 * the error handler. The HTTP-level regressions are TC-SEC-LEAK-004/005
 * (backend/test/defects/validationValueEcho.defect.test.ts).
 */
import express, { Request, Response, NextFunction } from 'express';
import mongoose, { Schema } from 'mongoose';
import request from 'supertest';
import { body } from 'express-validator';
import { validate } from '../validation';
import { errorHandler, safeMongooseMessage } from '../errorHandler';
import * as logger from '../logger';

const SECRET_PASSWORD = 'Qa-Leak-Pass-7731';
const SECRET_TOKEN = 'qa-leak-token-5f2c9e';

function appWith(chains: ReturnType<typeof body>[]) {
  const app = express();
  app.use(express.json());
  app.post('/check', ...chains, validate, (_req: Request, res: Response) => res.json({ ok: true }));
  app.use((err: Error, req: Request, res: Response, next: NextFunction) => errorHandler(err, req, res, next));
  return app;
}

function captureLogs() {
  const lines: string[] = [];
  const record = (...args: unknown[]) => {
    lines.push(JSON.stringify(args));
  };
  jest.spyOn(logger, 'logWarn').mockImplementation(record);
  jest.spyOn(logger, 'logError').mockImplementation(record);
  jest.spyOn(logger, 'logInfo').mockImplementation(record);
  jest.spyOn(console, 'log').mockImplementation(record);
  jest.spyOn(console, 'error').mockImplementation(record);
  jest.spyOn(console, 'warn').mockImplementation(record);
  return lines;
}

afterEach(() => jest.restoreAllMocks());

describe('QA-BL-176 — validation never echoes submitted values', () => {
  it('[TC-SEC-LEAK-010] a rejected password and token are absent from the 400 body and from every log line; field and message are kept', async () => {
    const logs = captureLogs();
    const app = appWith([
      body('password').isLength({ min: 20 }).withMessage('Password must be at least 20 characters'),
      body('token').isLength({ min: 64 }).withMessage('Invalid token'),
    ]);
    const res = await request(app).post('/check').send({ password: SECRET_PASSWORD, token: SECRET_TOKEN });

    expect(res.status).toBe(400);
    expect(res.body.errors).toEqual([
      { field: 'password', message: 'Password must be at least 20 characters' },
      { field: 'token', message: 'Invalid token' },
    ]);
    const everything = JSON.stringify(res.body) + logs.join('\n');
    expect(everything).not.toContain(SECRET_PASSWORD);
    expect(everything).not.toContain(SECRET_TOKEN);
    expect(logs.join('\n')).toContain('password');
  });

  it('[TC-SEC-LEAK-011] nested and array values (e.g. a secret inside an object) are not echoed either', async () => {
    const logs = captureLogs();
    const app = appWith([body('credentials').isString().withMessage('credentials must be a string')]);
    const res = await request(app).post('/check').send({ credentials: { apiKey: SECRET_TOKEN, list: [SECRET_PASSWORD] } });

    expect(res.status).toBe(400);
    expect(res.body.errors).toEqual([{ field: 'credentials', message: 'credentials must be a string' }]);
    expect(JSON.stringify(res.body) + logs.join('\n')).not.toMatch(new RegExp(`${SECRET_TOKEN}|${SECRET_PASSWORD}`));
  });

  it('[TC-SEC-LEAK-012] a valid request still passes through validate() unchanged', async () => {
    captureLogs();
    const app = appWith([body('password').isLength({ min: 5 })]);
    const res = await request(app).post('/check').send({ password: SECRET_PASSWORD });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
  });

  it('[TC-SEC-LEAK-013] Mongoose ValidationError/CastError: default messages that embed the value are replaced; custom messages are kept', async () => {
    const logs = captureLogs();
    const schema = new Schema({
      email: { type: String, match: /^[^@]+@[^@]+$/ },
      role: { type: String, enum: ['a', 'b'] },
      topic: { type: String, minlength: [3, 'Topic must be at least 3 characters'] },
      count: { type: Number },
    });
    const Model = mongoose.models.QaLeakProbe || mongoose.model('QaLeakProbe', schema);
    const doc = new Model({ email: SECRET_TOKEN, role: SECRET_PASSWORD, topic: 'ab', count: SECRET_PASSWORD });
    const validationError = doc.validateSync()!;
    expect(validationError.message).toContain(SECRET_PASSWORD); // Mongoose's own message leaks — the handler must not

    const message = safeMongooseMessage(validationError);
    expect(message).not.toContain(SECRET_PASSWORD);
    expect(message).not.toContain(SECRET_TOKEN);
    expect(message).toContain('topic: Topic must be at least 3 characters');
    expect(message).toMatch(/email: invalid value/);
    expect(message).toMatch(/role: invalid value/);

    const castError = new mongoose.Error.CastError('ObjectId', SECRET_TOKEN, '_id');
    expect(safeMongooseMessage(castError)).toBe('Invalid value for _id');

    const app = express();
    app.get('/v', (_req, _res, next) => next(validationError));
    app.get('/c', (_req, _res, next) => next(castError));
    app.use((err: Error, req: Request, res: Response, next: NextFunction) => errorHandler(err, req, res, next));
    const v = await request(app).get('/v');
    const c = await request(app).get('/c');
    expect(v.status).toBe(400);
    expect(c.status).toBe(400);
    const everything = JSON.stringify(v.body) + JSON.stringify(c.body) + logs.join('\n');
    expect(everything).not.toContain(SECRET_PASSWORD);
    expect(everything).not.toContain(SECRET_TOKEN);
  });
});
