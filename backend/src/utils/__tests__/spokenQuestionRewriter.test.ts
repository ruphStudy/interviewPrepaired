/**
 * Phase 8 (8B) — unit tests for the deterministic, non-AI spoken-form
 * rewriter. No mongoose/AI involved — pure function tests, matching this
 * repo's established convention (see AnswerSignalService.test.ts).
 */

import { rewriteToSpokenForm } from '../spokenQuestionRewriter';

describe('rewriteToSpokenForm', () => {
  it('rewrites an "Explain X" opener while preserving the technical object exactly', () => {
    const result = rewriteToSpokenForm('Explain the CAP theorem in distributed systems.');
    expect(result).toBe('How would you explain the CAP theorem in distributed systems.');
  });

  it('rewrites a "Describe X" opener', () => {
    const result = rewriteToSpokenForm('Describe how you would design a rate limiter.');
    expect(result).toBe('Can you walk me through how you would design a rate limiter.');
  });

  it('rewrites a "Define X" opener', () => {
    expect(rewriteToSpokenForm('Define idempotency.')).toBe('How would you define idempotency.');
  });

  it('rewrites a "Compare X" opener', () => {
    expect(rewriteToSpokenForm('Compare SQL and NoSQL databases.')).toBe('How would you compare SQL and NoSQL databases.');
  });

  it('returns text unchanged when no pattern matches (already-natural phrasing)', () => {
    const text = 'Walk me through a time you resolved a production incident.';
    expect(rewriteToSpokenForm(text)).toBe(text);
  });

  it('returns text unchanged for openers not in the known pattern set (never forces an awkward rewrite)', () => {
    const text = 'What is the difference between TCP and UDP?';
    expect(rewriteToSpokenForm(text)).toBe(text);
  });

  it('never rewrites inside quoted terms or content after the opening clause', () => {
    const text = 'Explain why "eventual consistency" matters for this system.';
    const result = rewriteToSpokenForm(text);
    expect(result).toContain('"eventual consistency"');
    expect(result.startsWith('How would you explain')).toBe(true);
  });

  it('does not produce a dangling rewrite when the matched verb has no following object', () => {
    const text = 'Explain.';
    expect(rewriteToSpokenForm(text)).toBe(text);
  });

  it('is case-insensitive on the matched opener', () => {
    expect(rewriteToSpokenForm('describe your approach to testing.')).toBe('Can you walk me through your approach to testing.');
  });

  it('handles empty/whitespace-only input safely by returning it unchanged', () => {
    expect(rewriteToSpokenForm('')).toBe('');
    expect(rewriteToSpokenForm('   ')).toBe('   ');
  });

  it('never uses the context param to prepend grounding text (grounding lives in transitionText, not here)', () => {
    const withoutContext = rewriteToSpokenForm('Explain caching strategies.');
    const withContext = rewriteToSpokenForm('Explain caching strategies.', { targetConcept: 'caching', sourcePhraseReference: 'you mentioned Redis' });
    expect(withContext).toBe(withoutContext);
  });
});

// ============================================================================
// Phase 12B — personality-aware lead-in variation. `PROFESSIONAL` (the
// default) must remain byte-identical to every pre-Phase-12 expectation
// above; `FRIENDLY`/`CHALLENGING` vary ONLY the replacement clause, never
// `rest` (the canonical technical content after the matched opener).
// ============================================================================
describe('rewriteToSpokenForm — personality lead-in variation (Phase 12B)', () => {
  const canonical = 'Explain the difference between SQL and NoSQL databases.';

  it('PROFESSIONAL (explicit) is byte-identical to the default (no personality arg)', () => {
    expect(rewriteToSpokenForm(canonical, undefined, 'PROFESSIONAL')).toBe(rewriteToSpokenForm(canonical));
  });

  it('FRIENDLY and CHALLENGING each produce a DIFFERENT lead-in from PROFESSIONAL and from each other, for the same canonical question', () => {
    const professional = rewriteToSpokenForm(canonical, undefined, 'PROFESSIONAL');
    const friendly = rewriteToSpokenForm(canonical, undefined, 'FRIENDLY');
    const challenging = rewriteToSpokenForm(canonical, undefined, 'CHALLENGING');
    expect(friendly).not.toBe(professional);
    expect(challenging).not.toBe(professional);
    expect(friendly).not.toBe(challenging);
  });

  it('every personality preserves the exact technical content ("rest") byte-for-byte — only the opening clause differs', () => {
    const rest = 'the difference between SQL and NoSQL databases.';
    for (const personality of ['PROFESSIONAL', 'FRIENDLY', 'CHALLENGING'] as const) {
      const result = rewriteToSpokenForm(canonical, undefined, personality);
      expect(result.endsWith(rest)).toBe(true);
    }
  });

  it('the canonical question text itself is never mutated regardless of personality (this function only ever returns a NEW string)', () => {
    const before = canonical;
    rewriteToSpokenForm(canonical, undefined, 'FRIENDLY');
    rewriteToSpokenForm(canonical, undefined, 'CHALLENGING');
    expect(canonical).toBe(before);
  });

  it('falls back to unchanged text for every personality when no pattern matches', () => {
    const text = 'Walk me through a time you resolved a production incident.';
    for (const personality of ['PROFESSIONAL', 'FRIENDLY', 'CHALLENGING'] as const) {
      expect(rewriteToSpokenForm(text, undefined, personality)).toBe(text);
    }
  });

  it('every REWRITE_PATTERNS opener has a distinct FRIENDLY/CHALLENGING variant from PROFESSIONAL (Describe/Define/Compare/Discuss/Outline/List/Summarize)', () => {
    const cases: Array<[string, string]> = [
      ['Describe how you would design a rate limiter.', 'how you would design a rate limiter.'],
      ['Define idempotency.', 'idempotency.'],
      ['Compare SQL and NoSQL databases.', 'SQL and NoSQL databases.'],
      ['Discuss the tradeoffs of microservices.', 'the tradeoffs of microservices.'],
      ['Outline your approach to system design.', 'your approach to system design.'],
      ['List the SOLID principles.', 'the SOLID principles.'],
      ['Summarize the CAP theorem.', 'the CAP theorem.'],
    ];
    for (const [input, rest] of cases) {
      const professional = rewriteToSpokenForm(input, undefined, 'PROFESSIONAL');
      const friendly = rewriteToSpokenForm(input, undefined, 'FRIENDLY');
      const challenging = rewriteToSpokenForm(input, undefined, 'CHALLENGING');
      expect(friendly).not.toBe(professional);
      expect(challenging).not.toBe(professional);
      expect(professional.endsWith(rest)).toBe(true);
      expect(friendly.endsWith(rest)).toBe(true);
      expect(challenging.endsWith(rest)).toBe(true);
    }
  });
});
