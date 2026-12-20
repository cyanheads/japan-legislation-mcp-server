/**
 * @fileoverview Advertised output schemas describe returned values without input validators.
 * @module tests/mcp-server/tools/definitions/output-schemas.test
 */
import { z } from '@cyanheads/mcp-ts-core';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, expect, it, vi } from 'vitest';
import { compareRevisions } from '@/mcp-server/tools/definitions/compare-revisions.tool.js';
import { findSubordinateLaws } from '@/mcp-server/tools/definitions/find-subordinate-laws.tool.js';
import { getLaw } from '@/mcp-server/tools/definitions/get-law.tool.js';
import { getProvision } from '@/mcp-server/tools/definitions/get-provision.tool.js';
import { listReference } from '@/mcp-server/tools/definitions/list-reference.tool.js';
import { listRevisions } from '@/mcp-server/tools/definitions/list-revisions.tool.js';
import { lookupCitation } from '@/mcp-server/tools/definitions/lookup-citation.tool.js';
import { searchLaws } from '@/mcp-server/tools/definitions/search-laws.tool.js';
import { searchText } from '@/mcp-server/tools/definitions/search-text.tool.js';
import { actId, stubFetch } from '../../../keyword/fixtures.js';

afterEach(() => vi.unstubAllGlobals());

const tools = [
  searchLaws,
  searchText,
  getProvision,
  getLaw,
  listRevisions,
  compareRevisions,
  findSubordinateLaws,
  lookupCitation,
  listReference,
];

it.each(tools.map((tool) => [tool.name, tool] as const))(
  '%s advertises dates as plain strings, keeping ISO patterns out of tools/list',
  (_name, tool) => {
    // The success shape tools/list advertises: the declared output plus any enrichment block.
    const success = z.object({ ...tool.output.shape, ...(tool.enrichment ?? {}) });
    const json = JSON.stringify(z.toJSONSchema(success, { io: 'output' }));
    expect(json).not.toMatch(/"format":"date(?:-time)?"/);
  },
);

it.each([
  { status: 'found', selector: 's', label: '一', figures: [] },
  { status: 'deleted', selector: 's' },
  { status: 'not_found' },
  { status: 'outline', selector: 's', label: '一' },
])('requires the fields promised by provision status $status', (outcome) => {
  const provision = {
    submitted: '第一条',
    canonical_address: { article: '1', scope: 'main' },
    ...outcome,
  };
  expect(
    getProvision.output.safeParse({ found: true, attribution: '出典', provisions: [provision] })
      .success,
  ).toBe(false);
});

it('returns compact JSON on both law readers for a revision miss', async () => {
  stubFetch(() => Response.json({ code: '404004', message: '無し' }, { status: 404 }));
  const results = [
    await runToolContract(getLaw, { law: actId }),
    await runToolContract(getProvision, { law: actId, provisions: ['第一条'] }),
  ];
  for (const result of results) {
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({ found: false, guidance: expect.any(String) });
    expect(result.content).toEqual([
      { type: 'text', text: JSON.stringify(result.structuredContent) },
    ]);
  }
});
