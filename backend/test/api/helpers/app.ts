/**
 * Supertest entry point (QA Phase 1): the real Express app, in process, no port.
 */
import request from 'supertest';
import app from '../../../src/app';

export { app };
export const api = () => request(app);
