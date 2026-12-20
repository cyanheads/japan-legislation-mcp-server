/**
 * @fileoverview Citation, catalog, and revision contracts at the e-Gov HTTP boundary.
 * @module tests/catalog/catalog-contract.test
 */

import { setImmediate } from 'node:timers/promises';
import { JsonRpcErrorCode, serviceUnavailable } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { type input, z } from 'zod';
import type { listRevisions } from '@/mcp-server/tools/definitions/list-revisions.tool.js';
import type { lookupCitation } from '@/mcp-server/tools/definitions/lookup-citation.tool.js';
import type { searchLaws } from '@/mcp-server/tools/definitions/search-laws.tool.js';
import { EgovError } from '@/services/egov/egov-client.js';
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
  current_revision_info: {
    law_revision_id: revisionId(secondId, '20190501'),
    current_revision_status: 'CurrentEnforced',
  },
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
  vi.useRealTimers();
});

it('advertises an integer with no maximum when the server clamps', () => {
  expect(search.input['~standard'].jsonSchema.input({ target: 'draft-2020-12' })).toMatchObject({
    properties: { limit: { minimum: 1, type: 'integer' } },
  });
  const schema = search.input['~standard'].jsonSchema.input({ target: 'draft-2020-12' });
  expect(JSON.parse(JSON.stringify(schema))).not.toHaveProperty('properties.limit.maximum');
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
      if (url.pathname === '/api/2/laws') {
        expect(url.searchParams.get('amendment_law_id')).toBe(missingId);
        return catalog([]);
      }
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
    expect(fetchMock).toHaveBeenCalledTimes(3);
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

it('resolves a Unicode title even when uppercasing it would produce an ID-shaped string', async () => {
  const title = 'ß1234567890123';
  const fetchMock = stubFetch((url) => {
    if (url.pathname === '/api/2/laws') {
      return catalog([{ ...first, revision_info: { ...first.revision_info, law_title: title } }]);
    }
    return Response.json({ code: '404001', message: '無し' }, { status: 404 });
  });
  expectSuccess(await runToolContract(lookup, { citations: [title] }), {
    results: [
      { citation: title, found: true, matched_form: 'law_title', law: { law_id: firstId } },
    ],
  });
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('keeps standalone and qualified law ID results ahead of amending Act confirmation', async () => {
  const qualified = '508AC0000000060附則第一条';
  const nonAct = '508CO0000000060';
  const { requests } = routeEgovFetch((url) => {
    if (url.pathname === '/api/2/laws') return catalog([]);
    if (url.pathname === `/api/2/law_revisions/${secondId}`) {
      return Response.json({ law_info: second.law_info, revisions: [second.revision_info] });
    }
    return Response.json({ code: '404001', message: '無し' }, { status: 404 });
  });
  expectSuccess(await runToolContract(lookup, { citations: [secondId, qualified, nonAct] }), {
    results: [
      { citation: secondId, found: true, matched_form: 'law_id' },
      { citation: qualified, found: false },
      { citation: nonAct, found: false },
    ],
  });
  expect(requests.some((url) => url.searchParams.has('amendment_law_id'))).toBe(false);
});

it('confirms whole Act IDs and shares exact probes with Act numbers', async () => {
  const cabinet = '508AC0000000060';
  const representatives = '508AC1000000077';
  const councillors = '507AC0100000064';
  const future = '508AC0000000087';
  const missing = '508AC0000000999';
  const failed = '508AC0000000098';
  const mismatched = '508AC0000000097';
  const contradictory = '508AC0000000096';
  const incomplete = '508AC0000000095';
  const { requests } = routeEgovFetch((url) => {
    if (url.pathname.startsWith('/api/2/law_revisions/')) {
      return Response.json({ code: '404001', message: '無し' }, { status: 404 });
    }
    const id = url.searchParams.get('amendment_law_id');
    if (id === failed) return Response.json({ code: '400001' }, { status: 400 });
    if (!id || id === missing) return catalog([]);
    if (id === incomplete) return catalog([], 1);
    expect(url.searchParams.get('asof')).toBe('9999-12-31');
    expect(url.searchParams.get('limit')).toBe('1');
    return catalog(
      [
        {
          ...second,
          revision_info: {
            ...second.revision_info,
            amendment_law_id: id === mismatched ? cabinet : id,
            current_revision_status: id === future ? 'UnEnforced' : 'CurrentEnforced',
          },
        },
      ],
      id === contradictory ? 0 : 1,
    );
  });
  const citations = [
    cabinet.toLowerCase(),
    '令和8年法律第60号',
    representatives,
    councillors,
    future,
    missing,
    failed,
    mismatched,
    contradictory,
    incomplete,
  ];
  const result = await runToolContract(lookup, { citations });
  expectSuccess(result, {
    results: [
      ...[cabinet, cabinet, representatives, councillors, future].map((id, index) => ({
        citation: citations[index],
        found: false,
        amending_act: {
          amendment_law_id: id,
          guidance: expect.stringContaining('jplaw_search_laws'),
        },
      })),
      { citation: missing, found: false, guidance: expect.stringContaining('law_numbers') },
      { citation: failed, found: false, guidance: expect.stringContaining('Retry') },
      { citation: mismatched, found: false, guidance: expect.stringContaining('Retry') },
      { citation: contradictory, found: false, guidance: expect.stringContaining('Retry') },
      { citation: incomplete, found: false, guidance: expect.stringContaining('Retry') },
    ],
  });
  const last = lookup.output.parse(result.structuredContent).results.slice(-5);
  for (const row of last) expect(row).not.toHaveProperty('amending_act');
  expect(requests.flatMap((url) => url.searchParams.getAll('amendment_law_id')).sort()).toEqual(
    [
      cabinet,
      representatives,
      councillors,
      future,
      missing,
      failed,
      mismatched,
      contradictory,
      incomplete,
    ].sort(),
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

it.each([
  ['missing', undefined, secondId],
  ['unknown', 'Unknown', secondId],
  ['null', null, secondId],
  ['pending', 'UnEnforced', secondId],
  ['superseded', 'PreviousEnforced', secondId],
  ['another law', 'CurrentEnforced', firstId],
  ['another terminal law', 'Repeal', firstId],
] as const)('omits unconfirmed pointers (%s) in every view', async (_, status, id) => {
  stubFetch(() =>
    catalog([
      {
        ...second,
        revision_info: { ...second.revision_info, amendment_law_id: amendmentId },
        current_revision_info: {
          law_revision_id: revisionId(id),
          current_revision_status: status,
        },
      },
    ]),
  );
  for (const query of [{}, { asof: '2020-01-01' }, { amendment_law_id: amendmentId }]) {
    const result = await runToolContract(search, query);
    expectSuccess(result, { laws: [{ revision: { current_revision_status: 'CurrentEnforced' } }] });
    expect(result.structuredContent).not.toHaveProperty('laws.0.current_law_revision_id');
    expect(responseText(result)).not.toContain('jplaw_list_revisions');
  }
});

it('warns only for a returned superseded default revision even with a confirmed pointer', async () => {
  const previous = {
    ...order.revision_info,
    current_revision_status: 'PreviousEnforced',
    amendment_enforcement_date: '2020-01-01',
  };
  stubFetch(() =>
    catalog([
      second,
      {
        ...order,
        revision_info: previous,
        current_revision_info: { ...order.revision_info, law_revision_id: revisionId(orderId) },
      },
    ]),
  );
  for (const query of [{ limit: 1 }, { asof: '2020-01-01' }, { offset: 2 }]) {
    const page = await runToolContract(search, query);
    expectSuccess(page, { total_count: 2 });
    expect(responseText(page)).not.toContain('jplaw_list_revisions');
  }
  const page = await runToolContract(search, {
    limit: 1001,
    amendment_enforcement_from: '2020-01-01',
  });
  expectSuccess(page, {
    laws: [
      {
        revision: { law_revision_id: previous.law_revision_id },
        current_law_revision_id: revisionId(orderId),
      },
    ],
    notice: expect.stringMatching(/reduced to 1000.*asof.*PreviousEnforced.*jplaw_list_revisions/u),
  });
});

it('rechecks the JST cutoff on a cached snapshot at midnight', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-24T14:59:59Z'));
  const revision_info = {
    ...second.revision_info,
    current_revision_status: 'UnEnforced',
    amendment_enforcement_date: '2026-12-25',
  };
  const fetchMock = stubFetch(() => catalog([{ ...second, revision_info }]));
  const query = { amendment_enforcement_from: '2026-12-25' };
  expectSuccess(await runToolContract(search, query), { laws: [], total_count: 0 });
  expectSuccess(await runToolContract(search, { ...query, status: 'all' }), {
    count: 1,
    notice: expect.stringMatching(
      /may omit pending amendments.*new laws awaiting enforcement.*asof/u,
    ),
  });
  vi.setSystemTime(new Date('2026-12-24T15:00:00Z'));
  expectSuccess(await runToolContract(search, query), { count: 1 });
  expect(fetchMock).toHaveBeenCalledOnce();
});

it.each([
  [undefined, '2030-01-01', true],
  ['2030-01-01', '2030-01-01', true],
  ['2030-01-01', '2029-01-01', false],
] as const)(
  'uses reported %s before provisional %s for in_force',
  async (reported, scheduled, provisional) => {
    const revision_info = {
      ...second.revision_info,
      current_revision_status: 'UnEnforced',
      amendment_enforcement_date: reported,
      amendment_scheduled_enforcement_date: scheduled,
    };
    stubFetch(() => catalog([{ ...second, revision_info }]));
    expectSuccess(await runToolContract(search, { asof: '2029-12-31' }), { laws: [] });
    for (const asof of ['2030-01-01', '2030-01-02']) {
      const result = await runToolContract(search, { asof });
      expectSuccess(result, { count: 1 });
      if (provisional)
        expect(result.structuredContent).toHaveProperty(
          'laws.0.revision.enforcement_date_placeholder',
          true,
        );
      else
        expect(result.structuredContent).not.toHaveProperty(
          'laws.0.revision.enforcement_date_placeholder',
        );
    }
  },
);

it.each(['Repeal', 'Expire', 'Suspend', 'LossOfEffectiveness'] as const)(
  'preserves explicit %s and all while excluding even surviving provisions from in_force',
  async (status) => {
    const revision_info = {
      ...first.revision_info,
      remain_in_force: true,
      repeal_status: status,
      amendment_enforcement_date: '2030-01-01',
      amendment_law_id: amendmentId,
    };
    stubFetch(() => catalog([{ ...first, revision_info, current_revision_info: revision_info }]));
    const asof = '2020-01-01';
    for (const filter of [status, 'all'] as const) {
      expectSuccess(await runToolContract(search, { asof, status: filter }), {
        laws: [
          {
            law: { repeal_status: status },
            current_law_revision_id: revision_info.law_revision_id,
          },
        ],
      });
    }
    expectSuccess(await runToolContract(search, { asof }), { laws: [] });
    const amendment = await runToolContract(search, { amendment_law_id: amendmentId, status });
    expectSuccess(amendment, { count: 1 });
    expect(amendment.structuredContent).not.toHaveProperty('laws.0.current_law_revision_id');
  },
);

const unreported = { current_revision_status: null, updated: null, repeal_status: null };
const unreportedRow = { ...second, revision_info: { ...second.revision_info, ...unreported } };

it('keeps a revision with an update and status but no repeal report without a recheck', async () => {
  const fetchMock = stubFetch(() => catalog([sparse]));
  expectSuccess(await runToolContract(search, { status: 'all' }), {
    laws: [
      {
        law: { law_id: sparseId },
        revision: {
          current_revision_status: 'CurrentEnforced',
          updated: '2026-11-01T00:00:00+09:00',
        },
      },
    ],
  });
  expectSuccess(await runToolContract(search, {}), { laws: [], total_count: 0 });
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('rejects explicit null catalog fields in history and amendment probes', async () => {
  const { confirmAmendingAct } = await import('@/services/catalog/catalog-service.js');
  const row = {
    ...unreportedRow,
    revision_info: { ...unreportedRow.revision_info, amendment_law_id: amendmentId },
  };
  stubFetch((url) =>
    url.pathname.endsWith('/laws')
      ? catalog([row])
      : Response.json({ law_info: second.law_info, revisions: [row.revision_info] }),
  );
  expectError(
    await runToolContract(history, { law: secondId }),
    JsonRpcErrorCode.SerializationError,
    'malformed law revision metadata',
  );
  expect(await confirmAmendingAct('令和三年法律第三十七号', new AbortController().signal)).toEqual({
    status: 'failed',
  });
});

it('confirms sparse catalog rows once, retaining titles without claiming status or a current ID', async () => {
  const { requests } = routeEgovFetch((url) => {
    if (url.searchParams.has('law_id')) return catalog([unreportedRow]);
    return url.searchParams.get('offset') === '0'
      ? catalog([first], 2, 1)
      : catalog([unreportedRow], 2);
  });
  const title = '新制度法';
  const all = await runToolContract(search, { status: 'all', title });
  expectSuccess(all, {
    laws: [
      {
        law: { law_id: secondId },
        revision: {
          law_revision_id: '501AC0000000001_20190501_000000000000000',
          amendment_promulgate_date: '2020-04-01',
          metadata_notice:
            'e-Gov did not report current_revision_status, updated or repeal_status. All three are unknown.',
        },
      },
    ],
    total_count: 1,
  });
  for (const field of [
    'current_law_revision_id',
    'revision.current_revision_status',
    'revision.updated',
  ]) {
    expect(all.structuredContent).not.toHaveProperty(`laws.0.${field}`);
  }
  expect(responseText(all)).not.toContain('"repeal_status":');
  for (const status of ['in_force', 'Repeal'] as const) {
    expectSuccess(await runToolContract(search, { status, title }), { total_count: 0, laws: [] });
  }
  expectSuccess(await runToolContract(lookup, { citations: [title] }), {
    results: [{ found: true, law: { law_id: secondId }, matched_form: 'law_title' }],
  });
  expect(
    requests.map((url) => [url.searchParams.get('offset'), url.searchParams.get('law_id')]),
  ).toEqual([
    ['0', null],
    ['1', null],
    ['0', secondId],
  ]);
});

it('recovers metadata for the same historical amendment without losing the view filters', async () => {
  const asof = '2020-06-01';
  const { requests } = routeEgovFetch((url) => {
    const row = url.searchParams.has('law_id') ? second : unreportedRow;
    const revision_info = { ...row.revision_info, amendment_law_id: amendmentId };
    return catalog([{ ...row, revision_info, current_revision_info: revision_info }]);
  });
  const result = await runToolContract(search, { asof, amendment_law_id: amendmentId });
  expectSuccess(result, {
    count: 1,
    laws: [
      {
        law: { law_id: secondId, repeal_status: 'None' },
        revision: {
          current_revision_status: 'CurrentEnforced',
          updated: '2026-11-01T00:00:00+09:00',
        },
        current_law_revision_id: '501AC0000000001_20190501_000000000000000',
      },
    ],
  });
  expect(responseText(result)).not.toContain('metadata_notice');
  expect(requests).toHaveLength(2);
  for (const url of requests)
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      asof,
      amendment_law_id: amendmentId,
      offset: '0',
      limit: '1000',
      order: 'law_info.law_id',
    });
  expect(requests[1]?.searchParams.get('law_id')).toBe(secondId);
});

it.each([
  ['missing timestamp', { updated: undefined }],
  ['absent repeal', { repeal_status: undefined }],
  ['known repeal', { repeal_status: 'None' }],
  ['known update', { updated: second.revision_info.updated }],
  ['known status', { current_revision_status: 'CurrentEnforced' }],
] as const)('rejects a partial null triple (%s) without a recheck', async (_, fields) => {
  const fetchMock = stubFetch(() =>
    catalog([{ ...second, revision_info: { ...unreportedRow.revision_info, ...fields } }]),
  );
  expectError(
    await runToolContract(search, {}),
    JsonRpcErrorCode.SerializationError,
    'malformed law catalog metadata',
  );
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it.each([
  ['wrong law', () => catalog([{ ...second, law_info: first.law_info }])],
  ['wrong revision', () => catalog([{ ...second, revision_info: first.revision_info }])],
  ['missing row', () => catalog([])],
  ['extra row', () => catalog([second, second])],
  ['wrong total', () => catalog([second], 2)],
  ['wrong count', () => Response.json({ total_count: 1, count: 0, laws: [second] })],
  ['continuation', () => catalog([second], 1, 1)],
  [
    'malformed',
    () => catalog([{ ...second, revision_info: { ...second.revision_info, updated: null } }]),
  ],
] as const)('rejects a failed sparse confirmation (%s) and retries from zero', async (_, bad) => {
  const { requests } = routeEgovFetch((url) =>
    url.searchParams.has('law_id') ? bad() : catalog([unreportedRow]),
  );
  expectError(await runToolContract(search, {}), JsonRpcErrorCode.SerializationError, 'e-Gov');
  expect(requests.map((url) => url.searchParams.get('law_id'))).toEqual([null, secondId]);
  const { requests: retried } = routeEgovFetch(() => catalog([second]));
  expectSuccess(await runToolContract(search, {}), { count: 1 });
  expect(retried.map((url) => url.searchParams.get('offset'))).toEqual(['0']);
});

it('rejects a recheck that loses the requested amendment', async () => {
  const row = {
    ...unreportedRow,
    revision_info: { ...unreportedRow.revision_info, amendment_law_id: amendmentId },
  };
  stubFetch((url) => catalog([url.searchParams.has('law_id') ? second : row]));
  expectError(
    await runToolContract(search, { amendment_law_id: amendmentId }),
    JsonRpcErrorCode.SerializationError,
    'did not confirm',
  );
});

it('rejects a repeated sparse revision belonging to another law', async () => {
  stubFetch(() => catalog([{ ...unreportedRow, law_info: first.law_info }]));
  expectError(
    await runToolContract(search, {}),
    JsonRpcErrorCode.SerializationError,
    'did not confirm',
  );
});

it('preserves the upstream rejection on a later exact-law recheck and retries the whole view', async () => {
  const other = { ...first, revision_info: { ...first.revision_info, ...unreported } };
  const { requests } = routeEgovFetch((url) => {
    const id = url.searchParams.get('law_id');
    if (id === firstId) return catalog([first]);
    if (id === secondId)
      return Response.json({ code: '400001', message: '分類エラー' }, { status: 400 });
    return catalog([other, unreportedRow]);
  });
  expectRecovery(
    await runToolContract(search, {}),
    JsonRpcErrorCode.InvalidParams,
    'upstream_rejected_query',
    'Call jplaw_list_reference with topic upstream_errors to check the reported code.',
  );
  expect(requests.map((url) => url.searchParams.get('law_id'))).toEqual([null, firstId, secondId]);
  const { requests: retried } = routeEgovFetch(() => catalog([second]));
  expectSuccess(await runToolContract(search, {}), { count: 1 });
  expect(retried.map((url) => url.searchParams.get('offset'))).toEqual(['0']);
});

it('shares one deadline across pages and sparse confirmations and discards a timed-out refresh', async () => {
  const deadline = new AbortController();
  const timeout = AbortSignal.timeout;
  let firstDeadline = true;
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
    if (firstDeadline) {
      firstDeadline = false;
      expect(ms).toBe(47_000);
      return deadline.signal;
    }
    return timeout(ms);
  });
  const { requests } = routeEgovFetch((url) => {
    if (url.searchParams.has('law_id')) {
      deadline.abort(new DOMException('Catalog deadline expired', 'TimeoutError'));
      return catalog([second]);
    }
    return catalog([unreportedRow]);
  });
  const { snapshot } = await import('@/services/catalog/catalog-service.js');
  const signal = new AbortController().signal;
  await expect(snapshot(undefined, signal)).rejects.toMatchObject({ name: 'TimeoutError' });
  expect(requests).toHaveLength(2);
  stubFetch(() => catalog([second]));
  expectSuccess(await runToolContract(search, {}), { count: 1 });
});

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
  expect(responseText(next)).not.toContain('jplaw_list_revisions');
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
  'serves 1000 results at and above the cap and keeps the final row reachable (amendment %s)',
  async (id) => {
    const rows = Array.from({ length: 1001 }, (_, index) => {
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
      const start = Number(url.searchParams.get('offset'));
      expect(url.searchParams.get('limit')).toBe('1000');
      return catalog(rows.slice(start, start + 1000), rows.length, start === 0 ? 1000 : undefined);
    });
    const filter = id ? { amendment_law_id: id } : {};
    expectSuccess(await runToolContract(search, { ...filter, limit: 501 }), {
      limit: 501,
      count: 501,
      next_offset: 501,
    });
    const exact = await runToolContract(search, { ...filter, limit: 1000 });
    const clamped = await runToolContract(search, { ...filter, limit: 2000 });
    for (const result of [exact, clamped]) {
      expectSuccess(result, { limit: 1000, count: 1000, total_count: 1001, next_offset: 1000 });
      const { laws } = search.output.parse(result.structuredContent);
      expect(laws).toHaveLength(1000);
      expect(laws[0]).toMatchObject({ law: { law_id: secondId } });
      expect(laws[999]).toMatchObject({ law: { law_id: '501AC0000001000' } });
    }
    if (id) {
      expect(exact.structuredContent).toHaveProperty('notice', expect.stringContaining('asof'));
      expect(clamped.structuredContent).toHaveProperty(
        'notice',
        expect.stringContaining('Requested limit 2000 reduced to 1000.'),
      );
      expect(clamped.structuredContent).toHaveProperty('notice', expect.stringContaining('asof'));
    } else {
      expect(exact.structuredContent).not.toHaveProperty('notice');
      expect(clamped.structuredContent).toHaveProperty(
        'notice',
        'Requested limit 2000 reduced to 1000.',
      );
    }
    expectSuccess(await runToolContract(search, { ...filter, limit: 2000, offset: 1000 }), {
      laws: [{ law: { law_id: '501AC0000001001' } }],
      count: 1,
      total_count: 1001,
      next_offset: null,
    });
    expect(fetchMock).toHaveBeenCalledTimes(id ? 8 : 2);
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

it('keeps a required reader attached when same-law optional enrichment cancels', async () => {
  const { revisions } = await import('@/services/catalog/catalog-service.js');
  const entered = Promise.withResolvers<void>();
  const body = Promise.withResolvers<Response>();
  const { fetchMock } = routeEgovFetch((_url, init) => {
    entered.resolve();
    init?.signal?.addEventListener('abort', () => body.reject(init.signal?.reason), { once: true });
    return body.promise;
  });
  const optional = new AbortController();
  const enrichment = revisions(secondId, optional.signal, 'optional');
  await entered.promise;
  const required = revisions(secondId, new AbortController().signal);
  const cancelled = new DOMException('Optional reader stopped.', 'AbortError');
  optional.abort(cancelled);
  const discarded = expect(enrichment).rejects.toBe(cancelled);
  body.resolve(Response.json({ law_info: second.law_info, revisions: [second.revision_info] }));
  await discarded;
  await expect(required).resolves.toMatchObject({ found: true, law: { law_id: secondId } });
  await expect(
    revisions(secondId, new AbortController().signal, 'optional'),
  ).resolves.toMatchObject({
    found: true,
    law: { law_id: secondId },
  });
  expect(fetchMock).toHaveBeenCalledTimes(1);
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

/** Route stubbed e-Gov fetches by URL pathname/origin without assertions inside the responder. */
function routeEgovFetch(handler: (url: URL, init?: RequestInit) => Response | Promise<Response>) {
  const requests: URL[] = [];
  const fetchMock = vi.fn((input: URL | string, init?: RequestInit) => {
    const target = new URL(input);
    requests.push(target);
    if (target.origin !== 'https://laws.e-gov.go.jp') {
      return Response.json({ code: '404004', message: 'unexpected origin' }, { status: 404 });
    }
    return handler(target, init);
  });
  vi.stubGlobal('fetch', fetchMock);
  return { fetchMock, requests };
}

/** Live e-Gov `/api/2/laws?amendment_law_id=...&asof=9999-12-31&limit=1` response captures. */
const capturedAmendment508_60 = {
  total_count: 9,
  count: 1,
  next_offset: 1,
  laws: [
    {
      law_info: {
        law_type: 'Act',
        law_id: '314AC0000000073',
        law_num: '昭和十四年法律第七十三号',
        law_num_era: 'Showa',
        law_num_year: 14,
        law_num_type: 'Act',
        law_num_num: '073',
        promulgation_date: '1939-04-06',
      },
      revision_info: {
        law_revision_id: '314AC0000000073_20270401_508AC0000000060',
        law_type: 'Act',
        law_title: '船員保険法',
        law_title_kana: 'せんいんほけんほう',
        abbrev: null,
        category: '社会保険',
        updated: '2026-10-09T15:01:29+09:00',
        amendment_promulgate_date: '2026-07-17',
        amendment_enforcement_date: '2027-04-01',
        amendment_enforcement_comment: null,
        amendment_scheduled_enforcement_date: null,
        amendment_law_id: '508AC0000000060',
        amendment_law_title: '労働者災害補償保険法等の一部を改正する法律',
        amendment_law_title_kana: null,
        amendment_law_num: '令和八年法律第六十号',
        amendment_type: '3',
        repeal_status: 'None',
        repeal_date: null,
        remain_in_force: false,
        mission: 'New',
        current_revision_status: 'UnEnforced',
      },
      current_revision_info: {
        law_revision_id: '314AC0000000073_20261001_507AC0000000087',
        current_revision_status: 'CurrentEnforced',
      },
    },
  ],
};

const capturedAmendment508_87 = {
  total_count: 1,
  count: 1,
  laws: [
    {
      law_info: {
        law_type: 'Act',
        law_id: '348AC0000000111',
        law_num: '昭和四十八年法律第百十一号',
        law_num_era: 'Showa',
        law_num_year: 48,
        law_num_type: 'Act',
        law_num_num: '111',
        promulgation_date: '1973-10-05',
      },
      revision_info: {
        law_revision_id: '348AC0000000111_20270401_508AC0000000087',
        law_type: 'Act',
        law_title: '公害健康被害の補償等に関する法律',
        abbrev: '公健法',
        category: '環境保全',
        updated: '2026-11-20T10:06:36+09:00',
        amendment_promulgate_date: '2026-11-20',
        amendment_enforcement_date: '2027-04-01',
        amendment_enforcement_comment: null,
        amendment_scheduled_enforcement_date: null,
        amendment_law_id: '508AC0000000087',
        amendment_law_title: '公害健康被害の補償等に関する法律の一部を改正する法律',
        amendment_law_num: '令和八年法律第八十七号',
        repeal_status: 'None',
        repeal_date: null,
        remain_in_force: false,
        current_revision_status: 'UnEnforced',
      },
      current_revision_info: {
        law_revision_id: '348AC0000000111_20250601_504AC0000000068',
        current_revision_status: 'CurrentEnforced',
      },
    },
  ],
};

const capturedAmendment508_77_rep = {
  total_count: 1,
  count: 1,
  laws: [
    {
      law_info: {
        law_type: 'Act',
        law_id: '503AC0000000081',
        law_num: '令和三年法律第八十一号',
        law_num_era: 'Reiwa',
        law_num_year: 3,
        law_num_type: 'Act',
        law_num_num: '081',
        promulgation_date: '2021-06-18',
      },
      revision_info: {
        law_revision_id: '503AC0000000081_20270401_508AC1000000077',
        law_type: 'Act',
        law_title: '医療的ケア児等及び重症心身障害者並びにそれらの家族に対する支援に関する法律',
        abbrev: null,
        category: '社会福祉',
        updated: '2026-08-14T13:17:42+09:00',
        amendment_promulgate_date: '2026-07-31',
        amendment_enforcement_date: '2027-04-01',
        amendment_enforcement_comment: null,
        amendment_scheduled_enforcement_date: null,
        amendment_law_id: '508AC1000000077',
        amendment_law_title: '医療的ケア児及びその家族に対する支援に関する法律の一部を改正する法律',
        amendment_law_num: '令和八年法律第七十七号',
        repeal_status: 'None',
        repeal_date: null,
        remain_in_force: false,
        current_revision_status: 'UnEnforced',
      },
      current_revision_info: {
        law_revision_id: '503AC0000000081_20251001_507AC0000000029',
        current_revision_status: 'CurrentEnforced',
      },
    },
  ],
};

const capturedAmendment507_64_councillors = {
  total_count: 3,
  count: 1,
  next_offset: 1,
  laws: [
    {
      law_info: {
        law_type: 'Act',
        law_id: '411AC0000000097',
        law_num: '平成十一年法律第九十七号',
        law_num_era: 'Heisei',
        law_num_year: 11,
        law_num_type: 'Act',
        law_num_num: '097',
        promulgation_date: '1999-07-16',
      },
      revision_info: {
        law_revision_id: '411AC0000000097_20260401_507AC0100000064',
        law_type: 'Act',
        law_title: '厚生労働省設置法',
        abbrev: '中央省庁等改革関連法',
        category: '行政組織',
        updated: '2026-10-27T16:05:53+09:00',
        amendment_promulgate_date: '2025-06-11',
        amendment_enforcement_date: '2026-04-01',
        amendment_enforcement_comment: null,
        amendment_scheduled_enforcement_date: null,
        amendment_law_id: '507AC0100000064',
        amendment_law_title: '自殺対策基本法の一部を改正する法律',
        amendment_law_num: '令和七年法律第六十四号',
        repeal_status: 'None',
        repeal_date: null,
        remain_in_force: false,
        current_revision_status: 'CurrentEnforced',
      },
      current_revision_info: {
        law_revision_id: '411AC0000000097_20260401_507AC0100000064',
        current_revision_status: 'CurrentEnforced',
      },
    },
  ],
};

const capturedAmendment215_71_nullTitle = {
  total_count: 1,
  count: 1,
  laws: [
    {
      law_info: {
        law_type: 'Act',
        law_id: '132AC0000000050',
        law_num: '明治三十二年法律第五十号',
        law_num_era: 'Meiji',
        law_num_year: 32,
        law_num_type: 'Act',
        law_num_num: '050',
        promulgation_date: '1899-03-10',
      },
      revision_info: {
        law_revision_id: '132AC0000000050_19260424_215AC0000000071',
        law_type: 'Act',
        law_title: '明治三十二年法律第五十号（外国人ノ署名捺印及無資力証明ニ関スル法律）',
        abbrev: null,
        category: '民事',
        updated: '2023-11-09T14:39:11+09:00',
        amendment_promulgate_date: '1926-04-24',
        amendment_enforcement_date: '1926-04-24',
        amendment_enforcement_comment: null,
        amendment_scheduled_enforcement_date: null,
        amendment_law_id: '215AC0000000071',
        amendment_law_title: null,
        amendment_law_num: '大正十五年法律第七十一号',
        repeal_status: 'None',
        repeal_date: null,
        remain_in_force: false,
        current_revision_status: 'CurrentEnforced',
      },
      current_revision_info: {
        law_revision_id: '132AC0000000050_19260424_215AC0000000071',
        current_revision_status: 'CurrentEnforced',
      },
    },
  ],
};

it('treats blank and whitespace amendment_law_id as unset while preserving pattern and trimming valid IDs', async () => {
  const { requests } = routeEgovFetch((url) => {
    if (url.pathname !== '/api/2/laws') return Response.json({}, { status: 404 });
    if (url.searchParams.get('amendment_law_id') === '508AC0000000060') {
      return catalog([
        {
          ...second,
          revision_info: { ...second.revision_info, amendment_law_id: '508AC0000000060' },
        },
      ]);
    }
    return catalog([first, second]);
  });

  for (const blank of ['', '   ']) {
    const res = await runToolContract(search, {
      title: '新制度',
      amendment_law_id: blank,
      limit: 2,
    });
    expectSuccess(res, {
      laws: [{ law: { law_id: secondId } }],
      total_count: 1,
      applied_filters: { title: '新制度', status: 'in_force', sort: 'law_number' },
    });
    expect(res.structuredContent).not.toHaveProperty('applied_filters.amendment_law_id');
    expect(responseText({ content: res.content.slice(1) })).not.toContain('amendment_law_id');
  }
  // Both blank calls share the single ordinary catalog snapshot without passing amendment_law_id.
  expect(requests).toHaveLength(1);
  expect(requests[0]?.searchParams.has('amendment_law_id')).toBe(false);

  const padded = await runToolContract(search, {
    amendment_law_id: ' 508ac0000000060 ',
    asof: '2027-04-01',
  });
  expectSuccess(padded, {
    laws: [{ law: { law_id: secondId } }],
    applied_filters: { amendment_law_id: '508AC0000000060', asof: '2027-04-01' },
  });
  expect(requests).toHaveLength(2);
  expect(requests[1]?.searchParams.get('amendment_law_id')).toBe('508AC0000000060');

  for (const invalid of ['503AC', 'ß1234567890123']) {
    expectError(
      await runToolContract(search, { amendment_law_id: invalid }),
      JsonRpcErrorCode.InvalidParams,
      'amendment_law_id',
    );
  }
});

it('emits asof guidance when amendment_law_id or amendment enforcement filters run without asof', async () => {
  routeEgovFetch((url) => {
    if (url.pathname !== '/api/2/laws') return Response.json({}, { status: 404 });
    const amend = url.searchParams.get('amendment_law_id');
    const asof = url.searchParams.get('asof');
    if (amend === '508AC0000000087') {
      return asof ? Response.json(capturedAmendment508_87) : catalog([]);
    }
    if (amend === '508AC0000000046') {
      return catalog([
        {
          ...second,
          revision_info: {
            ...second.revision_info,
            amendment_law_id: '508AC0000000046',
            amendment_enforcement_date: '2026-06-24',
          },
        },
      ]);
    }
    return catalog([
      {
        ...second,
        revision_info: {
          ...second.revision_info,
          amendment_enforcement_date: '2026-06-24',
        },
      },
    ]);
  });

  const noticeText = (result: CallToolResult) =>
    z.object({ notice: z.string() }).parse(result.structuredContent).notice;

  // Non-empty amendment_law_id without asof emits the asof notice.
  const nonEmptyAmend = await runToolContract(search, {
    amendment_law_id: '508AC0000000046',
    status: 'all',
  });
  expectSuccess(nonEmptyAmend, {
    total_count: 1,
    notice: expect.stringContaining('asof'),
  });
  expect(noticeText(nonEmptyAmend)).not.toContain('status all');

  // Empty post-first-stage amendment_enforcement_from with status: all replaces generic status-all notice.
  const emptyFilteredAll = await runToolContract(search, {
    amendment_law_id: '508AC0000000046',
    status: 'all',
    amendment_enforcement_from: '2026-06-25',
  });
  expectSuccess(emptyFilteredAll, {
    total_count: 0,
    notice: expect.stringContaining('asof'),
  });
  expect(noticeText(emptyFilteredAll)).not.toContain('status all');

  // Empty 100%-UnEnforced Act with default status (in_force) notes both asof and status all.
  const emptyUnEnforcedDefault = await runToolContract(search, {
    amendment_law_id: '508AC0000000087',
  });
  expectSuccess(emptyUnEnforcedDefault, {
    total_count: 0,
    notice: expect.stringContaining('asof'),
  });
  expect(noticeText(emptyUnEnforcedDefault)).toContain('status all');

  // Empty with non-Japanese title keeps spelling notice alongside asof notice.
  const emptyLatinTitle = await runToolContract(search, {
    amendment_law_id: '508AC0000000087',
    status: 'all',
    title: 'NPO',
  });
  expectSuccess(emptyLatinTitle, {
    total_count: 0,
    notice: expect.stringContaining('asof'),
  });
  expect(noticeText(emptyLatinTitle)).toContain('Check the spelling');

  // Empty with Japanese title keeps jplaw_search_text notice alongside asof notice.
  const emptyJaTitle = await runToolContract(search, {
    amendment_law_id: '508AC0000000087',
    status: 'all',
    title: '公害',
  });
  expectSuccess(emptyJaTitle, {
    total_count: 0,
    notice: expect.stringContaining('asof'),
  });
  expect(noticeText(emptyJaTitle)).toContain('jplaw_search_text');

  // Enforcement date filters without amendment_law_id or asof also emit the asof notice (non-empty and empty).
  expectSuccess(
    await runToolContract(search, { amendment_enforcement_from: '2026-06-01', status: 'all' }),
    { total_count: 1, notice: expect.stringContaining('asof') },
  );
  expectSuccess(
    await runToolContract(search, { amendment_enforcement_to: '2020-01-01', status: 'all' }),
    { total_count: 0, notice: expect.stringContaining('asof') },
  );

  // Explicit asof omits the asof notice (non-empty has no notice; empty keeps generic notice).
  const withAsof = await runToolContract(search, {
    amendment_law_id: '508AC0000000087',
    status: 'all',
    asof: '2027-04-01',
  });
  expectSuccess(withAsof, { total_count: 1 });
  expect(withAsof.structuredContent).not.toHaveProperty('notice');
});

it('resolves qualified citations, preserves original typography and qualifier, and rejects arbitrary suffixes', async () => {
  const minpo = {
    law_info: {
      law_id: '129AC0000000089',
      law_num: '明治二十九年法律第八十九号',
      law_type: 'Act',
      law_num_era: 'Meiji',
      law_num_year: 29,
      law_num_type: 'Act',
      law_num_num: '89',
      promulgation_date: '1896-04-27',
    },
    revision_info: {
      ...revision('129AC0000000089', '20260401', '民法', 'CurrentEnforced'),
      repeal_status: 'None',
    },
  };
  const shotoku = {
    law_info: {
      law_id: '340AC0000000033',
      law_num: '昭和四十年法律第三十三号',
      law_type: 'Act',
      law_num_era: 'Showa',
      law_num_year: 40,
      law_num_type: 'Act',
      law_num_num: '33',
      promulgation_date: '1965-03-31',
    },
    revision_info: {
      ...revision('340AC0000000033', '20260401', '所得税法', 'CurrentEnforced'),
      repeal_status: 'None',
    },
  };
  const roki = {
    law_info: {
      law_id: '322AC0000000049',
      law_num: '昭和二十二年法律第四十九号',
      law_type: 'Act',
      law_num_era: 'Showa',
      law_num_year: 22,
      law_num_type: 'Act',
      law_num_num: '49',
      promulgation_date: '1947-04-07',
    },
    revision_info: {
      ...revision('322AC0000000049', '20260401', '労働基準法', 'CurrentEnforced'),
      repeal_status: 'None',
    },
  };

  routeEgovFetch((url) => {
    if (url.pathname === '/api/2/laws') return catalog([minpo, shotoku, roki, first, second]);
    return Response.json({ code: '404004', message: 'Not found' }, { status: 404 });
  });

  // Characterization: parseAddress (used by jplaw_get_provision) keeps rejecting qualifiers.
  const { parseAddress } = await import('@/services/law/provision-address.js');
  expect(parseAddress('第九十条ただし書')).toBeUndefined();
  expect(parseAddress('第二条第一項第三十号イ')).toBeUndefined();

  const citations = [
    '民法第九十条ただし書',
    '所得税法第二条第一項第三十号イ',
    '民法第九十五条第一項各号',
    '労働基準法第三十六条第一項本文',
    '民法第九十条前段',
    '民法第九十条',
    '所得税法第二条第一項第三十号イ（１）ただし書',
    '所得税法 第二条第一項第三十号 イ（１） ただし書き',
    '所得税法第二条第一項第三十号（十二）ロ（３）',
    '所得税法第二条第一項第三十号（一）カ',
    '所得税法第二条第一項第三十号（ｉｖ）（イ）（ａ）',
    '所得税法第二条第一項第三十号(1)(iv)(A)但書',
    '民法第九十五条第一項各号列記以外の部分',
    '民法第九十条中段',
    '民法第九十条後段',
    '民法第九十条柱書',
    '民法第九十条柱書き',
    '民法第九十条但し書',
    '民法第九十条但し書き',
    '制度法第九十条ただし書',
    '民法第九十条テスト',
    '民法第九十条イ',
    '民法第九十条（１）',
    '所得税法第二条第一項第三十号イロ',
    '所得税法第二条第一項第三十号テスト',
  ];

  const response = await runToolContract(lookup, { citations });
  expectSuccess(response, {
    results: [
      {
        citation: '民法第九十条ただし書',
        found: true,
        law: { law_id: '129AC0000000089' },
        address: { scope: 'main', article: '90' },
        provision: '第九十条',
        qualifier: 'ただし書',
      },
      {
        citation: '所得税法第二条第一項第三十号イ',
        found: true,
        law: { law_id: '340AC0000000033' },
        address: { scope: 'main', article: '2', paragraph: 1, item: 30 },
        provision: '第二条第一項第三十号',
        qualifier: 'イ',
      },
      {
        citation: '民法第九十五条第一項各号',
        found: true,
        law: { law_id: '129AC0000000089' },
        address: { scope: 'main', article: '95', paragraph: 1 },
        provision: '第九十五条第一項',
        qualifier: '各号',
      },
      {
        citation: '労働基準法第三十六条第一項本文',
        found: true,
        law: { law_id: '322AC0000000049' },
        address: { scope: 'main', article: '36', paragraph: 1 },
        provision: '第三十六条第一項',
        qualifier: '本文',
      },
      {
        citation: '民法第九十条前段',
        found: true,
        law: { law_id: '129AC0000000089' },
        address: { scope: 'main', article: '90' },
        provision: '第九十条',
        qualifier: '前段',
      },
      {
        citation: '民法第九十条',
        found: true,
        law: { law_id: '129AC0000000089' },
        address: { scope: 'main', article: '90' },
        provision: '第九十条',
      },
      {
        citation: '所得税法第二条第一項第三十号イ（１）ただし書',
        found: true,
        law: { law_id: '340AC0000000033' },
        address: { scope: 'main', article: '2', paragraph: 1, item: 30 },
        provision: '第二条第一項第三十号',
        qualifier: 'イ（１）ただし書',
      },
      {
        citation: '所得税法 第二条第一項第三十号 イ（１） ただし書き',
        found: true,
        law: { law_id: '340AC0000000033' },
        address: { scope: 'main', article: '2', paragraph: 1, item: 30 },
        provision: '第二条第一項第三十号',
        qualifier: 'イ（１） ただし書き',
      },
      {
        citation: '所得税法第二条第一項第三十号（十二）ロ（３）',
        found: true,
        law: { law_id: '340AC0000000033' },
        address: { scope: 'main', article: '2', paragraph: 1, item: 30 },
        provision: '第二条第一項第三十号',
        qualifier: '（十二）ロ（３）',
      },
      {
        citation: '所得税法第二条第一項第三十号（一）カ',
        found: true,
        law: { law_id: '340AC0000000033' },
        address: { scope: 'main', article: '2', paragraph: 1, item: 30 },
        provision: '第二条第一項第三十号',
        qualifier: '（一）カ',
      },
      {
        citation: '所得税法第二条第一項第三十号（ｉｖ）（イ）（ａ）',
        found: true,
        law: { law_id: '340AC0000000033' },
        address: { scope: 'main', article: '2', paragraph: 1, item: 30 },
        provision: '第二条第一項第三十号',
        qualifier: '（ｉｖ）（イ）（ａ）',
      },
      {
        citation: '所得税法第二条第一項第三十号(1)(iv)(A)但書',
        found: true,
        law: { law_id: '340AC0000000033' },
        address: { scope: 'main', article: '2', paragraph: 1, item: 30 },
        provision: '第二条第一項第三十号',
        qualifier: '(1)(iv)(A)但書',
      },
      {
        citation: '民法第九十五条第一項各号列記以外の部分',
        found: true,
        law: { law_id: '129AC0000000089' },
        address: { scope: 'main', article: '95', paragraph: 1 },
        provision: '第九十五条第一項',
        qualifier: '各号列記以外の部分',
      },
      { found: true, provision: '第九十条', qualifier: '中段' },
      { found: true, provision: '第九十条', qualifier: '後段' },
      { found: true, provision: '第九十条', qualifier: '柱書' },
      { found: true, provision: '第九十条', qualifier: '柱書き' },
      { found: true, provision: '第九十条', qualifier: '但し書' },
      { found: true, provision: '第九十条', qualifier: '但し書き' },
      {
        citation: '制度法第九十条ただし書',
        found: false,
        ambiguous: true,
        candidates: [{ law_id: firstId }, { law_id: secondId }],
        address: { scope: 'main', article: '90' },
        provision: '第九十条',
        qualifier: 'ただし書',
      },
      { citation: '民法第九十条テスト', found: false },
      { citation: '民法第九十条イ', found: false },
      { citation: '民法第九十条（１）', found: false },
      { citation: '所得税法第二条第一項第三十号イロ', found: false },
      { citation: '所得税法第二条第一項第三十号テスト', found: false },
    ],
  });
  const parsedResults = lookup.output.parse(response.structuredContent).results;
  expect(parsedResults[5]).not.toHaveProperty('qualifier');
  for (let i = 20; i < 25; i++) {
    expect(parsedResults[i]).not.toHaveProperty('law');
    expect(parsedResults[i]).not.toHaveProperty('qualifier');
  }
});

it('scans worst-case citation shapes in linear time across 64x growth', async () => {
  const { citationAddresses } = await import('@/services/law/provision-address.js');
  const cpuUs = (fn: () => void) => {
    const start = process.threadCpuUsage();
    fn();
    const diff = process.threadCpuUsage(start);
    return diff.user + diff.system;
  };
  const minCpu = (fn: () => void, runs: number) => {
    let best = Number.POSITIVE_INFINITY;
    for (let i = 0; i < runs; i++) best = Math.min(best, cpuUs(fn));
    return best;
  };
  const shapes: Array<[string, (n: number) => string]> = [
    ['section-linebreak', (n) => `${'§1 x'.repeat(n)}\ny`],
    ['crlf-spaces', (n) => '  \r\n'.repeat(n)],
    ['repeated-opener', (n) => '第'.repeat(n)],
    ['repeated-branch', (n) => '附則第1の'.repeat(n)],
    ['repeated-paren-marker', (n) => '（１）'.repeat(n)],
    ['repeated-katakana', (n) => 'イ'.repeat(n)],
  ];
  const baseSize = 5_000;
  const sizes = [10_000, 20_000, 40_000, 80_000, 160_000, 320_000];

  for (const [, build] of shapes) {
    const baseInput = build(baseSize);
    citationAddresses(baseInput);
    for (const size of sizes) {
      const largeInput = build(size);
      const baseTime = Math.max(
        minCpu(() => citationAddresses(baseInput), 5),
        50,
      );
      const largeTime = minCpu(() => citationAddresses(largeInput), 3);
      const scale = size / baseSize;
      // Generous linear envelope (plus fixed jitter floor) rejects quadratic O(n^2) blowups.
      expect(largeTime).toBeLessThan(Math.max(baseTime * scale * 8, 25_000));
    }
  }
}, 0);

it('keeps required ID query rejections, unexpected failures and caller cancellation fatal', async () => {
  const input = { citations: [secondId] };
  routeEgovFetch(() => Response.json({ code: '400001', message: 'bad' }, { status: 400 }));
  expectRecovery(
    await runToolContract(lookup, input),
    JsonRpcErrorCode.InvalidParams,
    'upstream_rejected_query',
    'Call jplaw_list_reference with topic upstream_errors to check the reported code.',
  );
  const unexpected = new RangeError('History invariant failed');
  routeEgovFetch(() => {
    throw unexpected;
  });
  await expect(lookup.handler(input, createMockContext({ errors: lookup.errors }))).rejects.toBe(
    unexpected,
  );
  const controller = new AbortController();
  const reason = serviceUnavailable('Caller stopped waiting');
  routeEgovFetch(() => {
    controller.abort(reason);
    return Response.json({});
  });
  await expect(
    lookup.handler(input, createMockContext({ errors: lookup.errors, signal: controller.signal })),
  ).rejects.toBe(reason);
});

const retryAmendment = 'e-Gov could not complete amending Act confirmation. Retry this citation.';
const retryAmendmentBudget =
  'Amending Act confirmation reached the batch time budget before this citation was checked. Retry this citation.';
const retryHistory =
  'e-Gov could not confirm this law ID in revision history. Retry this citation.';

it.each([503, 429, 408, 403, 422, 200])(
  'isolates HTTP %i history failures from ordered citation siblings',
  async (status) => {
    vi.useFakeTimers();
    const { requests } = routeEgovFetch((url) => {
      if (url.pathname === '/api/2/laws') return catalog([first]);
      if (url.pathname.endsWith(secondId)) {
        return Response.json({ law_info: second.law_info, revisions: [second.revision_info] });
      }
      return Response.json({}, { status });
    });
    const qualified = `${missingId}第一条`;
    const pending = runToolContract(lookup, {
      citations: ['旧制度法', missingId, secondId, qualified],
    });
    await vi.advanceTimersByTimeAsync(12_000);
    expectSuccess(await pending, {
      results: [
        { citation: '旧制度法', found: true, law: { law_id: firstId } },
        { citation: missingId, found: false, guidance: retryHistory },
        { citation: secondId, found: true, matched_form: 'law_id' },
        { citation: qualified, found: false, guidance: retryHistory },
      ],
    });
    expect(requests.some((url) => url.searchParams.has('amendment_law_id'))).toBe(false);
    if (status === 503)
      expect(requests.filter((url) => url.pathname.endsWith(missingId))).toHaveLength(3);
  },
);

it('distinguishes a refused history refresh and a history deadline from confirmed misses', async () => {
  const { revisions } = await import('@/services/catalog/catalog-service.js');
  const controller = new AbortController();
  const { requests } = routeEgovFetch(
    (_url, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
      }),
  );
  const held = Promise.allSettled(
    [firstId, secondId, sparseId, orderId].map((id) => revisions(id, controller.signal)),
  );
  const refused = await runToolContract(lookup, { citations: [missingId] });
  controller.abort();
  await held;
  const timeout = AbortSignal.timeout;
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) =>
    ms === 30_000 ? AbortSignal.abort(new DOMException('Expired', 'TimeoutError')) : timeout(ms),
  );
  const expired = await runToolContract(lookup, { citations: [missingId] });
  for (const result of [refused, expired]) {
    expectSuccess(result, {
      results: [{ citation: missingId, found: false, guidance: retryHistory }],
    });
  }
  expect(
    requests.every(
      (url) => !url.pathname.endsWith(missingId) && !url.searchParams.has('amendment_law_id'),
    ),
  ).toBe(true);
});

it('uses completed amendment probes after expiry, requiring evidence for every relevant era', async () => {
  const { confirmAmendingAct, confirmAmendingActId } = await import(
    '@/services/catalog/catalog-service.js'
  );
  const cache: import('@/services/catalog/catalog-service.js').AmendmentProbeCache = new Map();
  const caller = new AbortController().signal;
  const expired = AbortSignal.abort();
  const { requests } = routeEgovFetch((url) => {
    const id = url.searchParams.get('amendment_law_id');
    if (id === '508AC0000000060') return Response.json(capturedAmendment508_60);
    if (id === '431AC0000000002')
      return catalog([
        { ...first, revision_info: { ...first.revision_info, amendment_law_id: id } },
      ]);
    return catalog([]);
  });
  for (const id of ['508AC0000000060', '431AC0000000002']) {
    expect(await confirmAmendingActId(id, caller, cache, caller)).toMatchObject({ status: 'hit' });
  }
  expect(await confirmAmendingAct('令和8年法律第60号', caller, cache, expired)).toMatchObject({
    status: 'hit',
    amendment: { amendment_law_id: '508AC0000000060' },
  });
  expect(await confirmAmendingAct('2019年法律第2号', caller, cache, expired)).toEqual({
    status: 'budget_exceeded',
  });
  expect(requests).toHaveLength(2);
});

it('gives the same retry guidance for uncached Act numbers and IDs after expiry, excluding non-Acts', async () => {
  const timeout = AbortSignal.timeout;
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) =>
    ms === 15_000 ? AbortSignal.abort() : timeout(ms),
  );
  const { requests } = routeEgovFetch((url) =>
    url.pathname === '/api/2/laws'
      ? catalog([])
      : Response.json({ code: '404001', message: '無し' }, { status: 404 }),
  );
  const citations = ['令和8年法律第60号', '508AC0000000060', '令和8年政令第60号'];
  expectSuccess(await runToolContract(lookup, { citations }), {
    results: [
      { citation: citations[0], found: false, guidance: retryAmendmentBudget },
      { citation: citations[1], found: false, guidance: retryAmendmentBudget },
      { citation: citations[2], found: false, guidance: expect.stringContaining('law_numbers') },
    ],
  });
  expect(requests.some((url) => url.searchParams.has('amendment_law_id'))).toBe(false);
});

it('distinguishes incomplete amendment evidence from valid empty pages', async () => {
  const { requests } = routeEgovFetch((url) => {
    const id = url.searchParams.get('amendment_law_id');
    if (id === '508AC0000000060') return catalog([], 0, 1);
    if (id === '508AC0000000061') return Response.json({});
    if (id === '508AC0000000062')
      return catalog([
        { ...first, revision_info: { ...first.revision_info, amendment_law_id: id } },
      ]);
    return catalog([]);
  });
  const citations = [
    '令和8年法律第60号',
    '令和8年法律第61号',
    '令和8年7月17日法律第62号',
    '令和8年法律第63号',
  ];
  expectSuccess(await runToolContract(lookup, { citations }), {
    results: [
      ...citations
        .slice(0, 3)
        .map((citation) => ({ citation, found: false, guidance: retryAmendment })),
      { citation: citations[3], found: false, guidance: expect.stringContaining('law_numbers') },
    ],
  });
  expect(requests.filter((url) => url.searchParams.has('amendment_law_id'))).toHaveLength(6);
});

it('resolves amending Act numbers across bill-origin codes, UnEnforced acts, dates, and batch deduplication', async () => {
  const byAmendment = new Map<string, unknown>([
    ['508AC0000000060', capturedAmendment508_60],
    ['508AC0000000087', capturedAmendment508_87],
    ['508AC1000000077', capturedAmendment508_77_rep],
    ['507AC0100000064', capturedAmendment507_64_councillors],
    ['215AC0000000071', capturedAmendment215_71_nullTitle],
    // Transition-year ambiguity fixture: both Heisei 31 Act 2 and Reiwa 1 Act 2 exist.
    [
      '431AC0000000002',
      {
        total_count: 1,
        count: 1,
        laws: [
          {
            ...first,
            revision_info: {
              ...first.revision_info,
              amendment_law_id: '431AC0000000002',
              amendment_law_num: '平成三十一年法律第二号',
              amendment_promulgate_date: '2019-03-29',
            },
          },
        ],
      },
    ],
    [
      '501AC0000000002',
      {
        total_count: 1,
        count: 1,
        laws: [
          {
            ...second,
            revision_info: {
              ...second.revision_info,
              amendment_law_id: '501AC0000000002',
              amendment_law_num: '令和元年法律第二号',
              amendment_promulgate_date: '2019-05-15',
            },
          },
        ],
      },
    ],
    // Substring-mismatch guard: e-Gov returns a different amendment_law_id than queried.
    [
      '508AC0000000099',
      {
        total_count: 1,
        count: 1,
        laws: [
          {
            ...second,
            revision_info: {
              ...second.revision_info,
              amendment_law_id: '508AC0000000060',
              amendment_law_num: '令和八年法律第六十号',
              amendment_promulgate_date: '2026-07-17',
            },
          },
        ],
      },
    ],
  ]);

  const { requests } = routeEgovFetch((url) => {
    if (url.pathname !== '/api/2/laws') return Response.json({}, { status: 404 });
    const amend = url.searchParams.get('amendment_law_id');
    if (!amend) return catalog([first, second]);
    if (url.searchParams.get('asof') !== '9999-12-31' || url.searchParams.get('limit') !== '1') {
      return catalog([]);
    }
    const hit = byAmendment.get(amend);
    return hit ? Response.json(hit) : catalog([]);
  });

  const citations = [
    '令和8年法律第60号',
    '2026年法律第60号',
    '令和八年法律第六十号',
    '令和8年7月17日法律第60号',
    '令和8年7月18日法律第60号',
    '令和8年法律第87号',
    '令和8年法律第77号',
    '令和7年法律第64号',
    '大正15年法律第71号',
    '2019年法律第2号',
    '2019年5月15日法律第2号',
    '令和8年法律第99号',
    '令和99年法律第999号',
    '令和8年法律第1000号',
    '令和8年政令第60号',
    '令和8年法律第60号附則第一条',
  ];

  const response = await runToolContract(lookup, { citations });
  const expectedGuidance =
    'Pass amendment_law_id to jplaw_search_laws with status all (and set asof on or after a later enforcement date to include revisions not yet in force).';
  const expectedAct60 = {
    found: false,
    amending_act: {
      amendment_law_id: '508AC0000000060',
      amendment_law_num: '令和八年法律第六十号',
      amendment_law_title: '労働者災害補償保険法等の一部を改正する法律',
      guidance: expectedGuidance,
    },
  };

  expectSuccess(response, {
    results: [
      { citation: '令和8年法律第60号', ...expectedAct60 },
      { citation: '2026年法律第60号', ...expectedAct60 },
      { citation: '令和八年法律第六十号', ...expectedAct60 },
      { citation: '令和8年7月17日法律第60号', ...expectedAct60 },
      {
        citation: '令和8年7月18日法律第60号',
        found: false,
        guidance: expect.stringContaining('law_numbers'),
      },
      {
        citation: '令和8年法律第87号',
        found: false,
        amending_act: {
          amendment_law_id: '508AC0000000087',
          amendment_law_num: '令和八年法律第八十七号',
          amendment_law_title: '公害健康被害の補償等に関する法律の一部を改正する法律',
          guidance: expectedGuidance,
        },
      },
      {
        citation: '令和8年法律第77号',
        found: false,
        amending_act: {
          amendment_law_id: '508AC1000000077',
          amendment_law_num: '令和八年法律第七十七号',
          amendment_law_title:
            '医療的ケア児及びその家族に対する支援に関する法律の一部を改正する法律',
          guidance: expectedGuidance,
        },
      },
      {
        citation: '令和7年法律第64号',
        found: false,
        amending_act: {
          amendment_law_id: '507AC0100000064',
          amendment_law_num: '令和七年法律第六十四号',
          amendment_law_title: '自殺対策基本法の一部を改正する法律',
          guidance: expectedGuidance,
        },
      },
      {
        citation: '大正15年法律第71号',
        found: false,
        amending_act: {
          amendment_law_id: '215AC0000000071',
          amendment_law_num: '大正十五年法律第七十一号',
          guidance: expectedGuidance,
        },
      },
      {
        citation: '2019年法律第2号',
        found: false,
        guidance: expect.stringContaining('law_numbers'),
      },
      {
        citation: '2019年5月15日法律第2号',
        found: false,
        amending_act: {
          amendment_law_id: '501AC0000000002',
          amendment_law_num: '令和元年法律第二号',
          guidance: expectedGuidance,
        },
      },
      {
        citation: '令和8年法律第99号',
        found: false,
        guidance: retryAmendment,
      },
      {
        citation: '令和99年法律第999号',
        found: false,
        guidance: expect.stringContaining('law_numbers'),
      },
      {
        citation: '令和8年法律第1000号',
        found: false,
        guidance: expect.stringContaining('law_numbers'),
      },
      {
        citation: '令和8年政令第60号',
        found: false,
        guidance: expect.stringContaining('law_numbers'),
      },
      {
        citation: '令和8年法律第60号附則第一条',
        found: false,
        guidance: expect.stringContaining('law_numbers'),
      },
    ],
  });

  const parsed = lookup.output.parse(response.structuredContent).results;
  // Omitted amendment_law_title stays absent rather than null/empty.
  expect(parsed[8]?.amending_act).not.toHaveProperty('amendment_law_title');
  expect(parsed[4]).not.toHaveProperty('amending_act');
  expect(parsed[9]).not.toHaveProperty('amending_act');
  expect(parsed[11]).not.toHaveProperty('amending_act');

  // Batch deduplication: all five citations referencing 508AC0000000060 share one /laws probe.
  const amendQueries = requests
    .map((url) => url.searchParams.get('amendment_law_id'))
    .filter((id): id is string => id !== null);
  expect(amendQueries.filter((id) => id === '508AC0000000060')).toHaveLength(1);
  // 508AC0000000060 hit on Cabinet origin -> never probed 1000000/0100000.
  expect(amendQueries).not.toContain('508AC1000000060');
  expect(amendQueries).not.toContain('508AC0100000060');
  // 508AC1000000077 hit on House of Representatives -> never probed House of Councillors.
  expect(amendQueries).toContain('508AC0000000077');
  expect(amendQueries).toContain('508AC1000000077');
  expect(amendQueries).not.toContain('508AC0100000077');
  // Non-goals never trigger confirming probes.
  expect(amendQueries.some((id) => id.endsWith('1000'))).toBe(false);
});

it.each(['令和8年法律第60号', '508AC0000000060'])(
  'propagates cancellation during amending-Act confirmation for %s',
  async (citation) => {
    const entered = Promise.withResolvers<void>();
    routeEgovFetch((url, init) => {
      if (url.pathname.startsWith('/api/2/law_revisions/')) {
        return Response.json({ code: '404001', message: '無し' }, { status: 404 });
      }
      if (url.pathname === '/api/2/laws' && !url.searchParams.get('amendment_law_id')) {
        return catalog([first, second]);
      }
      entered.resolve();
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
      });
    });

    const controller = new AbortController();
    const pending = runToolContract(
      lookup,
      { citations: [citation] },
      { context: { signal: controller.signal } },
    );
    await entered.promise;
    controller.abort(new DOMException('Caller cancelled lookup.', 'AbortError'));
    expectError(await pending, JsonRpcErrorCode.RequestCancelled, 'Caller cancelled lookup.');
  },
);

it('covers supplement qualifiers, half-width/Unicode subitems, and amending-Act transition-year and error paths', async () => {
  const { requests } = routeEgovFetch((url) => {
    if (url.pathname !== '/api/2/laws') return Response.json({}, { status: 404 });
    const amend = url.searchParams.get('amendment_law_id');
    if (!amend) return catalog([sparse, first, second]);
    if (amend === '501AC0000000071' && url.searchParams.get('asof') === '9999-12-31') {
      return Response.json({
        total_count: 1,
        count: 1,
        laws: [
          {
            ...second,
            revision_info: {
              ...second.revision_info,
              amendment_law_id: '501AC0000000071',
              amendment_law_num: '令和元年法律第七十一号',
              amendment_law_title: '会社法の一部を改正する法律',
              amendment_promulgate_date: '2019-12-11',
            },
          },
        ],
      });
    }
    if (amend === '508AC0000000098') {
      return Response.json({ code: '400001', message: '非公開メッセージ' }, { status: 400 });
    }
    return catalog([]);
  });

  const citations = [
    '別表第一条 附　則 第４条の三の２ 第１号の２の三 イ（１） ただし書',
    '新法第二条第一項第三十号ｲ（ⅱ）',
    '新法第二条第一項第三十号イ ロ',
    '新法第二条第一項第三十号（０）',
    '新法第二条第一項第三十号（テスト）',
    '新法第二条第一項第三十号（）',
    '2019年法律第71号',
  ];
  expectSuccess(await runToolContract(lookup, { citations }), {
    results: [
      {
        citation: citations[0],
        found: true,
        law: { law_id: sparseId },
        address: { scope: 'supplement', article: '4_3_2', item: '1_2_3' },
        provision: '附　則 第４条の三の２ 第１号の２の三',
        qualifier: 'イ（１） ただし書',
      },
      {
        citation: citations[1],
        found: true,
        law: { law_id: secondId },
        address: { scope: 'main', article: '2', paragraph: 1, item: 30 },
        provision: '第二条第一項第三十号',
        qualifier: 'ｲ（ⅱ）',
      },
      { citation: citations[2], found: false },
      { citation: citations[3], found: false },
      { citation: citations[4], found: false },
      { citation: citations[5], found: false },
      {
        citation: '2019年法律第71号',
        found: false,
        amending_act: {
          amendment_law_id: '501AC0000000071',
          amendment_law_num: '令和元年法律第七十一号',
          amendment_law_title: '会社法の一部を改正する法律',
          guidance: expect.stringContaining('jplaw_search_laws'),
        },
      },
    ],
  });
  // Transition-year 2019年法律第71号 checked all 3 Heisei 31 origins then hit Reiwa 1 Cabinet.
  const probedIds = requests
    .map((url) => url.searchParams.get('amendment_law_id'))
    .filter((id): id is string => id !== null);
  expect(probedIds).toEqual([
    '431AC0000000071',
    '431AC1000000071',
    '431AC0100000071',
    '501AC0000000071',
  ]);

  // Only the optional amendment probe can recover from a rejected query.
  const degraded = await runToolContract(lookup, { citations: ['新制度法', '令和8年法律第98号'] });
  expectSuccess(degraded, {
    results: [
      { citation: '新制度法', found: true, law: { law_id: secondId } },
      {
        citation: '令和8年法律第98号',
        found: false,
        guidance: retryAmendment,
      },
    ],
  });
  expect(lookup.output.parse(degraded.structuredContent).results[1]).not.toHaveProperty(
    'amending_act',
  );
});

it('degrades amending-Act probes best-effort across upstream failures, enforces probe and batch budgets, preserves transition-year safety, and propagates caller aborts', async () => {
  const mockAbortTimeoutWithFakeTimers = () =>
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      const controller = new AbortController();
      setTimeout(
        () => controller.abort(new DOMException('The operation timed out.', 'TimeoutError')),
        ms,
      );
      return controller.signal;
    });

  // Prime the catalog snapshot once before exercising secondary /laws failure modes.
  routeEgovFetch((url) => {
    if (url.pathname === '/api/2/laws' && !url.searchParams.get('amendment_law_id')) {
      return catalog([first, second]);
    }
    return catalog([]);
  });
  expectSuccess(await runToolContract(lookup, { citations: ['新制度法'] }), {
    results: [{ citation: '新制度法', found: true, law: { law_id: secondId } }],
  });

  // 1. Mixed batch degrades cleanly across all non-abort upstream failure modes without failing sibling hits.
  vi.useFakeTimers();
  mockAbortTimeoutWithFakeTimers();
  const failureModes: Array<(init?: RequestInit) => Response | Promise<Response>> = [
    () => Response.json({ code: '404001', message: 'not found' }, { status: 404 }),
    () => Response.json({ code: '404004', message: 'law missing' }, { status: 404 }),
    () => Response.json({ code: '400001', message: 'bad param' }, { status: 400 }),
    () => new Response(null, { status: 403 }),
    () => new Response(null, { status: 422 }),
    () => new Response(null, { status: 429, headers: { 'Retry-After': '30' } }),
    () => new Response(null, { status: 500 }),
    () => new Response(null, { status: 503 }),
    () => {
      throw new TypeError('network down');
    },
    () =>
      new Response('{not json', { status: 200, headers: { 'content-type': 'application/json' } }),
    () =>
      new Response('<html>503</html>', { status: 200, headers: { 'content-type': 'text/html' } }),
    (init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
      }),
  ];
  for (const [index, failRespond] of failureModes.entries()) {
    const unknownCitation = `令和99年法律第${900 + index}号`;
    routeEgovFetch((url, init) => {
      if (url.pathname === '/api/2/laws' && url.searchParams.get('amendment_law_id')) {
        return failRespond(init);
      }
      return catalog([first, second]);
    });
    const pending = runToolContract(lookup, { citations: ['新制度法', unknownCitation] });
    await vi.advanceTimersByTimeAsync(6_000);
    const res = await pending;
    expectSuccess(res, {
      results: [
        { citation: '新制度法', found: true, law: { law_id: secondId } },
        {
          citation: unknownCitation,
          found: false,
          guidance: retryAmendment,
        },
      ],
    });
    expect(lookup.output.parse(res.structuredContent).results[1]).not.toHaveProperty(
      'amending_act',
    );
  }

  // 2. Shared 15s per-batch budget cuts off stalled probes across a 25-citation batch without unbounded fanout.
  const { requests: budgetRequests } = routeEgovFetch((url, init) => {
    if (url.pathname === '/api/2/laws' && url.searchParams.get('amendment_law_id')) {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
      });
    }
    return catalog([first, second]);
  });
  const unknown25 = Array.from({ length: 25 }, (_, i) => `令和99年法律第${800 + i}号`);
  const budgetPending = runToolContract(lookup, { citations: unknown25 });
  await vi.advanceTimersByTimeAsync(16_000);
  const budgetRes = await budgetPending;
  const parsedBudget = lookup.output.parse(budgetRes.structuredContent);
  expect(parsedBudget.results).toHaveLength(25);
  expect(parsedBudget.results.every((item) => !item.found && !item.amending_act)).toBe(true);
  // Early citations sent probes that failed/timed out (blaming e-Gov); later citations skipped after budget expiry must not blame e-Gov.
  expect(parsedBudget.results.some((item) => item.guidance === retryAmendment)).toBe(true);
  expect(parsedBudget.results.some((item) => item.guidance === retryAmendmentBudget)).toBe(true);
  expect(
    parsedBudget.results.every(
      (item) => item.guidance === retryAmendment || item.guidance === retryAmendmentBudget,
    ),
  ).toBe(true);
  const budgetProbeIds = budgetRequests
    .map((url) => url.searchParams.get('amendment_law_id'))
    .filter((id): id is string => id !== null);
  expect(budgetProbeIds.length).toBeGreaterThan(0);
  expect(budgetProbeIds.length).toBeLessThan(25);
  vi.restoreAllMocks();
  vi.useRealTimers();

  // 3. Transition-year safety: when Era 1 confirms a hit and Era 2 degrades on error, never guess uniqueness.
  routeEgovFetch((url) => {
    if (url.pathname !== '/api/2/laws') return Response.json({}, { status: 404 });
    const amend = url.searchParams.get('amendment_law_id');
    if (!amend) return catalog([first, second]);
    if (amend === '431AC0000000002') {
      return Response.json({
        total_count: 1,
        count: 1,
        laws: [
          {
            ...first,
            revision_info: {
              ...first.revision_info,
              amendment_law_id: '431AC0000000002',
              amendment_law_num: '平成三十一年法律第二号',
              amendment_promulgate_date: '2019-03-29',
            },
          },
        ],
      });
    }
    if (amend === '501AC0000000002') {
      return Response.json({ code: '400001', message: 'rejected' }, { status: 400 });
    }
    return catalog([]);
  });
  const transitionRes = await runToolContract(lookup, { citations: ['2019年法律第2号'] });
  expectSuccess(transitionRes, {
    results: [
      {
        citation: '2019年法律第2号',
        found: false,
        guidance: retryAmendment,
      },
    ],
  });
  expect(lookup.output.parse(transitionRes.structuredContent).results[0]).not.toHaveProperty(
    'amending_act',
  );

  // 4. Caller abort MUST propagate (including upstream-shaped abort reasons) rather than degrading.
  const { confirmAmendingAct } = await import('@/services/catalog/catalog-service.js');
  for (const abortReason of [
    serviceUnavailable('caller cancelled with upstream-shaped error'),
    new EgovError('404004', 404),
  ]) {
    const directController = new AbortController();
    routeEgovFetch((url) => {
      if (url.pathname === '/api/2/laws' && url.searchParams.get('amendment_law_id')) {
        directController.abort(abortReason);
        return Response.json({ code: '400001', message: 'bad' }, { status: 400 });
      }
      return catalog([first, second]);
    });
    await expect(confirmAmendingAct('令和8年法律第60号', directController.signal)).rejects.toBe(
      abortReason,
    );

    const toolController = new AbortController();
    routeEgovFetch((url) => {
      if (url.pathname === '/api/2/laws' && url.searchParams.get('amendment_law_id')) {
        toolController.abort(abortReason);
        return Response.json({ code: '400001', message: 'bad' }, { status: 400 });
      }
      return catalog([first, second]);
    });
    const aborted = await runToolContract(
      lookup,
      { citations: ['令和8年法律第60号'] },
      { context: { signal: toolController.signal } },
    );
    expect(aborted.isError).toBe(true);
  }
});

it('starts the amending-Act confirmation budget lazily after cold catalog load and distinguishes local budget expiry from e-Gov failure (#50)', async () => {
  vi.useFakeTimers();
  const timeoutSpies: number[] = [];
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
    timeoutSpies.push(ms);
    const controller = new AbortController();
    setTimeout(
      () => controller.abort(new DOMException('The operation timed out.', 'TimeoutError')),
      ms,
    );
    return controller.signal;
  });

  // 1. Cold catalog takes 16s (> 15s amending-Act budget). The probe must still run and succeed.
  const { requests } = routeEgovFetch((url) => {
    if (url.pathname === '/api/2/laws' && !url.searchParams.get('amendment_law_id')) {
      return new Promise<Response>((resolve) => {
        setTimeout(() => resolve(catalog([first, second])), 16_000);
      });
    }
    if (url.searchParams.get('amendment_law_id') === '508AC0000000060') {
      return Response.json(capturedAmendment508_60);
    }
    return catalog([]);
  });

  const pending = runToolContract(lookup, { citations: ['令和8年法律第60号'] });
  await vi.advanceTimersByTimeAsync(16_500);
  const coldResult = await pending;
  expectSuccess(coldResult, {
    results: [
      {
        citation: '令和8年法律第60号',
        found: false,
        amending_act: {
          amendment_law_id: '508AC0000000060',
          amendment_law_num: '令和八年法律第六十号',
        },
      },
    ],
  });
  expect(
    requests.filter((u) => u.searchParams.get('amendment_law_id') === '508AC0000000060'),
  ).toHaveLength(1);

  // 2. A batch with only catalog hits never starts the 15s amending-Act confirmation budget.
  timeoutSpies.length = 0;
  expectSuccess(await runToolContract(lookup, { citations: ['新制度法'] }), {
    results: [{ citation: '新制度法', found: true, law: { law_id: secondId } }],
  });
  expect(timeoutSpies).not.toContain(15_000);

  vi.restoreAllMocks();
  vi.useRealTimers();
});
