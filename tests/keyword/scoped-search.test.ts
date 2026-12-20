/**
 * @fileoverview Revision-scoped search and provision replay at the e-Gov boundary.
 * @module tests/keyword/scoped-search.test
 */
import { Buffer } from 'node:buffer';
import type { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, expect, it, vi } from 'vitest';
import { getLaw } from '@/mcp-server/tools/definitions/get-law.tool.js';
import { getProvision } from '@/mcp-server/tools/definitions/get-provision.tool.js';
import { searchText } from '@/mcp-server/tools/definitions/search-text.tool.js';
import {
  actId,
  expectError,
  expectJsonResult,
  revisionId,
  stubFetch,
  wireLaw,
} from './fixtures.js';

const pinned = revisionId(actId);
const older = revisionId(actId, '20170530');
const notFound = '123AC0000000001';
const current = wireLaw(actId, 'Act', '個人情報保護法');
const historyNotice = `Could not verify upcoming revisions for ${actId}. Retry with jplaw_list_revisions using this law ID.`;
const main = 'LawBody[1]/MainProvision[1]/Chapter[1]/Section[1]';

function paragraph(number: number, content: string) {
  return `<Paragraph Num="${number}"><ParagraphNum/>${content}</Paragraph>`;
}

function sentence(text: string) {
  return `<ParagraphSentence><Sentence>${text}</Sentence></ParagraphSentence>`;
}

function article(number: number, label: string, paragraphs: string) {
  return `<Article Num="${number}"><ArticleTitle>${label}</ArticleTitle>${paragraphs}</Article>`;
}

function wireText(lawBody: string, revision = pinned) {
  return {
    ...current,
    revision_info: { ...current.revision_info, law_revision_id: revision },
    law_full_text: Buffer.from(
      `<Law LawId="${actId}"><LawNum>${current.law_info.law_num}</LawNum><LawBody>${lawBody}</LawBody></Law>`,
    ).toString('base64'),
  };
}

const lead = '前'.repeat(150);
const term = '𠮷野';
const definition = article(
  16,
  '第十六条',
  paragraph(
    5,
    sentence(`${lead}<Ruby>𠮷<Rt>よし</Rt></Ruby>野`) +
      '<Item Num="1"><ItemTitle>一</ItemTitle><ItemSentence><Sentence>本則</Sentence></ItemSentence><Subitem1 Num="1"><Subitem1Title>イ</Subitem1Title><Subitem1Sentence><Sentence>給付知識</Sentence></Subitem1Sentence></Subitem1></Item>' +
      `<AmendProvision><NewProvision>${article(99, '第九十九条', paragraph(1, sentence('引用だけ')))}</NewProvision></AmendProvision>`,
  ) + paragraph(6, sentence(`${term}<QuoteStruct><Sentence>引用だけ</Sentence></QuoteStruct>`)),
);
const body =
  '<TOC><TOCLabel>引用だけ</TOCLabel></TOC>' +
  `<MainProvision><Chapter Num="1"><ChapterTitle>第一章</ChapterTitle><Section Num="1"><SectionTitle>第一節</SectionTitle>${definition}</Section></Chapter></MainProvision>` +
  `<SupplProvision AmendLawNum="令和八年法律第一号"><SupplProvisionLabel>附則</SupplProvisionLabel>${article(1, '第一条', paragraph(1, sentence('別の文言')))}</SupplProvision>` +
  `<SupplProvision><SupplProvisionLabel>附則</SupplProvisionLabel>${article(1, '第一条', paragraph(1, sentence(`${term} 本則`)))}</SupplProvision>`;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('pages unique operative paragraphs and reopens the returned structured address', async () => {
  const seen: URL[] = [];
  const fetchMock = stubFetch((url) => {
    seen.push(url);
    if (url.pathname === `/api/2/law_revisions/${actId}`) {
      return Response.json({ law_info: current.law_info, revisions: [current.revision_info] });
    }
    return Response.json(wireText(body));
  });
  const first = await runToolContract(searchText, {
    law: actId,
    keyword: `${term} 本則`,
    limit: 1,
  });
  expect(seen.map((url) => url.pathname)).toEqual([`/api/2/law_data/${actId}`]);
  expectJsonResult(first, {
    groups: [],
    count: 1,
    truncated: true,
    next_offset: 1,
    scoped: {
      found: true,
      revision: { law_revision_id: pinned },
      total_count: 2,
      matches: [
        {
          selector: `${main}/Article[1]/Paragraph[1]`,
          label: '第十六条第五項',
          address: { article: '16', paragraph: 5 },
          excerpt: `${lead}${term}\n本則\n給付知識`,
          highlights: [
            { start: 150, end: 152 },
            { start: 153, end: 155 },
          ],
        },
      ],
    },
  });
  expect(first.structuredContent).not.toHaveProperty('upstream_total_count');
  const scope = searchText.output.parse(first.structuredContent).scoped;
  if (!scope?.found || !scope.matches[0]?.address) throw new Error('Expected an addressed match');
  const opened = await runToolContract(getProvision, {
    law_revision_id: scope.revision.law_revision_id,
    provisions: [scope.matches[0].address],
  });
  expectJsonResult(opened, {
    provisions: [{ status: 'found', selector: `${main}/Article[1]/Paragraph[1]` }],
  });
  const resumed = await runToolContract(searchText, {
    law_revision_id: pinned,
    keyword: `${term} 本則`,
    offset: 1,
    limit: 1,
  });
  expectJsonResult(resumed, {
    count: 1,
    truncated: false,
    next_offset: null,
    scoped: {
      matches: [
        { label: '附則第一条第一項', address: { article: '1', paragraph: 1, supplement: 2 } },
      ],
    },
  });
  expect(fetchMock).toHaveBeenCalledTimes(4);
  expect(seen.map((url) => url.pathname)).toEqual([
    `/api/2/law_data/${actId}`,
    `/api/2/law_data/${pinned}`,
    `/api/2/law_revisions/${actId}`,
    `/api/2/law_data/${pinned}`,
  ]);
});

it('does not warn about a deliberately pinned PreviousEnforced revision', async () => {
  const previous = revisionId(actId, '20240401');
  const data = wireText(body, previous);
  data.revision_info.current_revision_status = 'PreviousEnforced';
  stubFetch(() => Response.json(data));
  expectJsonResult(
    await runToolContract(searchText, { law_revision_id: previous, keyword: term }),
    {
      notices: [],
      scoped: { revision: { current_revision_status: 'PreviousEnforced' } },
    },
  );
});

it('uses the dated revision and keeps version metadata on zero matches', async () => {
  const fetchMock = stubFetch((url) => {
    expect(url.pathname).toBe(`/api/2/law_data/${actId}`);
    expect(url.searchParams.get('asof')).toBe('2019-04-01');
    return Response.json(
      wireText(
        `<MainProvision>${article(16, '第十六条', paragraph(1, sentence('当時の本文')))}</MainProvision>`,
        older,
      ),
    );
  });
  expectJsonResult(
    await runToolContract(searchText, { law: actId, asof: '2019-04-01', keyword: term }),
    {
      count: 0,
      truncated: false,
      next_offset: null,
      query: { law: actId, asof: '2019-04-01', keyword: term },
      scoped: {
        found: true,
        law: { law_id: actId },
        revision: { law_revision_id: older },
        total_count: 0,
        matches: [],
      },
    },
  );
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('keeps rejected version searches distinct from resolved empty pages', async () => {
  const fetchMock = stubFetch((url) => {
    expect(url.pathname).toBe(`/api/2/law_data/${notFound}`);
    return Response.json({ code: '404004', message: '法令なし' }, { status: 404 });
  });
  const result = await runToolContract(searchText, { law: notFound, keyword: term, limit: 1001 });
  expectJsonResult(result, {
    limit: 1000,
    notices: ['Requested limit 1001 reduced to 1000.'],
    groups: [],
    count: 0,
    next_offset: null,
    scoped: { found: false, guidance: expect.stringContaining('jplaw_list_revisions') },
  });
  expect(searchText.output.parse(result.structuredContent).scoped).not.toHaveProperty(
    'total_count',
  );
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('returns exact-title ambiguity without loading any revision', async () => {
  const first = '415AC0000000059';
  const second = '415AC0000000060';
  const fetchMock = stubFetch((url) => {
    expect(url.pathname).toBe('/api/2/laws');
    return Response.json({
      laws: [wireLaw(first, 'Act', '同名法'), wireLaw(second, 'Act', '同名法')],
      count: 2,
      total_count: 2,
      next_offset: null,
    });
  });
  const result = await runToolContract(searchText, { law: '同名法', keyword: term });
  expectJsonResult(result, {
    scoped: { found: false, candidates: [{ law_id: first }, { law_id: second }] },
  });
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('excludes TOC text, quoted content, and copied amendment provisions from hits', async () => {
  stubFetch(() => Response.json(wireText(body)));
  expectJsonResult(
    await runToolContract(searchText, { law_revision_id: pinned, keyword: '引用だけ' }),
    {
      count: 0,
      scoped: { found: true, total_count: 0, matches: [] },
    },
  );
});

it('caps scoped pages, retains an exact total, and leaves offsets past the end empty', async () => {
  const many = Array.from({ length: 1001 }, (_, i) =>
    paragraph(i + 1, sentence(`参加 ${i + 1}`)),
  ).join('');
  stubFetch(() =>
    Response.json(
      wireText(
        `<MainProvision>${article(1, '第一条', many)}</MainProvision>`,
        revisionId(actId, '20260401'),
      ),
    ),
  );
  const result = await runToolContract(searchText, { law: actId, keyword: '参加', limit: 1001 });
  expectJsonResult(result, {
    notices: ['Requested limit 1001 reduced to 1000.'],
    limit: 1000,
    count: 1000,
    next_offset: 1000,
    scoped: { found: true, total_count: 1001 },
  });
  const scoped = searchText.output.parse(result.structuredContent).scoped;
  expect(scoped?.found && scoped.matches.at(-1)?.address).toEqual({
    article: '1',
    paragraph: 1000,
  });
  expectJsonResult(
    await runToolContract(searchText, { law: actId, keyword: '参加', offset: 1010 }),
    { count: 0, next_offset: null, scoped: { found: true, total_count: 1001, matches: [] } },
  );
});

it('uses the article address when the article has searchable text but no addressable paragraph', async () => {
  const fresh = revisionId(actId, '20260501');
  const source = article(18, '第十八条', `<Paragraph>${sentence('本文の加算')}</Paragraph>`);
  stubFetch(() => Response.json(wireText(`<MainProvision>${source}</MainProvision>`, fresh)));
  const result = await runToolContract(searchText, { law_revision_id: fresh, keyword: '加算' });
  expectJsonResult(result, {
    scoped: {
      total_count: 1,
      matches: [
        {
          selector: 'LawBody[1]/MainProvision[1]/Article[1]',
          label: '第十八条',
          address: { article: '18' },
        },
      ],
    },
  });
  const found = searchText.output.parse(result.structuredContent).scoped;
  if (!found?.found || !found.matches[0]) throw new Error('Expected a scoped match');
  expect(found.matches[0].address).toEqual({ article: '18' });
});

it('pages standalone paragraphs, captions, and inline list and table matches in source order', async () => {
  const fresh = revisionId(actId, '20260701');
  const root = 'LawBody[1]';
  const main = `${root}/MainProvision[1]`;
  const numbered = `${main}/Article[1]`;
  const fallback = `${main}/Article[2]`;
  const supplement = `${root}/SupplProvision[1]/Paragraph[1]`;
  const table =
    '<TableStruct><Table><TableRow><TableColumn>給付額の算定</TableColumn><TableColumn><Sentence>給付額の単位</Sentence></TableColumn></TableRow></Table></TableStruct>';
  const list =
    '<Item Num="1"><ItemSentence><Sentence>対象</Sentence></ItemSentence><List><ListSentence><Sentence>列記</Sentence></ListSentence><Sublist1><Sublist1Sentence><Sentence>分類</Sentence></Sublist1Sentence><Sublist2><Sublist2Sentence><Sentence>細分</Sentence></Sublist2Sentence><Sublist3><Sublist3Sentence><Column><Sentence>給付額の条件</Sentence></Column></Sublist3Sentence></Sublist3></Sublist2></Sublist1></List></Item>';
  const xml =
    `<MainProvision>${paragraph(1, sentence('給付額の原則'))}` +
    `<Article Num="1"><ArticleCaption>（給付額の制度）</ArticleCaption><ArticleTitle>第一条</ArticleTitle>${paragraph(1, sentence('本文') + table + list)}</Article>` +
    '<Article Num="2"><ArticleCaption>（給付額の特例）</ArticleCaption><ArticleTitle>第二条</ArticleTitle><Paragraph><ParagraphSentence><Sentence>給付額の計算</Sentence></ParagraphSentence></Paragraph></Article></MainProvision>' +
    `<SupplProvision AmendLawNum="令和八年法律第一号">${paragraph(1, sentence('給付額の経過措置'))}</SupplProvision>` +
    '<AppdxTable><TableStruct><Table><TableRow><TableColumn>給付額の別表</TableColumn></TableRow></Table></TableStruct></AppdxTable>';
  const seen: URL[] = [];
  stubFetch((url) => {
    seen.push(url);
    if (url.pathname === `/api/2/law_revisions/${actId}`) {
      return Response.json({ law_info: current.law_info, revisions: [current.revision_info] });
    }
    return Response.json(wireText(xml, fresh));
  });
  const query = { law_revision_id: fresh, keyword: '給付額', limit: 2 };
  const first = await runToolContract(searchText, query);
  expect(seen.every((url) => !url.pathname.startsWith('/api/2/law_revisions/'))).toBe(true);
  expectJsonResult(first, {
    next_offset: 2,
    scoped: {
      total_count: 5,
      matches: [
        { selector: `${main}/Paragraph[1]`, label: '本則第一項' },
        { selector: numbered, address: { article: '1' }, excerpt: '（給付額の制度）' },
      ],
    },
  });
  expect(first.structuredContent).not.toHaveProperty('scoped.matches.0.address');
  const middle = await runToolContract(searchText, { ...query, offset: 2 });
  expectJsonResult(middle, {
    next_offset: 4,
    scoped: {
      total_count: 5,
      matches: [
        {
          selector: `${numbered}/Paragraph[1]`,
          address: { article: '1', paragraph: 1 },
          excerpt: '本文\n給付額の算定\n給付額の単位\n対象\n列記\n分類\n細分\n給付額の条件',
          highlights: [
            { start: 3, end: 6 },
            { start: 10, end: 13 },
            { start: 29, end: 32 },
          ],
        },
        {
          selector: fallback,
          address: { article: '2' },
          excerpt: '（給付額の特例）\n給付額の計算',
        },
      ],
    },
  });
  const last = await runToolContract(searchText, { ...query, offset: 4 });
  expectJsonResult(last, {
    next_offset: null,
    scoped: { total_count: 5, matches: [{ selector: supplement, label: '附則第一項' }] },
  });
  expect(last.structuredContent).not.toHaveProperty('scoped.matches.0.address');
  for (const page of [first, last]) {
    const scope = searchText.output.parse(page.structuredContent).scoped;
    if (!scope?.found || !scope.matches[0]) throw new Error('Expected a scoped result');
    const reopened = await runToolContract(getLaw, {
      law_revision_id: scope.revision.law_revision_id,
      part: scope.matches[0].selector,
    });
    expectJsonResult(
      reopened,
      {
        found: true,
        units: [
          { selector: scope.matches[0].selector, markdown: expect.stringContaining('給付額') },
        ],
      },
      historyNotice,
    );
  }
  for (const [keyword, total_count] of [
    ['算定 条件', 1],
    ['制度 算定', 0],
    ['別表', 0],
  ] as const)
    expectJsonResult(await runToolContract(searchText, { ...query, keyword }), {
      scoped: { total_count },
    });
});

it('clips by code points around the first match and highlights the excerpt itself', async () => {
  const long = `${'𠮷'.repeat(400)}重要な給付${'𠮷'.repeat(400)}`;
  const fresh = revisionId(actId, '20260601');
  stubFetch(() =>
    Response.json(
      wireText(
        `<MainProvision>${article(1, '第一条', paragraph(1, sentence(long)))}</MainProvision>`,
        fresh,
      ),
    ),
  );
  expectJsonResult(
    await runToolContract(searchText, { law_revision_id: fresh, keyword: '重要 給付' }),
    {
      scoped: {
        matches: [
          {
            excerpt: `${'𠮷'.repeat(120)}重要な給付${'𠮷'.repeat(115)}`,
            highlights: [
              { start: 120, end: 122 },
              { start: 123, end: 125 },
            ],
          },
        ],
      },
    },
  );
});

it('indexes paragraph captions with their own body and replays both paragraph kinds', async () => {
  const fresh = revisionId(actId, '20260801');
  const caption = '<ParagraphCaption>（𠮷野の特例）</ParagraphCaption>';
  const xml =
    `<MainProvision><Chapter Num="1">${article(1, '第一条', paragraph(1, caption + sentence('給付')))}</Chapter></MainProvision>` +
    `<SupplProvision AmendLawNum="令和八年法律第一号">${paragraph(2, caption + sentence('給付'))}</SupplProvision>`;
  stubFetch((url) =>
    url.pathname.startsWith('/api/2/law_revisions/')
      ? Response.json({ law_info: current.law_info, revisions: [current.revision_info] })
      : Response.json(wireText(xml, fresh)),
  );
  const query = { law_revision_id: fresh, keyword: '𠮷野 給付', limit: 1 };
  const mainSelector = 'LawBody[1]/MainProvision[1]/Chapter[1]/Article[1]/Paragraph[1]';
  const supplementSelector = 'LawBody[1]/SupplProvision[1]/Paragraph[1]';
  const match = {
    excerpt: '（𠮷野の特例）\n給付',
    highlights: [
      { start: 1, end: 3 },
      { start: 8, end: 10 },
    ],
  };
  expectJsonResult(await runToolContract(searchText, query), {
    next_offset: 1,
    scoped: {
      total_count: 2,
      matches: [{ ...match, selector: mainSelector, address: { article: '1', paragraph: 1 } }],
    },
  });
  const second = await runToolContract(searchText, { ...query, offset: 1 });
  expectJsonResult(second, {
    next_offset: null,
    scoped: { total_count: 2, matches: [{ ...match, selector: supplementSelector }] },
  });
  expect(second.structuredContent).not.toHaveProperty('scoped.matches.0.address');
  for (const part of [mainSelector, supplementSelector]) {
    expectJsonResult(
      await runToolContract(getLaw, { law_revision_id: fresh, part }),
      {
        found: true,
        units: [{ selector: part, markdown: expect.stringContaining('（𠮷野の特例）') }],
      },
      historyNotice,
    );
  }
});

it('distinguishes a scoped miss from a past-end page with available matches', async () => {
  const fresh = revisionId(actId, '20260901');
  stubFetch(() =>
    Response.json(
      wireText(`<MainProvision>${paragraph(1, sentence('給付'))}</MainProvision>`, fresh),
    ),
  );
  const query = { law_revision_id: fresh, offset: 1 };
  expectJsonResult(await runToolContract(searchText, { ...query, keyword: '不明' }), {
    scoped: { total_count: 0, matches: [] },
    next_offset: null,
    notices: ['No provisions match all terms in this revision.'],
  });
  expectJsonResult(await runToolContract(searchText, { ...query, keyword: '給付' }), {
    scoped: { total_count: 1, matches: [] },
    next_offset: null,
    notices: ['Restart at offset zero to read available matches.'],
  });
});

it.each([
  [
    { law: actId, keyword: '保険|年金' },
    'invalid_scoped_keyword_syntax',
    'Use literal terms separated by whitespace',
  ],
  [
    { law: actId, keyword: '保険', sections: ['mainprovision'] },
    'scoped_search_filters',
    'Remove sections, law_types and categories',
  ],
  [
    { law: actId, keyword: '保険', law_types: ['Act'] },
    'scoped_search_filters',
    'Remove sections, law_types and categories',
  ],
  [
    { law_revision_id: pinned, keyword: '保険', categories: ['024'] },
    'scoped_search_filters',
    'Remove sections, law_types and categories',
  ],
  [
    { law_revision_id: pinned, keyword: '保険', asof: '2019-04-01' },
    'conflicting_revision',
    'Supply one version selector',
  ],
  [
    { law: notFound, law_revision_id: pinned, keyword: '保険' },
    'conflicting_revision',
    'Supply one version selector',
  ],
  [
    { law: actId, keyword: '保険', asof: '2017-03-31' },
    'asof_before_coverage',
    'earliest supported date',
  ],
] satisfies [z.input<typeof searchText.input>, string, string][])(
  'applies scoped validation and recovery to %o before fetching',
  async (input, reason, hint) => {
    const fetchMock = stubFetch(() => {
      throw new Error('Unexpected fetch');
    });
    const result = await runToolContract(searchText, input);
    expectError(result, JsonRpcErrorCode.ValidationError, hint);
    expect(result.structuredContent).toMatchObject({
      error: { data: { reason, recovery: { hint: expect.stringContaining(hint) } } },
    });
    expect(fetchMock).not.toHaveBeenCalled();
  },
);

it('exposes e-Gov query rejections through the existing declared recovery', async () => {
  stubFetch(() => Response.json({ code: '400099', message: '無効' }, { status: 400 }));
  const result = await runToolContract(searchText, { law: actId, keyword: term });
  expectError(result, JsonRpcErrorCode.InvalidParams, '400099');
  expect(result.structuredContent).toMatchObject({
    error: {
      data: {
        reason: 'upstream_rejected_query',
        recovery: { hint: expect.stringContaining('upstream_errors') },
      },
    },
  });
});

it('folds ASCII width and case in scoped search while preserving original excerpts, highlight offsets, and non-ASCII matching (#51)', async () => {
  const fresh = revisionId(actId, '20261001');
  const xml =
    `<MainProvision>` +
    article(1, '第一条', paragraph(1, sentence('𠮷野のＤＮＡ鑑定及び２０２５年mm基準（ｲﾛﾊ）'))) +
    `</MainProvision>`;
  stubFetch(() => Response.json(wireText(xml, fresh)));

  for (const keyword of ['DNA', 'dna', 'ｄｎａ', 'ＤＮＡ']) {
    expectJsonResult(await runToolContract(searchText, { law_revision_id: fresh, keyword }), {
      count: 1,
      scoped: {
        found: true,
        total_count: 1,
        matches: [
          {
            excerpt: '𠮷野のＤＮＡ鑑定及び２０２５年mm基準（ｲﾛﾊ）',
            highlights: [{ start: 3, end: 6 }],
          },
        ],
      },
    });
  }

  // Multi-term AND across mixed widths/cases + deduplicated equivalent terms
  expectJsonResult(
    await runToolContract(searchText, {
      law_revision_id: fresh,
      keyword: 'dna ＤＮＡ 2025 ＭＭ',
    }),
    {
      count: 1,
      scoped: {
        found: true,
        total_count: 1,
        matches: [
          {
            excerpt: '𠮷野のＤＮＡ鑑定及び２０２５年mm基準（ｲﾛﾊ）',
            highlights: [
              { start: 3, end: 6 },
              { start: 10, end: 14 },
              { start: 15, end: 17 },
            ],
          },
        ],
      },
    },
  );

  // Non-goal: half-width katakana is NOT folded to full-width katakana
  expectJsonResult(
    await runToolContract(searchText, { law_revision_id: fresh, keyword: 'イロハ' }),
    {
      count: 0,
      scoped: { found: true, total_count: 0, matches: [] },
    },
  );
  expectJsonResult(await runToolContract(searchText, { law_revision_id: fresh, keyword: 'ｲﾛﾊ' }), {
    count: 1,
    scoped: { found: true, total_count: 1 },
  });
});
