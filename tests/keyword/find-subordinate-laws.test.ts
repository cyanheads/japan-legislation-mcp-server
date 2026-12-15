/**
 * @fileoverview Implementing-instrument lookup using paged catalog and keyword fixtures.
 * @module tests/keyword/find-subordinate-laws.test
 */

import { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  actId,
  actNumber,
  controlKeywordDeadline,
  expectError,
  expectJsonResult,
  revisionId,
  stubFetch,
  wireLaw,
} from './fixtures.js';

beforeEach(() => vi.resetModules());
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const cabinetId = '415CO0000000058';
const ruleId = '415R00000000059';
const ordinanceId = '415M60000000060';
const bodyOnlyId = '415M60000000061';
const wrongActId = '415M60000000062';
const longerTitleId = '415M60000000063';
const notice =
  'A title extension or an enactment-statement citation is evidence of a possible relationship. e-Gov provides no official parent link.';
const act = wireLaw(actId, 'Act', '個人情報の保護に関する法律', 'None');
const parent = { ...act, revision_info: { ...act.revision_info, abbrev: '個人情報保護法' } };
const cabinet = wireLaw(cabinetId, 'CabinetOrder', '個人情報保護法施行令', 'None');
const rule = wireLaw(ruleId, 'Rule', '委員会規則', 'None');
const ordinance = wireLaw(ordinanceId, 'MinisterialOrdinance', '個人情報保護法施行細則', 'Repeal');
const bodyOnly = wireLaw(bodyOnlyId, 'MinisterialOrdinance', '別の省令', 'None');
const wrongAct = wireLaw(wrongActId, 'MinisterialOrdinance', '別の府令', 'None');
const longerTitle = wireLaw(
  longerTitleId,
  'MinisterialOrdinance',
  '個人情報保護法施行令改正規則',
  'None',
);
const statementRevision = revisionId(ruleId, '20240101');
const cite = { position: 'enactstatement', text: `<mark>${actNumber}</mark>に基づく。` };
const ruleStatement = {
  position: 'enactstatement',
  text: `<mark>制定</mark>${'前'.repeat(250)}${actNumber}`,
};

function respond(url: URL) {
  const offset = url.searchParams.get('offset');
  if (url.pathname === '/api/2/laws') {
    const laws =
      offset === '0' ? [parent, cabinet, rule] : [ordinance, bodyOnly, wrongAct, longerTitle];
    return Response.json({
      laws,
      count: laws.length,
      total_count: 7,
      next_offset: offset === '0' ? 3 : null,
    });
  }
  expect(url.pathname).toBe('/api/2/keyword');
  expect(url.searchParams.get('keyword')).toBe(actNumber);
  expect(url.searchParams.get('law_type')).toBe('CabinetOrder,MinisterialOrdinance,Rule');
  if (offset === '0')
    return Response.json({
      total_count: 6,
      next_offset: 3,
      items: [
        { ...cabinet, sentences: [cite, cite] },
        { ...bodyOnly, sentences: [{ ...cite, position: 'mainprovision' }] },
      ],
    });
  expect(offset).toBe('3');
  return Response.json({
    total_count: 6,
    next_offset: null,
    items: [
      {
        ...rule,
        revision_info: { ...rule.revision_info, law_revision_id: statementRevision },
        sentences: [ruleStatement],
      },
      { ...wrongAct, sentences: [{ ...cite, text: '平成十五年法律第五十八号に基づく。' }] },
      { ...ordinance, sentences: [cite] },
    ],
  });
}

it('joins exact enactment evidence and exact title extensions before paginating unique laws', async () => {
  const { findSubordinateLaws } = await import(
    '@/mcp-server/tools/definitions/find-subordinate-laws.tool.js'
  );
  const fetchMock = stubFetch(respond);
  const first = await runToolContract(findSubordinateLaws, { law: '個人情報保護法', limit: 1 });
  expectJsonResult(
    first,
    {
      parent: { law_id: actId },
      count: 1,
      total_count: 2,
      next_offset: 1,
      instruments: [
        {
          law: { law_id: cabinetId },
          signals: ['title_extension', 'enactment_statement'],
          matched_titles: ['個人情報保護法施行令'],
          statements: [
            {
              law_revision_id: revisionId(cabinetId),
              preview: { excerpt: `${actNumber}に基づく。`, section: 'enactstatement' },
            },
          ],
        },
      ],
    },
    notice,
  );
  const second = await runToolContract(findSubordinateLaws, {
    law: actNumber,
    limit: 1,
    offset: 1,
  });
  expectJsonResult(
    second,
    {
      count: 1,
      total_count: 2,
      next_offset: null,
      instruments: [
        {
          law: { law_id: ruleId },
          revision: { law_revision_id: revisionId(ruleId) },
          signals: ['enactment_statement'],
          matched_titles: [],
          statements: [
            {
              law_revision_id: statementRevision,
              preview: { excerpt: `制定${'前'.repeat(238)}`, excerpted: true },
            },
          ],
        },
      ],
    },
    notice,
  );
  const all = await runToolContract(findSubordinateLaws, { law: actId, status: 'all' });
  expectJsonResult(
    all,
    {
      count: 3,
      instruments: [
        { law: { law_id: cabinetId } },
        { law: { law_id: ordinanceId, repeal_status: 'Repeal' } },
        { law: { law_id: ruleId } },
      ],
    },
    notice,
  );
  const empty = await runToolContract(findSubordinateLaws, { law: actId, offset: 4 });
  expectJsonResult(
    empty,
    {
      count: 0,
      total_count: 2,
      next_offset: null,
      instruments: [],
      guidance: 'This offset is past the results. Retry with offset 0.',
    },
    notice,
  );
  expect(fetchMock).toHaveBeenCalledTimes(10);
});

it('excludes future instruments until midnight in Japan but keeps them under all', async () => {
  const { findSubordinateLaws } = await import(
    '@/mcp-server/tools/definitions/find-subordinate-laws.tool.js'
  );
  const revision_info = {
    ...cabinet.revision_info,
    current_revision_status: 'UnEnforced',
    amendment_enforcement_date: '2026-12-25',
  };
  const laws = [parent, { ...cabinet, revision_info }];
  stubFetch((url) =>
    url.pathname.endsWith('/keyword')
      ? respond(url)
      : Response.json({ laws, count: 2, total_count: 2 }),
  );
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    vi.setSystemTime(new Date('2026-12-24T14:59:59Z'));
    const query = { law: actId };
    expectJsonResult(
      await runToolContract(findSubordinateLaws, query),
      { instruments: [] },
      notice,
    );
    expectJsonResult(
      await runToolContract(findSubordinateLaws, { ...query, status: 'all' }),
      { count: 1 },
      notice,
    );
    vi.setSystemTime(new Date('2026-12-24T15:00:00Z'));
    expectJsonResult(await runToolContract(findSubordinateLaws, query), { count: 1 }, notice);
  } finally {
    vi.useRealTimers();
  }
});

it('adds stale guidance only on the page returning the previous instrument', async () => {
  const { findSubordinateLaws } = await import(
    '@/mcp-server/tools/definitions/find-subordinate-laws.tool.js'
  );
  const revision_info = { ...rule.revision_info, current_revision_status: 'PreviousEnforced' };
  const laws = [parent, cabinet, { ...rule, revision_info }];
  stubFetch((url) =>
    url.pathname.endsWith('/keyword')
      ? respond(url)
      : Response.json({ laws, count: 3, total_count: 3 }),
  );
  const query = { law: actId, limit: 1 };
  expectJsonResult(await runToolContract(findSubordinateLaws, query), { next_offset: 1 }, notice);
  const page = await runToolContract(findSubordinateLaws, { ...query, offset: 1 });
  expectJsonResult(
    page,
    { instruments: [{ law: { law_id: ruleId } }] },
    `${notice} A PreviousEnforced revision on this page may be stale. Check jplaw_list_revisions with its law ID.`,
  );
});

it('keeps confirmed sparse instruments only under all even with current keyword evidence', async () => {
  const { findSubordinateLaws } = await import(
    '@/mcp-server/tools/definitions/find-subordinate-laws.tool.js'
  );
  const revision_info = {
    ...cabinet.revision_info,
    current_revision_status: null,
    updated: null,
    repeal_status: null,
  };
  const sparse = { ...cabinet, revision_info, current_revision_info: cabinet.revision_info };
  const mock = stubFetch((url) => {
    if (url.pathname.endsWith('/keyword')) return respond(url);
    const laws = url.searchParams.get('law_id') === cabinetId ? [sparse] : [parent, sparse];
    return Response.json({ laws, count: laws.length, total_count: laws.length });
  });
  expectJsonResult(
    await runToolContract(findSubordinateLaws, { law: actId }),
    { count: 0, instruments: [] },
    notice,
  );
  const result = await runToolContract(findSubordinateLaws, { law: actId, status: 'all' });
  expectJsonResult(
    result,
    {
      count: 1,
      instruments: [
        {
          law: { law_id: cabinetId },
          revision: {
            law_revision_id: revisionId(cabinetId),
            metadata_notice: expect.stringContaining('unknown'),
          },
          signals: ['title_extension', 'enactment_statement'],
        },
      ],
    },
    notice,
  );
  expect(result.structuredContent).not.toHaveProperty('instruments.0.current_law_revision_id');
  expect(result.structuredContent).not.toHaveProperty(
    'instruments.0.revision.current_revision_status',
  );
  expect(result.structuredContent).not.toHaveProperty('instruments.0.revision.updated');
  expect(mock).toHaveBeenCalledTimes(6);
});

it('requires an exact Act and avoids fetching keyword evidence for unresolvable or non-Act selectors', async () => {
  const { findSubordinateLaws } = await import(
    '@/mcp-server/tools/definitions/find-subordinate-laws.tool.js'
  );
  const fetchMock = stubFetch(respond);
  const miss = await runToolContract(findSubordinateLaws, { law: '個人情報' });
  expectJsonResult(miss, {
    found: false,
    count: 0,
    next_offset: null,
    instruments: [],
    guidance: expect.stringContaining('jplaw_search_laws'),
  });
  expect(miss.structuredContent).not.toHaveProperty('notice');
  const result = await runToolContract(findSubordinateLaws, { law: cabinetId });
  const hint = 'Call jplaw_search_laws with law_types Act to find the parent Act.';
  expectError(result, JsonRpcErrorCode.ValidationError, hint);
  expect(result.structuredContent).toMatchObject({
    error: { data: { reason: 'not_an_act', recovery: { hint } } },
  });
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it('declares the evidence notice as optional on successful responses', async () => {
  const { findSubordinateLaws } = await import(
    '@/mcp-server/tools/definitions/find-subordinate-laws.tool.js'
  );
  const schema = z.toJSONSchema(
    z.object({ ...findSubordinateLaws.output.shape, ...findSubordinateLaws.enrichment }),
  );
  expect(schema.properties?.notice).toMatchObject({ type: 'string' });
  expect(schema.required).not.toContain('notice');
});

it('preserves citation guidance when a resolved Act has no candidates at any offset', async () => {
  const { findSubordinateLaws } = await import(
    '@/mcp-server/tools/definitions/find-subordinate-laws.tool.js'
  );
  stubFetch((url) =>
    url.pathname === '/api/2/laws'
      ? Response.json({ laws: [parent], count: 1, total_count: 1, next_offset: null })
      : Response.json({ code: '404001', message: '検索結果なし' }, { status: 404 }),
  );
  expectJsonResult(
    await runToolContract(findSubordinateLaws, { law: actId, offset: 1 }),
    {
      found: true,
      total_count: 0,
      count: 0,
      next_offset: null,
      guidance:
        'Use jplaw_search_text with the published law number for citations in other sections.',
    },
    notice,
  );
});

it('surfaces an upstream keyword rejection through the declared recovery', async () => {
  const { findSubordinateLaws } = await import(
    '@/mcp-server/tools/definitions/find-subordinate-laws.tool.js'
  );
  const fetchMock = stubFetch((url) =>
    url.pathname.endsWith('/keyword')
      ? Response.json({ code: '400001', message: '分類エラー' }, { status: 400 })
      : respond(url),
  );
  const result = await runToolContract(findSubordinateLaws, { law: actId });
  const hint = 'Call jplaw_list_reference with topic upstream_errors to check the reported code.';
  expectError(result, JsonRpcErrorCode.InvalidParams, hint);
  expect(result.structuredContent).toMatchObject({
    error: {
      data: {
        reason: 'upstream_rejected_query',
        upstream_code: '400001',
        recovery: { hint },
      },
    },
  });
  expect(fetchMock).toHaveBeenCalledTimes(3);
});

it('keeps distinct enactment evidence whose excerpts clip to identical text', async () => {
  const { findSubordinateLaws } = await import(
    '@/mcp-server/tools/definitions/find-subordinate-laws.tool.js'
  );
  const prefix = `<mark>${actNumber}</mark>${'文'.repeat(260)}`;
  stubFetch((url) =>
    url.pathname.endsWith('/keyword')
      ? Response.json({
          total_count: 3,
          items: [
            {
              ...cabinet,
              sentences: [
                { position: 'enactstatement', text: `${prefix}一` },
                { position: 'enactstatement', text: `${prefix}二` },
                { position: 'enactstatement', text: `${prefix}二` },
              ],
            },
          ],
        })
      : respond(url),
  );
  const result = await runToolContract(findSubordinateLaws, { law: actId });
  const statement = {
    law_revision_id: revisionId(cabinetId),
    preview: { excerpted: true, section: 'enactstatement' },
  };
  expectJsonResult(
    result,
    {
      instruments: [{ law: { law_id: cabinetId }, statements: [statement, statement] }],
    },
    notice,
  );
});

it('returns a timeout when keyword evidence could not be exhausted', async () => {
  const { findSubordinateLaws } = await import(
    '@/mcp-server/tools/definitions/find-subordinate-laws.tool.js'
  );
  const deadline = controlKeywordDeadline();
  const fetchMock = stubFetch((url) => {
    if (!url.pathname.endsWith('/keyword') || url.searchParams.get('offset') === '0') {
      return respond(url);
    }
    deadline.abort(new DOMException('Simulated scan timeout', 'TimeoutError'));
    return new Response('Offline', { status: 503 });
  });
  const result = await runToolContract(findSubordinateLaws, { law: actId, limit: 1 });
  expectError(result, JsonRpcErrorCode.Timeout, 'Retry the same Act');
  expect(fetchMock).toHaveBeenCalledTimes(4);
});
