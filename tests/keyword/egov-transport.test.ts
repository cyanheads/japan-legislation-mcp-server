/**
 * @fileoverview Retry and error classification through e-Gov's real HTTP transport.
 * @module tests/keyword/egov-transport.test
 */
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, expect, it, vi } from 'vitest';
import { searchText } from '@/mcp-server/tools/definitions/search-text.tool.js';
import { get } from '@/services/egov/egov-client.js';
import { expectError, expectJsonResult, responseText, stubFetch } from './fixtures.js';

afterEach(() => {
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
  const fetchMock = stubFetch(
    () => new Response('Busy', { status: 429, headers: { 'Retry-After': '30' } }),
  );
  const result = await runToolContract(searchText, { keyword: '保険' });
  expectError(result, JsonRpcErrorCode.RateLimited, '429');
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

it('classifies rejected e-Gov query parameters without exposing the upstream message', async () => {
  const message = 'internal upstream diagnostic';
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
  expect(fetchMock).toHaveBeenCalledTimes(1);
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

it('rejects unsupported endpoint names before making a request', async () => {
  const fetchMock = stubFetch(() => {
    throw new Error('Unexpected fetch');
  });
  await expect(get('../keyword', {}, new AbortController().signal)).rejects.toThrow(
    'Unsupported e-Gov endpoint.',
  );
  expect(fetchMock).not.toHaveBeenCalled();
});
