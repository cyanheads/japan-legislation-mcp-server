/**
 * @fileoverview Outline and text view contracts at the e-Gov HTTP boundary.
 * @module tests/law/get-law-outline.test
 */
import { Buffer } from 'node:buffer';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { getLaw } from '@/mcp-server/tools/definitions/get-law.tool.js';
import {
  expectError,
  expectJsonResult,
  revisionId,
  stubFetch,
  wireLaw,
} from '../keyword/fixtures.js';

const lawId = '501AC0000000011';
const revision = revisionId(lawId);
const query = { law_revision_id: revision };
const root = 'LawBody[1]';
const main = `${root}/MainProvision[1]`;
const part = `${main}/Part[1]`;
const chapter = `${part}/Chapter[1]`;
const section = `${chapter}/Section[1]`;
const article = `${section}/Article[1]`;
const body = `
<TOC><TOCPart><PartTitle>第三編　債権</PartTitle><TOCChapter><ChapterTitle>第二章　契約</ChapterTitle><ArticleRange>（第一条―第二条）</ArticleRange><TOCSection><SectionTitle>第二節　目次のみ</SectionTitle></TOCSection><TOCArticle><ArticleTitle>第九十九条</ArticleTitle></TOCArticle></TOCChapter></TOCPart></TOC>
<Preamble><Paragraph Num="1"><ParagraphSentence><Sentence>前文。</Sentence></ParagraphSentence></Paragraph></Preamble>
<MainProvision><Part Num="3"><PartTitle>第三編　債権</PartTitle><Chapter Num="2"><ChapterTitle>第二章　契約</ChapterTitle>
<Section Num="1"><SectionTitle>第一節　総則</SectionTitle><Article Num="1"><ArticleCaption>（契約の成立）</ArticleCaption><ArticleTitle>第一条</ArticleTitle><Paragraph Num="1"><ParagraphSentence><Sentence>契約本文。</Sentence></ParagraphSentence></Paragraph></Article></Section>
<Article Num="2"><ArticleTitle>第二条</ArticleTitle></Article></Chapter></Part><Part Num="4"><PartTitle>第四編　親族</PartTitle><Chapter Num="2"><ChapterTitle>第二章　婚姻</ChapterTitle></Chapter></Part></MainProvision>
<SupplProvision><SupplProvisionLabel>附則</SupplProvisionLabel><Paragraph Num="1"><ParagraphSentence><Sentence>制定附則。</Sentence></ParagraphSentence></Paragraph></SupplProvision>
<SupplProvision AmendLawNum="令和八年法律第一号"><SupplProvisionLabel>附則</SupplProvisionLabel><Paragraph Num="1"><ParagraphSentence><Sentence>改正附則。</Sentence></ParagraphSentence></Paragraph></SupplProvision>
<AppdxTable><AppdxTableTitle>別表</AppdxTableTitle></AppdxTable>
`;

let law: typeof getLaw;

function stubLawBody(body: string, malformedHistory = false) {
  const metadata = wireLaw(lawId, 'Act', '新制度法');
  stubFetch((url) => {
    if (url.pathname === `/api/2/law_revisions/${lawId}`) {
      if (malformedHistory) return Response.json({});
      return Response.json({
        law_info: metadata.law_info,
        revisions: [metadata.revision_info],
      });
    }
    return Response.json({
      ...metadata,
      law_full_text: Buffer.from(
        `<Law><LawNum>${metadata.law_info.law_num}</LawNum><LawBody>${body}</LawBody></Law>`,
      ).toString('base64'),
    });
  });
}

beforeEach(async () => {
  vi.resetModules();
  ({ getLaw: law } = await import('@/mcp-server/tools/definitions/get-law.tool.js'));
  stubLawBody(body);
});

afterEach(() => vi.unstubAllGlobals());

it('defaults to a full outline without a part and text with a part', async () => {
  expectJsonResult(await runToolContract(law, query), {
    view: 'outline',
    selection: { include_amendment_suppl: true, offset: 0, limit: 25 },
    outline: expect.arrayContaining([
      {
        selector: article,
        kind: 'Article',
        caption: '（契約の成立）',
        label: '第一条',
        ancestors: [root, main, part, chapter, section],
      },
      {
        selector: `${root}/SupplProvision[2]/Paragraph[1]`,
        kind: 'Paragraph',
        label: '1',
        ancestors: [root, `${root}/SupplProvision[2]`],
      },
    ]),
    next_offset: null,
  });
  expectJsonResult(await runToolContract(law, { ...query, part: article }), {
    view: 'text',
    selection: { selector: article, include_amendment_suppl: false },
    units: [{ selector: article, markdown: expect.stringContaining('契約本文。') }],
  });
});

it.each(['outline', 'text'] as const)(
  'caps %s entries and preserves a history warning',
  async (view) => {
    // Force the main provision past the text split threshold while keeping each article intact.
    const articles = Array.from(
      { length: 151 },
      (_, i) =>
        `<Article Num="${i + 1}"><ArticleTitle>第${i + 1}条</ArticleTitle><Paragraph Num="1"><ParagraphSentence><Sentence>${'本文。'.repeat(30)}</Sentence></ParagraphSentence></Paragraph></Article>`,
    ).join('');
    stubLawBody(`<MainProvision>${articles}</MainProvision>`, true);
    const request = { ...query, view, limit: 1000, part: '本則' };
    const notice = `Requested limit 1000 reduced to 150. Could not verify upcoming revisions for ${lawId}. Retry with jplaw_list_revisions using this law ID.`;
    expectJsonResult(
      await runToolContract(law, request),
      {
        count: 150,
        total_count: 151,
        next_offset: 150,
        selection: { limit: 150 },
      },
      notice,
    );
    expectJsonResult(
      await runToolContract(law, { ...request, offset: 150 }),
      {
        count: 1,
        total_count: 151,
        next_offset: null,
        selection: { limit: 150 },
      },
      notice,
    );
  },
);

it.each([0, 5])(
  'explains an empty outline without recommending a restart at %i',
  async (offset) => {
    const selected = { ...query, part: article, view: 'outline', offset } as const;
    for (const outline of ['headings', 'full'] as const) {
      const result = await runToolContract(law, { ...selected, outline });
      expectJsonResult(result, {
        total_count: 0,
        outline: [],
        guidance: expect.stringContaining('text'),
      });
      const { guidance } = law.output.parse(result.structuredContent);
      expect(guidance?.includes('full')).toBe(outline === 'headings');
      expect(guidance).not.toContain('offset');
    }
  },
);

it('keeps an empty resolved text selection free of outline and restart hints', async () => {
  stubLawBody('<MainProvision/>');
  const result = await runToolContract(law, { ...query, part: '本則', offset: 5 });
  expectJsonResult(result, { found: true, view: 'text', units: [], total_count: 0 });
  expect(result.structuredContent).not.toHaveProperty('guidance');
});

it('keeps headings in document order and applies the filter before paging', async () => {
  const toc = `${root}/TOC[1]`;
  const original = `${root}/SupplProvision[1]`;
  const amended = `${root}/SupplProvision[2]`;
  const headings = { ...query, outline: 'headings', limit: 8 } as const;
  expectJsonResult(await runToolContract(law, headings), {
    view: 'outline',
    selection: { outline: 'headings', include_amendment_suppl: true, limit: 8 },
    revision: { law_revision_id: revision, updated: '2026-01-01T00:00:00+09:00' },
    count: 8,
    total_count: 12,
    truncated: true,
    next_offset: 8,
    outline: [
      { selector: toc },
      { selector: `${toc}/TOCPart[1]/TOCChapter[1]/TOCSection[1]`, kind: 'TOCSection' },
      { selector: `${root}/Preamble[1]` },
      { selector: main },
      { selector: part },
      { selector: chapter, article_range: '（第一条―第二条）' },
      { selector: section },
      { selector: `${main}/Part[2]` },
    ],
  });
  expectJsonResult(await runToolContract(law, { ...headings, offset: 8 }), {
    revision: { law_revision_id: revision, updated: '2026-01-01T00:00:00+09:00' },
    count: 4,
    total_count: 12,
    truncated: false,
    next_offset: null,
    outline: [
      { selector: `${main}/Part[2]/Chapter[1]` },
      { selector: original },
      { selector: amended, amending_law_num: '令和八年法律第一号' },
      { selector: `${root}/AppdxTable[1]` },
    ],
  });
});

it('pages strict descendants of a resolved part with the same canonical selector', async () => {
  const selected = {
    ...query,
    part: '第三編第二章',
    view: 'outline',
    outline: 'full',
    limit: 2,
  } as const;
  expectJsonResult(await runToolContract(law, selected), {
    found: true,
    view: 'outline',
    selection: { part: '第三編第二章', selector: chapter, outline: 'full' },
    count: 2,
    total_count: 3,
    truncated: true,
    next_offset: 2,
    outline: [{ selector: section }, { selector: article, caption: '（契約の成立）' }],
  });
  expectJsonResult(await runToolContract(law, { ...selected, part: chapter, offset: 2 }), {
    selection: { selector: chapter },
    revision: { law_revision_id: revision },
    count: 1,
    total_count: 3,
    truncated: false,
    next_offset: null,
    outline: [{ selector: `${chapter}/Article[1]`, label: '第二条' }],
  });
  expectJsonResult(await runToolContract(law, { ...selected, outline: 'headings' }), {
    total_count: 1,
    next_offset: null,
    outline: [{ selector: section }],
  });
  expectJsonResult(await runToolContract(law, { ...selected, offset: 4 }), {
    total_count: 3,
    count: 0,
    next_offset: null,
    guidance: expect.stringContaining('offset zero'),
    outline: [],
  });
  expectJsonResult(await runToolContract(law, { ...selected, part: article }), {
    found: true,
    total_count: 0,
    count: 0,
    next_offset: null,
    outline: [],
  });
});

it('preserves missing, ambiguous and invalid selectors in outline mode', async () => {
  const outline = { ...query, view: 'outline' } as const;
  expectJsonResult(await runToolContract(law, { ...outline, part: '第二章' }), {
    found: false,
    candidate_selectors: [chapter, `${main}/Part[2]/Chapter[1]`],
    guidance: expect.stringContaining('choose a canonical selector'),
  });
  expectJsonResult(await runToolContract(law, { ...outline, part: '第五編第一章' }), {
    found: false,
    guidance: expect.stringContaining('choose a canonical selector'),
  });
  const hint = 'Call jplaw_get_law without part to get the available selectors.';
  const invalid = await runToolContract(law, { ...outline, part: 'LawBody[0]' });
  expectError(invalid, JsonRpcErrorCode.ValidationError, hint);
  expect(invalid.structuredContent).toMatchObject({
    error: { data: { reason: 'invalid_part', recovery: { hint } } },
  });
  expectError(
    await runToolContract(law, { ...outline, outline: 'compact' as never }),
    JsonRpcErrorCode.InvalidParams,
    'outline',
  );
});

it('treats an empty part as omitted and keeps a missing canonical selector distinct from malformed syntax', async () => {
  expectJsonResult(await runToolContract(law, { ...query, part: '  ' }), {
    found: true,
    view: 'outline',
  });
  const missing = await runToolContract(law, { ...query, part: 'LawBody[1]/TOC[2]' });
  expectJsonResult(missing, {
    found: false,
    guidance: expect.stringContaining('canonical selector'),
  });
  expect(missing.structuredContent).not.toHaveProperty('candidate_selectors');
});

it('opens root aliases from their element kinds even if the TOC is absent from the outline', async () => {
  stubLawBody(
    '<EnactStatement>ここに公布する。</EnactStatement><TOC><TOCLabel>目次</TOCLabel></TOC><MainProvision/>',
  );
  const outline = await runToolContract(law, query);
  expectJsonResult(outline, {
    total_count: 2,
    outline: [{ selector: `${root}/EnactStatement[1]` }, { selector: main }],
  });
  for (const [part, selector] of [
    ['本則', main],
    ['目次', `${root}/TOC[1]`],
    ['制定文', `${root}/EnactStatement[1]`],
  ] as const) {
    expectJsonResult(await runToolContract(law, { ...query, part }), {
      found: true,
      selection: { selector },
      units: part === '本則' ? [] : [{ selector }],
    });
    expectJsonResult(await runToolContract(law, { ...query, part, view: 'outline' }), {
      found: true,
      selection: { selector },
      outline: [],
    });
  }
});

it('distinguishes missing root aliases from same-kind ambiguity and replays offered selectors', async () => {
  stubLawBody(
    '<EnactStatement>最初。</EnactStatement><EnactStatement>次の文。</EnactStatement><MainProvision/>',
  );
  const missing = await runToolContract(law, { ...query, part: '目次' });
  expectJsonResult(missing, { found: false });
  expect(missing.structuredContent).not.toHaveProperty('candidate_selectors');
  const candidates = [`${root}/EnactStatement[1]`, `${root}/EnactStatement[2]`];
  expectJsonResult(await runToolContract(law, { ...query, part: '制定文' }), {
    found: false,
    candidate_selectors: candidates,
    guidance: expect.stringContaining('canonical selector'),
  });
  for (const part of candidates)
    expectJsonResult(await runToolContract(law, { ...query, part }), {
      found: true,
      units: [{ selector: part }],
    });
});

it('accepts equivalent appendix ordinals, preserves title suffixes, and reports ambiguity', async () => {
  stubLawBody(
    '<MainProvision/><AppdxTable><AppdxTableTitle>別表第一</AppdxTableTitle></AppdxTable><AppdxNote><AppdxNoteTitle>別記第十二の二（配置図）</AppdxNoteTitle></AppdxNote><AppdxStyle><AppdxStyleTitle>様式第二</AppdxStyleTitle></AppdxStyle><AppdxStyle><AppdxStyleTitle>様式第２</AppdxStyleTitle></AppdxStyle>',
  );
  for (const part of ['別表第1', '別表第１', '別表第一'])
    expectJsonResult(await runToolContract(law, { ...query, part }), {
      found: true,
      selection: { selector: `${root}/AppdxTable[1]` },
    });
  expectJsonResult(await runToolContract(law, { ...query, part: '別記第12の２（配置図）' }), {
    found: true,
    selection: { selector: `${root}/AppdxNote[1]` },
  });
  expectJsonResult(await runToolContract(law, { ...query, part: '別記第十二の二' }), {
    found: false,
  });
  expectJsonResult(await runToolContract(law, { ...query, part: '様式第二' }), {
    found: false,
    candidate_selectors: [`${root}/AppdxStyle[1]`, `${root}/AppdxStyle[2]`],
  });
});

it('reads the whole law for explicit text without a part and only applies outline mode to outlines', async () => {
  const text = await runToolContract(law, { ...query, part: '全部' });
  const explicitText = await runToolContract(law, { ...query, view: 'text', outline: 'headings' });
  expectJsonResult(explicitText, {
    view: 'text',
    selection: { selector: root, include_amendment_suppl: false },
    units: expect.any(Array),
  });
  expect(explicitText.structuredContent).toHaveProperty(
    'units',
    law.output.parse(text.structuredContent).units,
  );
});

it.each(['text', 'outline'] as const)(
  'reports the published number and both warnings in %s',
  async (view) => {
    const amending_law_num = '令和四年六月一七日法律第六八号';
    stubLawBody(body.replace('令和八年法律第一号', amending_law_num), true);
    const part = '令和4年1月1日法律第68号';
    const result = await runToolContract(law, { ...query, part, view });
    expectJsonResult(
      result,
      {
        found: true,
        selection: { part, selector: `${root}/SupplProvision[2]`, amending_law_num },
        view,
        count: 1,
      },
      `The supplied promulgation date is 2022-01-01. The selected supplement lists 2022-06-17. Could not verify upcoming revisions for ${lawId}. Retry with jplaw_list_revisions using this law ID.`,
    );
    expect(result.structuredContent).not.toHaveProperty('upcoming_revisions');
  },
);

it('carries the amendment number through descendants only within the selected supplement', async () => {
  const selector = `${root}/SupplProvision[2]`;
  for (const part of [
    selector,
    `${selector}/Paragraph[1]/ParagraphSentence[1]/Sentence[1]`,
    '令和8年5月1日法律第1号',
  ]) {
    expectJsonResult(await runToolContract(law, { ...query, part }), {
      selection: { amending_law_num: '令和八年法律第一号', include_amendment_suppl: true },
    });
  }
  for (const part of ['全部', '附則', main, `${root}/SupplProvision[1]/Paragraph[1]`]) {
    const result = await runToolContract(law, { ...query, part });
    expectJsonResult(result, { found: true });
    expect(result.structuredContent).not.toHaveProperty('selection.amending_law_num');
  }
});

it('selects amendment 附則 by amending law number across dated, undated, Arabic, Gregorian, double-era, Jinjiin, and verbatim forms', async () => {
  stubLawBody(`
<MainProvision><Article Num="1"><ArticleTitle>第一条</ArticleTitle><Paragraph Num="1"><ParagraphSentence><Sentence>本則。</Sentence></ParagraphSentence></Paragraph></Article></MainProvision>
<SupplProvision><SupplProvisionLabel>附則</SupplProvisionLabel><Paragraph Num="1"><ParagraphSentence><Sentence>制定附則。</Sentence></ParagraphSentence></Paragraph></SupplProvision>
<SupplProvision AmendLawNum="令和八年六月二四日法律第四五号"><SupplProvisionLabel>附則</SupplProvisionLabel><Article Num="1"><ArticleTitle>第一条</ArticleTitle><Paragraph Num="1"><ParagraphSentence><Sentence>令和八年改正経過措置。</Sentence></ParagraphSentence></Paragraph></Article></SupplProvision>
<SupplProvision AmendLawNum="平成一二年八月一四日　平成一三年厚生労働省令第二号"><SupplProvisionLabel>附則</SupplProvisionLabel><Paragraph Num="1"><ParagraphSentence><Sentence>中央省庁再編経過措置。</Sentence></ParagraphSentence></Paragraph></SupplProvision>
<SupplProvision AmendLawNum="平成一二年三月三一日人事院規則一―一―二"><SupplProvisionLabel>附則</SupplProvisionLabel><Paragraph Num="1"><ParagraphSentence><Sentence>人事院規則経過措置。</Sentence></ParagraphSentence></Paragraph></SupplProvision>
<SupplProvision AmendLawNum="平成一二年八月一四日　平成一三年人事院規則一―一―二"><SupplProvisionLabel>附則</SupplProvisionLabel><Paragraph Num="1"><ParagraphSentence><Sentence>中央省庁再編人事院規則経過措置。</Sentence></ParagraphSentence></Paragraph></SupplProvision>
<SupplProvision AmendLawNum="平成三一年四月一日法律第一号"><SupplProvisionLabel>附則</SupplProvisionLabel><Paragraph Num="1"><ParagraphSentence><Sentence>平成最終年改正。</Sentence></ParagraphSentence></Paragraph></SupplProvision>
<SupplProvision AmendLawNum="令和元年五月一日法律第一号"><SupplProvisionLabel>附則</SupplProvisionLabel><Paragraph Num="1"><ParagraphSentence><Sentence>令和元年改正。</Sentence></ParagraphSentence></Paragraph></SupplProvision>
<SupplProvision AmendLawNum="令和七年三月三一日法律第一〇号"><SupplProvisionLabel>附則</SupplProvisionLabel><Paragraph Num="1"><ParagraphSentence><Sentence>重複一。</Sentence></ParagraphSentence></Paragraph></SupplProvision>
<SupplProvision AmendLawNum="令和七年法律第十号"><SupplProvisionLabel>附則</SupplProvisionLabel><Paragraph Num="1"><ParagraphSentence><Sentence>重複二。</Sentence></ParagraphSentence></Paragraph></SupplProvision>
<SupplProvision AmendLawNum="特殊改正表記（特例）"><SupplProvisionLabel>附則</SupplProvisionLabel><Paragraph Num="1"><ParagraphSentence><Sentence>特殊表記経過措置。</Sentence></ParagraphSentence></Paragraph></SupplProvision>
`);

  // Dated, undated, Arabic, and Gregorian forms all resolve to SupplProvision[2] in text and outline views
  const targetSelector = `${root}/SupplProvision[2]`;
  for (const part of [
    '令和八年法律第四十五号',
    '令和八年六月二四日法律第四五号',
    '令和8年法律第45号',
    '2026年6月24日法律第45号',
    '2026年法律第45号',
  ]) {
    expectJsonResult(await runToolContract(law, { ...query, part }), {
      found: true,
      view: 'text',
      selection: {
        part,
        selector: targetSelector,
        include_amendment_suppl: true,
        amending_law_num: '令和八年六月二四日法律第四五号',
      },
      units: [
        { selector: targetSelector, markdown: expect.stringContaining('令和八年改正経過措置。') },
      ],
    });
    expectJsonResult(await runToolContract(law, { ...query, part, view: 'outline' }), {
      found: true,
      view: 'outline',
      selection: { part, selector: targetSelector, include_amendment_suppl: true },
      outline: [{ selector: `${targetSelector}/Article[1]`, label: '第一条' }],
    });
  }

  // Central Government Reform double-era AmendLawNum resolves by both official H13 number and full verbatim form
  const reformSelector = `${root}/SupplProvision[3]`;
  for (const part of [
    '平成十三年厚生労働省令第二号',
    '平成13年厚生労働省令第2号',
    '2001年厚生労働省令第2号',
    '平成一二年八月一四日　平成一三年厚生労働省令第二号',
  ]) {
    expectJsonResult(await runToolContract(law, { ...query, part }), {
      found: true,
      selection: { selector: reformSelector, include_amendment_suppl: true },
      units: [{ markdown: expect.stringContaining('中央省庁再編経過措置。') }],
    });
  }

  // Jinjiin rule resolves across dated/undated/Arabic/Gregorian
  const jinjiinSelector = `${root}/SupplProvision[4]`;
  for (const part of ['平成十二年人事院規則一―一―二', '2000年人事院規則1-1-2']) {
    expectJsonResult(await runToolContract(law, { ...query, part }), {
      found: true,
      selection: { selector: jinjiinSelector, include_amendment_suppl: true },
    });
  }

  // Double-era Jinjiin rule strips leading promulgation date even though full string does not parse directly
  const doubleEraJinjiinSelector = `${root}/SupplProvision[5]`;
  for (const part of [
    '平成十三年人事院規則一―一―二',
    '平成13年人事院規則1-1-2',
    '2001年人事院規則1-1-2',
    '平成一二年八月一四日　平成一三年人事院規則一―一―二',
  ]) {
    expectJsonResult(await runToolContract(law, { ...query, part }), {
      found: true,
      selection: { selector: doubleEraJinjiinSelector, include_amendment_suppl: true },
      units: [{ markdown: expect.stringContaining('中央省庁再編人事院規則経過措置。') }],
    });
  }

  // The leading date is independent of the instrument year, even for Jinjiin rules.
  for (const [instrument, amending_law_num] of [
    ['平成13年厚生労働省令第2号', '平成一二年八月一四日　平成一三年厚生労働省令第二号'],
    ['平成13年人事院規則1-1-2', '平成一二年八月一四日　平成一三年人事院規則一―一―二'],
  ] as const) {
    expectJsonResult(
      await runToolContract(law, { ...query, part: `平成12年8月15日 ${instrument}` }),
      { found: true, selection: { amending_law_num } },
      'The supplied promulgation date is 2000-08-15. The selected supplement lists 2000-08-14.',
    );
    for (const date of ['平成12年8月14日', '平成12年2月30日']) {
      expectJsonResult(await runToolContract(law, { ...query, part: `${date}${instrument}` }), {
        found: true,
        selection: { amending_law_num },
      });
    }
  }

  // Transition year distinguishes eras while Gregorian returns both candidates
  expectJsonResult(await runToolContract(law, { ...query, part: '平成31年法律第1号' }), {
    found: true,
    selection: { selector: `${root}/SupplProvision[6]` },
  });
  expectJsonResult(await runToolContract(law, { ...query, part: '令和元年法律第1号' }), {
    found: true,
    selection: { selector: `${root}/SupplProvision[7]` },
  });
  expectJsonResult(await runToolContract(law, { ...query, part: '2019年法律第1号' }), {
    found: false,
    candidate_selectors: [`${root}/SupplProvision[6]`, `${root}/SupplProvision[7]`],
  });

  // Duplicate matches return candidate_selectors
  expectJsonResult(await runToolContract(law, { ...query, part: '令和7年3月31日法律第10号' }), {
    found: false,
    candidate_selectors: [`${root}/SupplProvision[8]`, `${root}/SupplProvision[9]`],
  });
  expectJsonResult(await runToolContract(law, { ...query, part: '令和七年法律第十号' }), {
    found: false,
    candidate_selectors: [`${root}/SupplProvision[8]`, `${root}/SupplProvision[9]`],
  });

  // Unparseable AmendLawNum falls back to normalized exact match
  expectJsonResult(await runToolContract(law, { ...query, part: '特殊改正表記（特例）' }), {
    found: true,
    selection: {
      selector: `${root}/SupplProvision[10]`,
      include_amendment_suppl: true,
      amending_law_num: '特殊改正表記（特例）',
    },
  });

  // Valid absent law number returns found: false (not invalid_part)
  const absent = await runToolContract(law, { ...query, part: '令和九年法律第九十九号' });
  expectJsonResult(absent, { found: false });
  expect(absent.structuredContent).not.toHaveProperty('candidate_selectors');

  // Malformed part still throws invalid_part
  const malformed = await runToolContract(law, { ...query, part: '令和八年' });
  expectError(malformed, JsonRpcErrorCode.ValidationError, 'Call jplaw_get_law without part');
  expect(malformed.structuredContent).toMatchObject({
    error: { data: { reason: 'invalid_part' } },
  });
});

it('matches appendix titles ignoring trailing （…関係）, supports 別記様式 and 附則別表/様式 without 第, and lets exact labels win (#52)', async () => {
  stubLawBody(`
<MainProvision/>
<AppdxTable><AppdxTableTitle>別表第一（第二条関係）</AppdxTableTitle></AppdxTable>
<AppdxTable><AppdxTableTitle>別表第一の二（第三条関係）</AppdxTableTitle></AppdxTable>
<AppdxTable><AppdxTableTitle>別表第十一（第十一条関係）</AppdxTableTitle></AppdxTable>
<AppdxStyle><AppdxStyleTitle>別記様式一</AppdxStyleTitle></AppdxStyle>
<AppdxStyle><AppdxStyleTitle>別記様式二（第五条関係）</AppdxStyleTitle></AppdxStyle>
<AppdxFig><AppdxFigTitle>別図1（第六条関係）</AppdxFigTitle></AppdxFig>
<AppdxNote><AppdxNoteTitle>別紙第一（第七条関係）</AppdxNoteTitle></AppdxNote>
<AppdxNote><AppdxNoteTitle>別記第十二の二（配置図）</AppdxNoteTitle></AppdxNote>
<AppdxStyle><AppdxStyleTitle>附表第一（第八条関係）</AppdxStyleTitle></AppdxStyle>
<AppdxFig><AppdxFigTitle>附図一（第九条関係）</AppdxFigTitle></AppdxFig>
<AppdxStyle><AppdxStyleTitle>様式第1号（第十条関係）</AppdxStyleTitle></AppdxStyle>
<SupplProvision>
  <SupplProvisionLabel>附則</SupplProvisionLabel>
  <SupplProvisionAppdxTable><SupplProvisionAppdxTableTitle>附則別表第一（附則第二条関係）</SupplProvisionAppdxTableTitle></SupplProvisionAppdxTable>
  <SupplProvisionAppdxStyle><SupplProvisionAppdxStyleTitle>附則様式一（附則第三条関係）</SupplProvisionAppdxStyleTitle></SupplProvisionAppdxStyle>
</SupplProvision>
`);

  // 別表第一 / 別表第1 / 別表1 / full title all select AppdxTable[1] without colliding with 第一の二 or 第十一
  for (const part of ['別表第一', '別表第1', '別表1', '別表第一（第二条関係）']) {
    expectJsonResult(await runToolContract(law, { ...query, part }), {
      found: true,
      selection: { selector: `${root}/AppdxTable[1]` },
    });
  }
  expectJsonResult(await runToolContract(law, { ...query, part: '別表第1の2' }), {
    found: true,
    selection: { selector: `${root}/AppdxTable[2]` },
  });
  expectJsonResult(await runToolContract(law, { ...query, part: '別表第11' }), {
    found: true,
    selection: { selector: `${root}/AppdxTable[3]` },
  });

  // Wrong parenthetical suffix does not match
  expectJsonResult(await runToolContract(law, { ...query, part: '別表第一（第九条関係）' }), {
    found: false,
  });

  // 別記様式 with Arabic, kanji, or 第-prefixed numerals
  for (const part of ['別記様式1', '別記様式一', '別記様式第一', '別記様式第1']) {
    expectJsonResult(await runToolContract(law, { ...query, part }), {
      found: true,
      selection: { selector: `${root}/AppdxStyle[1]` },
    });
  }
  for (const part of ['別記様式2', '別記様式第二']) {
    expectJsonResult(await runToolContract(law, { ...query, part }), {
      found: true,
      selection: { selector: `${root}/AppdxStyle[2]` },
    });
  }

  // Sibling appendix families: 別図, 別紙, 附表, 附図, 様式, 附則別表, 附則様式
  for (const [part, selector] of [
    ['別図第一', `${root}/AppdxFig[1]`],
    ['別紙1', `${root}/AppdxNote[1]`],
    ['附表1', `${root}/AppdxStyle[3]`],
    ['附図第1', `${root}/AppdxFig[2]`],
    ['様式1号', `${root}/AppdxStyle[4]`],
    ['附則別表1', `${root}/SupplProvision[1]/SupplProvisionAppdxTable[1]`],
    ['附則様式第1', `${root}/SupplProvision[1]/SupplProvisionAppdxStyle[1]`],
  ] as const) {
    expectJsonResult(await runToolContract(law, { ...query, part }), {
      found: true,
      selection: { selector },
    });
  }

  // Non-関係 descriptive suffix still requires full label (#12 preservation)
  expectJsonResult(await runToolContract(law, { ...query, part: '別記第十二の二' }), {
    found: false,
  });

  // Exact full-label match beats （…関係） suffix fallback; multiple （…関係） matches return candidate_selectors
  const tieLawId = '501AC0000000012';
  const tieRev = revisionId(tieLawId, '20261101');
  const tieMeta = wireLaw(tieLawId, 'Act', '新制度法');
  const tieRevisionInfo = { ...tieMeta.revision_info, law_revision_id: tieRev };
  stubFetch((url) => {
    if (url.pathname === `/api/2/law_revisions/${tieLawId}`) {
      return Response.json({ law_info: tieMeta.law_info, revisions: [tieRevisionInfo] });
    }
    return Response.json({
      ...tieMeta,
      revision_info: tieRevisionInfo,
      law_full_text: Buffer.from(
        `<Law><LawNum>${tieMeta.law_info.law_num}</LawNum><LawBody>` +
          `<MainProvision/>` +
          `<AppdxTable><AppdxTableTitle>別表第一</AppdxTableTitle></AppdxTable>` +
          `<AppdxTable><AppdxTableTitle>別表第一（第二条関係）</AppdxTableTitle></AppdxTable>` +
          `<AppdxTable><AppdxTableTitle>別表第二（第三条関係）</AppdxTableTitle></AppdxTable>` +
          `<AppdxTable><AppdxTableTitle>別表第二（第四条関係）</AppdxTableTitle></AppdxTable>` +
          `<AppdxTable><AppdxTableTitle>別表第三（${'（'.repeat(5_000)}第二条関係）</AppdxTableTitle></AppdxTable>` +
          `</LawBody></Law>`,
      ).toString('base64'),
    });
  });
  const tieQuery = { law_revision_id: tieRev };
  expectJsonResult(await runToolContract(law, { ...tieQuery, part: '別表第1' }), {
    found: true,
    selection: { selector: `${root}/AppdxTable[1]` },
  });
  expectJsonResult(await runToolContract(law, { ...tieQuery, part: '別表第一（第二条関係）' }), {
    found: true,
    selection: { selector: `${root}/AppdxTable[2]` },
  });
  expectJsonResult(await runToolContract(law, { ...tieQuery, part: '別表第2' }), {
    found: false,
    candidate_selectors: [`${root}/AppdxTable[3]`, `${root}/AppdxTable[4]`],
  });
  const start = performance.now();
  expectJsonResult(await runToolContract(law, { ...tieQuery, part: '別表第3' }), {
    found: false,
  });
  expect(performance.now() - start).toBeLessThan(100);
});

it('omits revision-wide attachments by default, reports attachments_count, and never attaches them on part misses (#53)', async () => {
  const metadata = wireLaw(lawId, 'Act', '標識命令');
  const attachedFiles = [
    { src: './pict/sign-1.jpg', law_revision_id: revision, updated: '2026-01-01T00:00:00+09:00' },
    { src: './pict/sign-2.jpg', law_revision_id: revision, updated: '2026-01-01T00:00:00+09:00' },
  ];
  stubFetch((url) => {
    if (url.pathname === `/api/2/law_revisions/${lawId}`) {
      return Response.json({
        law_info: metadata.law_info,
        revisions: [metadata.revision_info],
      });
    }
    return Response.json({
      ...metadata,
      law_full_text: Buffer.from(
        `<Law><LawNum>${metadata.law_info.law_num}</LawNum><LawBody>` +
          `<EnactStatement>ここに制定する。</EnactStatement>` +
          `<MainProvision><Article Num="1"><ArticleTitle>第一条</ArticleTitle><Paragraph Num="1"><ParagraphSentence><Sentence>図を参照。</Sentence></ParagraphSentence><FigStruct><Fig src="./pict/sign-1.jpg"/></FigStruct></Paragraph></Article></MainProvision>` +
          `</LawBody></Law>`,
      ).toString('base64'),
      attached_files_info: { attached_files: attachedFiles },
    });
  });

  // Default outline omits attachments and reports attachments_count
  const outlineDefault = await runToolContract(law, query);
  expectJsonResult(outlineDefault, { found: true, attachments_count: 2 });
  expect(outlineDefault.structuredContent).not.toHaveProperty('attachments');

  // Default text read omits law-wide attachments while keeping per-unit figures
  const textDefault = await runToolContract(law, { ...query, part: '本則' });
  expectJsonResult(textDefault, {
    found: true,
    attachments_count: 2,
    units: [{ figures: [{ src: './pict/sign-1.jpg' }] }],
  });
  expect(textDefault.structuredContent).not.toHaveProperty('attachments');

  // Opt-in include_attachments: true returns the full revision-wide list on resolved outline and text
  const textWithAttachments = await runToolContract(law, {
    ...query,
    part: '制定文',
    include_attachments: true,
  });
  expectJsonResult(textWithAttachments, {
    found: true,
    attachments_count: 2,
    attachments: [{ src: './pict/sign-1.jpg' }, { src: './pict/sign-2.jpg' }],
    units: [{ figures: [] }],
  });

  // Part miss NEVER includes attachments even when include_attachments: true
  const missWithFlag = await runToolContract(law, {
    ...query,
    part: '別表第999',
    include_attachments: true,
  });
  expectJsonResult(missWithFlag, { found: false, attachments_count: 2 });
  expect(missWithFlag.structuredContent).not.toHaveProperty('attachments');
});
