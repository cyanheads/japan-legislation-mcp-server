/**
 * @fileoverview Law text and provision contracts at the e-Gov HTTP boundary.
 * @module tests/law/law-contract.test
 */
import { Buffer } from 'node:buffer';
import { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError, serviceUnavailable } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { getLaw } from '@/mcp-server/tools/definitions/get-law.tool.js';
import type { getProvision } from '@/mcp-server/tools/definitions/get-provision.tool.js';
import { EgovError } from '@/services/egov/egov-client.js';
import type { rawRevisionSchema } from '@/services/egov/types.js';
import { parseLawXml } from '@/services/law/law-xml.js';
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

it('normalizes padded ASCII revision IDs before requesting law text', async () => {
  const fetchMock = stubFetch((url) =>
    url.pathname === `/api/2/law_revisions/${lawId}`
      ? Response.json(wireHistory())
      : Response.json(wireText()),
  );
  expectJsonResult(await runToolContract(law, { law_revision_id: ` ${revision.toLowerCase()} ` }), {
    found: true,
    revision: { law_revision_id: revision },
  });
  expect(String(fetchMock.mock.calls[0]?.[0])).toContain(`/law_data/${revision}?`);
});

it('rejects non-ASCII revision spellings before fetching and advertises mixed ASCII case', async () => {
  const { searchText } = await import('@/mcp-server/tools/definitions/search-text.tool.js');
  const fetchMock = stubFetch(() => Response.json(wireText()));
  for (const law_revision_id of [
    'ß1234567890123_20260101_000000000000000',
    'ı12345678901234_20260101_000000000000000',
    'Ａ12345678901234_20260101_000000000000000',
  ]) {
    expectError(
      await runToolContract(law, { law_revision_id }),
      JsonRpcErrorCode.InvalidParams,
      'law_revision_id',
    );
    expectError(
      await runToolContract(provision, { law_revision_id, provisions: ['第一条'] }),
      JsonRpcErrorCode.InvalidParams,
      'law_revision_id',
    );
    expectError(
      await runToolContract(searchText, { law_revision_id, keyword: '法律' }),
      JsonRpcErrorCode.InvalidParams,
      'law_revision_id',
    );
  }
  expect(fetchMock).not.toHaveBeenCalled();
  for (const definition of [law, provision, searchText]) {
    expect(
      definition.input['~standard'].jsonSchema.input({ target: 'draft-2020-12' }),
    ).toMatchObject({
      properties: { law_revision_id: { pattern: '^[A-Za-z0-9]{15}_[0-9]{8}_[A-Za-z0-9]{15}$' } },
    });
  }
});

it('accepts blank optional version and part fields from form clients', async () => {
  const seen: URL[] = [];
  stubFetch((url) => {
    seen.push(url);
    if (url.pathname === `/api/2/law_revisions/${lawId}`) {
      return Response.json(wireHistory());
    }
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
  const textCalls = seen.filter((url) => url.pathname.startsWith('/api/2/law_data/'));
  expect(textCalls).toHaveLength(2);
  expectTextRequest(textCalls[0]!, lawId);
  expectTextRequest(textCalls[1]!, revision);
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

function wireHistory(revisions: readonly Record<string, unknown>[] = [current.revision_info]) {
  return { law_info: current.law_info, revisions };
}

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

it('escapes published paragraph labels inside appendix tables and omits empty ParagraphNum', async () => {
  const body =
    '<LawTitle>新制度法</LawTitle><MainProvision/><AppdxTable Num="1"><AppdxTableTitle>別表第一</AppdxTableTitle><TableStruct><Table><TableRow><TableColumn><Paragraph Num="1"><ParagraphNum>A&amp;B</ParagraphNum></Paragraph></TableColumn><TableColumn><Paragraph Num="1"><ParagraphNum/><ParagraphSentence><Sentence>本文</Sentence></ParagraphSentence></Paragraph></TableColumn></TableRow></Table></TableStruct></AppdxTable>';
  stubFetch((url) => {
    if (url.pathname === `/api/2/law_revisions/${lawId}`) return Response.json(wireHistory());
    return Response.json(wireText(body));
  });
  expectJsonResult(await runToolContract(law, { law: lawId, part: '別表第一' }), {
    units: [{ markdown: expect.stringContaining('<td>A&amp;B</td><td>本文</td>') }],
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

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('reads ten operative addresses in caller order and bypasses the catalog by ID', async () => {
  const seen: URL[] = [];
  const fetchMock = stubFetch((url) => {
    seen.push(url);
    if (url.pathname === `/api/2/law_revisions/${lawId}`) return Response.json(wireHistory());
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
    { status: 'found', markdown: expect.stringMatching(/^前 漢字（かんじ） 後。/u) },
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
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expectTextRequest(seen[0]!, lawId);
  expect(seen[1]!.pathname).toBe(`/api/2/law_revisions/${lawId}`);
});

it('uses document occurrences for original and amendment supplements', async () => {
  const seen: URL[] = [];
  stubFetch((url) => {
    seen.push(url);
    if (url.pathname === `/api/2/law_revisions/${lawId}`) return Response.json(wireHistory());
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
  const textCalls = seen.filter((url) => url.pathname.startsWith('/api/2/law_data/'));
  expect(textCalls).toHaveLength(4);
  for (const url of textCalls) expectTextRequest(url, revision);
});

it('keeps article and paragraph reads distinct when an article has multiple paragraphs', async () => {
  const body = `<MainProvision><Article Num="1"><ArticleTitle>第一条</ArticleTitle>
<Paragraph Num="1"><ParagraphNum/><ParagraphSentence><Sentence>第一項本文。</Sentence></ParagraphSentence></Paragraph>
<Paragraph Num="2"><ParagraphNum>２</ParagraphNum><ParagraphSentence><Sentence>第二項本文。</Sentence></ParagraphSentence></Paragraph>
</Article></MainProvision>`;
  stubFetch((url) =>
    url.pathname === `/api/2/law_revisions/${lawId}`
      ? Response.json(wireHistory())
      : Response.json(wireText(body)),
  );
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
  stubFetch((url) =>
    url.pathname === `/api/2/law_revisions/${lawId}`
      ? Response.json(wireHistory())
      : Response.json(wireText(body)),
  );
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
  stubFetch((url) =>
    url.pathname === `/api/2/law_revisions/${lawId}`
      ? Response.json(wireHistory())
      : Response.json(wireText(body)),
  );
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
  stubFetch((url) =>
    url.pathname === `/api/2/law_revisions/${lawId}`
      ? Response.json(wireHistory())
      : Response.json(wireText(body)),
  );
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
  const seen: URL[] = [];
  const fetchMock = stubFetch((url) => {
    seen.push(url);
    if (url.pathname === `/api/2/law_revisions/${lawId}`) return Response.json(wireHistory());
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
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expectTextRequest(seen[0]!, revision);
  expect(seen[1]!.pathname).toBe(`/api/2/law_revisions/${lawId}`);
});

it('normalizes ordinary item strings while preserving the submitted and deferred values', async () => {
  const seen: URL[] = [];
  const fetchMock = stubFetch((url) => {
    seen.push(url);
    if (url.pathname === `/api/2/law_revisions/${lawId}`) return Response.json(wireHistory());
    return Response.json(wireText());
  });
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
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(seen.map((url) => url.pathname)).toEqual([
    `/api/2/law_data/${revision}`,
    `/api/2/law_revisions/${lawId}`,
  ]);
  expectJsonResult(await runToolContract(provision, { ...query, provisions: deferred }), {
    provisions: deferred.map((submitted) => ({ ...item, submitted })),
  });
});

it('accepts safe item strings even when the selected provision has no matching item', async () => {
  stubFetch((url) =>
    url.pathname === `/api/2/law_revisions/${lawId}`
      ? Response.json(wireHistory())
      : Response.json(wireText()),
  );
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
  const seen: URL[] = [];
  stubFetch((url) => {
    seen.push(url);
    if (url.pathname === `/api/2/law_revisions/${lawId}`) return Response.json(wireHistory());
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
    attachments_count: 1,
  });
  expect(outline.structuredContent).not.toHaveProperty('attachments');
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
  const textCalls = seen.filter((url) => url.pathname.startsWith('/api/2/law_data/'));
  expect(textCalls).toHaveLength(5);
  for (const url of textCalls) expectTextRequest(url, revision);
});

it('selects consolidated text by date and returns its superseded title and stage', async () => {
  const date = '2017-04-01';
  const historical = revisionId(lawId, '20170101');
  const seen: URL[] = [];
  const fetchMock = stubFetch((url) => {
    seen.push(url);
    if (url.pathname === '/api/2/laws') {
      return Response.json({ count: 1, total_count: 1, laws: [current] });
    }
    if (url.pathname === `/api/2/law_revisions/${lawId}`) {
      return Response.json(wireHistory());
    }
    return Response.json(
      wireText(lawBody.replace('新制度法', '旧制度法'), {
        law_revision_id: historical,
        law_title: '旧制度法',
        current_revision_status: 'PreviousEnforced',
      }),
    );
  });
  expectJsonResult(
    await runToolContract(law, { law: '新制度法', asof: date }),
    {
      found: true,
      law: { law_title: '旧制度法' },
      revision: {
        law_revision_id: historical,
        current_revision_status: 'PreviousEnforced',
        updated,
      },
      selection: { asof: date },
    },
    historyNotice(lawId),
  );
  expectJsonResult(
    await runToolContract(provision, {
      law: '旧制度法',
      provisions: ['第四条の三の二'],
    }),
    { found: false, guidance: expect.stringContaining('jplaw_search_laws') },
  );
  expect(fetchMock).toHaveBeenCalledTimes(3);
  expect(seen[0]!.pathname).toBe('/api/2/laws');
  expect(seen[0]!.searchParams.has('asof')).toBe(false);
  expectTextRequest(seen[1]!, lawId, date);
  expect(seen[2]!.pathname).toBe(`/api/2/law_revisions/${lawId}`);
});

it('fills scheduled revision metadata from the matching history row only', async () => {
  const scheduled = revisionId(lawId, '20330101');
  const future = wireText(lawBody, {
    law_revision_id: scheduled,
    current_revision_status: 'UnEnforced',
  });
  const seen: URL[] = [];
  const fetchMock = stubFetch((url) => {
    seen.push(url);
    if (url.pathname === `/api/2/law_revisions/${lawId}`) {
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
    upcoming_revisions: [
      {
        law_revision_id: revisionId(lawId, '20340101'),
        amendment_enforcement_date: '2034-01-01',
      },
    ],
  });
  expect(result.structuredContent).not.toHaveProperty(
    'revision.amendment_enforcement_date',
    expect.anything(),
  );
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expectTextRequest(seen[0]!, scheduled);
  expect(seen[1]!.pathname).toBe(`/api/2/law_revisions/${lawId}`);
  expect(seen[1]!.search).toBe('?response_format=json');
});

it('keeps a text revision’s enforcement date when history reports a different placeholder', async () => {
  const pending = wireText(lawBody, {
    current_revision_status: 'UnEnforced',
    amendment_enforcement_date: '2028-01-01',
  });
  stubFetch((url) => {
    if (url.pathname === `/api/2/law_data/${lawId}`) return Response.json(pending);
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
  const seen: URL[] = [];
  const fetchMock = stubFetch((url) => {
    seen.push(url);
    if (url.pathname === `/api/2/law_revisions/${lawId}`) {
      return Response.json({
        law_info: current.law_info,
        revisions: [{ ...current.revision_info, ...fixed }, current.revision_info],
      });
    }
    const date = url.searchParams.get('asof') ?? undefined;
    return Response.json(
      date === '2028-08-01'
        ? wireText(lawBody, { law_revision_id: pending, ...placeholder })
        : wireText(lawBody, fixed),
    );
  });
  expectJsonResult(
    await runToolContract(law, { law: lawId, asof: '2028-08-01' }),
    {
      revision: { law_revision_id: pending, ...placeholder, enforcement_date_placeholder: true },
      selection: { asof: '2028-08-01' },
    },
    historyNotice(lawId),
  );
  const fixedRead = await runToolContract(law, { law: lawId, asof: '2027-04-01' });
  expectJsonResult(fixedRead, { revision: fixed });
  expect(fixedRead.structuredContent).not.toHaveProperty(
    'revision.enforcement_date_placeholder',
    expect.anything(),
  );
  expect(fetchMock).toHaveBeenCalledTimes(3);
  const textCalls = seen.filter((url) => url.pathname === `/api/2/law_data/${lawId}`);
  expect(textCalls).toHaveLength(2);
  expectTextRequest(textCalls[0]!, lawId, '2028-08-01');
  expectTextRequest(textCalls[1]!, lawId, '2027-04-01');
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
  const seen: URL[] = [];
  stubFetch((url) => {
    seen.push(url);
    if (url.pathname === `/api/2/law_revisions/${lawId}`) return Response.json(wireHistory());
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
    { selector: `${paragraph}/ParagraphSentence[1]`, markdown: '項の前置文。' },
    { selector: `${item}/ItemTitle[1]`, markdown: '一' },
    { selector: `${item}/ItemSentence[1]`, markdown: '号の前置文。' },
    { selector: `${item}/Subitem1[1]/Subitem1Title[1]`, markdown: 'イ' },
    { selector: `${item}/Subitem1[1]/Subitem1Sentence[1]`, markdown: longLeaf },
    { selector: `${paragraph}/Item[2]`, markdown: '二\n\n項の末尾。' },
    { selector: `${parent}/Paragraph[2]`, markdown: '２\n\n条の末尾。' },
  ];
  for (const offset of [0, 3, 6]) {
    const slice = units.slice(offset, offset + 3);
    expectJsonResult(await runToolContract(law, { ...query, part: parent, limit: 3, offset }), {
      revision: { law_revision_id: revision, updated },
      selection: { offset, limit: 3 },
      total_count: 8,
      count: slice.length,
      next_offset: offset + slice.length < 8 ? offset + slice.length : null,
      truncated: offset + slice.length < 8,
      units: slice,
    });
  }
  expectJsonResult(await runToolContract(law, { ...query, part: parent, offset: 11 }), {
    view: 'text',
    units: [],
    count: 0,
    total_count: 8,
    truncated: false,
    next_offset: null,
    guidance: expect.stringContaining('offset zero'),
  });
  const textCalls = seen.filter((url) => url.pathname.startsWith('/api/2/law_data/'));
  expect(textCalls).toHaveLength(5);
  for (const url of textCalls) expectTextRequest(url, revision);
});

it('repeats the column headings when an oversized appendix table is paged', async () => {
  const text = '条件'.repeat(6100);
  const header = '<tr><th>適用対象</th><th>適用条件</th></tr>';
  const selector = 'LawBody[1]/AppdxTable[1]/TableStruct[1]/Table[1]';
  const seen: URL[] = [];
  stubFetch((url) => {
    seen.push(url);
    if (url.pathname === `/api/2/law_revisions/${lawId}`) return Response.json(wireHistory());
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
  const textCalls = seen.filter((url) => url.pathname.startsWith('/api/2/law_data/'));
  expect(textCalls).toHaveLength(6);
  for (const url of textCalls) expectTextRequest(url, revision);
});

it('keeps connected row spans and figure references together when paging an oversized table', async () => {
  const text = '条件'.repeat(6100);
  const selector = 'LawBody[1]/AppdxTable[1]/TableStruct[1]/Table[1]';
  const header = '<tr><th>適用対象</th><th>適用条件</th><th>備考</th></tr>';
  const seen: URL[] = [];
  stubFetch((url) => {
    seen.push(url);
    if (url.pathname === `/api/2/law_revisions/${lawId}`) return Response.json(wireHistory());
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
  const textCalls = seen.filter((url) => url.pathname.startsWith('/api/2/law_data/'));
  expect(textCalls).toHaveLength(2);
  for (const url of textCalls) expectTextRequest(url, revision);
});

it('rebuilds the same pinned revision when the text endpoint reports a correction', async () => {
  let observedUpdate = updated;
  let sentence = '訂正前。';
  const seen: URL[] = [];
  const fetchMock = stubFetch((url) => {
    seen.push(url);
    if (url.pathname === `/api/2/law_revisions/${lawId}`) return Response.json(wireHistory());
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
      provisions: [{ markdown: '第一条\n\n訂正後。' }],
    },
  );
  expect(fetchMock).toHaveBeenCalledTimes(3);
  const textCalls = seen.filter((url) => url.pathname === `/api/2/law_data/${revision}`);
  expect(textCalls).toHaveLength(2);
  for (const url of textCalls) expectTextRequest(url, revision);
  expect(seen.filter((url) => url.pathname === `/api/2/law_revisions/${lawId}`)).toHaveLength(1);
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
  const seen: URL[] = [];
  stubFetch((url) => {
    seen.push(url);
    if (url.pathname === `/api/2/law_revisions/${lawId}`) return Response.json(wireHistory());
    if (url.pathname === `/api/2/law_data/${absent}`) {
      return Response.json({ code: '404004', message: '法令情報なし' }, { status: 404 });
    }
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
  const textCalls = seen.filter((url) => url.pathname.startsWith('/api/2/law_data/'));
  expect(textCalls).toHaveLength(3);
  expectTextRequest(textCalls[0]!, revision);
  expectTextRequest(textCalls[1]!, revision);
  expectTextRequest(textCalls[2]!, absent);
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
  const seen: URL[] = [];
  const fetchMock = stubFetch((url) => {
    seen.push(url);
    if (url.pathname === `/api/2/law_revisions/${lawId}`) return Response.json(wireHistory());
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
  expect(fetchMock).toHaveBeenCalledTimes(3);
  expect(seen.map((url) => url.pathname)).toEqual([
    `/api/2/law_data/${revision}`,
    `/api/2/law_data/${revision}`,
    `/api/2/law_revisions/${lawId}`,
  ]);
  expectTextRequest(seen[0]!, revision);
  expectTextRequest(seen[1]!, revision);
});

it('includes stable error reasons and recovery hints on both surfaces', async () => {
  const seen: URL[] = [];
  stubFetch((url) => {
    seen.push(url);
    if (url.pathname === `/api/2/law_revisions/${lawId}`) return Response.json(wireHistory());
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
  const textCalls = seen.filter((url) => url.pathname.startsWith('/api/2/law_data/'));
  expect(textCalls).toHaveLength(1);
  expectTextRequest(textCalls[0]!, revision);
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
  const rejectedUrls: URL[] = [];
  stubFetch((url) => {
    rejectedUrls.push(url);
    return Response.json({ code: '400001', message: '不正な指定' }, { status: 400 });
  });
  const rejected = await runToolContract(law, { law: lawId });
  expectTextRequest(rejectedUrls[0]!, lawId);
  const upstreamHint =
    'Call jplaw_list_reference with topic upstream_errors to check the reported code.';
  expectError(rejected, JsonRpcErrorCode.InvalidParams, upstreamHint);
  expect(rejected.structuredContent).toMatchObject({
    error: { data: { reason: 'upstream_rejected_query', recovery: { hint: upstreamHint } } },
  });
});

it('decodes valid base64 with ASCII whitespace without Uint8Array.fromBase64 and rejects malformed XML/base64 with cause', () => {
  const fromBase64Spy =
    'fromBase64' in Uint8Array
      ? vi.spyOn(Uint8Array as unknown as { fromBase64: (s: string) => Uint8Array }, 'fromBase64')
      : undefined;
  const rawXml = `<Law LawId="${lawId}"><LawNum>${current.law_info.law_num}</LawNum><LawBody><MainProvision/></LawBody></Law>`;
  const validB64 = Buffer.from(rawXml, 'utf8').toString('base64');
  const wrappedB64 = `  ${validB64.slice(0, 12)}\r\n\t${validB64.slice(12, 24)}\f ${validB64.slice(24)}\n`;
  const body = parseLawXml(wrappedB64, lawId, current.law_info.law_num);
  expect(body.tagName).toBe('LawBody');
  if (fromBase64Spy) {
    expect(fromBase64Spy).not.toHaveBeenCalled();
    fromBase64Spy.mockRestore();
  }

  const expectSerializationError = (encoded: string, lawNum?: string) => {
    let caught: unknown;
    try {
      parseLawXml(encoded, lawId, lawNum);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(McpError);
    if (!(caught instanceof McpError)) throw new Error('Expected McpError');
    expect(caught.code).toBe(JsonRpcErrorCode.SerializationError);
    return caught;
  };

  // Malformed base64 variants must all throw SerializationError
  const malformedBase64 = [
    '',
    '   \r\n\t ',
    `${validB64}!!!`,
    `${validB64}A`,
    'A===',
    '====',
    'AA==AA==',
    'AB=C',
    'SGVs-G8=',
    'SGVs_G8=',
    'SGVs\u000bG8=',
  ];
  for (const bad of malformedBase64) expectSerializationError(bad, current.law_info.law_num);

  // Invalid UTF-8 bytes preserve cause on SerializationError
  expect(
    expectSerializationError(Buffer.from([0xff, 0xfe, 0xfd]).toString('base64')).cause,
  ).toBeInstanceOf(TypeError);

  // Malformed XML preserves parser cause on SerializationError
  expect(
    expectSerializationError(Buffer.from('<Law><LawBody>', 'utf8').toString('base64')).cause,
  ).toBeInstanceOf(Error);

  // DTD, wrong root, LawId/LawBody/LawNum mismatches throw SerializationError
  const badXmls = [
    `<!DOCTYPE Law><Law LawId="${lawId}"><LawNum>${current.law_info.law_num}</LawNum><LawBody/></Law>`,
    `<Other><LawNum>${current.law_info.law_num}</LawNum><LawBody/></Other>`,
    `<Law LawId="999AC0000000099"><LawNum>${current.law_info.law_num}</LawNum><LawBody/></Law>`,
    `<Law LawId="${lawId}"><LawNum>${current.law_info.law_num}</LawNum></Law>`,
    `<Law LawId="${lawId}"><LawNum>${current.law_info.law_num}</LawNum><LawBody/><LawBody/></Law>`,
    `<Law LawId="${lawId}"><LawBody/></Law>`,
    `<Law LawId="${lawId}"><LawNum>昭和二十年法律第一号</LawNum><LawBody/></Law>`,
  ];
  for (const xml of badXmls) {
    expectSerializationError(Buffer.from(xml, 'utf8').toString('base64'), current.law_info.law_num);
  }

  // Unrelated runtime errors are not swallowed as SerializationError
  expect(() => parseLawXml(null as unknown as string, lawId)).toThrow(TypeError);
});

it('omits synthetic paragraph numbers when ParagraphNum is empty while preserving published numbers', async () => {
  const body = `
<Preamble>
<Paragraph Num="1"><ParagraphNum/><ParagraphSentence><Sentence>前文第一段落。</Sentence></ParagraphSentence></Paragraph>
<Paragraph Num="2"><ParagraphNum/><ParagraphSentence><Sentence>前文第二段落。</Sentence></ParagraphSentence></Paragraph>
</Preamble>
<MainProvision>
<Article Num="90"><ArticleCaption>（公序良俗）</ArticleCaption><ArticleTitle>第九十条</ArticleTitle>
<Paragraph Num="1"><ParagraphNum/><ParagraphSentence><Sentence>公の秩序に反する法律行為は、無効とする。</Sentence></ParagraphSentence></Paragraph>
<Paragraph Num="2"><ParagraphNum>２</ParagraphNum><ParagraphSentence><Sentence>第二項本文。</Sentence></ParagraphSentence></Paragraph>
</Article>
<Paragraph Num="1"><ParagraphNum>１</ParagraphNum><ParagraphSentence><Sentence>元号は、政令で定める。</Sentence></ParagraphSentence></Paragraph>
</MainProvision>`;
  stubFetch((url) => {
    if (url.pathname === `/api/2/law_revisions/${lawId}`) {
      return Response.json({ law_info: current.law_info, revisions: [current.revision_info] });
    }
    return Response.json(wireText(body));
  });
  expectJsonResult(
    await runToolContract(provision, { law_revision_id: revision, provisions: ['第九十条'] }),
    {
      provisions: [
        {
          status: 'found',
          markdown:
            '（公序良俗）\n\n第九十条\n\n公の秩序に反する法律行為は、無効とする。\n\n２\n\n第二項本文。',
        },
      ],
    },
  );
  expectJsonResult(await runToolContract(law, { law_revision_id: revision, part: '前文' }), {
    units: [{ markdown: '前文第一段落。\n\n前文第二段落。' }],
  });
  expectJsonResult(
    await runToolContract(law, {
      law_revision_id: revision,
      part: 'LawBody[1]/MainProvision[1]/Paragraph[1]',
    }),
    {
      units: [{ markdown: '１\n\n元号は、政令で定める。' }],
    },
  );
});

it('keeps a verified later enforced revision quiet and skips history for a part miss', async () => {
  const fetchMock = stubFetch((url) =>
    url.pathname === `/api/2/law_revisions/${lawId}`
      ? Response.json(
          wireHistory([
            { ...current.revision_info, law_revision_id: revisionId(lawId, '20260301') },
            { ...current.revision_info, current_revision_status: 'PreviousEnforced' },
          ]),
        )
      : Response.json(wireText(lawBody, { current_revision_status: 'PreviousEnforced' })),
  );
  expectJsonResult(await runToolContract(law, { law_revision_id: revision, part: '別表第9' }), {
    found: false,
  });
  expect(fetchMock).toHaveBeenCalledTimes(1);
  const result = await runToolContract(law, { law_revision_id: revision });
  expectJsonResult(result, { found: true });
  expect(fetchMock).toHaveBeenCalledTimes(3);
  expect(result.structuredContent).not.toHaveProperty('upcoming_revisions');
  expect(result.structuredContent).not.toHaveProperty('notice');
});

function historyNotice(id: string) {
  return `Could not verify upcoming revisions for ${id}. Retry with jplaw_list_revisions using this law ID.`;
}

it('keeps the deferred batch and warns when history omits the served revision', async () => {
  const another = { ...current.revision_info, law_revision_id: revisionId(lawId, '20260301') };
  stubFetch((url) =>
    url.pathname === `/api/2/law_revisions/${lawId}`
      ? Response.json(wireHistory([another]))
      : Response.json(wireText()),
  );
  const result = await runToolContract(provision, {
    law_revision_id: revision,
    provisions: [...Array<string>(10).fill('第四条の三の二'), '第七条'],
  });
  expectJsonResult(
    result,
    { found: true, deferred: ['第七条'], provisions: Array(10).fill({ status: 'found' }) },
    `Processed 10 of 11 provisions. Call again with deferred and the returned law_revision_id. ${historyNotice(lawId)}`,
  );
  expect(result.structuredContent).not.toHaveProperty('upcoming_revisions');
});

it.each(['defer', 'displace'])(
  'warns when required refreshes %s the history check',
  async (mode) => {
    const { revisions } = await import('@/services/catalog/catalog-service.js');
    const release = Promise.withResolvers<void>();
    const controller = new AbortController();
    const required: ReturnType<typeof revisions>[] = [];
    let attempted = false;
    vi.stubGlobal('fetch', async (url: URL, init: RequestInit) => {
      const text = url.pathname.startsWith('/api/2/law_data/');
      const optional = url.pathname === `/api/2/law_revisions/${lawId}`;
      if ((mode === 'defer' && text) || (mode === 'displace' && optional)) {
        for (const id of ['1', '2', '3', '4']) {
          required.push(revisions(`502AC000000000${id}`, controller.signal));
        }
      }
      if (text) return Response.json(wireText());
      if (optional) {
        attempted = true;
        init.signal?.throwIfAborted();
        return Response.json(wireHistory());
      }
      await release.promise;
      return Response.json({ code: '404001', message: 'なし' }, { status: 404 });
    });
    const result = await runToolContract(law, { law_revision_id: revision, part: '本則' });
    release.resolve();
    expect(await Promise.all(required)).toMatchObject(Array(4).fill({ found: false }));
    expect(attempted).toBe(mode === 'displace');
    expectJsonResult(result, { found: true, view: 'text' }, historyNotice(lawId));
    expect(result.structuredContent).not.toHaveProperty('upcoming_revisions');
  },
);

it('reports law-level upcoming_revisions earliest-first across same-date and sparse UnEnforced rows and degrades best-effort', async () => {
  const stagedLawId = '507AC0000000056';
  const stagedCurrent = `${stagedLawId}_20250606_000000000000000`;
  const stagedNext1 = `${stagedLawId}_20271205_000000000000000`;
  const stagedNext2 = `${stagedLawId}_20280613_000000000000000`;
  const stagedLawInfo = {
    law_type: 'Act',
    law_id: stagedLawId,
    law_num: '令和七年法律第五十六号',
    law_num_era: 'Reiwa',
    law_num_year: 7,
    law_num_type: 'Act',
    law_num_num: '056',
    promulgation_date: '2025-06-06',
  };
  const stagedRevisions = [
    {
      law_revision_id: stagedNext2,
      law_type: 'Act',
      law_title: '譲渡担保契約及び所有権留保契約に関する法律',
      abbrev: null,
      category: '民事',
      updated: '2025-06-16T12:59:15+09:00',
      amendment_promulgate_date: '2025-06-06',
      amendment_enforcement_date: null,
      amendment_enforcement_comment: '関係法律の整備に関する法律の施行の日',
      amendment_scheduled_enforcement_date: '2028-06-13',
      amendment_law_id: null,
      amendment_law_title: null,
      amendment_law_num: null,
      repeal_status: 'None',
      repeal_date: null,
      remain_in_force: false,
      current_revision_status: 'UnEnforced',
    },
    {
      law_revision_id: stagedNext1,
      law_type: 'Act',
      law_title: '譲渡担保契約及び所有権留保契約に関する法律',
      abbrev: null,
      category: '民事',
      updated: '2025-06-16T12:56:54+09:00',
      amendment_promulgate_date: '2025-06-06',
      amendment_enforcement_date: '2027-12-05',
      amendment_enforcement_comment:
        '公布の日から起算して二年六月を超えない範囲内において政令で定める日',
      amendment_scheduled_enforcement_date: '2027-12-05',
      amendment_law_id: null,
      amendment_law_title: null,
      amendment_law_num: null,
      repeal_status: 'None',
      repeal_date: null,
      remain_in_force: false,
      current_revision_status: 'UnEnforced',
    },
    {
      law_revision_id: stagedCurrent,
      law_type: 'Act',
      law_title: '譲渡担保契約及び所有権留保契約に関する法律',
      abbrev: null,
      category: '民事',
      updated: '2025-06-06T09:59:54+09:00',
      amendment_promulgate_date: '2025-06-06',
      amendment_enforcement_date: '2025-06-06',
      amendment_enforcement_comment: null,
      amendment_scheduled_enforcement_date: null,
      amendment_law_id: null,
      amendment_law_title: null,
      amendment_law_num: null,
      repeal_status: 'None',
      repeal_date: null,
      remain_in_force: false,
      current_revision_status: 'CurrentEnforced',
    },
  ] as const;

  const stagedXml = Buffer.from(
    `<Law LawId="${stagedLawId}"><LawNum>${stagedLawInfo.law_num}</LawNum><LawBody><MainProvision>${simpleArticle(1, '第一条', '趣旨。')}</MainProvision></LawBody></Law>`,
  ).toString('base64');

  const stagedByPath = new Map(
    stagedRevisions.map((r) => [`/api/2/law_data/${r.law_revision_id}`, r]),
  );
  stubFetch((url) => {
    if (url.pathname === `/api/2/law_revisions/${stagedLawId}`) {
      return Response.json({ law_info: stagedLawInfo, revisions: stagedRevisions });
    }
    const rev = stagedByPath.get(url.pathname);
    if (rev) {
      return Response.json({
        law_info: stagedLawInfo,
        revision_info: rev,
        law_full_text: stagedXml,
      });
    }
    return new Response(null, { status: 404 });
  });

  // CurrentEnforced read returns both sparse staged UnEnforced rows earliest-first without fabricating null fields
  const fromCurrent = await runToolContract(provision, {
    law_revision_id: stagedCurrent,
    provisions: ['第一条'],
  });
  expectJsonResult(fromCurrent, {
    found: true,
    upcoming_revisions: [
      {
        law_revision_id: stagedNext1,
        amendment_enforcement_date: '2027-12-05',
        amendment_scheduled_enforcement_date: '2027-12-05',
        enforcement_date_placeholder: true,
      },
      {
        law_revision_id: stagedNext2,
        amendment_scheduled_enforcement_date: '2028-06-13',
        enforcement_date_placeholder: true,
      },
    ],
  });
  const parsedCurrent = provision.output.parse(fromCurrent.structuredContent);
  expect(parsedCurrent.upcoming_revisions?.[0]).not.toHaveProperty('amendment_law_num');
  expect(parsedCurrent.upcoming_revisions?.[0]).not.toHaveProperty('amendment_law_title');
  expect(parsedCurrent.upcoming_revisions?.[1]).not.toHaveProperty('amendment_enforcement_date');

  // Intermediate UnEnforced read returns only the later one
  expectJsonResult(await runToolContract(law, { law_revision_id: stagedNext1, part: '本則' }), {
    found: true,
    view: 'text',
    upcoming_revisions: [
      {
        law_revision_id: stagedNext2,
        amendment_scheduled_enforcement_date: '2028-06-13',
        enforcement_date_placeholder: true,
      },
    ],
  });

  // Latest UnEnforced read omits upcoming_revisions
  const fromLatest = await runToolContract(law, { law_revision_id: stagedNext2 });
  expectJsonResult(fromLatest, { found: true, view: 'outline' });
  expect(fromLatest.structuredContent).not.toHaveProperty('upcoming_revisions');
});

it('orders same-date UnEnforced revisions by /law_revisions position and propagates caller aborts while degrading transient history failures', async () => {
  const taxLawId = '340AC0000000033';
  const revCurrent = `${taxLawId}_20261201_508AC0000000012`;
  const revSame1 = `${taxLawId}_20270101_505AC0000000003`;
  const revSame2 = `${taxLawId}_20270101_506AC0000000008`;
  const revSame3 = `${taxLawId}_20270101_507AC0000000013`;
  const revSame4 = `${taxLawId}_20270101_508AC0000000012`;
  const revPrev = `${taxLawId}_20250401_507AC0000000013`;
  const taxLawInfo = {
    law_type: 'Act',
    law_id: taxLawId,
    law_num: '昭和四十年法律第三十三号',
    law_num_era: 'Showa',
    law_num_year: 40,
    law_num_type: 'Act',
    law_num_num: '033',
    promulgation_date: '1965-03-31',
  };
  const makeRev = (
    id: string,
    status: 'UnEnforced' | 'CurrentEnforced' | 'PreviousEnforced',
    date: string,
    num: string,
  ) => ({
    law_revision_id: id,
    law_type: 'Act',
    law_title: '所得税法',
    updated: '2026-09-08T14:52:58+09:00',
    amendment_enforcement_date: date,
    amendment_law_num: num,
    amendment_law_title: '所得税法等の一部を改正する法律',
    current_revision_status: status,
  });
  const taxRevs = [
    makeRev(revSame4, 'UnEnforced', '2027-01-01', '令和八年法律第十二号'),
    makeRev(revSame3, 'UnEnforced', '2027-01-01', '令和七年法律第十三号'),
    makeRev(revSame2, 'UnEnforced', '2027-01-01', '令和六年法律第八号'),
    makeRev(revSame1, 'UnEnforced', '2027-01-01', '令和五年法律第三号'),
    makeRev(revCurrent, 'CurrentEnforced', '2026-12-01', '令和八年法律第十二号'),
    makeRev(revPrev, 'PreviousEnforced', '2025-04-01', '令和七年法律第十三号'),
  ];
  const taxXml = Buffer.from(
    `<Law LawId="${taxLawId}"><LawNum>${taxLawInfo.law_num}</LawNum><LawBody><MainProvision>${simpleArticle(1, '第一条', '趣旨。')}</MainProvision></LawBody></Law>`,
  ).toString('base64');

  stubFetch((url) => {
    if (url.pathname === `/api/2/law_revisions/${taxLawId}`) {
      return Response.json({ law_info: taxLawInfo, revisions: taxRevs });
    }
    const id = url.pathname.split('/').at(-1);
    const rev = taxRevs.find((r) => r.law_revision_id === id) ?? taxRevs[4];
    return Response.json({ law_info: taxLawInfo, revision_info: rev, law_full_text: taxXml });
  });

  // Reading revSame2 (2nd of 4 same-date revisions) emits only revSame3 and revSame4, earliest-first
  expectJsonResult(
    await runToolContract(provision, { law_revision_id: revSame2, provisions: ['第一条'] }),
    {
      found: true,
      upcoming_revisions: [
        {
          law_revision_id: revSame3,
          amendment_law_num: '令和七年法律第十三号',
          amendment_law_title: '所得税法等の一部を改正する法律',
          amendment_enforcement_date: '2027-01-01',
        },
        {
          law_revision_id: revSame4,
          amendment_law_num: '令和八年法律第十二号',
          amendment_law_title: '所得税法等の一部を改正する法律',
          amendment_enforcement_date: '2027-01-01',
        },
      ],
    },
  );

  // Reading PreviousEnforced emits only later UnEnforced revisions (not CurrentEnforced)
  expectJsonResult(await runToolContract(law, { law_revision_id: revPrev }), {
    found: true,
    upcoming_revisions: [
      { law_revision_id: revSame1 },
      { law_revision_id: revSame2 },
      { law_revision_id: revSame3 },
      { law_revision_id: revSame4 },
    ],
  });

  // Best-effort degradation on 404/403/422/429/500/timeout/network failures
  vi.useFakeTimers();
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
    const controller = new AbortController();
    setTimeout(
      () => controller.abort(new DOMException('The operation timed out.', 'TimeoutError')),
      ms,
    );
    return controller.signal;
  });
  const failures: Array<(init?: RequestInit) => Response | Promise<Response>> = [
    () => Response.json({ code: '404001', message: 'なし' }, { status: 404 }),
    () => new Response(null, { status: 403 }),
    () => new Response(null, { status: 422 }),
    () => new Response(null, { status: 429, headers: { 'Retry-After': '30' } }),
    () => new Response(null, { status: 500 }),
    () => {
      throw new TypeError('network down');
    },
    (init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
      }),
  ];
  for (const [idx, failResponse] of failures.entries()) {
    const freshLawId = `502AC000000000${idx + 1}`;
    const freshRev = revisionId(freshLawId);
    const freshMeta = wireLaw(freshLawId, 'Act', '耐障害法');
    const freshXml = Buffer.from(
      `<Law LawId="${freshLawId}"><LawNum>${freshMeta.law_info.law_num}</LawNum><LawBody><MainProvision>${simpleArticle(1, '第一条', '本文。')}</MainProvision></LawBody></Law>`,
    ).toString('base64');
    vi.stubGlobal(
      'fetch',
      vi.fn((input: URL | string, init?: RequestInit) => {
        const url = new URL(input);
        if (url.origin !== 'https://laws.e-gov.go.jp') return new Response(null, { status: 404 });
        if (url.pathname === `/api/2/law_revisions/${freshLawId}`) return failResponse(init);
        return Promise.resolve(Response.json({ ...freshMeta, law_full_text: freshXml }));
      }),
    );
    const pending = runToolContract(provision, {
      law_revision_id: freshRev,
      provisions: ['第一条'],
    });
    await vi.advanceTimersByTimeAsync(6_000);
    const res = await pending;
    expectJsonResult(
      res,
      { found: true, provisions: [{ status: 'found' }] },
      historyNotice(freshLawId),
    );
    expect(res.structuredContent).not.toHaveProperty('upcoming_revisions');
  }
  // Stalled /law_revisions also degrades cleanly on jplaw_get_law after the 5s local timeout
  const stalledLawId = '502AC0000000099';
  const stalledRev = revisionId(stalledLawId);
  const stalledMeta = wireLaw(stalledLawId, 'Act', '遅延耐障害法');
  const stalledXml = Buffer.from(
    `<Law LawId="${stalledLawId}"><LawNum>${stalledMeta.law_info.law_num}</LawNum><LawBody><MainProvision>${simpleArticle(1, '第一条', '本文。')}</MainProvision></LawBody></Law>`,
  ).toString('base64');
  vi.stubGlobal(
    'fetch',
    vi.fn((input: URL | string, init?: RequestInit) => {
      const url = new URL(input);
      if (url.origin !== 'https://laws.e-gov.go.jp') return new Response(null, { status: 404 });
      if (url.pathname === `/api/2/law_revisions/${stalledLawId}`) {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), {
            once: true,
          });
        });
      }
      return Promise.resolve(Response.json({ ...stalledMeta, law_full_text: stalledXml }));
    }),
  );
  const stalledLawPending = runToolContract(law, { law_revision_id: stalledRev });
  await vi.advanceTimersByTimeAsync(6_000);
  const stalledLawRes = await stalledLawPending;
  expectJsonResult(stalledLawRes, { found: true, view: 'outline' }, historyNotice(stalledLawId));
  expect(stalledLawRes.structuredContent).not.toHaveProperty('upcoming_revisions');

  // Caller abort during a stalled /law_revisions still rejects RequestCancelled
  const stalledAbortLawId = '502AC0000000098';
  const stalledAbortRev = revisionId(stalledAbortLawId);
  const stalledAbortMeta = wireLaw(stalledAbortLawId, 'Act', '中断遅延法');
  const stalledAbortXml = Buffer.from(
    `<Law LawId="${stalledAbortLawId}"><LawNum>${stalledAbortMeta.law_info.law_num}</LawNum><LawBody><MainProvision>${simpleArticle(1, '第一条', '本文。')}</MainProvision></LawBody></Law>`,
  ).toString('base64');
  const stalledEntered = Promise.withResolvers<void>();
  vi.stubGlobal(
    'fetch',
    vi.fn((input: URL | string, init?: RequestInit) => {
      const url = new URL(input);
      if (url.origin !== 'https://laws.e-gov.go.jp') return new Response(null, { status: 404 });
      if (url.pathname === `/api/2/law_revisions/${stalledAbortLawId}`) {
        stalledEntered.resolve();
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), {
            once: true,
          });
        });
      }
      return Promise.resolve(
        Response.json({ ...stalledAbortMeta, law_full_text: stalledAbortXml }),
      );
    }),
  );
  const stalledAbortController = new AbortController();
  const stalledAbortPending = runToolContract(
    law,
    { law_revision_id: stalledAbortRev },
    { context: { signal: stalledAbortController.signal } },
  );
  await stalledEntered.promise;
  stalledAbortController.abort(new DOMException('Caller cancelled during history.', 'AbortError'));
  expectError(
    await stalledAbortPending,
    JsonRpcErrorCode.RequestCancelled,
    'Caller cancelled during history.',
  );
  vi.restoreAllMocks();
  vi.useRealTimers();

  // Caller abort during /law_revisions MUST propagate even when abort reason looks like an upstream error
  const { upcomingRevisions } = await import('@/services/law/law-service.js');
  for (const abortReason of [
    serviceUnavailable('caller cancelled with upstream-shaped error'),
    new EgovError('404004', 404),
  ]) {
    const abortLawId = abortReason instanceof EgovError ? '503AC0000000001' : '503AC0000000002';
    const abortRev = revisionId(abortLawId);
    const abortMeta = wireLaw(abortLawId, 'Act', '中断法');
    const abortXml = Buffer.from(
      `<Law LawId="${abortLawId}"><LawNum>${abortMeta.law_info.law_num}</LawNum><LawBody><MainProvision>${simpleArticle(1, '第一条', '本文。')}</MainProvision></LawBody></Law>`,
    ).toString('base64');
    const directController = new AbortController();
    stubFetch((url) => {
      if (url.pathname === `/api/2/law_revisions/${abortLawId}`) {
        directController.abort(abortReason);
        return Response.json({ code: '404004', message: '無し' }, { status: 404 });
      }
      return Response.json({ ...abortMeta, law_full_text: abortXml });
    });
    await expect(upcomingRevisions(abortLawId, abortRev, directController.signal)).rejects.toBe(
      abortReason,
    );

    const toolController = new AbortController();
    const toolLawId = abortReason instanceof EgovError ? '503AC0000000003' : '503AC0000000004';
    const toolRev = revisionId(toolLawId);
    const toolMeta = wireLaw(toolLawId, 'Act', '中断法');
    const toolXml = Buffer.from(
      `<Law LawId="${toolLawId}"><LawNum>${toolMeta.law_info.law_num}</LawNum><LawBody><MainProvision>${simpleArticle(1, '第一条', '本文。')}</MainProvision></LawBody></Law>`,
    ).toString('base64');
    stubFetch((url) => {
      if (url.pathname === `/api/2/law_revisions/${toolLawId}`) {
        toolController.abort(abortReason);
        return Response.json({ code: '404004', message: '無し' }, { status: 404 });
      }
      return Response.json({ ...toolMeta, law_full_text: toolXml });
    });
    const abortedResult = await runToolContract(
      provision,
      { law_revision_id: toolRev, provisions: ['第一条'] },
      { context: { signal: toolController.signal } },
    );
    expect(abortedResult.isError).toBe(true);
  }
});

it('validates base64 syntax in linear CPU time across 5k to 320k inputs', () => {
  const baseSize = 5_000;
  const shapes: Array<[string, (n: number) => string]> = [
    ['base64_tail_garbage', (n) => `${'AAAA'.repeat(n / 4)}!`],
    ['crlf_whitespace', (n) => `${'  \r\n'.repeat(n / 4)}!`],
    ['section_line_break', (n) => `${'§1 x'.repeat(n / 4)}\ny`],
    ['base64_then_section_break', (n) => `${'AAAA'.repeat(n / 4)}\n§1 x`],
  ];
  const runRejected = (input: string) => {
    try {
      parseLawXml(input, lawId);
    } catch {
      // Expected SerializationError after full scan.
    }
  };
  const measureCpuUs = (input: string, reps: number, runs: number) => {
    let best = Infinity;
    for (let run = 0; run < runs; run++) {
      const before = process.threadCpuUsage();
      for (let r = 0; r < reps; r++) runRejected(input);
      const delta = process.threadCpuUsage(before);
      const total = delta.user + delta.system;
      if (total < best) best = total;
    }
    return best;
  };

  for (const [, build] of shapes) {
    const baseInput = build(baseSize);
    // Warmup JIT before timing
    for (let w = 0; w < 10; w++) runRejected(baseInput);
    for (const factor of [2, 4, 8, 16, 32, 64]) {
      const largerInput = build(baseSize * factor);
      const baseUs = measureCpuUs(baseInput, 12, 5);
      const largeUs = measureCpuUs(largerInput, 12, 3);
      const floorUs = Math.max(baseUs, 150);
      expect(largeUs).toBeLessThanOrEqual(floorUs * factor * 4);
    }
  }
}, 0);
