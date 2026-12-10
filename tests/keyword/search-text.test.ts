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

it('keeps ordinary filter guidance when a nonzero offset is within the upstream total', async () => {
  const law = wireLaw(actId, 'Act', '対象法');
  stubFetch((url) => {
    expect(url.searchParams.get('offset')).toBe('1');
    return Response.json({
      total_count: 2,
      next_offset: null,
      items: [{ ...law, sentences: [{ position: 'mainprovision', text: '保険' }] }],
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

it('refills filtered short pages using the exact upstream cursor and full pages', async () => {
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
    ['7', '1000'],
    ['11', '1000'],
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
  expect(fetchMock).toHaveBeenCalledTimes(4);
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
      'This call serves up to 1000 snippets. Follow next_offset to continue.',
    );
});

it('advertises the 1000-snippet ceiling in the input schema', () => {
  const schema = z.toJSONSchema(searchText.input, { io: 'input' });
  expect(schema).toMatchObject({ properties: { limit: { maximum: 1000 } } });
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
