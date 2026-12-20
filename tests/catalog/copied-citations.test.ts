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
const copyrightId = '345AC0000000048';
const personnelRuleId = '504RJNJ02015000';
const civilLaw = wireLaw(civilId, 'Act', '民法');
const civil = {
  ...civilLaw,
  law_info: { ...civilLaw.law_info, law_num: '明治二十九年法律第八十九号' },
};
const copyrightLaw = wireLaw(copyrightId, 'Act', '著作権法');
const copyright = {
  ...copyrightLaw,
  law_info: {
    ...copyrightLaw.law_info,
    law_num: '昭和四十五年法律第四十八号',
    law_num_era: 'Showa',
    law_num_year: 45,
    law_num_type: 'Act',
    promulgation_date: '1970-05-06',
  },
};
const personnelRuleLaw = wireLaw(
  personnelRuleId,
  'Rule',
  '人事院規則二―一五（人事院の職員に対する個人情報の取扱いに係る権限又は事務の委任）',
);
const personnelRule = {
  ...personnelRuleLaw,
  law_info: {
    ...personnelRuleLaw.law_info,
    law_num: '令和四年人事院規則二―一五',
    law_num_era: 'Reiwa',
    law_num_year: 4,
    law_num_type: 'Rule',
  },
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
  revision_info: {
    ...personalInformationLaw.revision_info,
    abbrev: '個人情報保護法',
  },
};
const amendment = {
  ...civil,
  revision_info: {
    ...civil.revision_info,
    amendment_law_id: amendmentId,
    amendment_law_num: '令和八年法律第六十号',
    amendment_law_title: '労働者災害補償保険法等の一部を改正する法律',
  },
};

beforeEach(() => {
  vi.resetModules();
  stubFetch((url) => {
    expect(url.pathname).toBe('/api/2/laws');
    const amend = url.searchParams.get('amendment_law_id');
    const laws = amend
      ? amend === amendmentId
        ? [amendment]
        : []
      : [
          civil,
          personalInformation,
          copyright,
          personnelRule,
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

it('resolves parenthesized law-number citations with title agreement, conflict detection, renamed-law notice, and amending-Act confirmation (#54)', async () => {
  const { lookupCitation } = await import('@/mcp-server/tools/definitions/lookup-citation.tool.js');
  const citations = [
    '個人情報の保護に関する法律（平成15年法律第57号）第27条第1項',
    '個人情報保護法(平成15年法律第57号)第27条第1項ただし書',
    '著作権法（昭和45年法律第48号）',
    '著作権法(昭和45年法律第48号)',
    '著作権法（平成15年法律第57号）',
    '旧個人情報保護法（平成15年法律第57号）第27条',
    '労働者災害補償保険法等の一部を改正する法律（令和8年法律第60号）',
    '労働者災害補償保険法等の一部を改正する法律(令和8年法律第60号)',
    '著作権法（令和8年法律第60号）',
    '旧改正法案（令和8年法律第60号）',
    '人事院規則二―一五（人事院の職員に対する個人情報の取扱いに係る権限又は事務の委任）',
    '個人情報の保護に関する法律（以下「法」という。）',
    '労働者災害補償保険法等の一部を改正する法律（令和8年法律第60号）附則第1条',
  ];
  const res = await runToolContract(lookupCitation, { citations });
  expectJsonResult(res, {
    results: [
      {
        citation: citations[0],
        found: true,
        matched_form: 'law_num',
        law: { law_id: actId },
        address: { scope: 'main', article: '27', paragraph: 1 },
        provision: '第27条第1項',
      },
      {
        citation: citations[1],
        found: true,
        matched_form: 'law_num',
        law: { law_id: actId },
        address: { scope: 'main', article: '27', paragraph: 1 },
        provision: '第27条第1項',
        qualifier: 'ただし書',
      },
      {
        citation: citations[2],
        found: true,
        matched_form: 'law_num',
        law: { law_id: copyrightId },
      },
      {
        citation: citations[3],
        found: true,
        matched_form: 'law_num',
        law: { law_id: copyrightId },
      },
      {
        citation: citations[4],
        found: false,
        guidance: expect.stringMatching(/著作権法.*個人情報の保護に関する法律/u),
      },
      {
        citation: citations[5],
        found: true,
        matched_form: 'law_num',
        law: { law_id: actId },
        address: { scope: 'main', article: '27' },
        provision: '第27条',
        notice: expect.stringContaining('個人情報の保護に関する法律'),
      },
      {
        citation: citations[6],
        found: false,
        amending_act: { amendment_law_id: amendmentId },
      },
      {
        citation: citations[7],
        found: false,
        amending_act: { amendment_law_id: amendmentId },
      },
      {
        citation: citations[8],
        found: false,
        guidance: expect.stringMatching(/著作権法.*労働者災害補償保険法等の一部を改正する法律/u),
      },
      {
        citation: citations[9],
        found: false,
        amending_act: { amendment_law_id: amendmentId },
        notice: expect.stringContaining('労働者災害補償保険法等の一部を改正する法律'),
      },
      {
        citation: citations[10],
        found: true,
        matched_form: 'law_title',
        law: { law_id: personnelRuleId },
      },
      {
        citation: citations[11],
        found: false,
      },
      {
        citation: citations[12],
        found: false,
      },
    ],
  });
  const parsed = lookupCitation.output.parse(res.structuredContent).results;
  expect(parsed[4]).not.toHaveProperty('law');
  expect(parsed[8]).not.toHaveProperty('amending_act');
  expect(parsed[12]).not.toHaveProperty('amending_act');
  expect(parsed[0]).not.toHaveProperty('notice');
  expect(parsed[6]).not.toHaveProperty('notice');
});

it('handles pathological nested parentheses linearly without backtracking (#54)', async () => {
  const { splitParenthesizedLawNumber } = await import('@/services/catalog/law-number.js');
  const pathological = `${'（'.repeat(10_000)}平成15年法律第57号${'）'.repeat(10_000)}`;
  const start = performance.now();
  expect(splitParenthesizedLawNumber(pathological)).toBeUndefined();
  expect(performance.now() - start).toBeLessThan(100);
});

it('preserves transition-year ambiguity and shares amending-Act probe cache and budget for parenthesized citations (#50, #54)', async () => {
  const heisei31 = {
    ...wireLaw('431AC0000000001', 'Act', '平成最後法'),
    law_info: {
      ...wireLaw('431AC0000000001', 'Act', '平成最後法').law_info,
      law_num: '平成三十一年法律第一号',
      law_num_era: 'Heisei',
      law_num_year: 31,
      law_num_type: 'Act',
      promulgation_date: '2019-02-01',
    },
  };
  const reiwa1 = {
    ...wireLaw('501AC0000000001', 'Act', '令和最初法'),
    law_info: {
      ...wireLaw('501AC0000000001', 'Act', '令和最初法').law_info,
      law_num: '令和元年法律第一号',
      law_num_era: 'Reiwa',
      law_num_year: 1,
      law_num_type: 'Act',
      promulgation_date: '2019-05-10',
    },
  };
  const probes: string[] = [];
  stubFetch((url) => {
    const amend = url.searchParams.get('amendment_law_id');
    if (amend) {
      probes.push(amend);
      if (amend === '508AC0000000099') return new Response(null, { status: 503 });
      return Response.json({
        laws: amend === amendmentId ? [amendment] : [],
        count: amend === amendmentId ? 1 : 0,
        total_count: amend === amendmentId ? 1 : 0,
      });
    }
    return Response.json({
      laws: [civil, copyright, heisei31, reiwa1],
      count: 4,
      total_count: 4,
    });
  });

  const { lookupCitation } = await import('@/mcp-server/tools/definitions/lookup-citation.tool.js');
  const res = await runToolContract(lookupCitation, {
    citations: [
      '平成最後法（2019年法律第1号）',
      '労働者災害補償保険法等の一部を改正する法律（令和8年法律第60号）',
      '令和8年法律第60号',
      '何かの改正法（令和8年法律第99号）',
    ],
  });
  expectJsonResult(res, {
    results: [
      {
        found: false,
        ambiguous: true,
        candidates: [{ law_id: '431AC0000000001' }, { law_id: '501AC0000000001' }],
      },
      { found: false, amending_act: { amendment_law_id: amendmentId } },
      { found: false, amending_act: { amendment_law_id: amendmentId } },
      {
        found: false,
        guidance: 'e-Gov could not complete amending Act confirmation. Retry this citation.',
      },
    ],
  });
  // Bare and parenthesized citations for 令和8年法律第60号 shared a single probe.
  expect(probes.filter((id) => id === amendmentId)).toHaveLength(1);
});
