/**
 * @fileoverview Citation normalization at the MCP tool and e-Gov HTTP boundaries.
 * @module tests/catalog/copied-citations.test
 */
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  actId,
  actNumber,
  expectError,
  expectJsonResult,
  stubFetch,
  wireLaw,
} from '../keyword/fixtures.js';

const civilId = '129AC0000000089';
const compatibilityTitleId = '501AC0000000001';
const normalizedTitleId = '501AC0000000002';
const amendmentId = '508AC0000000060';
const civilLaw = wireLaw(civilId, 'Act', '民法');
const civil = {
  ...civilLaw,
  law_info: { ...civilLaw.law_info, law_num: '明治二十九年法律第八十九号' },
};
const personalInformationLaw = wireLaw(actId, 'Act', '個人情報の保護に関する法律');
const personalInformation = {
  ...personalInformationLaw,
  law_info: {
    ...personalInformationLaw.law_info,
    law_num_era: 'Heisei',
    law_num_year: 15,
    law_num_type: 'Act',
    promulgation_date: '2003-05-30',
  },
};
const amendment = {
  ...civil,
  revision_info: {
    ...civil.revision_info,
    amendment_law_id: amendmentId,
    amendment_law_num: '令和八年法律第六十号',
  },
};

beforeEach(() => {
  vi.resetModules();
  stubFetch((url) => {
    expect(url.pathname).toBe('/api/2/laws');
    const laws = url.searchParams.get('amendment_law_id')
      ? [amendment]
      : [
          civil,
          personalInformation,
          wireLaw(compatibilityTitleId, 'Act', '🈩法'),
          wireLaw(normalizedTitleId, 'Act', '一法'),
        ];
    return Response.json({ laws, count: laws.length, total_count: laws.length });
  });
});

afterEach(() => vi.unstubAllGlobals());

it('preserves the raw provision and qualifier and returns a plain miss for arbitrary suffixes', async () => {
  const { lookupCitation } = await import('@/mcp-server/tools/definitions/lookup-citation.tool.js');
  const result = await runToolContract(lookupCitation, {
    citations: ['民法 第十条 ただし書 ', '民法第十条テスト', ''],
  });
  expectJsonResult(result, {
    results: [
      {
        citation: '民法 第十条 ただし書 ',
        found: true,
        law: { law_id: civilId },
        provision: '第十条',
        qualifier: 'ただし書',
        guidance:
          'Call jplaw_get_provision with provision to verify the enclosing address in the intended revision and locate the qualifier in its text.',
      },
      { citation: '民法第十条テスト', found: false },
      { citation: '', found: false },
    ],
  });
});

it('formats deferred citations and reports an upstream error on both surfaces', async () => {
  const { lookupCitation } = await import('@/mcp-server/tools/definitions/lookup-citation.tool.js');
  const firstPage = Array<string>(25).fill('');
  expectJsonResult(
    await runToolContract(lookupCitation, { citations: [...firstPage, '民法第十条'] }),
    {
      deferred: ['民法第十条'],
      results: firstPage.map((citation) => ({ citation, found: false })),
    },
    'Processed 25 of 26 citations. Call again with deferred.',
  );
  const invalid = await runToolContract(lookupCitation, { citations: [] });
  expectError(invalid, JsonRpcErrorCode.InvalidParams, 'citations');
  stubFetch(() => Response.json({ code: '400001', message: 'rejected' }, { status: 400 }));
  const rejected = await runToolContract(lookupCitation, { citations: [actNumber] });
  const hint = 'Call jplaw_list_reference with topic upstream_errors to check the reported code.';
  expectError(rejected, JsonRpcErrorCode.InvalidParams, hint);
  expect(rejected.structuredContent).toMatchObject({
    error: { data: { reason: 'upstream_rejected_query', recovery: { hint } } },
  });
});

it('resolves copied address numerals and preserves offsets through branches and supplementary provisions', async () => {
  const { lookupCitation } = await import('@/mcp-server/tools/definitions/lookup-citation.tool.js');
  const supplementary = '附 則第⑩条の𝟚の三 第⼆ 項第🈩号の②の三';
  const cases = [
    { provision: '第⼗条', address: { article: '10', scope: 'main' } },
    { provision: '第九 十条', address: { article: '90', scope: 'main' } },
    { provision: '第①条', address: { article: '1', scope: 'main' } },
    { provision: '第⑩条', address: { article: '10', scope: 'main' } },
    { provision: '第𝟙𝟘条', address: { article: '10', scope: 'main' } },
    { provision: '第十条', address: { article: '10', scope: 'main' } },
    { provision: '第⼗条', address: { article: '10', scope: 'main' }, qualifier: 'ただし書' },
    {
      provision: supplementary,
      address: { article: '10_2_3', paragraph: 2, item: '1_2_3', scope: 'supplement' },
      qualifier: 'ｲ（１） ただし書',
    },
  ].map((entry) => ({
    ...entry,
    citation: `民法 ${entry.provision}${entry.qualifier ? ` ${entry.qualifier}` : ''}`,
    found: true,
    law: { law_id: civilId },
  }));
  const malformed = ['民法第⒈条', '民法第① 一条', '民法第⑩条テスト'];
  expectJsonResult(
    await runToolContract(lookupCitation, {
      citations: [...cases.map(({ citation }) => citation), ...malformed],
    }),
    { results: [...cases, ...malformed.map((citation) => ({ citation, found: false }))] },
  );
});

it('retains exact law-title selection before parsing and slicing a copied address', async () => {
  const { lookupCitation } = await import('@/mcp-server/tools/definitions/lookup-citation.tool.js');
  expectJsonResult(
    await runToolContract(lookupCitation, { citations: ['🈩法', '🈩法第⑩条', '一法第⑩条'] }),
    {
      results: [
        { found: true, matched_form: 'law_title', law: { law_id: compatibilityTitleId } },
        { found: true, law: { law_id: compatibilityTitleId }, provision: '第⑩条' },
        { found: true, law: { law_id: normalizedTitleId }, provision: '第⑩条' },
      ],
    },
  );
});

it('resolves copied law numbers as selectors and through the amending-Act fallback', async () => {
  const { lookupCitation } = await import('@/mcp-server/tools/definitions/lookup-citation.tool.js');
  const numbers = [
    '平成15年 法律第57号',
    '平成⼗五年法律第五⼗七号',
    '平成⑮年 ⑤月 ㉚日 法律第57号',
  ];
  const copiedAmendment = '令 和⑧年　法律 第𝟞⓪号';
  const misses = ['平成⑮年 ⑤月 ㉙日 法律第57号', '令和元年四月三十日 法律第一号'];
  expectJsonResult(
    await runToolContract(lookupCitation, { citations: [...numbers, copiedAmendment, ...misses] }),
    {
      results: [
        ...numbers.map((citation) => ({
          citation,
          found: true,
          matched_form: 'law_num',
          law: { law_id: actId, law_num: actNumber },
        })),
        {
          citation: copiedAmendment,
          found: false,
          amending_act: { amendment_law_id: amendmentId },
        },
        ...misses.map((citation) => ({ citation, found: false })),
      ],
    },
  );
});
