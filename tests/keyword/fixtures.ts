/**
 * @fileoverview e-Gov wire fixtures and MCP response assertions for keyword contracts.
 * @module tests/keyword/fixtures
 */
import { z } from '@cyanheads/mcp-ts-core';
import type { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { expect, vi } from 'vitest';

export type CallToolResult = Awaited<ReturnType<typeof runToolContract>>;

export const actId = '415AC0000000057';
export const actNumber = '平成十五年法律第五十七号';

export function revisionId(id: string, date = '20260101') {
  return `${id}_${date}_000000000000000`;
}

export function wireLaw(id: string, type: string, title: string, status?: string) {
  return {
    law_info: {
      law_id: id,
      law_type: type,
      law_num: id === actId ? actNumber : '令和八年政令第一号',
    },
    revision_info: {
      law_revision_id: revisionId(id),
      law_title: title,
      repeal_status: status,
      current_revision_status: 'CurrentEnforced',
      updated: '2026-01-01T00:00:00+09:00',
    },
  };
}

export function stubFetch(handler: (url: URL) => Response | Promise<Response>) {
  const fetchMock = vi.fn((url: URL | string) => {
    const target = new URL(url);
    expect(target.origin).toBe('https://laws.e-gov.go.jp');
    expect(target.searchParams.get('response_format')).toBe('json');
    return handler(target);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

export function controlKeywordDeadline() {
  const abort = new AbortController();
  const actualTimeout = AbortSignal.timeout;
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) =>
    ms === 44_000 ? abort.signal : actualTimeout(ms),
  );
  return abort;
}

export function responseText(result: CallToolResult) {
  return result.content.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('\n');
}

export function expectJsonResult(
  result: CallToolResult,
  expected: Record<string, unknown>,
  notice?: string,
) {
  expect(result.isError).not.toBe(true);
  expect(result.structuredContent).toMatchObject(expected);
  const first = result.content[0];
  expect(first?.type).toBe('text');
  if (first?.type !== 'text') throw new Error('Expected JSON text content');
  if (notice !== undefined) {
    const structured = z.record(z.string(), z.unknown()).parse(result.structuredContent);
    const { notice: structuredNotice, ...body } = structured;
    expect(structuredNotice).toBe(notice);
    expect(responseText(result)).toContain(notice);
    expect(JSON.parse(first.text)).toEqual(JSON.parse(JSON.stringify(body)));
  } else {
    expect(JSON.parse(first.text)).toEqual(JSON.parse(JSON.stringify(result.structuredContent)));
  }
}

export function expectError(result: CallToolResult, code: number, message: string) {
  expect(result.isError).toBe(true);
  expect(result.structuredContent).toMatchObject({ error: { code } });
  expect(responseText(result)).toContain(message);
}
