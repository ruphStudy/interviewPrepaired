/**
 * Unit tests for the Phase 5 (5A) additions to InterviewMemoryService —
 * `buildMemoryItemsFromExtraction` (pure, competencyName population) and
 * `InterviewMemoryService.markCallbackUsed` (write-back). PURE, SYNCHRONOUS
 * business logic: no mongodb connection, no AI calls — matches this repo's
 * existing "pure business logic" test convention (see
 * NextQuestionDecisionEngine.test.ts / AnswerSignalService.test.ts).
 */

import { InterviewMemoryService, buildMemoryItemsFromExtraction, MemoryExtractionResponse } from '../InterviewMemoryService';
import { IInterviewMemory, IMemoryItem, createEmptyMemory } from '../../models/InterviewMemory.model';

const service = new InterviewMemoryService();

function extraction(overrides: Partial<MemoryExtractionResponse> = {}): MemoryExtractionResponse {
  return {
    claims: [],
    achievements: [],
    experienceDetails: [],
    numbers: [],
    projects: [],
    leadershipExamples: [],
    certifications: [],
    contradictions: [],
    ...overrides,
  };
}

describe('buildMemoryItemsFromExtraction — Phase 5 (5A) competencyName population', () => {
  it('stamps the SAME competencyName onto every new item extracted this turn', () => {
    const items = buildMemoryItemsFromExtraction(
      extraction({ achievements: ['Reduced latency by 40%'], numbers: ['Team size: 20'] }),
      3,
      'Backend Systems'
    );

    expect(items).toHaveLength(2);
    expect(items.every((i) => i.competencyName === 'Backend Systems')).toBe(true);
  });

  it('leaves competencyName undefined when none is supplied (uploaded-mode/legacy question with no Phase 1 tag)', () => {
    const items = buildMemoryItemsFromExtraction(extraction({ claims: ['Some general claim'] }), 1, undefined);

    expect(items).toHaveLength(1);
    expect(items[0].competencyName).toBeUndefined();
  });

  it('stamps the correct questionNumber and category per source field', () => {
    const items = buildMemoryItemsFromExtraction(
      extraction({
        achievements: ['Shipped feature X'],
        leadershipExamples: ['Led the rollout'],
        certifications: ['AWS certified'],
        contradictions: ['Said A then B'],
      }),
      7,
      'Leadership'
    );

    const byCategory = Object.fromEntries(items.map((i) => [i.category, i]));
    expect(byCategory.achievement.content).toBe('Shipped feature X');
    expect(byCategory.leadership.content).toBe('Led the rollout');
    expect(byCategory.certification.content).toBe('AWS certified');
    expect(byCategory.contradiction.content).toBe('Said A then B');
    expect(items.every((i) => i.questionNumber === 7)).toBe(true);
  });

  it('defaults confidence to 0.8 for every new item, matching the pre-existing (pre-Phase-5) behavior', () => {
    const items = buildMemoryItemsFromExtraction(extraction({ projects: ['Payments migration'] }), 2, 'Backend');
    expect(items[0].confidence).toBe(0.8);
  });

  it('is a pure function — identical input produces an identical (deep-equal) result', () => {
    const input = extraction({ numbers: ['Duration: 3 years'], achievements: ['Grew revenue 25%'] });
    const timestamp = new Date('2024-01-01T00:00:00.000Z');

    const first = buildMemoryItemsFromExtraction(input, 4, 'Sales', timestamp);
    const second = buildMemoryItemsFromExtraction(input, 4, 'Sales', timestamp);

    expect(first).toEqual(second);
  });
});

describe('InterviewMemoryService.markCallbackUsed — Phase 5 (5A) write-back', () => {
  function makeItem(overrides: Partial<IMemoryItem> = {}): IMemoryItem {
    return {
      category: 'achievement',
      content: 'We scaled Redis to handle 50k ops/sec',
      questionNumber: 2,
      timestamp: new Date(),
      confidence: 0.9,
      competencyName: 'Caching',
      ...overrides,
    };
  }

  function makeMemory(items: IMemoryItem[]): IInterviewMemory {
    const memory = createEmptyMemory();
    memory.allItems = items;
    memory.totalFacts = items.length;
    return memory;
  }

  it('increments callbackUsedCount from undefined to 1 on first use', () => {
    const item = makeItem();
    const memory = makeMemory([item]);

    service.markCallbackUsed(memory, item);

    expect(memory.allItems[0].callbackUsedCount).toBe(1);
    expect(memory.allItems[0].lastCallbackAt).toBeInstanceOf(Date);
  });

  it('increments callbackUsedCount again on a second use (cumulative, not reset)', () => {
    const item = makeItem({ callbackUsedCount: 1 });
    const memory = makeMemory([item]);

    service.markCallbackUsed(memory, item);

    expect(memory.allItems[0].callbackUsedCount).toBe(2);
  });

  it('matches by object identity when the SAME object reference is passed (the common case via findMemoryItemForMove)', () => {
    const target = makeItem({ content: 'Target item' });
    const decoy = makeItem({ content: 'Decoy item', questionNumber: 5 });
    const memory = makeMemory([decoy, target]);

    service.markCallbackUsed(memory, target);

    expect(memory.allItems[0].callbackUsedCount).toBeUndefined();
    expect(memory.allItems[1].callbackUsedCount).toBe(1);
  });

  it('falls back to a content/category/questionNumber match for a caller working off a reloaded (non-identical object) document', () => {
    const memory = makeMemory([makeItem({ content: 'Reloaded content', questionNumber: 9 })]);
    // A freshly-reloaded copy — same fields, but NOT the same object reference.
    const reloadedItem: IMemoryItem = { ...memory.allItems[0] };

    service.markCallbackUsed(memory, reloadedItem);

    expect(memory.allItems[0].callbackUsedCount).toBe(1);
  });

  it('is a no-op (never throws) when the item is not found in this memory', () => {
    const memory = makeMemory([makeItem()]);
    const foreignItem = makeItem({ content: 'Not in this memory at all', questionNumber: 99 });

    expect(() => service.markCallbackUsed(memory, foreignItem)).not.toThrow();
    expect(memory.allItems[0].callbackUsedCount).toBeUndefined();
  });
});
