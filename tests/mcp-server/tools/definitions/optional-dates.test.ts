/**
 * @fileoverview Optional calendar dates across law metadata and document tools.
 * @module tests/mcp-server/tools/definitions/optional-dates.test
 */
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, expect, it, vi } from 'vitest';
import { getLaw } from '@/mcp-server/tools/definitions/get-law.tool.js';
import { getProvision } from '@/mcp-server/tools/definitions/get-provision.tool.js';
import { listRevisions } from '@/mcp-server/tools/definitions/list-revisions.tool.js';
import { searchLaws } from '@/mcp-server/tools/definitions/search-laws.tool.js';
import { searchText } from '@/mcp-server/tools/definitions/search-text.tool.js';
import {
  actId,
  expectJsonResult,
  responseText,
  revisionId,
  stubFetch,
} from '../../../keyword/fixtures.js';

afterEach(() => vi.unstubAllGlobals());

it('treats blank catalog and revision dates as unset while rejecting nonblank invalid dates', () => {
  const catalogFields = [
    'asof',
    'promulgation_from',
    'promulgation_to',
    'amendment_promulgation_from',
    'amendment_promulgation_to',
    'amendment_enforcement_from',
    'amendment_enforcement_to',
  ] as const;
  const revisionFields = [
    'promulgation_from',
    'promulgation_to',
    'enforcement_from',
    'enforcement_to',
  ] as const;
  const fields = [
    ...catalogFields.map((key) => searchLaws.input.shape[key]),
    ...revisionFields.map((key) => listRevisions.input.shape[key]),
    getLaw.input.shape.asof,
    getProvision.input.shape.asof,
    searchText.input.shape.asof,
  ];
  for (const field of fields) {
    expect(field.parse(undefined)).toBeUndefined();
    expect(field.parse('')).toBeUndefined();
    expect(field.parse('　 \t')).toBeUndefined();
    expect(field.parse('2020-02-29')).toBe('2020-02-29');
    expect(field.safeParse('2020-02-30').success).toBe(false);
    expect(field.safeParse(' 2020-02-29 ').success).toBe(false);
  }
});

it('does not send a blank asof or treat it as conflicting with a pinned revision', async () => {
  const fetchMock = stubFetch((url) => {
    expect(url.pathname).toBe(`/api/2/law_data/${revisionId(actId)}`);
    expect(url.searchParams.has('asof')).toBe(false);
    return Response.json({ code: '404004', message: '無し' }, { status: 404 });
  });
  for (const result of [
    await runToolContract(getLaw, { law_revision_id: revisionId(actId), asof: ' ' }),
    await runToolContract(getProvision, {
      law_revision_id: revisionId(actId),
      asof: ' ',
      provisions: ['第一条'],
    }),
    await runToolContract(searchText, {
      law_revision_id: revisionId(actId),
      asof: ' ',
      keyword: '給付',
    }),
  ]) {
    expectJsonResult(result, {});
    expect(responseText(result)).not.toContain('"asof"');
  }
  expect(fetchMock).toHaveBeenCalledTimes(3);
});
