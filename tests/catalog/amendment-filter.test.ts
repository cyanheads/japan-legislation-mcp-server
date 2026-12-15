/**
 * @fileoverview Follow amending IDs between catalog search and one law's revision history.
 * @module tests/catalog/amendment-filter.test
 */
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { actId, responseText, revisionId, stubFetch, wireLaw } from '../keyword/fixtures.js';

const amendment = '508AC0000000060';
const other = '430AC0000000071';
const zero = '000000000000000';
const law = wireLaw(actId, 'Act', '個人情報の保護に関する法律', 'None');
const rows = [
  {
    ...law.revision_info,
    law_revision_id: `${actId}_20270401_${amendment}`,
    current_revision_status: 'UnEnforced',
    amendment_enforcement_date: '2027-04-01',
    amendment_scheduled_enforcement_date: '2027-04-01',
    amendment_law_id: amendment,
  },
  {
    ...law.revision_info,
    law_revision_id: `${actId}_20260717_${amendment}`,
    amendment_enforcement_date: '2026-07-17',
    amendment_law_id: amendment,
  },
  {
    ...law.revision_info,
    law_revision_id: `${actId}_20230401_${other}`,
    current_revision_status: 'PreviousEnforced',
    amendment_law_id: other,
  },
  {
    ...law.revision_info,
    law_revision_id: revisionId(actId, '20170401'),
    current_revision_status: 'PreviousEnforced',
    amendment_law_id: zero,
  },
];

beforeEach(() => vi.resetModules());
afterEach(() => vi.unstubAllGlobals());

function historyFixture() {
  return stubFetch((url) => {
    expect(url.pathname).toBe(`/api/2/law_revisions/${actId}`);
    expect(url.search).toBe('?response_format=json');
    return Response.json({ law_info: law.law_info, revisions: rows });
  });
}

it('retains every stage in source order without a filter', async () => {
  const { listRevisions } = await import('@/mcp-server/tools/definitions/list-revisions.tool.js');
  historyFixture();
  const result = await runToolContract(listRevisions, { law: actId });
  expect(result.structuredContent).toMatchObject({
    found: true,
    page: { total_count: 4 },
    revisions: [
      { amendment_law_id: amendment, enforcement_date_placeholder: true },
      { amendment_law_id: amendment },
      { amendment_law_id: other },
      { law_revision_id: '415AC0000000057_20170401_000000000000000' },
    ],
  });
  expect(responseText(result)).toContain('415AC0000000057_20170401_000000000000000');
  expect(result.structuredContent).not.toHaveProperty('revisions.3.amendment_law_id');
  expect(responseText(result)).not.toContain('"amendment_law_id":"000000000000000"');
});

it('rejects a zero amendment ID in either filter before fetching', async () => {
  const { listRevisions } = await import('@/mcp-server/tools/definitions/list-revisions.tool.js');
  const { searchLaws } = await import('@/mcp-server/tools/definitions/search-laws.tool.js');
  const fetchMock = stubFetch(() => Response.json({ laws: [], total_count: 0, count: 0 }));
  for (const amendment_law_id of [zero, ` ${zero} `]) {
    for (const result of [
      await runToolContract(searchLaws, { amendment_law_id }),
      await runToolContract(listRevisions, { law: actId, amendment_law_id }),
    ]) {
      expect(result.structuredContent).toMatchObject({
        error: {
          data: {
            reason: 'no_amending_law',
            recovery: { hint: expect.stringContaining('jplaw_list_revisions') },
          },
        },
      });
      expect(responseText(result)).toContain('jplaw_list_revisions');
    }
  }
  expect(fetchMock).not.toHaveBeenCalled();
});

it('filters cached history before paging and echoes only real, normalized IDs', async () => {
  const { listRevisions } = await import('@/mcp-server/tools/definitions/list-revisions.tool.js');
  const fetchMock = historyFixture();
  const query = { law: actId, amendment_law_id: ' 508ac0000000060 ', limit: 1 };
  for (const [offset, date] of ['20270401', '20260717'].entries()) {
    const page = await runToolContract(listRevisions, { ...query, offset });
    const id = `${actId}_${date}_${amendment}`;
    expect(page.structuredContent).toMatchObject({
      revisions: [{ law_revision_id: id }],
      applied_filters: { amendment_law_id: amendment },
      page: { total_count: 2, next_offset: offset === 0 ? 1 : null },
    });
    expect(responseText(page)).toContain(id);
    expect(responseText(page)).toContain('amendment_law_id `508AC0000000060`');
  }
  const selected = await runToolContract(listRevisions, {
    ...query,
    statuses: ['UnEnforced'],
    enforcement_from: '2027-04-01',
  });
  expect(selected.structuredContent).toMatchObject({
    page: { total_count: 1 },
    revisions: [{ enforcement_date_placeholder: true }],
  });
  expect(responseText(selected)).toContain('"enforcement_date_placeholder":true');
  const blank = await runToolContract(listRevisions, { law: actId, amendment_law_id: '  ' });
  expect(blank.structuredContent).toMatchObject({ page: { total_count: 4 } });
  expect(blank.structuredContent).not.toHaveProperty('applied_filters.amendment_law_id');
  expect(responseText(blank)).toContain('**Applied filters:** none');
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it.each([0, 8])(
  'distinguishes an unmatched amendment from an overshot page at %i',
  async (offset) => {
    const { listRevisions } = await import('@/mcp-server/tools/definitions/list-revisions.tool.js');
    const { searchLaws } = await import('@/mcp-server/tools/definitions/search-laws.tool.js');
    stubFetch((url) =>
      url.pathname.endsWith('/laws')
        ? Response.json({ laws: [], count: 0, total_count: 0 })
        : Response.json({ law_info: law.law_info, revisions: rows }),
    );
    const query = { amendment_law_id: '599AC0000000001', offset };
    const history = await runToolContract(listRevisions, { ...query, law: actId });
    expect(history.structuredContent).toMatchObject({
      found: true,
      revisions: [],
      page: { total_count: 0, next_offset: null },
      notice: expect.stringContaining('amendment_law_id'),
    });
    const search = await runToolContract(searchLaws, { ...query, title: '不存在' });
    expect(search.structuredContent).toMatchObject({
      laws: [],
      total_count: 0,
      next_offset: null,
      notice: expect.stringContaining('jplaw_search_text'),
    });
    expect(responseText(search)).toContain('asof');
    expect(responseText(search)).toContain('jplaw_search_text');
    expect(responseText(history)).toContain('fewer');
    for (const result of [history, search])
      expect(responseText(result)).not.toContain('Retry with offset 0');
  },
);
