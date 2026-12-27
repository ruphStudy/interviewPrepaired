/**
 * The frontend's own MSW package, so handlers built here and in frontend/src/test/fakeBackend.ts are
 * the same module instance (both resolve to frontend/node_modules/msw/lib/core/index.js).
 */
export * from '../../../frontend/node_modules/msw';
