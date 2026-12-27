import { Types } from 'mongoose';
import {
  deletionPlaceholderEmail,
  isDeletionPlaceholderEmail,
  isLegacyDeletionPlaceholderEmail,
  isPlaceholderEmailForId,
  isReservedPlaceholderEmail,
} from '../deletionPlaceholder';
import { isAnonymizedCandidate, legacyAnonymizationEvidenceGaps } from '../../services/CandidateAnonymizationService';

describe('deletionPlaceholder (QA-BL-129)', () => {
  it('[TC-PRIV-P2D-009] new placeholders use the reserved .invalid TLD and embed the row id; both domains are reserved and recognised, case-insensitively', () => {
    const id = new Types.ObjectId();
    expect(deletionPlaceholderEmail(id)).toBe(`deleted.${id}@deleted.invalid`);
    expect(deletionPlaceholderEmail(id.toString())).toBe(deletionPlaceholderEmail(id));

    for (const email of [`deleted.${id}@deleted.invalid`, `DELETED.${id}@Deleted.Inv`, ' someone@deleted.inv ']) {
      expect(isReservedPlaceholderEmail(email)).toBe(true);
    }
    for (const email of ['a@deleted.invalid.example.com', 'a@notdeleted.inv', 'a@deleted.in', 'deleted.inv', '@deleted.inv', '', null, 42]) {
      expect(isReservedPlaceholderEmail(email)).toBe(false);
    }
    expect(isDeletionPlaceholderEmail(`deleted.${id}@deleted.inv`)).toBe(true);
    expect(isDeletionPlaceholderEmail('someone@deleted.inv')).toBe(false);
    expect(isLegacyDeletionPlaceholderEmail(`deleted.${id}@deleted.inv`)).toBe(true);
    expect(isLegacyDeletionPlaceholderEmail(`deleted.${id}@deleted.invalid`)).toBe(false);
    expect(isPlaceholderEmailForId(`deleted.${id}@deleted.inv`, id)).toBe(true);
    expect(isPlaceholderEmailForId(`deleted.${id}@deleted.invalid`, id.toString())).toBe(true);
    expect(isPlaceholderEmailForId(`deleted.${new Types.ObjectId()}@deleted.invalid`, id)).toBe(false);
    expect(isPlaceholderEmailForId(`xdeleted.${id}@deleted.invalid`, id)).toBe(false);
  });
});

describe('isAnonymizedCandidate (QA-BL-128)', () => {
  const _id = new Types.ObjectId();
  const legacy = { _id, firstName: 'Deleted', lastName: 'Candidate', email: `deleted.${_id}@deleted.inv` };

  it('[TC-CAND-P2D-010] explicit anonymizedAt decides; without it only full legacy evidence counts — an email pattern alone never does', () => {
    expect(isAnonymizedCandidate({ ...legacy, firstName: 'Real', anonymizedAt: new Date() })).toBe(true);
    expect(isAnonymizedCandidate(legacy)).toBe(true);
    expect(isAnonymizedCandidate({ ...legacy, tags: [] })).toBe(true);
    expect(isAnonymizedCandidate({ email: legacy.email })).toBe(false);
    expect(isAnonymizedCandidate({ ...legacy, tags: ['vip'] })).toBe(false);
    expect(isAnonymizedCandidate({ ...legacy, githubUrl: 'https://github.com/x' })).toBe(false);
    expect(isAnonymizedCandidate({ ...legacy, lastName: 'Smith' })).toBe(false);
    expect(isAnonymizedCandidate({ ...legacy, email: 'real@qa.example.com' })).toBe(false);
    expect(legacyAnonymizationEvidenceGaps({ ...legacy, phone: '1', portfolioUrl: 'p' })).toEqual(['phone_present', 'portfolioUrl_present']);
  });
});
