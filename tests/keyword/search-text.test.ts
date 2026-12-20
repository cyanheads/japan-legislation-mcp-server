/**
 * @fileoverview Full-text search contracts at the e-Gov HTTP boundary.
 * @module tests/keyword/search-text.test
 */
import { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, expect, it, vi } from 'vitest';
import { searchText } from '@/mcp-server/tools/definitions/search-text.tool.js';
import {
  actId,
  controlKeywordDeadline,
  expectError,
  expectJsonResult,
  responseText,
  revisionId,
  stubFetch,
  wireLaw,
} from './fixtures.js';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('preserves e-Gov keyword rejections and the reference recovery hint', async () => {
  const keyword = '(個人情報';
  const fetchMock = stubFetch((url) => {
    expect(url.pathname).toBe('/api/2/keyword');
    expect(url.searchParams.get('keyword')).toBe(keyword);
    return Response.json(
      { code: '400019', message: '検索ワード（keyword）が未設定又は誤っています。' },
      { status: 400 },
    );
  });
  const hint = 'Call jplaw_list_reference with topic upstream_errors to check the reported code.';
  const result = await runToolContract(searchText, { keyword });
  expectError(result, JsonRpcErrorCode.InvalidParams, hint);
  expect(responseText(result)).toContain('400019');
  expect(result.structuredContent).toMatchObject({
    error: {
      data: {
        reason: 'upstream_rejected_query',
        status: 400,
        upstream_code: '400019',
        recovery: { hint },
      },
    },
  });
  expect(fetchMock).toHaveBeenCalledOnce();
});

it('keeps the cross-law result shape when a date is supplied without a law selector', async () => {
  const fetchMock = stubFetch((url) => {
    expect(url.pathname).toBe('/api/2/keyword');
    expect(url.searchParams.get('asof')).toBe('2020-04-01');
    return Response.json({ items: [], next_offset: null });
  });
  const result = await runToolContract(searchText, { keyword: '保険', asof: '2020-04-01' });
  expect(result.structuredContent).toEqual({
    groups: [],
    query: { keyword: '保険', asof: '2020-04-01' },
    offset: 0,
    limit: 25,
    count: 0,
    truncated: false,
    next_offset: null,
    incomplete: false,
    notices: expect.any(Array),
    attribution: expect.any(String),
  });
  expectJsonResult(result, { query: { keyword: '保険', asof: '2020-04-01' } });
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('warns only for returned PreviousEnforced previews in a default cross-law search', async () => {
  const law = wireLaw(actId, 'Act', '対象法');
  law.revision_info.current_revision_status = 'PreviousEnforced';
  stubFetch(() =>
    Response.json({
      total_count: 1,
      next_offset: null,
      items: [{ ...law, sentences: [{ position: 'caption', text: '保険' }] }],
    }),
  );
  for (const query of [{ asof: '2020-01-01' }, { sections: ['mainprovision' as const] }]) {
    const page = await runToolContract(searchText, { keyword: '保険', ...query });
    expectJsonResult(page, { count: query.asof ? 1 : 0 });
    expect(responseText(page)).not.toContain('jplaw_list_revisions');
  }
  expectJsonResult(await runToolContract(searchText, { keyword: '保険', limit: 1001 }), {
    count: 1,
    notices: [
      expect.stringContaining('Search previews'),
      expect.stringContaining('reduced to 1000'),
      expect.stringMatching(/PreviousEnforced.*jplaw_list_revisions/u),
    ],
  });
});

it('treats e-Gov 404001 as an empty page and only infers total zero at offset zero', async () => {
  const fetchMock = stubFetch(() =>
    Response.json({ code: '404001', message: '検索結果なし' }, { status: 404 }),
  );
  const first = await runToolContract(searchText, { keyword: '存在しない語' });
  expectJsonResult(first, { groups: [], count: 0, next_offset: null, upstream_total_count: 0 });
  expect(responseText(first)).not.toContain('offset zero');
  const pastEnd = await runToolContract(searchText, { keyword: '存在しない語', offset: 50 });
  expectJsonResult(pastEnd, {
    groups: [],
    count: 0,
    offset: 50,
    next_offset: null,
    notices: [expect.any(String), 'Retry at offset zero to check whether this search has matches.'],
  });
  expect(pastEnd.structuredContent).not.toHaveProperty('upstream_total_count');
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it('uses the reported total to give definite restart guidance', async () => {
  stubFetch(() => Response.json({ items: [], total_count: 3, next_offset: null }));
  expectJsonResult(await runToolContract(searchText, { keyword: '保険', offset: 3 }), {
    count: 0,
    upstream_total_count: 3,
    next_offset: null,
    notices: [expect.any(String), 'This offset is past the results. Retry with offset 0.'],
  });
});

it('omits a whitespace-only asof from the request and echoed query', async () => {
  const fetchMock = stubFetch((url) => {
    expect(url.searchParams.has('asof')).toBe(false);
    return Response.json({ items: [], total_count: 0, next_offset: null });
  });
  expectJsonResult(await runToolContract(searchText, { keyword: '保険', asof: ' \t ' }), {
    query: { keyword: '保険' },
  });
  expect(fetchMock).toHaveBeenCalledOnce();
  const schema = z.toJSONSchema(searchText.input, { io: 'input' });
  expect(schema.properties?.asof).toMatchObject({ type: 'string', format: 'date' });
  expect(schema.properties?.asof).not.toHaveProperty('anyOf');
});

it('accepts a keyword page without a reported upstream total', async () => {
  stubFetch(() => Response.json({ items: [], next_offset: null }));
  const result = await runToolContract(searchText, { keyword: '保険' });
  expectJsonResult(result, { count: 0, next_offset: null, incomplete: false });
  expect(result.structuredContent).not.toHaveProperty('upstream_total_count');
});

it('passes through the offset and remaining limit for upstream-only filters', async () => {
  const requests: [string | null, string | null][] = [];
  const law = wireLaw(actId, 'Act', '対象法');
  stubFetch(({ searchParams }) => {
    const offset = searchParams.get('offset');
    requests.push([offset, searchParams.get('limit')]);
    return Response.json({
      items: [{ ...law, sentences: [{ position: 'caption', text: `保険${offset}` }] }],
      next_offset: offset === '3' ? 7 : 11,
    });
  });
  const result = await runToolContract(searchText, {
    keyword: '保険',
    law_types: ['Act', 'CabinetOrder'],
    sections: [],
    offset: 3,
    limit: 2,
  });
  expectJsonResult(result, { count: 2, next_offset: 11 });
  expect(excerpts(result)).toEqual(['保険3', '保険7']);
  expect(requests).toEqual([
    ['3', '2'],
    ['7', '1'],
  ]);
});

it('keeps ordinary filter guidance when a nonzero offset is within the upstream total', async () => {
  const law = wireLaw(actId, 'Act', '対象法');
  stubFetch((url) => {
    expect(url.searchParams.get('offset')).toBe('0');
    return Response.json({
      total_count: 2,
      next_offset: null,
      items: [
        {
          ...law,
          sentences: [
            { position: 'caption', text: '保険' },
            { position: 'mainprovision', text: '保険' },
          ],
        },
      ],
    });
  });
  expectJsonResult(
    await runToolContract(searchText, { keyword: '保険', offset: 1, sections: ['caption'] }),
    {
      count: 0,
      upstream_total_count: 2,
      next_offset: null,
      notices: [
        expect.any(String),
        'Try Japanese terms, fewer section or law filters, or jplaw_search_laws for titles.',
      ],
    },
  );
});

it('refills filtered short pages using the exact upstream cursor within the window', async () => {
  const requests: [string | null, string | null][] = [];
  const compound = wireLaw(actId, 'Act,CabinetOrder', '対象法');
  const plain = wireLaw('415CO0000000058', 'CabinetOrder', '対象令');
  stubFetch((url) => {
    expect(url.pathname).toBe('/api/2/keyword');
    const params = url.searchParams;
    expect(params.get('law_type')).toBe('Act,CabinetOrder');
    expect(params.get('category_cd')).toBe('024,040');
    expect(params.get('asof')).toBe('2017-04-01');
    expect(params.get('keyword')).toBe('保険|共済');
    expect(params.get('highlight_tag')).toBe('mark');
    expect(params.get('sentence_text_size')).toBe('1000');
    expect(params.has('sentences_limit')).toBe(false);
    const offset = params.get('offset');
    requests.push([offset, params.get('limit')]);
    const hit = { position: 'mainprovision', text: '<mark>保険</mark>給付' };
    if (offset === '0')
      return Response.json({
        total_count: 30,
        next_offset: 7,
        items: [{ ...plain, sentences: [hit] }],
      });
    if (offset === '7')
      return Response.json({
        total_count: 30,
        next_offset: 11,
        items: [{ ...compound, sentences: [hit, { ...hit, position: 'caption' }] }],
      });
    expect(offset).toBe('11');
    return Response.json({
      total_count: 30,
      next_offset: 12,
      items: [{ ...compound, sentences: [{ ...hit, text: '<mark>共済</mark>給付' }] }],
    });
  });
  const result = await runToolContract(searchText, {
    keyword: '保険|共済',
    law_types: ['Act,CabinetOrder'],
    sections: ['mainprovision'],
    categories: ['024', '040'],
    asof: '2017-04-01',
    limit: 2,
  });
  expectJsonResult(result, {
    count: 2,
    next_offset: 12,
    upstream_total_count: 30,
    groups: [
      {
        law: { law_id: actId, law_types: ['Act', 'CabinetOrder'] },
        snippets: [
          { section: 'mainprovision', excerpt: '保険給付', highlights: [{ start: 0, end: 2 }] },
          { section: 'mainprovision', excerpt: '共済給付', highlights: [{ start: 0, end: 2 }] },
        ],
      },
    ],
  });
  expect(requests).toEqual([
    ['0', '1000'],
    ['7', '993'],
    ['11', '989'],
  ]);
});

/** One upstream corpus of `size` sentences, 50 per law, where every 100th sentence is in the main provision. */
function sparseCorpus(size: number) {
  const offsets: number[] = [];
  const fetchMock = stubFetch((url) => {
    const offset = Number(url.searchParams.get('offset'));
    const limit = Number(url.searchParams.get('limit'));
    offsets.push(offset);
    const end = Math.min(size, offset + limit);
    const groups: { law: number; sentences: { position: string; text: string }[] }[] = [];
    for (let index = offset; index < end; index++) {
      const law = Math.floor(index / 50);
      const sentence = {
        position: index % 100 === 0 ? 'mainprovision' : 'caption',
        text: `<mark>保険</mark>${index}`,
      };
      const previous = groups.at(-1);
      if (previous?.law === law) previous.sentences.push(sentence);
      else groups.push({ law, sentences: [sentence] });
    }
    return Response.json({
      total_count: size,
      next_offset: end < size ? end : null,
      items: groups.map(({ law, sentences }) => ({
        ...wireLaw(`415AC${String(law).padStart(10, '0')}`, 'Act', '対象法'),
        sentences,
      })),
    });
  });
  return { fetchMock, offsets };
}

function excerpts(result: Awaited<ReturnType<typeof runToolContract>>) {
  return searchText.output
    .parse(result.structuredContent)
    .groups.flatMap(({ snippets }) => snippets.map(({ excerpt }) => excerpt));
}

it('fills a sparse section-filtered page from full upstream pages and resumes at the first unread sentence', async () => {
  const { fetchMock, offsets } = sparseCorpus(3000);
  const first = await runToolContract(searchText, {
    keyword: '保険',
    sections: ['mainprovision'],
    limit: 25,
  });
  expectJsonResult(first, { count: 25, next_offset: 2401, incomplete: false });
  expect(excerpts(first)).toEqual(Array.from({ length: 25 }, (_, n) => `保険${n * 100}`));
  expect(offsets).toEqual([0, 1000, 2000]);
  expect(fetchMock).toHaveBeenCalledTimes(3);

  const resumed = await runToolContract(searchText, {
    keyword: '保険',
    sections: ['mainprovision'],
    offset: 2401,
    limit: 2,
  });
  expectJsonResult(resumed, { count: 2, next_offset: 2601 });
  expect(excerpts(resumed)).toEqual(['保険2500', '保険2600']);
  expect(offsets).toEqual([0, 1000, 2000, 2000]);
  expect(fetchMock).toHaveBeenCalledTimes(4);
});

const main: 'mainprovision'[] = ['mainprovision'];

it.each([
  { sections: main },
  { law_types: ['Act,CabinetOrder'] },
  { law_types: ['Act,ImperialOrder'], sections: main },
  { law_types: ['Act,MinisterialOrdinance'], sections: main },
] satisfies Pick<z.input<typeof searchText.input>, 'sections' | 'law_types'>[])(
  'replays grouped positions including identical sentences with %o',
  async (filters) => {
    const other = '415CO0000000058';
    const type = filters.law_types?.[0] ?? 'Act';
    const position = 'mainprovision';
    const corpus = Array.from({ length: 13 }, (_, i) => ({
      id: i % 2 ? actId : other,
      text: i === 3 ? '保険1' : `保険${i}`,
    }));
    // e-Gov takes the raw slice first, then groups it by law.
    stubFetch(({ searchParams }) => {
      const start = Number(searchParams.get('offset'));
      const rows = corpus.slice(start, start + Number(searchParams.get('limit')));
      return Response.json({
        total_count: corpus.length,
        items: [actId, other].map((id) => ({
          ...wireLaw(id, type, '対象法'),
          sentences: rows.filter((row) => row.id === id).map(({ text }) => ({ text, position })),
        })),
      });
    });
    const expected = [1, 1, 5, 7, 9, 11, 0, 2, 4, 6, 8, 10, 12].map((n) => [
      revisionId(n % 2 ? actId : other),
      'mainprovision',
      `保険${n}`,
    ]);
    for (const limit of [1, 2, 10, 25]) {
      const seen: string[][] = [];
      let offset: number | null = 0;
      while (offset !== null) {
        const result = await runToolContract(searchText, {
          keyword: '保険',
          ...filters,
          limit,
          offset,
        });
        const end = Math.min(offset + limit, 13);
        expectJsonResult(result, {
          count: end - offset,
          next_offset: end < 13 ? end : null,
          incomplete: false,
        });
        const page = searchText.output.parse(result.structuredContent);
        for (const group of page.groups)
          for (const snippet of group.snippets)
            seen.push([group.revision.law_revision_id, snippet.section, snippet.excerpt]);
        offset = page.next_offset;
      }
      expect(seen).toEqual(expected);
    }
  },
);

function shortPage(start: number, next_offset: number | null) {
  const sentences = [start, start + 1].map((n) => ({
    position: 'mainprovision',
    text: `保険${n}`,
  }));
  return Response.json({
    items: [{ ...wireLaw(actId, 'Act', '対象法'), sentences }],
    next_offset,
    total_count: 1002,
  });
}

it('replays short pages through the window boundary and stops at exhaustion', async () => {
  const requests: [number, number][] = [];
  const cursors = new Map([
    [0, 7],
    [7, 998],
    [998, 1000],
  ]);
  stubFetch(({ searchParams }) => {
    const start = Number(searchParams.get('offset'));
    requests.push([start, Number(searchParams.get('limit'))]);
    return shortPage(start, cursors.get(start) ?? null);
  });
  const query = { keyword: '保険', sections: main };
  const result = await runToolContract(searchText, { ...query, offset: 999, limit: 2 });
  expectJsonResult(result, { count: 2, next_offset: 1001 });
  expect(excerpts(result)).toEqual(['保険999', '保険1000']);
  expect(requests).toEqual([
    [0, 1000],
    [7, 993],
    [998, 2],
    [1000, 1000],
  ]);
  const last = await runToolContract(searchText, { ...query, offset: 1001 });
  expectJsonResult(last, { count: 1, next_offset: null });
  expect(excerpts(last)).toEqual(['保険1001']);
  expectJsonResult(await runToolContract(searchText, { ...query, offset: 1002 }), {
    count: 0,
    next_offset: null,
    notices: [
      expect.stringContaining('law-ID order within each upstream page'),
      'This offset is past the results. Retry with offset 0.',
    ],
  });
});

it.each([0, 3, 7, 11])(
  'keeps the first unread position when replay times out at %i',
  async (stop) => {
    const deadline = controlKeywordDeadline();
    const cursors = new Map([
      [0, 3],
      [3, 7],
      [7, 11],
    ]);
    stubFetch(({ searchParams }) => {
      const start = Number(searchParams.get('offset'));
      if (start === stop) {
        deadline.abort(new DOMException('Simulated scan timeout', 'TimeoutError'));
        return new Response('Offline', { status: 503 });
      }
      return shortPage(start, cursors.get(start) ?? null);
    });
    const result = await runToolContract(searchText, {
      keyword: '保険',
      sections: main,
      offset: 8,
    });
    expectJsonResult(result, { incomplete: true, next_offset: stop === 11 ? 11 : 8 });
    expect(excerpts(result)).toEqual(stop === 11 ? ['保険8'] : []);
  },
);

it('propagates caller cancellation during replay even when the deadline also expires', async () => {
  const caller = new AbortController();
  const deadline = controlKeywordDeadline();
  const fetchMock = stubFetch(({ searchParams }) => {
    const start = Number(searchParams.get('offset'));
    if (start === 0) return shortPage(0, 3);
    expect(start).toBe(3);
    caller.abort(new DOMException('Caller stopped replay', 'AbortError'));
    deadline.abort(new DOMException('Simulated scan timeout', 'TimeoutError'));
    return new Response('Offline', { status: 503 });
  });
  const result = await runToolContract(
    searchText,
    { keyword: '保険', sections: main, offset: 8 },
    { context: { signal: caller.signal } },
  );
  expectError(result, JsonRpcErrorCode.RequestCancelled, 'Caller stopped replay');
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it('clips previews and highlights by Unicode code point, preserving unknown positions', async () => {
  const row = wireLaw(actId, 'Act', '対象法');
  const tail = '後'.repeat(200);
  stubFetch((url) => {
    expect(url.searchParams.has('asof')).toBe(false);
    return Response.json({
      total_count: 2,
      items: [
        {
          ...row,
          sentences: [
            {
              position: 'future_section',
              text: `${'前'.repeat(200)}<mark>𠮷</mark><mark>${tail}</mark>`,
            },
            { position: 'caption', text: '強調なし' },
          ],
        },
      ],
    });
  });
  const result = await runToolContract(searchText, { keyword: '𠮷', asof: '' });
  expectJsonResult(result, {
    groups: [
      {
        law: { law_title: '対象法' },
        snippets: [
          {
            section: 'future_section',
            excerpt: `${'前'.repeat(120)}𠮷${'後'.repeat(119)}`,
            highlights: [
              { start: 120, end: 121 },
              { start: 121, end: 240 },
            ],
            upstream_preview_length: 401,
            excerpted: true,
          },
          {
            section: 'caption',
            excerpt: '強調なし',
            highlights: [],
            upstream_preview_length: 4,
            excerpted: false,
          },
        ],
      },
    ],
    count: 2,
    next_offset: null,
  });
});

it.each([1000, 1001])('uses the upstream cap for a requested limit of %s', async (limit) => {
  const row = wireLaw(actId, 'Act', '対象法');
  stubFetch((url) => {
    expect(url.searchParams.get('limit')).toBe('1000');
    return Response.json({
      total_count: 1001,
      next_offset: 1000,
      items: [
        {
          ...row,
          sentences: Array.from({ length: 1000 }, () => ({ position: 'caption', text: '保険' })),
        },
      ],
    });
  });
  const result = await runToolContract(searchText, { keyword: '保険', limit });
  expectJsonResult(result, { count: 1000, limit: 1000, next_offset: 1000 });
  const notices = searchText.output.parse(result.structuredContent).notices;
  expect(notices).toHaveLength(limit > 1000 ? 2 : 1);
  if (limit > 1000)
    expect(notices).toContain(
      'Requested limit 1001 reduced to 1000. Follow next_offset to continue.',
    );
});

it('describes the 1000-snippet clamp without a validation maximum', () => {
  const schema = z.toJSONSchema(searchText.input, { io: 'input' });
  expect(schema).toMatchObject({
    properties: { limit: { description: expect.stringContaining('1000') } },
  });
  expect(JSON.parse(JSON.stringify(schema))).not.toHaveProperty('properties.limit.maximum');
});

it.each([
  [
    { keyword: '保*|年金' },
    'invalid_keyword_syntax',
    'Call jplaw_list_reference with topic keyword_syntax before retrying jplaw_search_text.',
  ],
  [
    { keyword: '保険', asof: '2017-03-31' },
    'asof_before_coverage',
    'Call jplaw_list_reference with topic coverage for the earliest supported date.',
  ],
] as const)('returns validation recovery for %o without fetching', async (args, reason, hint) => {
  const fetchMock = stubFetch(() => {
    throw new Error('Unexpected fetch');
  });
  const result = await runToolContract(searchText, args);
  expectError(result, JsonRpcErrorCode.ValidationError, hint);
  expect(result.structuredContent).toMatchObject({
    error: { data: { reason, recovery: { hint } } },
  });
  expect(fetchMock).not.toHaveBeenCalled();
});

it('rejects a non-advancing keyword cursor before attempting a second request', async () => {
  const fetchMock = stubFetch(() => Response.json({ items: [], next_offset: 4, total_count: 10 }));
  const result = await runToolContract(searchText, { keyword: '保険', offset: 4 });
  expectError(result, JsonRpcErrorCode.SerializationError, 'non-advancing keyword offset');
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('returns the first unprocessed upstream offset when a filtered scan reaches its deadline', async () => {
  const deadline = controlKeywordDeadline();
  const fetchMock = stubFetch((url) => {
    const offset = url.searchParams.get('offset');
    if (offset === '0') return Response.json({ items: [], next_offset: 3, total_count: 10 });
    expect(offset).toBe('3');
    deadline.abort(new DOMException('Simulated scan timeout', 'TimeoutError'));
    return new Response('Offline', { status: 503 });
  });
  const result = await runToolContract(searchText, {
    keyword: '保険',
    sections: ['mainprovision'],
  });
  expectJsonResult(result, {
    groups: [],
    count: 0,
    incomplete: true,
    next_offset: 3,
    upstream_total_count: 10,
    notices: expect.arrayContaining([
      'The scan reached its deadline. Continue from next_offset with the same filters.',
    ]),
  });
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it('adds an ASCII width/case notice on empty cross-law results only for queries containing ASCII letters or digits (#51)', async () => {
  stubFetch(() => Response.json({ items: [], total_count: 0, next_offset: null }));

  for (const keyword of ['DNA', 'ＤＮＡ', 'mm', '2025', '２０２５']) {
    const empty = await runToolContract(searchText, { keyword });
    expectJsonResult(empty, {
      count: 0,
      notices: expect.arrayContaining([
        expect.stringMatching(/ASCII width and case literally.*A\|Ａ/u),
      ]),
    });
  }

  // Pure Japanese query without ASCII letters or digits must NOT get the ASCII notice
  const japanese = await runToolContract(searchText, { keyword: '存在しない条文' });
  expectJsonResult(japanese, { count: 0 });
  expect(responseText(japanese)).not.toContain('A|Ａ');

  // Past-end offset with ASCII query gets past-end notice, not width notice
  stubFetch(() => Response.json({ items: [], total_count: 3, next_offset: null }));
  const pastEnd = await runToolContract(searchText, { keyword: 'DNA', offset: 3 });
  expectJsonResult(pastEnd, {
    count: 0,
    notices: [expect.any(String), 'This offset is past the results. Retry with offset 0.'],
  });
  expect(responseText(pastEnd)).not.toContain('A|Ａ');

  // Non-empty ASCII result does NOT get the width notice
  const law = wireLaw(actId, 'Act', '対象法');
  stubFetch(() =>
    Response.json({
      items: [{ ...law, sentences: [{ position: 'mainprovision', text: '<mark>mm</mark>' }] }],
      total_count: 1,
      next_offset: null,
    }),
  );
  const hit = await runToolContract(searchText, { keyword: 'mm' });
  expectJsonResult(hit, { count: 1 });
  expect(responseText(hit)).not.toContain('A|Ａ');
});
