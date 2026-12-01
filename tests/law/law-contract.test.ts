/**
 * @fileoverview Law text and provision contracts at the e-Gov HTTP boundary.
 * @module tests/law/law-contract.test
 */
import { Buffer } from 'node:buffer';
import { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { getLaw } from '@/mcp-server/tools/definitions/get-law.tool.js';
import type { getProvision } from '@/mcp-server/tools/definitions/get-provision.tool.js';
import type { rawRevisionSchema } from '@/services/egov/types.js';
import {
  expectError,
  expectJsonResult,
  revisionId,
  stubFetch,
  wireLaw,
} from '../keyword/fixtures.js';

const lawId = '501AC0000000011';
const revision = revisionId(lawId);
const main = 'LawBody[1]/MainProvision[1]';
const section = `${main}/Chapter[1]/Section[1]`;
const article = `${section}/Article[1]`;
const supplement = 'LawBody[1]/SupplProvision';
const figureSrc = './図版/図 1&2.png';
const figureUrl = `https://laws.e-gov.go.jp/api/2/attachment/${revision}?src=.%2F%E5%9B%B3%E7%89%88%2F%E5%9B%B3+1%262.png`;
const updated = '2026-11-05T12:00:00+09:00';
const current = wireLaw(lawId, 'Act', '新制度法');

it('accepts blank optional version and part fields from form clients', async () => {
  stubFetch((url) => {
    expectTextRequest(url, url.pathname.endsWith(revision) ? revision : lawId);
    return Response.json(wireText());
  });
  expectJsonResult(
    await runToolContract(law, { law: lawId, asof: '', law_revision_id: '', part: '' }),
    {
      found: true,
      view: 'outline',
      revision: { law_revision_id: revision },
    },
  );
  expectJsonResult(
    await runToolContract(provision, {
      law: '',
      asof: '',
      law_revision_id: revision,
      provisions: ['第四条の三の二'],
    }),
    { found: true, provisions: [{ status: 'found' }] },
  );
});

function simpleArticle(num: number, title: string, sentence: string) {
  return `<Article Num="${num}"><ArticleTitle>${title}</ArticleTitle><Paragraph Num="1"><ParagraphNum/><ParagraphSentence><Sentence>${sentence}</Sentence></ParagraphSentence></Paragraph></Article>`;
}

const lawBody = `
<LawTitle>新制度法</LawTitle>
<EnactStatement>ここに公布する。</EnactStatement>
<TOC><TOCChapter Num="1"><ChapterTitle>第一章　総則</ChapterTitle><TOCSection Num="1"><SectionTitle>第一節　通則</SectionTitle><ArticleRange>（第四条の三の二―第七条）</ArticleRange></TOCSection><TOCSection Num="2"><SectionTitle>第二節　目次のみ</SectionTitle></TOCSection></TOCChapter></TOC>
<Preamble><Paragraph Num="1"><ParagraphNum/><ParagraphSentence><Sentence>前文の文言。</Sentence></ParagraphSentence></Paragraph></Preamble>
<MainProvision><Chapter Num="1"><ChapterTitle>第一章　総則</ChapterTitle><Section Num="1"><SectionTitle>第一節　通則</SectionTitle>
<Article Num="4_3_2"><ArticleCaption>（定義）</ArticleCaption><ArticleTitle>第四条の三の二</ArticleTitle>
<Paragraph Num="1"><ParagraphNum/><ParagraphSentence><Sentence>前 <Ruby>漢字<Rt>かんじ</Rt></Ruby> 後。</Sentence></ParagraphSentence>
<Item Num="1"><ItemTitle>一</ItemTitle><ItemSentence><Sentence>号本文。</Sentence></ItemSentence><Subitem1 Num="1"><Subitem1Title>イ</Subitem1Title><Subitem1Sentence><Sentence>枝本文。</Sentence></Subitem1Sentence></Subitem1></Item>
<AmendProvision><AmendProvisionSentence><Sentence>改正指示。</Sentence></AmendProvisionSentence><NewProvision>${simpleArticle(99, '第九十九条', '改正中の引用。')}</NewProvision></AmendProvision>
</Paragraph></Article>
<Article Num="5:7" Delete="true"><ArticleTitle>第五条から第七条まで削除</ArticleTitle></Article>
</Section></Chapter></MainProvision>
<SupplProvision AmendLawNum="令和八年法律第一号"><SupplProvisionLabel>附則</SupplProvisionLabel>${simpleArticle(1, '第一条', '改正附則。')}</SupplProvision>
<SupplProvision><SupplProvisionLabel>附則</SupplProvisionLabel>${simpleArticle(1, '第一条', '制定附則。')}</SupplProvision>
<SupplProvision AmendLawNum=""><SupplProvisionLabel>附則</SupplProvisionLabel>${simpleArticle(1, '第一条', '別の制定附則。')}${simpleArticle(2, '第二条', '第二条の制定附則。')}</SupplProvision>
<AppdxTable Num="1"><AppdxTableTitle>別表第一</AppdxTableTitle><TableStruct><TableStructTitle>表題</TableStructTitle><Table><TableHeaderRow><TableHeaderColumn>項目</TableHeaderColumn></TableHeaderRow><TableRow><TableColumn rowspan="2">甲 &amp; 乙</TableColumn><TableColumn><FigStruct><Fig src="./図版/図 1&amp;2.png"/></FigStruct></TableColumn></TableRow><TableRow><TableColumn>次行</TableColumn></TableRow></Table></TableStruct></AppdxTable>
`;

function wireText(body = lawBody, metadata: Partial<z.input<typeof rawRevisionSchema>> = {}) {
  return {
    law_info: current.law_info,
    revision_info: { ...current.revision_info, updated, ...metadata },
    law_full_text: Buffer.from(
      `<Law LawId="${lawId}"><LawNum>${current.law_info.law_num}</LawNum><LawBody>${body}</LawBody></Law>`,
    ).toString('base64'),
  };
}

function expectTextRequest(url: URL, identifier: string, date?: string) {
  expect(url.pathname).toBe(`/api/2/law_data/${identifier}`);
  expect(Object.fromEntries(url.searchParams)).toEqual({
    response_format: 'json',
    law_full_text_format: 'xml',
    omit_amendment_suppl_provision: 'false',
    include_attached_file_content: 'false',
    ...(date ? { asof: date } : {}),
  });
}

it('renders fallback paragraph labels as text inside appendix tables', async () => {
  const body =
    '<LawTitle>新制度法</LawTitle><MainProvision/><AppdxTable Num="1"><AppdxTableTitle>別表第一</AppdxTableTitle><TableStruct><Table><TableRow><TableColumn><Paragraph Num="A&amp;B"><ParagraphNum/></Paragraph></TableColumn></TableRow></Table></TableStruct></AppdxTable>';
  stubFetch(() => Response.json(wireText(body)));
  expectJsonResult(await runToolContract(law, { law: lawId, part: '別表第一' }), {
    units: [{ markdown: expect.stringContaining('<td>A&amp;B</td>') }],
  });
});

let law: typeof getLaw;
let provision: typeof getProvision;

beforeEach(async () => {
  vi.resetModules();
  [{ getLaw: law }, { getProvision: provision }] = await Promise.all([
    import('@/mcp-server/tools/definitions/get-law.tool.js'),
    import('@/mcp-server/tools/definitions/get-provision.tool.js'),
  ]);
});

afterEach(() => vi.unstubAllGlobals());

it('reads ten operative addresses in caller order and bypasses the catalog by ID', async () => {
  const fetchMock = stubFetch((url) => {
    expectTextRequest(url, lawId);
    return Response.json(wireText());
  });
  const item = '第四条の三の二第一項第一号';
  const provisions = [
    item,
    '第四の三の二条第一項第一号',
    '第四条の三の二第一項',
    '第五条',
    '第六条',
    '第七条',
    '第八条',
    '第九十九条',
    { article: '4_3_2', paragraph: 1, item: 1 },
    item,
  ];
  const itemResult = {
    status: 'found',
    canonical_address: { scope: 'main', article: '4_3_2', paragraph: 1, item: 1 },
    selector: `${article}/Paragraph[1]/Item[1]`,
    markdown: '一\n\n号本文。\n\nイ\n\n枝本文。',
  };
  const deletion = {
    status: 'deleted',
    selector: `${section}/Article[2]`,
    deletion_label: '第五条から第七条まで削除',
  };
  const missing = { status: 'not_found', guidance: expect.stringContaining('jplaw_get_law') };
  const outcomes = [
    itemResult,
    itemResult,
    { status: 'found', markdown: expect.stringContaining('1\n\n前 漢字（かんじ） 後。') },
    deletion,
    deletion,
    deletion,
    missing,
    missing,
    itemResult,
    itemResult,
  ];
  expectJsonResult(await runToolContract(provision, { law: lawId.toLowerCase(), provisions }), {
    found: true,
    revision: { law_revision_id: revision, updated },
    provisions: outcomes.map((outcome, index) => ({ submitted: provisions[index], ...outcome })),
  });
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('uses document occurrences for original and amendment supplements', async () => {
  stubFetch((url) => {
    expectTextRequest(url, revision);
    return Response.json(wireText());
  });
  expectJsonResult(
    await runToolContract(provision, {
      law_revision_id: revision,
      provisions: ['附則第一条', '附則第二条', { article: 1, supplement: 1 }],
    }),
    {
      provisions: [
        {
          status: 'not_found',
          candidate_selectors: [`${supplement}[2]/Article[1]`, `${supplement}[3]/Article[1]`],
        },
        {
          status: 'found',
          canonical_address: { article: '2', scope: 'supplement', supplement: 3 },
          markdown: expect.stringContaining('第二条の制定附則。'),
        },
        {
          status: 'found',
          canonical_address: { article: '1', scope: 'supplement', supplement: 1 },
          markdown: expect.stringContaining('改正附則。'),
        },
      ],
    },
  );
  const explicit = await runToolContract(law, {
    law_revision_id: revision,
    part: `${supplement}[1]`,
  });
  expectJsonResult(explicit, {
    selection: { include_amendment_suppl: true },
    units: [{ markdown: expect.stringContaining('改正附則。') }],
  });
  const whole = await runToolContract(law, { law_revision_id: revision, part: '全部' });
  expectJsonResult(whole, {
    selection: { include_amendment_suppl: false },
    units: [{ markdown: expect.stringContaining('ここに公布する。') }],
  });
  expect(JSON.stringify(whole.structuredContent)).toContain('制定附則。');
  expect(JSON.stringify(whole.structuredContent)).not.toContain('改正附則。');
  expectJsonResult(
    await runToolContract(law, {
      law_revision_id: revision,
      part: '全部',
      include_amendment_suppl: true,
    }),
    { units: [{ markdown: expect.stringContaining('改正附則。') }] },
  );
});

it('keeps article and paragraph reads distinct when an article has multiple paragraphs', async () => {
  const body = `<MainProvision><Article Num="1"><ArticleTitle>第一条</ArticleTitle>
<Paragraph Num="1"><ParagraphNum/><ParagraphSentence><Sentence>第一項本文。</Sentence></ParagraphSentence></Paragraph>
<Paragraph Num="2"><ParagraphNum>２</ParagraphNum><ParagraphSentence><Sentence>第二項本文。</Sentence></ParagraphSentence></Paragraph>
</Article></MainProvision>`;
  stubFetch(() => Response.json(wireText(body)));
  const full = await runToolContract(provision, {
    law_revision_id: revision,
    provisions: ['第一条', '第一条第二項'],
  });
  expectJsonResult(full, {
    provisions: [
      { selector: `${main}/Article[1]`, markdown: expect.stringContaining('第一項本文。') },
      { selector: `${main}/Article[1]/Paragraph[2]`, markdown: '２\n\n第二項本文。' },
    ],
  });
  expect(full.structuredContent).not.toHaveProperty('deferred');
  expect(full.structuredContent).not.toHaveProperty('notice');
});

it('infers a sole first paragraph only when an item is requested', async () => {
  const body = lawBody.replace(
    '<Article Num="5:7"',
    `<Article Num="8"><ArticleTitle>第八条</ArticleTitle>
<Paragraph Num="1"><ParagraphNum/><Item Num="1"><ItemTitle>一</ItemTitle></Item></Paragraph>
<Paragraph Num="2"><ParagraphNum>２</ParagraphNum><Item Num="1"><ItemTitle>一</ItemTitle></Item></Paragraph>
</Article><Article Num="5:7"`,
  );
  stubFetch(() => Response.json(wireText(body)));
  const item = {
    status: 'found',
    selector: `${article}/Paragraph[1]/Item[1]`,
    canonical_address: { scope: 'main', article: '4_3_2', paragraph: 1, item: 1 },
  };
  expectJsonResult(
    await runToolContract(provision, {
      law_revision_id: revision,
      provisions: [
        '第四条の三の二第一号',
        { article: '4_3_2', item: 1 },
        '第四条の三の二第一項第一号',
        '第八条第一号',
        '第六条第一号',
      ],
    }),
    {
      provisions: [
        { ...item, submitted: '第四条の三の二第一号' },
        { ...item, submitted: { article: '4_3_2', item: 1 } },
        item,
        {
          status: 'not_found',
          canonical_address: { scope: 'main', article: '8', item: 1 },
          guidance: expect.stringContaining('項'),
        },
        { status: 'deleted', deletion_label: '第五条から第七条まで削除' },
      ],
    },
  );
});

it('returns complete text when duplicate branch numbers would reopen a different child', async () => {
  const repeated = ['最初', '次']
    .map(
      (marker) =>
        `<Item Num="3_2"><ItemSentence><Sentence>${marker}${'語'.repeat(6000)}</Sentence></ItemSentence></Item>`,
    )
    .join('');
  const body = lawBody.replace('<AmendProvision>', `${repeated}<AmendProvision>`);
  stubFetch(() => Response.json(wireText(body)));
  const result = await runToolContract(provision, {
    law: lawId,
    provisions: ['第四条の三の二第一項'],
  });
  expectJsonResult(result, {
    provisions: [{ status: 'found', markdown: expect.stringContaining('最初') }],
  });
  expectJsonResult(result, { provisions: [{ markdown: expect.stringContaining('次') }] });
});

it('round-trips branch items in a large outline by address and by selector', async () => {
  const large = '𠮷'.repeat(12001);
  const body = lawBody.replace(
    '<AmendProvision>',
    `<Item Num="1_2_3"><ItemTitle>一の二の三</ItemTitle><ItemSentence><Sentence>${large}</Sentence></ItemSentence></Item><AmendProvision>`,
  );
  stubFetch(() => Response.json(wireText(body)));
  const query = { law_revision_id: revision };
  const paragraph = `${article}/Paragraph[1]`;
  const address = { article: '4_3_2', paragraph: 1, item: '1_2_3' };
  const selector = `${paragraph}/Item[2]`;
  expectJsonResult(
    await runToolContract(provision, { ...query, provisions: ['第四条の三の二第一項'] }),
    {
      provisions: [
        {
          status: 'outline',
          children: [
            {
              address: { article: '4_3_2', paragraph: 1, item: 1 },
              selector: `${paragraph}/Item[1]`,
            },
            { address, selector },
          ],
        },
      ],
    },
  );
  const found = {
    status: 'found',
    selector,
    canonical_address: { ...address, scope: 'main' },
    markdown: `一の二の三\n\n${large}`,
  };
  expectJsonResult(
    await runToolContract(provision, {
      ...query,
      provisions: ['第四条の三の二第一項第一号の二の三', address, '第四条の三の二第一号の二の三'],
    }),
    { provisions: [found, found, found] },
  );
  expectJsonResult(await runToolContract(law, { ...query, part: selector }), {
    units: [
      { selector: `${selector}/ItemTitle[1]`, markdown: '一の二の三' },
      { selector: `${selector}/ItemSentence[1]`, markdown: large },
    ],
  });
});

it('defers the provision suffix and validates its address syntax when resumed', async () => {
  const fetchMock = stubFetch((url) => {
    expectTextRequest(url, revision);
    return Response.json(wireText());
  });
  const query = { law_revision_id: revision };
  const batch = ['第四条の三の二', ...Array<string>(9).fill('第五条')];
  const deferred = [{ article: '４_３_２' }, 'invalid'];
  const result = await runToolContract(provision, {
    ...query,
    provisions: [...batch, ...deferred],
  });
  expectJsonResult(
    result,
    { deferred, provisions: batch.map((submitted) => ({ submitted })), revision: query },
    'Processed 10 of 12 provisions. Call again with deferred and the returned law_revision_id.',
  );
  const resumed = await runToolContract(provision, { ...query, provisions: deferred });
  expectError(resumed, JsonRpcErrorCode.ValidationError, 'Provision 2 has an invalid address.');
  expect(resumed.structuredContent).toMatchObject({
    error: { data: { reason: 'invalid_provision_address' } },
  });
  expect(fetchMock).toHaveBeenCalledOnce();
});

it('normalizes ordinary item strings while preserving the submitted and deferred values', async () => {
  const fetchMock = stubFetch(() => Response.json(wireText()));
  const query = { law_revision_id: revision };
  const deferred = ['1', '１'].map((item) => ({ article: '4_3_2', item }));
  const addresses = [{ article: '4_3_2', item: 1 }, ...deferred];
  const japanese = '第四条の三の二第一項第一号';
  const batch = [...addresses, japanese, ...Array<string>(6).fill('第五条')];
  const item = {
    status: 'found',
    selector: `${article}/Paragraph[1]/Item[1]`,
    canonical_address: { scope: 'main', article: '4_3_2', paragraph: 1, item: 1 },
  };
  const result = await runToolContract(provision, {
    ...query,
    provisions: [...batch, ...deferred],
  });
  expectJsonResult(
    result,
    {
      deferred,
      provisions: [
        ...[...addresses, japanese].map((submitted) => ({ ...item, submitted })),
        ...Array<object>(6).fill({ status: 'deleted' }),
      ],
    },
    'Processed 10 of 12 provisions. Call again with deferred and the returned law_revision_id.',
  );
  expect(fetchMock).toHaveBeenCalledOnce();
  expectJsonResult(await runToolContract(provision, { ...query, provisions: deferred }), {
    provisions: deferred.map((submitted) => ({ ...item, submitted })),
  });
});

it('accepts safe item strings even when the selected provision has no matching item', async () => {
  stubFetch(() => Response.json(wireText()));
  const result = await runToolContract(provision, {
    law_revision_id: revision,
    provisions: [{ article: '4_3_2', paragraph: 1, item: '9007199254740991' }],
  });
  expectJsonResult(result, {
    provisions: [{ status: 'not_found', canonical_address: { item: 9007199254740991 } }],
  });
});

it.each(['9007199254740992', '9007199254740992_1', '1_9007199254740992'])(
  'rejects an unsafe item coordinate %s before fetching',
  async (item) => {
    const fetchMock = stubFetch(() => {
      throw new Error('Unexpected fetch');
    });
    const hint =
      'Call jplaw_list_reference with topic provision_addresses for valid address forms.';
    const result = await runToolContract(provision, {
      law_revision_id: revision,
      provisions: [{ article: '4_3_2', item }],
    });
    expectError(result, JsonRpcErrorCode.ValidationError, hint);
    expect(result.structuredContent).toMatchObject({
      error: { data: { reason: 'invalid_provision_address', recovery: { hint } } },
    });
    expect(fetchMock).not.toHaveBeenCalled();
  },
);

it.each(['0', '０', '01', '-1', '+1', '1.0', '1e0', ' 1 ', '①', '1_02'])(
  'rejects noncanonical item input %s before fetching',
  async (item) => {
    const fetchMock = stubFetch(() => {
      throw new Error('Unexpected fetch');
    });
    const result = await runToolContract(provision, {
      law_revision_id: revision,
      provisions: [{ article: '4_3_2', item }],
    });
    expectError(result, JsonRpcErrorCode.InvalidParams, 'provisions.0.item');
    expect(result.structuredContent).toMatchObject({
      error: { data: { reason: 'invalid_arguments' } },
    });
    expect(fetchMock).not.toHaveBeenCalled();
  },
);

it('does not issue a provision continuation when there is no pinned revision', async () => {
  const fetchMock = stubFetch(() =>
    Response.json({ code: '404004', message: 'No such revision.' }, { status: 404 }),
  );
  const batch = Array<string>(11).fill('第一条');
  const args = { law_revision_id: revision, provisions: batch };
  const invalid = await runToolContract(provision, {
    ...args,
    provisions: [...batch, { article: 1, item: 0 }],
  });
  expectError(invalid, JsonRpcErrorCode.InvalidParams, 'item');
  expect(fetchMock).not.toHaveBeenCalled();
  const missing = await runToolContract(provision, args);
  expectJsonResult(missing, {
    found: false,
    guidance: expect.stringContaining('jplaw_search_laws'),
  });
  expect(missing.structuredContent).not.toHaveProperty('deferred');
  expect(missing.structuredContent).not.toHaveProperty('notice');
  expect(fetchMock).toHaveBeenCalledOnce();
});

it('offers actual body selectors, unmatched TOC entries, and separately reachable appendix text', async () => {
  stubFetch((url) => {
    expectTextRequest(url, revision);
    return Response.json({
      ...wireText(),
      attached_files_info: {
        attached_files: [{ src: figureSrc, law_revision_id: revision, updated }],
      },
    });
  });
  const query = { law_revision_id: revision };
  const outline = await runToolContract(law, query);
  expectJsonResult(outline, {
    selection: { include_amendment_suppl: true, offset: 0, limit: 25 },
    view: 'outline',
    outline: expect.arrayContaining([
      {
        selector: section,
        kind: 'Section',
        label: '第一節　通則',
        ancestors: ['LawBody[1]', main, `${main}/Chapter[1]`],
        article_range: '（第四条の三の二―第七条）',
      },
      expect.objectContaining({
        selector: 'LawBody[1]/TOC[1]/TOCChapter[1]/TOCSection[2]',
        kind: 'TOCSection',
      }),
      expect.objectContaining({
        selector: `${supplement}[1]`,
        amending_law_num: '令和八年法律第一号',
      }),
      expect.objectContaining({ selector: 'LawBody[1]/AppdxTable[1]', label: '別表第一' }),
    ]),
    downloads: ['xml', 'json', 'html', 'rtf', 'docx'].map((format) => ({
      format,
      url: `https://laws.e-gov.go.jp/api/2/law_file/${format}/${revision}`,
    })),
    attachments: [{ src: figureSrc, url: figureUrl, updated }],
  });
  expectJsonResult(await runToolContract(law, { ...query, part: '第一章／第一節' }), {
    selection: { selector: section },
    units: [{ selector: section, markdown: expect.stringContaining('第四条の三の二') }],
  });
  const table = await runToolContract(law, { ...query, part: '別表第一' });
  expectJsonResult(table, {
    selection: { selector: 'LawBody[1]/AppdxTable[1]' },
    units: [
      {
        markdown: expect.stringMatching(
          /表題[\s\S]*<th>項目<\/th>[\s\S]*<td rowspan="2">甲 &amp; 乙<\/td>[\s\S]*<img[\s\S]*<td>次行<\/td>/u,
        ),
        figures: [{ src: figureSrc, url: figureUrl, updated }],
      },
    ],
  });
  expectJsonResult(await runToolContract(law, { ...query, part: '附則' }), {
    found: false,
    candidate_selectors: [`${supplement}[2]`, `${supplement}[3]`],
    guidance: expect.stringContaining('canonical selector'),
  });
  expectJsonResult(await runToolContract(law, { ...query, part: '別表第二' }), {
    found: false,
    guidance: expect.stringContaining('canonical selector'),
  });
});

it('selects consolidated text by date and returns its superseded title and stage', async () => {
  const date = '2017-04-01';
  const historical = revisionId(lawId, '20170101');
  const fetchMock = stubFetch((url) => {
    if (url.pathname === '/api/2/laws') {
      expect(url.searchParams.has('asof')).toBe(false);
      return Response.json({ count: 1, total_count: 1, laws: [current] });
    }
    expectTextRequest(url, lawId, date);
    return Response.json(
      wireText(lawBody.replace('新制度法', '旧制度法'), {
        law_revision_id: historical,
        law_title: '旧制度法',
        current_revision_status: 'PreviousEnforced',
      }),
    );
  });
  expectJsonResult(await runToolContract(law, { law: '新制度法', asof: date }), {
    found: true,
    law: { law_title: '旧制度法' },
    revision: { law_revision_id: historical, current_revision_status: 'PreviousEnforced', updated },
    selection: { asof: date },
  });
  expectJsonResult(
    await runToolContract(provision, {
      law: '旧制度法',
      provisions: ['第四条の三の二'],
    }),
    { found: false, guidance: expect.stringContaining('jplaw_search_laws') },
  );
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it('fills scheduled revision metadata from the matching history row only', async () => {
  const scheduled = revisionId(lawId, '20330101');
  const future = wireText(lawBody, {
    law_revision_id: scheduled,
    current_revision_status: 'UnEnforced',
  });
  const fetchMock = stubFetch((url) => {
    if (url.pathname === `/api/2/law_revisions/${lawId}`) {
      expect(url.search).toBe('?response_format=json');
      return Response.json({
        law_info: current.law_info,
        revisions: [
          {
            ...future.revision_info,
            law_revision_id: revisionId(lawId, '20340101'),
            amendment_enforcement_date: '2034-01-01',
            amendment_enforcement_comment: '他の改正',
          },
          {
            ...future.revision_info,
            updated: '2026-08-01T00:00:00+09:00',
            amendment_scheduled_enforcement_date: '2033-01-01',
            amendment_enforcement_comment: '施行日は政令で定める。',
          },
          current.revision_info,
        ],
      });
    }
    expectTextRequest(url, scheduled);
    return Response.json(future);
  });
  const result = await runToolContract(provision, {
    law_revision_id: scheduled,
    provisions: ['第四条の三の二'],
  });
  expectJsonResult(result, {
    found: true,
    revision: {
      law_revision_id: scheduled,
      current_revision_status: 'UnEnforced',
      updated,
      amendment_scheduled_enforcement_date: '2033-01-01',
      amendment_enforcement_comment: '施行日は政令で定める。',
      enforcement_date_placeholder: true,
    },
  });
  expect(result.structuredContent).not.toHaveProperty(
    'revision.amendment_enforcement_date',
    expect.anything(),
  );
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it('keeps a text revision’s enforcement date when history reports a different placeholder', async () => {
  const pending = wireText(lawBody, {
    current_revision_status: 'UnEnforced',
    amendment_enforcement_date: '2028-01-01',
  });
  stubFetch((url) => {
    if (url.pathname.startsWith('/api/2/law_data/')) return Response.json(pending);
    return Response.json({
      law_info: current.law_info,
      revisions: [
        {
          ...pending.revision_info,
          amendment_enforcement_date: '2028-02-01',
          amendment_scheduled_enforcement_date: '2028-02-01',
          amendment_enforcement_comment: '政令で定める日',
        },
      ],
    });
  });
  const result = await runToolContract(law, { law: lawId });
  expectJsonResult(result, { revision: { amendment_enforcement_date: '2028-01-01', updated } });
  const actual = law.output.parse(result.structuredContent).revision;
  expect(actual?.enforcement_date_placeholder).toBeUndefined();
  expect(actual?.amendment_scheduled_enforcement_date).toBeUndefined();
  expect(actual?.amendment_enforcement_comment).toBeUndefined();
});

it('marks a future-dated read whose enforcement date is e-Gov’s placeholder', async () => {
  const pending = revisionId(lawId, '20280716');
  const placeholder = {
    current_revision_status: 'UnEnforced',
    amendment_enforcement_date: '2028-07-16',
    amendment_scheduled_enforcement_date: '2028-07-16',
    amendment_enforcement_comment: '公布の日から起算して二年を超えない範囲内において政令で定める日',
  } as const;
  const fixed = {
    law_revision_id: revisionId(lawId, '20270401'),
    current_revision_status: 'UnEnforced',
    amendment_enforcement_date: '2027-04-01',
  } as const;
  const fetchMock = stubFetch((url) => {
    if (url.pathname === `/api/2/law_revisions/${lawId}`) {
      return Response.json({
        law_info: current.law_info,
        revisions: [{ ...current.revision_info, ...fixed }, current.revision_info],
      });
    }
    const date = url.searchParams.get('asof') ?? undefined;
    expectTextRequest(url, lawId, date);
    return Response.json(
      date === '2028-08-01'
        ? wireText(lawBody, { law_revision_id: pending, ...placeholder })
        : wireText(lawBody, fixed),
    );
  });
  expectJsonResult(await runToolContract(law, { law: lawId, asof: '2028-08-01' }), {
    revision: { law_revision_id: pending, ...placeholder, enforcement_date_placeholder: true },
    selection: { asof: '2028-08-01' },
  });
  const fixedRead = await runToolContract(law, { law: lawId, asof: '2027-04-01' });
  expectJsonResult(fixedRead, { revision: fixed });
  expect(fixedRead.structuredContent).not.toHaveProperty(
    'revision.enforcement_date_placeholder',
    expect.anything(),
  );
  expect(fetchMock).toHaveBeenCalledTimes(3);
});

it('recursively expands oversized text and keeps every leaf reachable in document order', async () => {
  const longLeaf = '𠮷'.repeat(12001);
  const body = `
<MainProvision><Article Num="1"><ArticleTitle>第一条</ArticleTitle>
<Paragraph Num="1"><ParagraphNum/><ParagraphSentence><Sentence>項の前置文。</Sentence></ParagraphSentence>
<Item Num="1"><ItemTitle>一</ItemTitle><ItemSentence><Sentence>号の前置文。</Sentence></ItemSentence>
<Subitem1 Num="1"><Subitem1Title>イ</Subitem1Title><Subitem1Sentence><Sentence>${longLeaf}</Sentence></Subitem1Sentence></Subitem1>
</Item><Item Num="2"><ItemTitle>二</ItemTitle><ItemSentence><Sentence>項の末尾。</Sentence></ItemSentence></Item>
</Paragraph>
<Paragraph Num="2"><ParagraphNum>２</ParagraphNum><ParagraphSentence><Sentence>条の末尾。</Sentence></ParagraphSentence></Paragraph>
</Article></MainProvision>`;
  stubFetch((url) => {
    expectTextRequest(url, revision);
    return Response.json(wireText(body));
  });
  const query = { law_revision_id: revision };
  const parent = `${main}/Article[1]`;
  const paragraph = `${parent}/Paragraph[1]`;
  const item = `${paragraph}/Item[1]`;
  expectJsonResult(
    await runToolContract(provision, {
      ...query,
      provisions: ['第一条', '第一条第一項', '第一条第一項第一号'],
    }),
    {
      provisions: [
        {
          status: 'outline',
          selector: parent,
          children: [
            { selector: paragraph, address: { article: '1', paragraph: 1 } },
            { selector: `${parent}/Paragraph[2]`, address: { article: '1', paragraph: 2 } },
          ],
        },
        {
          status: 'outline',
          selector: paragraph,
          children: [
            {
              selector: item,
              address: { article: '1', paragraph: 1, item: 1 },
              character_count: 12015,
            },
            { selector: `${paragraph}/Item[2]`, address: { article: '1', paragraph: 1, item: 2 } },
          ],
        },
        { status: 'found', selector: item, markdown: `一\n\n号の前置文。\n\nイ\n\n${longLeaf}` },
      ],
    },
  );
  const units = [
    { selector: `${parent}/ArticleTitle[1]`, markdown: '第一条' },
    { selector: `${paragraph}/ParagraphNum[1]`, markdown: '1' },
    { selector: `${paragraph}/ParagraphSentence[1]`, markdown: '項の前置文。' },
    { selector: `${item}/ItemTitle[1]`, markdown: '一' },
    { selector: `${item}/ItemSentence[1]`, markdown: '号の前置文。' },
    { selector: `${item}/Subitem1[1]/Subitem1Title[1]`, markdown: 'イ' },
    { selector: `${item}/Subitem1[1]/Subitem1Sentence[1]`, markdown: longLeaf },
    { selector: `${paragraph}/Item[2]`, markdown: '二\n\n項の末尾。' },
    { selector: `${parent}/Paragraph[2]`, markdown: '２\n\n条の末尾。' },
  ];
  for (const offset of [0, 3, 6]) {
    expectJsonResult(await runToolContract(law, { ...query, part: parent, limit: 3, offset }), {
      revision: { law_revision_id: revision, updated },
      selection: { offset, limit: 3 },
      total_count: 9,
      count: 3,
      next_offset: offset < 6 ? offset + 3 : null,
      truncated: offset < 6,
      units: units.slice(offset, offset + 3),
    });
  }
  expectJsonResult(await runToolContract(law, { ...query, part: parent, offset: 11 }), {
    view: 'text',
    units: [],
    count: 0,
    total_count: 9,
    truncated: false,
    next_offset: null,
    guidance: expect.stringContaining('offset zero'),
  });
});

it('repeats the column headings when an oversized appendix table is paged', async () => {
  const text = '条件'.repeat(6100);
  const header = '<tr><th>適用対象</th><th>適用条件</th></tr>';
  const selector = 'LawBody[1]/AppdxTable[1]/TableStruct[1]/Table[1]';
  stubFetch((url) => {
    expectTextRequest(url, revision);
    return Response.json(
      wireText(
        `<MainProvision/><AppdxTable><AppdxTableTitle>別表第一</AppdxTableTitle><TableStruct><Table><TableHeaderRow><TableHeaderColumn>適用対象</TableHeaderColumn><TableHeaderColumn>適用条件</TableHeaderColumn></TableHeaderRow><TableRow><TableColumn>甲</TableColumn><TableColumn>${text}</TableColumn></TableRow><TableRow><TableColumn>乙</TableColumn><TableColumn>第二条件</TableColumn></TableRow></Table></TableStruct></AppdxTable>`,
      ),
    );
  });
  const query = { law_revision_id: revision, part: '別表第一', limit: 1 };
  const outlineQuery = { law_revision_id: revision, limit: 1 };
  const outline = await runToolContract(law, outlineQuery);
  expectJsonResult(outline, { next_offset: 1, outline: [{ selector: main }] });
  const { next_offset: outlineOffset } = z
    .object({ next_offset: z.int() })
    .parse(outline.structuredContent);
  expectJsonResult(await runToolContract(law, { ...outlineQuery, offset: outlineOffset }), {
    next_offset: null,
    outline: [{ selector: 'LawBody[1]/AppdxTable[1]' }],
  });
  const firstRow = {
    selector: `${selector}/TableRow[1]`,
    markdown: `<table>${header}<tr><td>甲</td><td>${text}</td></tr></table>`,
  };
  expectJsonResult(await runToolContract(law, { ...query, offset: 2 }), {
    count: 1,
    total_count: 4,
    next_offset: 3,
    truncated: true,
    units: [firstRow],
  });
  expectJsonResult(await runToolContract(law, { ...query, offset: 3 }), {
    count: 1,
    total_count: 4,
    next_offset: null,
    truncated: false,
    units: [
      {
        selector: `${selector}/TableRow[2]`,
        markdown: `<table>${header}<tr><td>乙</td><td>第二条件</td></tr></table>`,
      },
    ],
  });
  expectJsonResult(await runToolContract(law, { ...query, offset: 4 }), {
    count: 0,
    total_count: 4,
    next_offset: null,
    truncated: false,
    units: [],
    guidance: expect.stringContaining('offset zero'),
  });
  expectJsonResult(await runToolContract(law, { ...query, part: firstRow.selector }), {
    count: 1,
    units: [firstRow],
  });
});

it('keeps connected row spans and figure references together when paging an oversized table', async () => {
  const text = '条件'.repeat(6100);
  const selector = 'LawBody[1]/AppdxTable[1]/TableStruct[1]/Table[1]';
  const header = '<tr><th>適用対象</th><th>適用条件</th><th>備考</th></tr>';
  stubFetch((url) => {
    expectTextRequest(url, revision);
    return Response.json(
      wireText(
        `<AppdxTable><AppdxTableTitle>別表第一</AppdxTableTitle><TableStruct><Table><TableHeaderRow><TableHeaderColumn>適用対象</TableHeaderColumn><TableHeaderColumn>適用条件</TableHeaderColumn><TableHeaderColumn>備考</TableHeaderColumn></TableHeaderRow><TableRow><TableColumn rowspan="2">甲</TableColumn><TableColumn colspan="2">${text}</TableColumn></TableRow><TableRow><TableColumn rowspan="2">継続</TableColumn><TableColumn>中段</TableColumn></TableRow><TableRow><TableColumn>下段</TableColumn><TableColumn><FigStruct><Fig src="./図版/図 1&amp;2.png"/></FigStruct></TableColumn></TableRow><TableRow><TableColumn colspan="3">乙</TableColumn></TableRow></Table></TableStruct></AppdxTable>`,
      ),
    );
  });
  const query = { law_revision_id: revision, part: '別表第一', limit: 1 };
  expectJsonResult(await runToolContract(law, { ...query, offset: 2 }), {
    count: 1,
    total_count: 4,
    next_offset: 3,
    units: [
      {
        selector: `${selector}/TableRow[1]`,
        markdown: `<table>${header}<tr><td rowspan="2">甲</td><td colspan="2">${text}</td></tr><tr><td rowspan="2">継続</td><td>中段</td></tr><tr><td>下段</td><td><img src="${figureUrl}" alt="./図版/図 1&amp;2.png"></td></tr></table>`,
        figures: [{ src: figureSrc, url: figureUrl }],
      },
    ],
  });
  expectJsonResult(await runToolContract(law, { ...query, offset: 3 }), {
    count: 1,
    total_count: 4,
    next_offset: null,
    units: [{ markdown: `<table>${header}<tr><td colspan="3">乙</td></tr></table>`, figures: [] }],
  });
});

it('rebuilds the same pinned revision when the text endpoint reports a correction', async () => {
  let observedUpdate = updated;
  let sentence = '訂正前。';
  const fetchMock = stubFetch((url) => {
    expectTextRequest(url, revision);
    return Response.json(
      wireText(`<MainProvision>${simpleArticle(1, '第一条', sentence)}</MainProvision>`, {
        updated: observedUpdate,
      }),
    );
  });
  expectJsonResult(await runToolContract(law, { law_revision_id: revision, part: '全部' }), {
    revision: { law_revision_id: revision, updated },
    units: [{ markdown: expect.stringContaining('訂正前。') }],
  });
  observedUpdate = '2026-11-06T12:00:00+09:00';
  sentence = '訂正後。';
  expectJsonResult(
    await runToolContract(provision, {
      law_revision_id: revision,
      provisions: ['第一条'],
    }),
    {
      revision: { law_revision_id: revision, updated: observedUpdate },
      provisions: [{ markdown: '第一条\n\n1\n\n訂正後。' }],
    },
  );
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it('validates a malformed canonical part before resolving a missing revision', async () => {
  const upstream = stubFetch(() =>
    Response.json({ code: '404004', message: 'No such law.' }, { status: 404 }),
  );
  const malformed = await runToolContract(law, { law_revision_id: revision, part: 'LawBody[0]' });
  expectError(malformed, JsonRpcErrorCode.ValidationError, 'Call jplaw_get_law without part');
  expect(malformed.structuredContent).toMatchObject({
    error: { data: { reason: 'invalid_part' } },
  });
  expect(upstream).not.toHaveBeenCalled();
  const valid = await runToolContract(law, {
    law_revision_id: revision,
    part: 'LawBody[1]/MainProvision[99]',
  });
  expectJsonResult(valid, { found: false });
  expect(upstream).toHaveBeenCalledOnce();
});

it('returns zero counts, an empty outline and text page, and a revision lookup miss', async () => {
  const absent = revisionId(lawId, '20380101');
  stubFetch((url) => {
    if (url.pathname.endsWith(absent)) {
      expectTextRequest(url, absent);
      return Response.json({ code: '404004', message: '法令情報なし' }, { status: 404 });
    }
    expectTextRequest(url, revision);
    return Response.json(wireText('<LawTitle/>'));
  });
  expectJsonResult(await runToolContract(law, { law_revision_id: revision }), {
    view: 'outline',
    outline: [],
    count: 0,
    total_count: 0,
    truncated: false,
    next_offset: null,
  });
  expectJsonResult(await runToolContract(law, { law_revision_id: revision, part: '全部' }), {
    view: 'text',
    units: [],
    count: 0,
    total_count: 0,
    truncated: false,
    next_offset: null,
  });
  expectJsonResult(await runToolContract(law, { law_revision_id: absent }), {
    found: false,
    truncated: false,
    guidance: expect.stringContaining('jplaw_list_revisions'),
  });
});

it('rejects an empty provision batch before fetching', async () => {
  const fetchMock = stubFetch(() => {
    throw new Error('Unexpected fetch');
  });
  expectError(
    await runToolContract(provision, {
      law_revision_id: revision,
      provisions: [],
    }),
    JsonRpcErrorCode.InvalidParams,
    'provisions',
  );
  expect(fetchMock).not.toHaveBeenCalled();
});

it('rejects text for an unexpected pinned revision and allows a subsequent valid read', async () => {
  let upstreamRevision = revisionId(lawId, '20370101');
  const fetchMock = stubFetch((url) => {
    expectTextRequest(url, revision);
    return Response.json(wireText(lawBody, { law_revision_id: upstreamRevision }));
  });
  expectError(
    await runToolContract(law, { law_revision_id: revision }),
    JsonRpcErrorCode.SerializationError,
    'unexpected law or revision',
  );
  upstreamRevision = revision;
  expectJsonResult(await runToolContract(law, { law_revision_id: revision }), {
    found: true,
    revision: { law_revision_id: revision },
  });
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it('includes stable error reasons and recovery hints on both surfaces', async () => {
  stubFetch((url) => {
    expectTextRequest(url, revision);
    return Response.json(wireText());
  });
  const invalidPart = await runToolContract(law, { law_revision_id: revision, part: 'invalid' });
  const partHint = 'Call jplaw_get_law without part to get the available selectors.';
  expectError(invalidPart, JsonRpcErrorCode.ValidationError, partHint);
  expect(invalidPart.structuredContent).toMatchObject({
    error: { data: { reason: 'invalid_part', recovery: { hint: partHint } } },
  });
  const invalidAddress = await runToolContract(provision, {
    law_revision_id: revision,
    provisions: ['第一条第零号'],
  });
  const addressHint =
    'Call jplaw_list_reference with topic provision_addresses for valid address forms.';
  expectError(invalidAddress, JsonRpcErrorCode.ValidationError, addressHint);
  expect(invalidAddress.structuredContent).toMatchObject({
    error: { data: { reason: 'invalid_provision_address', recovery: { hint: addressHint } } },
  });
  const revisionHint =
    'Supply one version selector. For law_revision_id, call jplaw_list_revisions for the law and use one returned revision ID.';
  const rules = [
    {
      input: { law_revision_id: revision, asof: '2025-01-01' },
      reason: 'conflicting_revision',
      hint: revisionHint,
    },
    {
      input: { law: '501AC0000000012', law_revision_id: revision },
      reason: 'conflicting_revision',
      hint: revisionHint,
    },
    {
      input: { law: lawId, asof: '2017-03-31' },
      reason: 'asof_before_coverage',
      hint: 'Call jplaw_list_reference with topic coverage for the earliest supported date.',
    },
    {
      input: { law: '', law_revision_id: '' },
      reason: 'missing_law',
      hint: 'Call jplaw_get_law again with law (a law ID, number, title, or abbreviation) or a law_revision_id.',
    },
  ];
  const noFetch = stubFetch(() => {
    throw new Error('Unexpected fetch');
  });
  for (const { input, reason, hint } of rules) {
    const result = await runToolContract(law, input);
    expectError(result, JsonRpcErrorCode.ValidationError, hint);
    expect(result.structuredContent).toMatchObject({
      error: { data: { reason, recovery: { hint } } },
    });
  }
  const missingHint =
    'Call jplaw_get_provision again with law (a law ID, number, title, or abbreviation) or a law_revision_id.';
  const missing = await runToolContract(provision, { provisions: ['第一条'] });
  expectError(missing, JsonRpcErrorCode.ValidationError, missingHint);
  expect(missing.structuredContent).toMatchObject({
    error: { data: { reason: 'missing_law', recovery: { hint: missingHint } } },
  });
  expectError(
    await runToolContract(law, { law: lawId, asof: '2025-02-30' }),
    JsonRpcErrorCode.InvalidParams,
    'asof',
  );
  expectError(
    await runToolContract(law, { law: lawId, limit: 0 }),
    JsonRpcErrorCode.InvalidParams,
    'limit',
  );
  expect(noFetch).not.toHaveBeenCalled();
  stubFetch((url) => {
    expectTextRequest(url, lawId);
    return Response.json({ code: '400001', message: '不正な指定' }, { status: 400 });
  });
  const rejected = await runToolContract(law, { law: lawId });
  const upstreamHint =
    'Call jplaw_list_reference with topic upstream_errors to check the reported code.';
  expectError(rejected, JsonRpcErrorCode.InvalidParams, upstreamHint);
  expect(rejected.structuredContent).toMatchObject({
    error: { data: { reason: 'upstream_rejected_query', recovery: { hint: upstreamHint } } },
  });
});
