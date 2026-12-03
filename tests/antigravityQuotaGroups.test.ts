import { describe, expect, test } from 'bun:test';
import { buildTimelineLane } from '@/features/quota/quotaTimelineModel';
import { buildAntigravityQuotaGroups } from '@/utils/quota/builders';
import { ANTIGRAVITY_REQUEST_HEADERS, buildAntigravityUserAgent } from '@/utils/quota/constants';

const claudeGptGroup = {
  displayName: 'Claude and GPT models',
  buckets: [
    {
      bucketId: '3p-weekly',
      displayName: 'Weekly Limit Remaining',
      window: 'weekly',
      remainingFraction: 1,
    },
    {
      bucketId: '3p-5h',
      displayName: 'Five Hour Limit Remaining',
      window: '5h',
      remainingFraction: 1,
    },
  ],
};

const geminiGroup = {
  displayName: 'Gemini Models',
  buckets: [
    {
      bucketId: 'gemini-weekly',
      displayName: 'Weekly Limit Remaining',
      window: 'weekly',
      resetTime: '2026-12-08T06:04:35Z',
      remainingFraction: 0.51,
    },
    {
      bucketId: 'gemini-5h',
      displayName: 'Five Hour Limit Remaining',
      window: '5h',
      resetTime: '2026-12-03T23:04:35Z',
      remainingFraction: 0.97,
    },
  ],
};

describe('Antigravity quota request', () => {
  // Cloud Code leaves the Gemini group out of the quota summary for the CLI
  // client name and returns it for the Hub one.
  test('identifies as the Antigravity Hub client', () => {
    expect(buildAntigravityUserAgent()).toMatch(/^antigravity\/hub\/\d+\.\d+\.\d+ \S+\/\S+$/);
    expect(ANTIGRAVITY_REQUEST_HEADERS['User-Agent']).toBe(buildAntigravityUserAgent());
  });
});

describe('Antigravity quota groups', () => {
  test('puts the Gemini group first whatever order the API lists it in', () => {
    const groups = buildAntigravityQuotaGroups({ groups: [claudeGptGroup, geminiGroup] });
    expect(groups.map((group) => group.label)).toEqual(['Gemini Models', 'Claude and GPT models']);
    expect(groups[0].buckets.map((bucket) => bucket.id)).toEqual(['gemini-5h', 'gemini-weekly']);
  });

  test('recognises the Gemini group by its buckets when the name changes', () => {
    const groups = buildAntigravityQuotaGroups({
      groups: [claudeGptGroup, { ...geminiGroup, displayName: 'First-party models' }],
    });
    expect(groups.map((group) => group.label)).toEqual([
      'First-party models',
      'Claude and GPT models',
    ]);
  });

  test('keeps the order of groups that are not Gemini', () => {
    const groups = buildAntigravityQuotaGroups({
      groups: [{ ...claudeGptGroup, displayName: 'Image models' }, claudeGptGroup, geminiGroup],
    });
    expect(groups.map((group) => group.label)).toEqual([
      'Gemini Models',
      'Image models',
      'Claude and GPT models',
    ]);
  });

  test('keeps a spent bucket, which arrives without a remaining fraction', () => {
    const [group] = buildAntigravityQuotaGroups({
      groups: [
        {
          displayName: 'Gemini Models',
          buckets: [
            { bucketId: 'gemini-weekly', window: 'weekly', resetTime: '2026-12-08T06:04:35Z' },
            { bucketId: 'gemini-5h', window: '5h', disabled: true },
          ],
        },
      ],
    });
    expect(group.buckets.map((bucket) => [bucket.id, bucket.remainingFraction])).toEqual([
      ['gemini-5h', 0],
      ['gemini-weekly', 0],
    ]);
  });

  test('drops a bucket with no reading at all', () => {
    const groups = buildAntigravityQuotaGroups({
      groups: [{ displayName: 'Gemini Models', buckets: [{ bucketId: 'gemini-weekly' }] }],
    });
    expect(groups).toEqual([]);
  });

  test('drops a bucket whose remaining fraction is unreadable', () => {
    const groups = buildAntigravityQuotaGroups({
      groups: [
        {
          displayName: 'Gemini Models',
          buckets: [
            {
              bucketId: 'gemini-weekly',
              resetTime: '2026-12-08T06:04:35Z',
              remainingFraction: 'soon',
            },
          ],
        },
      ],
    });
    expect(groups).toEqual([]);
  });
});

describe('Antigravity timeline lane', () => {
  const lane = (groups: Parameters<typeof buildAntigravityQuotaGroups>[0]['groups']) =>
    buildTimelineLane({
      name: 'antigravity-a.json',
      displayName: 'a',
      provider: 'antigravity',
      quota: { status: 'success', groups: buildAntigravityQuotaGroups({ groups }) },
      maxPeriodHours: 336,
    });

  test('draws the Gemini group when the Claude and GPT group is ticking too', () => {
    const tickingClaudeGpt = {
      ...claudeGptGroup,
      buckets: claudeGptGroup.buckets.map((bucket) => ({
        ...bucket,
        remainingFraction: 0.2,
        // Sooner than Gemini's weekly reset, so a flat pick would choose it.
        resetTime: '2026-12-04T00:00:00Z',
      })),
    };
    const result = lane([tickingClaudeGpt, geminiGroup]);

    expect(result.anchorMs).toBe(Date.parse('2026-12-08T06:04:35Z'));
    expect(result.remaining).toBe(51);
    expect(result.limits).toEqual([
      { label: 'Five Hour Limit Remaining', remaining: 97 },
      { label: 'Weekly Limit Remaining', remaining: 51 },
    ]);
  });

  test('falls back to the Claude and GPT group while Gemini has no window to draw', () => {
    const untouchedGemini = {
      ...geminiGroup,
      buckets: geminiGroup.buckets.map((bucket) => ({
        bucketId: bucket.bucketId,
        displayName: bucket.displayName,
        window: bucket.window,
        remainingFraction: 1,
      })),
    };
    const tickingClaudeGpt = {
      ...claudeGptGroup,
      buckets: claudeGptGroup.buckets.map((bucket) => ({
        ...bucket,
        remainingFraction: 0.2,
        resetTime: '2026-12-04T00:00:00Z',
      })),
    };
    const result = lane([untouchedGemini, tickingClaudeGpt]);

    expect(result.anchorMs).toBe(Date.parse('2026-12-04T00:00:00Z'));
    expect(result.remaining).toBe(20);
  });
});
