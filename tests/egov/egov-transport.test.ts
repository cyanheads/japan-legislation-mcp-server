/**
 * @fileoverview Retry and error classification through e-Gov's real HTTP transport.
 * @module tests/egov/egov-transport.test
 */
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { logger } from '@cyanheads/mcp-ts-core/utils';
import { afterEach, expect, it, vi } from 'vitest';
import { searchText } from '@/mcp-server/tools/definitions/search-text.tool.js';
import { get } from '@/services/egov/egov-client.js';
import { expectError, expectJsonResult, responseText, stubFetch } from '../keyword/fixtures.js';

const detailedExplanation =
  '検索条件をご確認ください。キーワードは日本語で入力し、法令名や条文に含まれる用語を指定してください。複数の条件を指定している場合は、条件を一つずつ見直してください。検索結果が多い場合は、対象となる法令の種類を指定することで結果を絞り込めます。検索結果が少ない場合は、検索語を短くするか、関連する別の用語でお試しください。法令の改正に伴い、用語や条番号が変更されている場合があります。過去の時点の条文を確認するときは、その時点で施行されていた法令を参照してください。検索結果の次のページを表示する際は、直前に取得した結果に含まれる次のページの位置を指定してください。最後のページまで表示した場合は、最初のページに戻り、検索条件を変更してから再度検索してください。法令番号がお分かりの場合は、法令名の代わりに法令番号を指定できます。法令番号を指定する場合は、公布年と法令の種類をあわせてご確認ください。略称で検索結果が得られない場合は、法令の正式名称をご確認ください。検索画面で入力例を確認すると、使用できる条件や指定方法を参照できます。検索条件を変更した後は、ページの位置を最初に戻してから検索を開始してください。入力欄の前後に不要な空白がないことをご確認ください。検索結果の表示順は、選択した条件に応じて変わります。';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('retries a transient upstream status and an HTML outage response', async () => {
  vi.useFakeTimers();
  const responses = [
    new Response('Offline', { status: 503, headers: { 'Retry-After': '0' } }),
    new Response('<!doctype html><title>Stopped</title>'),
    Response.json({ total_count: 0, items: [] }),
  ];
  const fetchMock = stubFetch(() => {
    const response = responses.shift();
    if (!response) throw new Error('Too many fetch attempts');
    return response;
  });
  const result = runToolContract(searchText, { keyword: '保険' });
  await vi.advanceTimersByTimeAsync(10_000);
  expectJsonResult(await result, { count: 0, upstream_total_count: 0, incomplete: false });
  expect(fetchMock).toHaveBeenCalledTimes(3);
});

it('surfaces upstream throttling when the requested retry window exceeds the budget', async () => {
  const cancel = vi.fn();
  const errorLog = vi.spyOn(logger, 'error');
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('Upstream maintenance details'));
    },
    cancel,
  });
  const fetchMock = stubFetch(
    () =>
      new Response(stream, {
        status: 429,
        statusText: 'Upstream capacity details',
        headers: { 'Retry-After': '30' },
      }),
  );
  const result = await runToolContract(searchText, { keyword: '保険' });
  expectError(result, JsonRpcErrorCode.RateLimited, '429');
  expect(JSON.stringify([result, errorLog.mock.calls])).not.toContain('Upstream capacity details');
  expect(JSON.stringify([result, errorLog.mock.calls])).not.toContain(
    'Upstream maintenance details',
  );
  expect(cancel).toHaveBeenCalledOnce();
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it.each([
  [200, 'broken JSON', 'malformed JSON'],
  [400, '{"code":"MANUAL","message":"internal upstream details"}', 'malformed error envelope'],
] as const)(
  'rejects a malformed response with HTTP %s without retrying',
  async (status, body, message) => {
    const fetchMock = stubFetch(() => new Response(body, { status }));
    const result = await runToolContract(searchText, { keyword: '保険' });
    expectError(result, JsonRpcErrorCode.SerializationError, message);
    expect(responseText(result)).not.toContain(body);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  },
);

it('classifies a verbose no-results envelope as an empty keyword page', async () => {
  const debug = vi.spyOn(logger, 'debug');
  const fetchMock = stubFetch(() =>
    Response.json({ code: '404001', message: detailedExplanation }, { status: 404 }),
  );
  const result = await runToolContract(searchText, { keyword: '保険' });
  expectJsonResult(result, { count: 0, upstream_total_count: 0, incomplete: false });
  expect(JSON.stringify(debug.mock.calls)).not.toContain('検索条件をご確認ください。');
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it.each([
  ['law_data/499AC0000000999', 404],
  ['laws', 404],
  ['law_revisions/499AC0000000999', 400],
] as const)('keeps 404001 as a query rejection on %s with HTTP %s', async (endpoint, status) => {
  stubFetch(() => Response.json({ code: '404001', message: '無し' }, { status }));
  await expect(get(endpoint, {}, new AbortController().signal)).rejects.toMatchObject({
    data: { reason: 'upstream_rejected_query', upstream_code: '404001', status },
  });
});

it('classifies verbose rejected e-Gov query parameters without exposing the upstream message', async () => {
  const debug = vi.spyOn(logger, 'debug');
  const message = detailedExplanation;
  const fetchMock = stubFetch(() => Response.json({ code: '400001', message }, { status: 400 }));
  const result = await runToolContract(searchText, { keyword: '保険' });
  const hint = 'Call jplaw_list_reference with topic upstream_errors to check the reported code.';
  expectError(result, JsonRpcErrorCode.InvalidParams, hint);
  expect(result.structuredContent).toMatchObject({
    error: {
      data: { reason: 'upstream_rejected_query', upstream_code: '400001', recovery: { hint } },
    },
  });
  expect(responseText(result)).toContain('400001');
  expect(JSON.stringify(result)).not.toContain(message);
  expect(JSON.stringify(debug.mock.calls)).not.toContain('検索条件をご確認ください。');
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('cancels an oversized error envelope without treating it as an empty page', async () => {
  const cancel = vi.fn();
  const encoder = new TextEncoder();
  const bytes = encoder.encode(
    JSON.stringify({ code: '404001', message: detailedExplanation.repeat(12) }),
  );
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes.subarray(0, 16_384));
      controller.enqueue(bytes.subarray(16_384));
    },
    cancel,
  });
  const fetchMock = stubFetch(() => new Response(stream, { status: 404 }));
  const result = await runToolContract(searchText, { keyword: '保険' });
  expectError(result, JsonRpcErrorCode.SerializationError, 'oversized error envelope');
  expect(cancel).toHaveBeenCalledOnce();
  expect(fetchMock).toHaveBeenCalledOnce();
});

it('gives caller cancellation priority over retries', async () => {
  const caller = new AbortController();
  const fetchMock = stubFetch(() => {
    caller.abort(new DOMException('Test cancelled the search', 'AbortError'));
    return new Response('Offline', { status: 503 });
  });
  const result = await runToolContract(
    searchText,
    { keyword: '保険' },
    {
      context: { signal: caller.signal },
    },
  );
  expectError(result, JsonRpcErrorCode.RequestCancelled, 'cancel');
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('sends its own User-Agent, without an npm scope or contact address, on every attempt', async () => {
  vi.useFakeTimers();
  const agents: (string | null)[] = [];
  const responses = [
    new Response('Offline', { status: 503, headers: { 'Retry-After': '0' } }),
    Response.json({ total_count: 0, items: [] }),
  ];
  vi.stubGlobal(
    'fetch',
    vi.fn((_url: URL | string, init?: RequestInit) => {
      agents.push(new Headers(init?.headers).get('user-agent'));
      const response = responses.shift();
      if (!response) throw new Error('Too many fetch attempts');
      return Promise.resolve(response);
    }),
  );
  const result = get('keyword', { keyword: '保険' }, new AbortController().signal);
  await vi.advanceTimersByTimeAsync(10_000);
  await expect(result).resolves.toEqual({ total_count: 0, items: [] });
  expect(agents).toHaveLength(2);
  for (const agent of agents) {
    expect(agent).toMatch(
      /^japan-legislation-mcp-server\/\d+\.\d+\.\d+\S* \(\+https:\/\/github\.com\/cyanheads\/japan-legislation-mcp-server\)$/,
    );
  }
});

it('rejects unsupported endpoint names before making a request', async () => {
  const fetchMock = stubFetch(() => {
    throw new Error('Unexpected fetch');
  });
  await expect(get('../keyword', {}, new AbortController().signal)).rejects.toThrow(
    'Unsupported e-Gov endpoint.',
  );
  expect(fetchMock).not.toHaveBeenCalled();
});
