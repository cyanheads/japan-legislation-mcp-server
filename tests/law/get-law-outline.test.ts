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

beforeEach(async () => {
  vi.resetModules();
  ({ getLaw: law } = await import('@/mcp-server/tools/definitions/get-law.tool.js'));
  const metadata = wireLaw(lawId, 'Act', '新制度法');
  stubFetch(() =>
    Response.json({
      ...metadata,
      law_full_text: Buffer.from(
        `<Law><LawNum>${metadata.law_info.law_num}</LawNum><LawBody>${body}</LawBody></Law>`,
      ).toString('base64'),
    }),
  );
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
