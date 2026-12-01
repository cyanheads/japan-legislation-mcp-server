/**
 * @fileoverview Citation, catalog, and revision contracts at the e-Gov HTTP boundary.
 * @module tests/catalog/catalog-contract.test
 */

import { setImmediate } from 'node:timers/promises';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { type input, z } from 'zod';
import type { listRevisions } from '@/mcp-server/tools/definitions/list-revisions.tool.js';
import type { lookupCitation } from '@/mcp-server/tools/definitions/lookup-citation.tool.js';
import type { searchLaws } from '@/mcp-server/tools/definitions/search-laws.tool.js';
import {
  type CallToolResult,
  expectError,
  responseText,
  revisionId,
  stubFetch,
} from '../keyword/fixtures.js';

const firstId = '431AC0000000001';
const secondId = '501AC0000000001';
const orderId = '501CO0000000001';
const sparseId = '501AC0000000099';
const missingId = '501AC0000000123';

function revision(lawId: string, date: string, title: string, status: string) {
  return {
    law_revision_id: revisionId(lawId, date),
    law_title: title,
    current_revision_status: status,
    updated: '2026-11-01T00:00:00+09:00',
  };
}

const first = {
  law_info: {
    law_id: firstId,
    law_num: '平成三十一年法律第一号',
    law_type: 'Act',
    law_num_era: 'Heisei',
    law_num_year: '31',
    law_num_type: 'Act',
    law_num_num: '1',
    promulgation_date: '2019-04-30',
  },
  revision_info: {
    ...revision(firstId, '20190430', '旧制度法', 'Repeal'),
    repeal_status: 'Repeal',
    repeal_date: '2020-01-01',
    remain_in_force: false,
    abbrev: '制度法',
  },
};

const second = {
  law_info: {
    law_id: secondId,
    law_num: '令和元年法律第一号',
    law_type: 'Act',
    law_num_era: 'Reiwa',
    law_num_year: 1,
    law_num_type: 'Act',
    law_num_num: '1',
    promulgation_date: '2019-05-01',
  },
  revision_info: {
    ...revision(secondId, '20190501', '新制度法', 'CurrentEnforced'),
    repeal_status: 'None',
    category: '刑事',
    abbrev: '制度法, 新法',
    amendment_promulgate_date: '2020-04-01',
  },
  current_revision_info: { law_revision_id: revisionId(secondId, '20190501') },
};

const order = {
  law_info: {
    ...second.law_info,
    law_id: orderId,
    law_num: '令和元年政令第一号',
    law_type: 'CabinetOrder',
    law_num_type: 'CabinetOrder',
  },
  revision_info: {
    ...revision(orderId, '20190501', '新制度法施行令', 'CurrentEnforced'),
    repeal_status: 'None',
    category: '刑事',
    amendment_promulgate_date: '2021-01-01',
  },
};

const sparse = {
  law_info: {
    law_id: sparseId,
    law_num: '番号なし',
    law_type: null,
    promulgation_date: null,
  },
  revision_info: revision(sparseId, '20190501', '別表第一条', 'CurrentEnforced'),
  current_revision_info: null,
};

function catalog(laws: unknown[], totalCount = laws.length, nextOffset?: number) {
  return Response.json({
    laws,
    count: laws.length,
    total_count: totalCount,
    next_offset: nextOffset,
  });
}

function expectSuccess(result: CallToolResult, expected: Record<string, unknown>) {
  expect(result.isError).not.toBe(true);
  expect(result.structuredContent).toMatchObject(expected);
  const [body, ...trailer] = result.content;
  if (body?.type !== 'text') throw new Error('Expected JSON text content.');
  const structured = z.record(z.string(), z.unknown()).parse(result.structuredContent);
  const { applied_filters, notice, truncated, ...domain } = structured;
  expect(JSON.parse(body.text)).toEqual(JSON.parse(JSON.stringify(domain)));
  const text = responseText({ content: trailer });
  if (applied_filters !== undefined) {
    const applied = Object.entries(z.record(z.string(), z.unknown()).parse(applied_filters)).filter(
      ([, value]) => value !== undefined && !(Array.isArray(value) && !value.length),
    );
    expect(text).toContain(applied.length ? '**Applied filters:** ' : '**Applied filters:** none');
    for (const [key, value] of applied) {
      const spans = [value].flat().map((item) => `\`${String(item)}\``);
      expect(text).toContain(`${key} ${spans.join(', ')}`);
    }
  }
  if (typeof notice === 'string') expect(text).toContain(notice);
  if (truncated === true) expect(text).toContain('**truncated:** true');
}

function expectRecovery(result: CallToolResult, code: number, reason: string, hint: string) {
  expectError(result, code, hint);
  expect(result.structuredContent).toMatchObject({
    error: { data: { reason, recovery: { hint } } },
  });
}

let search: typeof searchLaws;
let lookup: typeof lookupCitation;
let history: typeof listRevisions;

beforeEach(async () => {
  vi.resetModules();
  [{ searchLaws: search }, { lookupCitation: lookup }, { listRevisions: history }] =
    await Promise.all([
      import('@/mcp-server/tools/definitions/search-laws.tool.js'),
      import('@/mcp-server/tools/definitions/lookup-citation.tool.js'),
      import('@/mcp-server/tools/definitions/list-revisions.tool.js'),
    ]);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('advertises the 500-row effective limit through the SDK input schema', () => {
  expect(search.input['~standard'].jsonSchema.input({ target: 'draft-2020-12' })).toMatchObject({
    properties: { limit: { maximum: 500 } },
  });
});

it('advertises the complete case-insensitive ASCII law ID for amendment filters', () => {
  const schema = search.input['~standard'].jsonSchema.input({ target: 'draft-2020-12' });
  expect(schema).toMatchObject({
    properties: { amendment_law_id: { pattern: '^[A-Za-z0-9]{15}$' } },
  });
});

it('renders applied filters as a labeled Markdown line with each value as a code span', async () => {
  stubFetch((url) => {
    if (url.pathname === '/api/2/laws') return catalog([first, second]);
    return Response.json({ law_info: second.law_info, revisions: [second.revision_info] });
  });
  const laws = await runToolContract(search, { title: '新`制度', law_types: ['Act'] });
  expect(responseText(laws)).toContain(
    '**Applied filters:** title ``新`制度`` · law_types `Act` · status `in_force` · sort `law_number`',
  );
  const revisions = await runToolContract(history, { law: secondId });
  expect(responseText(revisions)).toContain('**Applied filters:** none');
});

it('keeps empty arrays and multiline values readable in the applied-filter trailer', async () => {
  stubFetch((url) =>
    url.pathname === '/api/2/laws'
      ? catalog([first])
      : Response.json({ law_info: second.law_info, revisions: [second.revision_info] }),
  );
  const laws = await runToolContract(search, { title: '新\n制度', categories: [] });
  expect(laws.structuredContent).toMatchObject({
    applied_filters: { title: '新\n制度', categories: [] },
  });
  const trailer = responseText({ content: laws.content.slice(1) });
  expect(trailer).toContain('新\\n制度');
  expect(trailer).toContain('categories');
  expect(trailer).toContain('[]');
  const revisions = await runToolContract(history, { law: secondId, statuses: [] });
  expect(revisions.structuredContent).toMatchObject({ applied_filters: { statuses: [] } });
  expect(responseText({ content: revisions.content.slice(1) })).toContain('statuses `[]`');
});

it('resolves exact numbers, Gregorian years, aliases, ordinal titles and branch addresses', async () => {
  const fetchMock = stubFetch((url) => {
    expect(url.pathname).toBe('/api/2/laws');
    return catalog([first, second, order, sparse]);
  });
  const citations = [
    '  平成３１年法律第１号  ',
    '二〇一九年法律第一号',
    '2019年第1号',
    '2019年5月1日法律第1号',
    '令和元年五月一日法律第一号',
    '平成三十一年四月三十日法律第一号',
    '平成三十一年五月一日法律第一号',
    '令和元年四月三十日法律第一号',
    '新法第４条の三の２第十項第２号',
    '新制度法附則第四の三の二条第一項',
    '新法第四条第二号',
    '別表第一条 附　則 第４条の三の２ 第１号の２の三',
    '別表第一条',
    '制度法',
    '',
  ];
  const pick = (law_id: string, matched_form: string) => ({
    found: true,
    law: { law_id },
    matched_form,
  });
  const miss = { found: false, guidance: expect.stringContaining('law_numbers') };
  const results = [
    pick(firstId, 'law_num'),
    { found: false, ambiguous: true, candidates: [{ law_id: firstId }, { law_id: secondId }] },
    {
      found: false,
      ambiguous: true,
      candidates: [{ law_id: firstId }, { law_id: secondId }, { law_id: orderId }],
    },
    pick(secondId, 'law_num'),
    pick(secondId, 'law_num'),
    pick(firstId, 'law_num'),
    miss,
    miss,
    {
      ...pick(secondId, 'abbreviation'),
      address: { scope: 'main', article: '4_3_2', paragraph: 10, item: 2 },
      provision: '第４条の三の２第十項第２号',
      guidance: expect.stringContaining('jplaw_get_provision'),
    },
    {
      ...pick(secondId, 'law_title'),
      address: { scope: 'supplement', article: '4_3_2', paragraph: 1 },
      provision: '附則第四の三の二条第一項',
    },
    {
      ...pick(secondId, 'abbreviation'),
      address: { scope: 'main', article: '4', item: 2 },
      provision: '第四条第二号',
    },
    {
      ...pick(sparseId, 'law_title'),
      address: { scope: 'supplement', article: '4_3_2', item: '1_2_3' },
      provision: '附　則 第４条の三の２ 第１号の２の三',
    },
    { found: true, matched_form: 'law_title', law: { law_id: sparseId, law_types: [] } },
    { found: false, ambiguous: true, candidates: [{ law_id: firstId }, { law_id: secondId }] },
    miss,
  ];
  expectSuccess(await runToolContract(lookup, { citations }), {
    results: results.map((result, index) => ({ citation: citations[index], ...result })),
  });
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it.each(['404004', '404001'])(
  'accepts 25 citations with history miss %s and shares one request per ID',
  async (code) => {
    const fetchMock = stubFetch((url) => {
      expect(url.search).toBe('?response_format=json');
      if (url.pathname === `/api/2/law_revisions/${secondId}`) {
        return Response.json({ law_info: second.law_info, revisions: [second.revision_info] });
      }
      expect(url.pathname).toBe(`/api/2/law_revisions/${missingId}`);
      return Response.json({ code, message: '無し' }, { status: 404 });
    });
    const lowercase = ` ${secondId.toLowerCase()} `;
    const citations = [...Array.from({ length: 8 }, () => [lowercase, missingId, '']).flat(), ''];
    expectSuccess(await runToolContract(lookup, { citations }), {
      results: citations.map((citation) =>
        citation === lowercase
          ? { citation, found: true, matched_form: 'law_id', law: { law_id: secondId } }
          : { citation, found: false, guidance: expect.stringContaining('law_numbers') },
      ),
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  },
);

it('preserves an ordinal title and the original typography of a trailing supplement', async () => {
  stubFetch(() => catalog([sparse]));
  const address = '附　則 第４条の三の２ 第１項';
  const law = { law_id: sparseId };
  expectSuccess(
    await runToolContract(lookup, { citations: ['別表第一条', `別表第一条 ${address}`] }),
    {
      results: [
        { found: true, law, matched_form: 'law_title' },
        {
          found: true,
          law,
          matched_form: 'law_title',
          address: { scope: 'supplement', article: '4_3_2', paragraph: 1 },
          provision: address,
        },
      ],
    },
  );
});

it('rejects an empty citation batch before fetching', async () => {
  const fetchMock = stubFetch(() => {
    throw new Error('Unexpected fetch');
  });
  expectError(
    await runToolContract(lookup, { citations: [] }),
    JsonRpcErrorCode.InvalidParams,
    'citations',
  );
  expect(fetchMock).not.toHaveBeenCalled();
});

it('prefers existing exact citations and keeps published text and address spelling', async () => {
  stubFetch(() =>
    catalog([
      { ...first, revision_info: { ...first.revision_info, law_title: 'ＡＩ法' } },
      { ...second, revision_info: { ...second.revision_info, abbrev: 'AI法, ＰＴＡ法' } },
    ]),
  );
  expectSuccess(
    await runToolContract(lookup, { citations: ['ＡＩ法', 'AI法', 'ＰＴＡ法第４条'] }),
    {
      results: [
        { found: true, law: { law_id: firstId, law_title: 'ＡＩ法' }, matched_form: 'law_title' },
        {
          found: true,
          law: { law_id: secondId, abbreviations: ['AI法', 'ＰＴＡ法'] },
          matched_form: 'abbreviation',
        },
        {
          found: true,
          law: { law_id: secondId },
          matched_form: 'abbreviation',
          provision: '第４条',
        },
      ],
    },
  );
});

it('folds ASCII width and case for title search and exact citation fallback', async () => {
  stubFetch(() =>
    catalog([
      { ...first, revision_info: { ...first.revision_info, law_title: 'ＡＩ法' } },
      { ...second, revision_info: { ...second.revision_info, abbrev: 'AI法, ＰＴＡ法' } },
      { ...order, revision_info: { ...order.revision_info, law_title: 'ＤＮＡ制度法' } },
    ]),
  );
  for (const title of ['dna', 'ＤＮＡ', 'ＤnＡ']) {
    expectSuccess(await runToolContract(search, { title: ` ${title} ` }), {
      laws: [{ law: { law_id: orderId, law_title: 'ＤＮＡ制度法' } }],
      applied_filters: { title },
      total_count: 1,
    });
  }
  expectSuccess(await runToolContract(search, { title: 'aI', status: 'all' }), {
    laws: [{ law: { law_id: firstId } }, { law: { law_id: secondId } }],
    total_count: 2,
  });
  const citations = ['ai法', 'pta法第４条', 'Ｐｔａ法', 'dna', 'dna制度法'];
  expectSuccess(await runToolContract(lookup, { citations }), {
    results: [
      {
        citation: 'ai法',
        found: false,
        ambiguous: true,
        candidates: [{ law_id: firstId }, { law_id: secondId }],
      },
      {
        citation: 'pta法第４条',
        found: true,
        law: { law_id: secondId, abbreviations: ['AI法', 'ＰＴＡ法'] },
        matched_form: 'abbreviation',
        provision: '第４条',
      },
      {
        citation: 'Ｐｔａ法',
        found: true,
        law: { law_id: secondId },
        matched_form: 'abbreviation',
      },
      { citation: 'dna', found: false },
      { citation: 'dna制度法', found: true, law: { law_id: orderId }, matched_form: 'law_title' },
    ],
  });
});

it('defers excess citations in original order without confirming deferred IDs', async () => {
  const fetchMock = stubFetch((url) => {
    if (url.pathname === '/api/2/laws') return catalog([first, second]);
    expect(url.pathname).toBe(`/api/2/law_revisions/${secondId}`);
    return Response.json({ law_info: second.law_info, revisions: [second.revision_info] });
  });
  const prefix = ['旧制度法', ...Array<string>(24).fill('新制度法')];
  const deferred = [` ${secondId.toLowerCase()} `, '旧制度法'];
  const batch = await runToolContract(lookup, { citations: [...prefix, ...deferred] });
  expectSuccess(batch, {
    results: prefix.map((citation) => ({ citation, found: true })),
    deferred,
    notice: 'Processed 25 of 27 citations. Call again with deferred.',
  });
  expect(fetchMock).toHaveBeenCalledOnce();
  const resumed = await runToolContract(lookup, { citations: deferred });
  expectSuccess(resumed, {
    results: deferred.map((citation) => ({ citation, found: true })),
  });
  expect(resumed.structuredContent).not.toHaveProperty('deferred');
  expect(resumed.structuredContent).not.toHaveProperty('notice');
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it('cancels one catalog reader while another completes the shared refresh', async () => {
  const now = Date.now();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
  const entered = Promise.withResolvers<void>();
  const held = Promise.withResolvers<Response>();
  const fetchMock = stubFetch((url) => {
    expect(url.pathname).toBe('/api/2/laws');
    entered.resolve();
    return held.promise;
  });

  const controller = new AbortController();
  const cancelled = runToolContract(search, {}, { context: { signal: controller.signal } });
  await entered.promise;
  const surviving = runToolContract(search, { status: 'all' });
  controller.abort(new DOMException('The operation was aborted.', 'AbortError'));
  try {
    expectError(await cancelled, JsonRpcErrorCode.RequestCancelled, 'The operation was aborted.');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  } finally {
    held.resolve(catalog([first, second]));
  }
  expectSuccess(await surviving, {
    laws: [{ law: { law_id: firstId } }, { law: { law_id: secondId } }],
    count: 2,
    total_count: 2,
    next_offset: null,
  });
  expect(fetchMock).toHaveBeenCalledTimes(1);

  clock.mockReturnValue(now + 3 * 60 * 60 * 1000);
  const nextFetch = stubFetch(() => catalog([order]));
  expectSuccess(await runToolContract(search, {}), {
    laws: [{ law: { law_id: orderId } }],
    count: 1,
    total_count: 1,
  });
  expect(nextFetch).toHaveBeenCalledTimes(1);
});

it('assembles every upstream page before filtering and sorting repeated local pages', async () => {
  const fetchMock = stubFetch((url) => {
    expect(url.pathname).toBe('/api/2/laws');
    expect(url.searchParams.get('order')).toBe('law_info.law_id');
    expect(url.searchParams.has('asof')).toBe(false);
    switch (url.searchParams.get('offset')) {
      case '0':
        return catalog([first, second], 4, 2);
      case '2':
        return catalog([sparse], 4, 3);
      case '3':
        return catalog([order], 4);
      default:
        throw new Error('Unexpected upstream offset');
    }
  });
  const query: input<(typeof search)['input']> = {
    title: ' 制度 ',
    categories: ['002'],
    sort: 'amended',
    limit: 1,
    asof: '',
  };
  expectSuccess(await runToolContract(search, query), {
    laws: [{ law: { law_id: orderId } }],
    total_count: 2,
    count: 1,
    next_offset: 1,
    truncated: true,
    applied_filters: { title: '制度', categories: ['002'], sort: 'amended', status: 'in_force' },
  });
  expectSuccess(await runToolContract(search, { ...query, offset: 1 }), {
    laws: [
      {
        law: { law_id: secondId, abbreviations: ['制度法', '新法'] },
        law_num_arabic: '令和1年法律第1号',
        law_num_gregorian_year: 2019,
        current_law_revision_id: revisionId(secondId, '20190501'),
      },
    ],
    total_count: 2,
    count: 1,
    next_offset: null,
  });
  expectSuccess(await runToolContract(search, { ...query, offset: 3 }), {
    laws: [],
    total_count: 2,
    count: 0,
    next_offset: null,
    notice: expect.stringContaining('offset 0'),
  });
  const all = await runToolContract(search, { status: 'all', sort: 'promulgated' });
  expectSuccess(all, {
    laws: [
      { law: { law_id: secondId } },
      { law: { law_id: orderId } },
      { law: { law_id: firstId, repeal_status: 'Repeal', remain_in_force: false } },
      { law: { law_id: sparseId, law_types: [] } },
    ],
    total_count: 4,
  });
  expect(responseText(all)).not.toContain('"law_type":');
  expect(responseText(all)).not.toContain('"promulgation_date":null');
  expectSuccess(await runToolContract(search, { title: 'nonexistent' }), {
    laws: [],
    count: 0,
    total_count: 0,
    notice: expect.stringContaining('Check the spelling of the title or abbreviation'),
  });
  expect(fetchMock).toHaveBeenCalledTimes(3);
});

it('filters by inclusive dates and status on the requested asof view', async () => {
  const fetchMock = stubFetch((url) => {
    const date = url.searchParams.get('asof');
    if (!date) return catalog([first, second]);
    expect(date).toBe('2030-01-01');
    return catalog([
      first,
      {
        ...second,
        revision_info: {
          ...second.revision_info,
          ...revision(secondId, '20300101', '新制度法', 'UnEnforced'),
          amendment_promulgate_date: '2029-01-01',
          amendment_scheduled_enforcement_date: '2030-01-01',
        },
      },
    ]);
  });
  const query = {
    law_types: ['Act'],
    law_num_era: 'Reiwa',
    law_num_year: 1,
    promulgation_from: '2019-05-01',
    promulgation_to: '2019-05-01',
    amendment_promulgation_from: '2029-01-01',
    amendment_promulgation_to: '2029-01-01',
    amendment_enforcement_from: '2030-01-01',
    amendment_enforcement_to: '2030-01-01',
  } satisfies input<(typeof search)['input']>;
  expectSuccess(await runToolContract(search, query), { laws: [], count: 0 });
  expectSuccess(await runToolContract(search, { ...query, asof: '2030-01-01' }), {
    laws: [
      {
        law: { law_id: secondId },
        revision: {
          law_revision_id: revisionId(secondId, '20300101'),
          current_revision_status: 'UnEnforced',
          amendment_scheduled_enforcement_date: '2030-01-01',
          enforcement_date_placeholder: true,
        },
        current_law_revision_id: revisionId(secondId, '20190501'),
      },
    ],
    count: 1,
    applied_filters: { asof: '2030-01-01' },
  });
  expectSuccess(await runToolContract(search, { status: 'Repeal', asof: '2030-01-01' }), {
    laws: [{ law: { law_id: firstId, repeal_date_kind: 'repeal_date' } }],
    count: 1,
  });
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

const amendmentId = '503AC0000000037';
const unknownAmendmentId = '599AC9876543210';

it('queries the amendment collection independently and applies local repeal status, sort and paging', async () => {
  const previous = {
    ...second.revision_info,
    current_revision_status: 'PreviousEnforced',
    amendment_law_id: amendmentId,
  };
  const confirmed = {
    law_revision_id: revisionId(orderId, '20290101'),
    current_revision_status: 'CurrentEnforced',
  };
  const fetchMock = stubFetch((url) => {
    expect(url.pathname).toBe('/api/2/laws');
    expect(url.searchParams.has('asof')).toBe(false);
    const id = url.searchParams.get('amendment_law_id');
    if (!id) return catalog([sparse]);
    if (id === unknownAmendmentId) return catalog([]);
    expect(id).toBe(amendmentId);
    expect(url.searchParams.get('order')).toBe('law_info.law_id');
    switch (url.searchParams.get('offset')) {
      case '0':
        return catalog(
          [{ ...first, revision_info: { ...first.revision_info, amendment_law_id: id } }],
          3,
          1,
        );
      case '1':
        return catalog(
          [{ ...second, revision_info: previous, current_revision_info: previous }],
          3,
          2,
        );
      case '2':
        return catalog(
          [
            {
              ...order,
              revision_info: { ...order.revision_info, amendment_law_id: id },
              current_revision_info: confirmed,
            },
          ],
          3,
        );
      default:
        throw new Error('Unexpected upstream offset');
    }
  });
  const ordinary = await runToolContract(search, { status: 'all' });
  expectSuccess(ordinary, { laws: [{ law: { law_id: sparseId } }], total_count: 1 });
  const query = {
    amendment_law_id: amendmentId.toLowerCase(),
    sort: 'amended' as const,
    title: '制度',
    limit: 1,
  };
  expectSuccess(await runToolContract(search, query), {
    laws: [{ law: { law_id: orderId }, current_law_revision_id: confirmed.law_revision_id }],
    total_count: 2,
    count: 1,
    next_offset: 1,
    truncated: true,
    applied_filters: { amendment_law_id: amendmentId },
  });
  const next = await runToolContract(search, { ...query, offset: 1 });
  expectSuccess(next, {
    laws: [
      {
        law: { law_id: secondId },
        revision: { amendment_law_id: amendmentId, current_revision_status: 'PreviousEnforced' },
      },
    ],
    total_count: 2,
    count: 1,
    next_offset: null,
  });
  expect(search.output.parse(next.structuredContent).laws[0]).not.toHaveProperty(
    'current_law_revision_id',
  );
  expectSuccess(await runToolContract(search, { ...query, offset: 3 }), {
    laws: [],
    total_count: 2,
    count: 0,
    next_offset: null,
    notice: expect.stringContaining('offset 0'),
  });
  expectSuccess(
    await runToolContract(search, { amendment_law_id: amendmentId, status: 'Repeal' }),
    {
      laws: [{ law: { law_id: firstId, repeal_status: 'Repeal' } }],
      total_count: 1,
    },
  );
  expectSuccess(await runToolContract(search, { amendment_law_id: unknownAmendmentId }), {
    laws: [],
    total_count: 0,
    next_offset: null,
  });
  const calls = fetchMock.mock.calls.length;
  expect(await runToolContract(search, { status: 'all' })).toEqual(ordinary);
  expect(fetchMock).toHaveBeenCalledTimes(calls);
});

it('forwards a historical or future asof and preserves the selected staged amendment', async () => {
  const staged = {
    ...second.revision_info,
    ...revision(secondId, '20300101', '新制度法', 'UnEnforced'),
    amendment_law_id: amendmentId,
    amendment_enforcement_date: '2030-01-01',
    amendment_scheduled_enforcement_date: '2030-01-01',
  };
  const fetchMock = stubFetch((url) => {
    expect(url.searchParams.get('amendment_law_id')).toBe(amendmentId);
    if (url.searchParams.get('asof') === '2017-04-01') return catalog([]);
    expect(url.searchParams.get('asof')).toBe('2030-01-01');
    return catalog([{ ...second, revision_info: staged, current_revision_info: staged }]);
  });
  expectSuccess(
    await runToolContract(search, { amendment_law_id: amendmentId, asof: '2017-04-01' }),
    { laws: [], total_count: 0 },
  );
  const future = await runToolContract(search, {
    amendment_law_id: amendmentId,
    asof: '2030-01-01',
    amendment_enforcement_to: '2030-01-01',
  });
  expectSuccess(future, {
    laws: [
      { revision: { current_revision_status: 'UnEnforced', enforcement_date_placeholder: true } },
    ],
    total_count: 1,
    applied_filters: { asof: '2030-01-01' },
  });
  expect(search.output.parse(future.structuredContent).laws[0]).not.toHaveProperty(
    'current_law_revision_id',
  );
  for (const invalidId of ['503AC', 'ß1234567890123']) {
    expectError(
      await runToolContract(search, { amendment_law_id: invalidId }),
      JsonRpcErrorCode.InvalidParams,
      'amendment_law_id',
    );
  }
  expectRecovery(
    await runToolContract(search, { amendment_law_id: amendmentId, asof: '2017-03-31' }),
    JsonRpcErrorCode.ValidationError,
    'asof_before_coverage',
    'Call jplaw_list_reference with topic coverage for the earliest supported date.',
  );
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it.each([undefined, amendmentId])(
  'serves 500 results at and above the cap and keeps the final row reachable (amendment %s)',
  async (id) => {
    const rows = Array.from({ length: 501 }, (_, index) => {
      const serial = String(index + 1);
      const lawId = `501AC${serial.padStart(10, '0')}`;
      return {
        law_info: {
          ...second.law_info,
          law_id: lawId,
          law_num_num: serial,
          law_num: `令和元年法律第${serial}号`,
        },
        revision_info: {
          ...revision(lawId, '20190501', '新制度法', 'CurrentEnforced'),
          repeal_status: 'None',
          amendment_law_id: id,
        },
      };
    }).reverse();
    const fetchMock = stubFetch((url) => {
      expect(url.searchParams.get('amendment_law_id')).toBe(id ?? null);
      return catalog(rows);
    });
    const filter = id ? { amendment_law_id: id } : {};
    const exact = await runToolContract(search, { ...filter, limit: 500 });
    const clamped = await runToolContract(search, { ...filter, limit: 501 });
    for (const result of [exact, clamped]) {
      expectSuccess(result, { limit: 500, count: 500, total_count: 501, next_offset: 500 });
      const { laws } = search.output.parse(result.structuredContent);
      expect(laws).toHaveLength(500);
      expect(laws[0]).toMatchObject({ law: { law_id: secondId } });
      expect(laws[499]).toMatchObject({ law: { law_id: '501AC0000000500' } });
    }
    expect(exact.structuredContent).not.toHaveProperty('notice');
    expect(clamped.structuredContent).toHaveProperty(
      'notice',
      'The requested limit was reduced to 500.',
    );
    expectSuccess(await runToolContract(search, { ...filter, limit: 501, offset: 500 }), {
      laws: [{ law: { law_id: '501AC0000000501' } }],
      count: 1,
      total_count: 501,
      next_offset: null,
    });
    expect(fetchMock).toHaveBeenCalledTimes(id ? 3 : 1);
  },
);

it('rejects amendment pages whose rows belong to another amendment', async () => {
  stubFetch((url) =>
    url.searchParams.get('offset') === '0'
      ? catalog(
          [
            {
              ...second,
              revision_info: { ...second.revision_info, amendment_law_id: amendmentId },
            },
          ],
          2,
          1,
        )
      : catalog(
          [
            {
              ...order,
              revision_info: { ...order.revision_info, amendment_law_id: unknownAmendmentId },
            },
          ],
          2,
        ),
  );
  expectError(
    await runToolContract(search, { amendment_law_id: amendmentId }),
    JsonRpcErrorCode.SerializationError,
    'unexpected amendment ID',
  );
});

it.each([
  ['inconsistent law catalog counts', () => catalog([second], 3, 2)],
  ['duplicate law ID', () => catalog([first], 2)],
  ['invalid continuation', () => catalog([second], 2, 1)],
  ['incomplete law catalog', () => catalog([], 2)],
  ['malformed law catalog metadata', () => Response.json({ count: 0, laws: [] })],
] as const)('rejects %s during refresh and permits a clean retry', async (message, badPage) => {
  const fetchMock = stubFetch((url) => {
    expect(url.pathname).toBe('/api/2/laws');
    if (url.searchParams.get('offset') === '1') return badPage();
    return catalog([first], 2, 1);
  });
  expectError(await runToolContract(search, {}), JsonRpcErrorCode.SerializationError, message);
  expect(fetchMock).toHaveBeenCalledTimes(2);
  const retry = stubFetch((url) => {
    expect(url.searchParams.get('offset')).toBe('0');
    return catalog([second]);
  });
  expectSuccess(await runToolContract(search, {}), {
    laws: [{ law: { law_id: secondId } }],
    count: 1,
  });
  expect(retry).toHaveBeenCalledTimes(1);
});

it('pages exact-ID revision history and filters scheduled, actual and unknown dates', async () => {
  const scheduled = {
    ...revision(secondId, '20300101', '将来の制度法', 'UnEnforced'),
    amendment_enforcement_date: null,
    amendment_scheduled_enforcement_date: '2030-01-01',
    amendment_enforcement_comment: '暫定',
    amendment_promulgate_date: '2029-03-01',
  };
  const unscheduled = {
    ...revision(secondId, '20290101', '別の将来の制度法', 'UnEnforced'),
    amendment_enforcement_comment: '政令で定める日',
  };
  const current = {
    ...second.revision_info,
    amendment_enforcement_date: '2026-01-01',
    amendment_scheduled_enforcement_date: '2030-01-01',
  };
  const previous = revision(secondId, '20170401', '旧題の制度法', 'PreviousEnforced');
  const fetchMock = stubFetch((url) => {
    expect(url.pathname).toBe(`/api/2/law_revisions/${secondId}`);
    expect(url.search).toBe('?response_format=json');
    return Response.json({
      law_info: second.law_info,
      revisions: [scheduled, unscheduled, current, previous],
    });
  });
  const law = ` ${secondId.toLowerCase()} `;
  const firstPage = await runToolContract(history, { law, limit: 2, enforcement_from: '' });
  expectSuccess(firstPage, {
    found: true,
    law: { law_id: secondId, law_title: '新制度法' },
    coverage_floor: '2017-04-01',
    revisions: [
      {
        law_revision_id: scheduled.law_revision_id,
        amendment_scheduled_enforcement_date: '2030-01-01',
      },
      {
        law_revision_id: unscheduled.law_revision_id,
        amendment_enforcement_comment: '政令で定める日',
      },
    ],
    page: { offset: 0, limit: 2, count: 2, total_count: 4, next_offset: 2 },
    truncated: true,
  });
  expect(responseText(firstPage)).not.toContain('"amendment_enforcement_date":');
  const firstRows = history.output.parse(firstPage.structuredContent).revisions;
  expect(firstRows?.[0]).toHaveProperty('enforcement_date_placeholder', true);
  // A comment without e-Gov's pseudo date is not a placeholder.
  expect(firstRows?.[1]).not.toHaveProperty('enforcement_date_placeholder');
  const secondPage = await runToolContract(history, { law, offset: 2, limit: 2 });
  expectSuccess(secondPage, {
    revisions: [
      { law_revision_id: current.law_revision_id, current_revision_status: 'CurrentEnforced' },
      { law_revision_id: previous.law_revision_id, current_revision_status: 'PreviousEnforced' },
    ],
    page: { offset: 2, count: 2, total_count: 4, next_offset: null },
  });
  // A reported date that differs from the pseudo date is fixed, not a placeholder.
  expect(history.output.parse(secondPage.structuredContent).revisions?.[0]).not.toHaveProperty(
    'enforcement_date_placeholder',
  );
  const filters = {
    statuses: ['UnEnforced', 'CurrentEnforced'],
    enforcement_from: '2030-01-01',
    enforcement_to: '2030-01-01',
  } satisfies Omit<input<(typeof history)['input']>, 'law'>;
  expectSuccess(
    await runToolContract(history, {
      law,
      ...filters,
      promulgation_from: '2029-03-01',
      promulgation_to: '2029-03-01',
    }),
    {
      revisions: [{ law_revision_id: scheduled.law_revision_id }],
      page: { count: 1, total_count: 1, next_offset: null },
      applied_filters: filters,
    },
  );
  expectSuccess(
    await runToolContract(history, {
      law,
      statuses: ['PreviousEnforced', 'UnEnforced'],
      enforcement_from: '2029-01-01',
      enforcement_to: '2029-01-01',
    }),
    {
      revisions: [],
      page: { count: 0, total_count: 0, next_offset: null },
      notice: expect.stringContaining('fewer date or status filters'),
    },
  );
  expectSuccess(await runToolContract(history, { law, ...filters, offset: 2 }), {
    revisions: [],
    page: { offset: 2, count: 0, total_count: 1, next_offset: null },
    notice: expect.stringContaining('offset 0'),
  });
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('admits only four distinct active history refreshes and shares existing work', async () => {
  const laws = [first, second, order, sparse];
  const entered = Promise.withResolvers<void>();
  const held = Promise.withResolvers<void>();
  const mock = stubFetch(async (url) => {
    const selected = laws.find(({ law_info }) => url.pathname.endsWith(`/${law_info.law_id}`));
    if (!selected) return Response.json({ code: '404004', message: 'Not found' }, { status: 404 });
    if (selected === second) entered.resolve();
    await held.promise;
    return Response.json({ law_info: selected.law_info, revisions: [selected.revision_info] });
  });
  const lawIds = laws.map(({ law_info }) => law_info.law_id);
  const active = lawIds.map((law) => runToolContract(history, { law }));
  await entered.promise;
  const joined = runToolContract(history, { law: firstId });
  const excess = runToolContract(history, { law: missingId });
  // Let caller handlers enter admission before any upstream response completes.
  await setImmediate();
  held.resolve();
  await Promise.all(
    active.map(async (result, index) => {
      expectSuccess(await result, { found: true, law: { law_id: lawIds[index] } });
    }),
  );
  expectSuccess(await joined, { found: true, law: { law_id: firstId } });
  expectError(await excess, JsonRpcErrorCode.ServiceUnavailable, 'Retry shortly');
  expect(mock).toHaveBeenCalledTimes(4);
  expectSuccess(await runToolContract(history, { law: missingId }), { found: false });
  expect(mock).toHaveBeenCalledTimes(5);
});

it.each(['404004', '404001'])(
  'retains ambiguity in revision lookup and recovers from history miss %s',
  async (code) => {
    const fetchMock = stubFetch((url) => {
      if (url.pathname === '/api/2/laws') return catalog([first, second]);
      expect(url.pathname).toBe(`/api/2/law_revisions/${missingId}`);
      return Response.json({ code, message: '無し' }, { status: 404 });
    });
    expectSuccess(await runToolContract(history, { law: '制度法' }), {
      found: false,
      candidates: [{ law_id: firstId }, { law_id: secondId }],
      guidance: expect.stringContaining('exact ID'),
    });
    expectSuccess(await runToolContract(history, { law: missingId }), {
      found: false,
      guidance: expect.stringContaining('jplaw_search_laws'),
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  },
);

it('renders typed recovery for invalid windows and dates before coverage without fetching', async () => {
  const fetchMock = stubFetch(() => {
    throw new Error('Unexpected fetch');
  });
  expectRecovery(
    await runToolContract(search, {
      promulgation_from: '2021-01-01',
      promulgation_to: '2020-01-01',
    }),
    JsonRpcErrorCode.ValidationError,
    'invalid_date_range',
    'Call jplaw_search_laws with each from date on or before its to date.',
  );
  expectRecovery(
    await runToolContract(search, { asof: '2017-03-31' }),
    JsonRpcErrorCode.ValidationError,
    'asof_before_coverage',
    'Call jplaw_list_reference with topic coverage for the earliest supported date.',
  );
  expectRecovery(
    await runToolContract(history, {
      law: secondId,
      enforcement_from: '2021-01-01',
      enforcement_to: '2020-01-01',
    }),
    JsonRpcErrorCode.ValidationError,
    'invalid_date_range',
    'Call jplaw_list_revisions with each from date on or before its to date.',
  );
  expectError(await runToolContract(history, { law: ' ' }), JsonRpcErrorCode.InvalidParams, 'law');
  expectError(await runToolContract(search, { limit: 0 }), JsonRpcErrorCode.InvalidParams, 'limit');
  expect(fetchMock).not.toHaveBeenCalled();
});

it('renders upstream query rejection and recovery for every catalog tool', async () => {
  const fetchMock = stubFetch(() =>
    Response.json({ code: '400001', message: '非公開の上流メッセージ' }, { status: 400 }),
  );
  const results = [
    await runToolContract(search, {}),
    await runToolContract(search, { amendment_law_id: amendmentId }),
    await runToolContract(lookup, { citations: ['新制度法'] }),
    await runToolContract(history, { law: secondId }),
  ];
  for (const result of results) {
    expectRecovery(
      result,
      JsonRpcErrorCode.InvalidParams,
      'upstream_rejected_query',
      'Call jplaw_list_reference with topic upstream_errors to check the reported code.',
    );
    expect(responseText(result)).toContain('400001');
    expect(responseText(result)).not.toContain('非公開の上流メッセージ');
  }
  expect(fetchMock).toHaveBeenCalledTimes(4);
});
