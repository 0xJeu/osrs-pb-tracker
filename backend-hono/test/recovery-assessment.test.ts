import { describe, expect, it } from 'vitest';
import { assessInstallRecovery } from '../src/lib/recoveryAssessment.js';

const base = {
  status: 'pending',
  attemptCount: 1,
  eligibleCount: 3,
  equalCount: 1,
  improvedCount: 1,
  newCount: 1,
  slowerCount: 0,
  missingCount: 0,
  firstSeenAt: new Date('2026-07-21T20:00:00Z'),
  lastSeenAt: new Date('2026-07-21T20:00:00Z'),
};

describe('install recovery assessment', () => {
  it('explains a strong but single-observation candidate conservatively', () => {
    const assessment = assessInstallRecovery(base, new Date('2026-07-20T20:00:00Z'));

    expect(assessment.why.code).toBe('INSTALL_CREDENTIAL_MISMATCH');
    expect(assessment.continuity).toMatchObject({
      level: 'strong',
      coveragePercent: 100,
      overlapCount: 2,
      storedCount: 2,
    });
    expect(assessment.recommendation).toMatchObject({
      action: 'verify_or_wait',
      tone: 'caution',
    });
    expect(assessment.promotionEffect).toMatchObject({ wouldChangeCount: 2 });
    expect(assessment.signals.map((signal) => signal.label)).toContain('No credential contest detected');
  });

  it('recommends contextual promotion only after repeated strong observations', () => {
    const assessment = assessInstallRecovery(
      {
        ...base,
        attemptCount: 3,
        lastSeenAt: new Date('2026-07-22T20:00:00Z'),
      },
      null
    );

    expect(assessment.recommendation.action).toBe('verify_then_promote');
    expect(assessment.recommendation.tone).toBe('caution');
    expect(assessment.lane).toBe('easy');
    expect(assessment.continuity.level).toBe('strong');
  });

  it('copied public profile gets no green advice', () => {
    const assessment = assessInstallRecovery({
      ...base,
      status: 'pending',
      attemptCount: 3,
      equalCount: 2,
      improvedCount: 0,
      newCount: 0,
      slowerCount: 0,
      missingCount: 0,
      eligibleCount: 2,
    }, null);

    expect(assessment.lane).toBe('easy');
    expect(assessment.continuity.level).toBe('strong');
    expect(assessment.recommendation).toMatchObject({
      action: 'verify_then_promote',
      tone: 'caution',
      title: 'Verify through a trusted channel before promoting',
    });
    expect(assessment.recommendation.detail).toMatch(/public/);
    expect(assessment.recommendation.detail).toMatch(/copied/);
  });

  it('no assessment cites support context or gives green advice', () => {
    for (const status of ['pending', 'contested', 'invalidation_pending', 'invalidation_failed', 'rejected']) {
      for (const attemptCount of [1, 3]) {
        const assessment = assessInstallRecovery({
          ...base,
          status,
          attemptCount,
          equalCount: 2,
          improvedCount: 0,
          newCount: 0,
          slowerCount: 0,
          missingCount: 0,
          eligibleCount: 2,
        }, null);

        expect(assessment.recommendation.tone).not.toBe('positive');
        expect(JSON.stringify(assessment)).not.toContain('support context');
        expect(JSON.stringify(assessment)).not.toContain('Promotion is reasonable');
      }
    }
  });

  it('never recommends promotion for a contested credential', () => {
    const assessment = assessInstallRecovery({ ...base, status: 'contested', attemptCount: 4 }, null);

    expect(assessment.recommendation).toMatchObject({
      action: 'do_not_promote',
      tone: 'danger',
    });
    expect(assessment.signals.map((signal) => signal.label)).toContain(
      'Credential activity is contested'
    );
  });

  it('routes a legacy invalidation failure through explicit reopen', () => {
    const assessment = assessInstallRecovery(
      { ...base, status: 'invalidation_failed', attemptCount: 2 },
      null
    );

    expect(assessment.recommendation).toMatchObject({
      action: 'reopen',
      tone: 'caution',
    });
    expect(assessment.signals.map((signal) => signal.label)).toContain(
      'Legacy replay gate failed'
    );
  });

  it('routes a legacy in-flight invalidation row through explicit reopen', () => {
    const assessment = assessInstallRecovery(
      { ...base, status: 'invalidation_pending', attemptCount: 2 },
      null
    );

    expect(assessment.recommendation).toMatchObject({ action: 'reopen', tone: 'caution' });
    expect(assessment.signals.map((signal) => signal.label)).toContain(
      'Legacy replay gate remains'
    );
  });

  it('marks incomplete or conflicting continuity for investigation', () => {
    const assessment = assessInstallRecovery(
      {
        ...base,
        attemptCount: 3,
        equalCount: 0,
        improvedCount: 1,
        slowerCount: 2,
        missingCount: 4,
      },
      null
    );

    expect(assessment.continuity.level).toBe('weak');
    expect(assessment.recommendation.action).toBe('investigate');
  });
});
