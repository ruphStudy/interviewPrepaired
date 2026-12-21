/**
 * Unit tests for the backend concept registry (constants/conceptRegistry.ts)
 * used by AnswerSignalService — pure/synchronous, no AI/network call. See
 * frontend/src/utils/conceptRegistry.ts for the intentionally-duplicated
 * frontend copy (kept in sync manually; not imported across the boundary).
 */

import { detectConcepts } from '../conceptRegistry';

describe('detectConcepts', () => {
  it('normalizes node/nodejs/node.js aliases to the same canonical key', () => {
    expect(detectConcepts('We use node for the backend.')).toEqual(['nodejs']);
    expect(detectConcepts('We use nodejs for the backend.')).toEqual(['nodejs']);
    expect(detectConcepts('We use node.js for the backend.')).toEqual(['nodejs']);
  });

  it('normalizes postgres/postgresql aliases to the same canonical key', () => {
    expect(detectConcepts('Our database is postgres.')).toEqual(['postgresql']);
    expect(detectConcepts('Our database is postgresql.')).toEqual(['postgresql']);
  });

  it('normalizes mongo/mongodb aliases to the same canonical key', () => {
    expect(detectConcepts('We store documents in mongo.')).toEqual(['mongodb']);
    expect(detectConcepts('We store documents in mongodb.')).toEqual(['mongodb']);
  });

  it('normalizes k8s/kubernetes aliases to the same canonical key', () => {
    expect(detectConcepts('Deployed via k8s.')).toEqual(['kubernetes']);
    expect(detectConcepts('Deployed via kubernetes.')).toEqual(['kubernetes']);
  });

  it('deduplicates when multiple aliases of the same concept appear in the same text', () => {
    expect(detectConcepts('We use node, nodejs, and node.js interchangeably.')).toEqual(['nodejs']);
  });

  it('detects multiple distinct concepts in one answer', () => {
    const found = detectConcepts('We cached hot data in Redis and used Kafka for the event stream.');
    expect(found).toEqual(expect.arrayContaining(['redis', 'caching', 'kafka']));
  });

  it('is case-insensitive', () => {
    expect(detectConcepts('REDIS and Docker and KUBERNETES')).toEqual(expect.arrayContaining(['redis', 'docker', 'kubernetes']));
  });

  it('is word-boundary-aware and does not match a substring of an unrelated word', () => {
    // "restful" contains "rest" as a substring but must not match a bare "rest" alias
    // (this registry intentionally only aliases 'restful'/'rest api', not bare 'rest').
    expect(detectConcepts('This is not about anything technical, just a rested traveler.')).toEqual([]);
  });

  it('returns no concepts for empty/whitespace-only input', () => {
    expect(detectConcepts('')).toEqual([]);
    expect(detectConcepts('   ')).toEqual([]);
  });

  it('returns no concepts for input with no known terms', () => {
    expect(detectConcepts('The weather today is quite pleasant and sunny.')).toEqual([]);
  });
});
