/**
 * @fileoverview Revision comparison contracts for jplaw_compare_revisions (#55).
 * @module tests/law/compare-revisions.test
 */
import { Buffer } from 'node:buffer';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { compareRevisions as compareRevisionsType } from '@/mcp-server/tools/definitions/compare-revisions.tool.js';
import {
  expectError,
  expectJsonResult,
  revisionId,
  stubFetch,
  wireLaw,
} from '../keyword/fixtures.js';

const lawId = '415AC0000000057';
const otherLawId = '345AC0000000048';
const rev1 = `${lawId}_20240101_000000000000000`;
const rev2 = `${lawId}_20260401_508AC0000000056`;
const rev3 = `${lawId}_20281223_508AC0000000046`;
const otherRev = revisionId(otherLawId, '20260401');

let compareRevisions: typeof compareRevisionsType;

function wireDoc(
  rev: string,
  lawBody: string,
  overrides: Partial<{
    updated: string;
    current_revision_status: string;
    amendment_enforcement_date: string | null;
    amendment_scheduled_enforcement_date: string | null;
    attached_files: { src: string; law_revision_id: string; updated?: string }[];
  }> = {},
) {
  const base = wireLaw(lawId, 'Act', '個人情報の保護に関する法律');
  return {
    ...base,
    revision_info: {
      ...base.revision_info,
      law_revision_id: rev,
      updated: overrides.updated ?? '2026-04-01T00:00:00+09:00',
      current_revision_status: overrides.current_revision_status ?? 'CurrentEnforced',
      ...(overrides.amendment_enforcement_date !== undefined && {
        amendment_enforcement_date: overrides.amendment_enforcement_date,
      }),
      ...(overrides.amendment_scheduled_enforcement_date !== undefined && {
        amendment_scheduled_enforcement_date: overrides.amendment_scheduled_enforcement_date,
      }),
    },
    law_full_text: Buffer.from(
      `<Law LawId="${lawId}"><LawNum>${base.law_info.law_num}</LawNum><LawBody>${lawBody}</LawBody></Law>`,
    ).toString('base64'),
    ...(overrides.attached_files && {
      attached_files_info: { attached_files: overrides.attached_files },
    }),
  };
}

function article(num: string, title: string, paragraphs: string, caption?: string) {
  return `<Article Num="${num}">${caption ? `<ArticleCaption>${caption}</ArticleCaption>` : ''}<ArticleTitle>${title}</ArticleTitle>${paragraphs}</Article>`;
}

function para(num: number, text: string, extra = '') {
  return (
    `<Paragraph Num="${num}"><ParagraphNum/>` +
    `<ParagraphSentence><Sentence>${text}</Sentence></ParagraphSentence>${extra}</Paragraph>`
  );
}

beforeEach(async () => {
  vi.resetModules();
  ({ compareRevisions } = await import('@/mcp-server/tools/definitions/compare-revisions.tool.js'));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it('defaults from_revision_id to the immediate predecessor, keys by provision address, ignores whitespace/figure-revision noise and amendment supplements, and omits appendix text', async () => {
  const fromBody = `
<MainProvision>
  ${article('1', '第一条', para(1, '目的は変わらない。', '<FigStruct><Fig src="./pict/a.png"/></FigStruct>'), '（目的）')}
  ${article('2', '第二条', para(1, '旧定義本文。') + para(2, '不変の第二項。'))}
  ${article('3', '第三条', para(1, '削除される第三条。'))}
  ${article('4', '第四条', para(1, '第四条は位置がずれても不変。'), '（旧見出し）')}
</MainProvision>
<SupplProvision>
  <SupplProvisionLabel>附則</SupplProvisionLabel>
  ${para(1, '制定附則の単独項（旧）。')}
  ${article('1', '第一条', para(1, '制定附則第一条（不変）。'))}
</SupplProvision>
<SupplProvision AmendLawNum="令和七年法律第一号">
  <SupplProvisionLabel>附則</SupplProvisionLabel>
  ${article('1', '第一条', para(1, '改正附則の旧文言。'))}
</SupplProvision>
<AppdxTable><AppdxTableTitle>別表第一</AppdxTableTitle><TableStruct><Table><TableRow><TableColumn><Sentence>旧表セル</Sentence><FigStruct><Fig src="./pict/a.png"/></FigStruct></TableColumn></TableRow></Table></TableStruct></AppdxTable>
<AppdxTable><AppdxTableTitle>別表第二</AppdxTableTitle><TableStruct><Table><TableRow><TableColumn><Sentence>不変表</Sentence><FigStruct><Fig src="./pict/a.png"/></FigStruct></TableColumn></TableRow></Table></TableStruct></AppdxTable>
<AppdxTable><AppdxTableTitle>別表第三</AppdxTableTitle><TableStruct><Table><TableRow><TableColumn><Sentence>廃止表</Sentence></TableColumn></TableRow></Table></TableStruct></AppdxTable>
`;

  const toBody = `
<MainProvision>
  ${article('1', '第一条', para(1, '目的は変わらない。   \n ', '<FigStruct><Fig src="./pict/a.png"/></FigStruct>'), '（目的）')}
  ${article('1_2', '第一条の二', para(1, '新設された枝番条文。'))}
  ${article('2', '第二条', para(1, '新定義本文。') + para(2, '不変の第二項。'))}
  <Article Num="3" Delete="true"><ArticleTitle>第三条</ArticleTitle><Paragraph Num="1"><ParagraphSentence><Sentence>削除</Sentence></ParagraphSentence></Paragraph></Article>
  ${article('4', '第四条', para(1, '第四条は位置がずれても不変。'), '（新見出し）')}
</MainProvision>
<SupplProvision AmendLawNum="令和八年法律第五十六号">
  <SupplProvisionLabel>附則</SupplProvisionLabel>
  ${article('1', '第一条', para(1, '先頭に挿入された改正附則。'))}
  <SupplProvisionAppdxTable><SupplProvisionAppdxTableTitle>改正附則別表</SupplProvisionAppdxTableTitle></SupplProvisionAppdxTable>
</SupplProvision>
<SupplProvision>
  <SupplProvisionLabel>附則</SupplProvisionLabel>
  ${para(1, '制定附則の単独項（新）。')}
  ${article('1', '第一条', para(1, '制定附則第一条（不変）。'))}
</SupplProvision>
<AppdxTable><AppdxTableTitle>別表第一</AppdxTableTitle><TableStruct><Table><TableRow><TableColumn><Sentence>新表セル</Sentence><FigStruct><Fig src="./pict/a.png"/></FigStruct></TableColumn></TableRow></Table></TableStruct></AppdxTable>
<AppdxTable><AppdxTableTitle>別表第二</AppdxTableTitle><TableStruct><Table><TableRow><TableColumn><Sentence>不変表</Sentence><FigStruct><Fig src="./pict/a.png"/></FigStruct></TableColumn></TableRow></Table></TableStruct></AppdxTable>
<AppdxTable><AppdxTableTitle>別表第四</AppdxTableTitle><TableStruct><Table><TableRow><TableColumn><Sentence>追加表</Sentence></TableColumn></TableRow></Table></TableStruct></AppdxTable>
`;

  const baseMeta = wireLaw(lawId, 'Act', '個人情報の保護に関する法律');
  const seen: string[] = [];
  stubFetch((url) => {
    seen.push(url.pathname);
    if (url.pathname === `/api/2/law_revisions/${lawId}`) {
      return Response.json({
        law_info: baseMeta.law_info,
        revisions: [
          {
            ...baseMeta.revision_info,
            law_revision_id: rev3,
            current_revision_status: 'UnEnforced',
            amendment_scheduled_enforcement_date: '2028-12-23',
          },
          { ...baseMeta.revision_info, law_revision_id: rev2 },
          { ...baseMeta.revision_info, law_revision_id: rev1 },
        ],
      });
    }
    if (url.pathname === `/api/2/law_data/${rev2}`) {
      return Response.json(
        wireDoc(rev2, fromBody, {
          updated: '2026-04-01T00:00:00+09:00',
          attached_files: [{ src: './pict/a.png', law_revision_id: rev2 }],
        }),
      );
    }
    if (url.pathname === `/api/2/law_data/${rev3}`) {
      return Response.json(
        wireDoc(rev3, toBody, {
          updated: '2026-06-01T00:00:00+09:00',
          current_revision_status: 'UnEnforced',
          amendment_scheduled_enforcement_date: '2028-12-23',
          attached_files: [{ src: './pict/a.png', law_revision_id: rev3 }],
        }),
      );
    }
    throw new Error(`Unexpected path: ${url.pathname}`);
  });

  // 1. Default include_text: false omits before_markdown / after_markdown
  const summary = await runToolContract(compareRevisions, { to_revision_id: rev3.toLowerCase() });
  expectJsonResult(summary, {
    found: true,
    law: { law_id: lawId },
    from_revision: { law_revision_id: rev2, updated: '2026-04-01T00:00:00+09:00' },
    to_revision: {
      law_revision_id: rev3,
      updated: '2026-06-01T00:00:00+09:00',
      enforcement_date_placeholder: true,
    },
    count: 8,
    total_count: 8,
    next_offset: null,
    truncated: false,
    changes: [
      {
        status: 'added',
        address: { scope: 'main', article: '1_2', paragraph: 1 },
        label: '第一条の二第一項',
      },
      {
        status: 'modified',
        address: { scope: 'main', article: '2', paragraph: 1 },
        label: '第二条第一項',
      },
      {
        status: 'removed',
        address: { scope: 'main', article: '3', paragraph: 1 },
        label: '第三条第一項',
      },
      {
        status: 'modified',
        address: { scope: 'main', article: '4', paragraph: 1 },
        label: '第四条第一項',
      },
      { status: 'modified', label: '附則第一項' },
      { status: 'modified', label: '別表第一' },
      { status: 'removed', label: '別表第三' },
      { status: 'added', label: '別表第四' },
    ],
  });
  const parsedSummary = compareRevisions.output.parse(summary.structuredContent);
  for (const change of parsedSummary.changes ?? []) {
    expect(change).not.toHaveProperty('before_markdown');
    expect(change).not.toHaveProperty('after_markdown');
  }
  expect(parsedSummary.changes?.[4]).not.toHaveProperty('address');
  expect(parsedSummary.changes?.[5]).not.toHaveProperty('address');
  expect(seen).toEqual([
    `/api/2/law_revisions/${lawId}`,
    `/api/2/law_data/${rev2}`,
    `/api/2/law_data/${rev3}`,
  ]);

  // 2. include_text: true adds before/after_markdown on provisions (including standalone) and omits them on appendices
  const withText = await runToolContract(compareRevisions, {
    from_revision_id: rev2,
    to_revision_id: rev3,
    include_text: true,
  });
  expectJsonResult(withText, {
    found: true,
    count: 8,
    total_count: 8,
    changes: [
      { status: 'added', after_markdown: expect.stringContaining('新設された枝番条文。') },
      {
        status: 'modified',
        before_markdown: expect.stringContaining('旧定義本文。'),
        after_markdown: expect.stringContaining('新定義本文。'),
      },
      { status: 'removed', before_markdown: expect.stringContaining('削除される第三条。') },
      {
        status: 'modified',
        before_markdown: expect.stringContaining('（旧見出し）'),
        after_markdown: expect.stringContaining('（新見出し）'),
      },
      {
        status: 'modified',
        label: '附則第一項',
        before_markdown: expect.stringContaining('制定附則の単独項（旧）。'),
        after_markdown: expect.stringContaining('制定附則の単独項（新）。'),
      },
      { status: 'modified', label: '別表第一' },
      { status: 'removed', label: '別表第三' },
      { status: 'added', label: '別表第四' },
    ],
  });
  const parsedText = compareRevisions.output.parse(withText.structuredContent);
  expect(parsedText.changes?.[0]).not.toHaveProperty('before_markdown');
  expect(parsedText.changes?.[2]).not.toHaveProperty('after_markdown');
  for (const appdx of parsedText.changes?.slice(5) ?? []) {
    expect(appdx).not.toHaveProperty('address');
    expect(appdx).not.toHaveProperty('before_markdown');
    expect(appdx).not.toHaveProperty('after_markdown');
  }
});

it('pages changes with dynamic defaults (10 with text, 25 without), clamps oversized limits, and names the remainder', async () => {
  const fromArticles = Array.from({ length: 30 }, (_, i) =>
    article(String(i + 1), `第${i + 1}条`, para(1, `旧本文${i + 1}`)),
  ).join('');
  const toArticles = Array.from({ length: 30 }, (_, i) =>
    article(String(i + 1), `第${i + 1}条`, para(1, `新本文${i + 1}`)),
  ).join('');
  stubFetch((url) => {
    if (url.pathname === `/api/2/law_data/${rev1}`) {
      return Response.json(wireDoc(rev1, `<MainProvision>${fromArticles}</MainProvision>`));
    }
    if (url.pathname === `/api/2/law_data/${rev2}`) {
      return Response.json(wireDoc(rev2, `<MainProvision>${toArticles}</MainProvision>`));
    }
    throw new Error(`Unexpected path: ${url.pathname}`);
  });

  // Default without text = 25, remainder = 5
  const page1 = await runToolContract(compareRevisions, {
    from_revision_id: rev1,
    to_revision_id: rev2,
  });
  expectJsonResult(
    page1,
    { found: true, count: 25, total_count: 30, next_offset: 25, truncated: true },
    '5 more changed items remain. Call jplaw_compare_revisions again with offset 25 and the same revision IDs.',
  );

  // Continuation with offset 25 finishes cleanly with no remainder notice
  const page2 = await runToolContract(compareRevisions, {
    from_revision_id: rev1,
    to_revision_id: rev2,
    offset: 25,
  });
  expectJsonResult(page2, {
    found: true,
    count: 5,
    total_count: 30,
    next_offset: null,
    truncated: false,
  });
  expect(page2.structuredContent).not.toHaveProperty('notice');

  // Default with include_text: true = 10, remainder = 20
  const textPage = await runToolContract(compareRevisions, {
    from_revision_id: rev1,
    to_revision_id: rev2,
    include_text: true,
  });
  expectJsonResult(
    textPage,
    { found: true, count: 10, total_count: 30, next_offset: 10, truncated: true },
    '20 more changed items remain. Call jplaw_compare_revisions again with offset 10 and the same revision IDs.',
  );

  // Oversized limit clamps to 100 with notice; offset past end returns restart notice
  const clamped = await runToolContract(compareRevisions, {
    from_revision_id: rev1,
    to_revision_id: rev2,
    limit: 500,
    offset: 50,
  });
  expectJsonResult(
    clamped,
    { found: true, count: 0, total_count: 30, next_offset: null, truncated: false, changes: [] },
    'Requested limit 500 reduced to 100. This offset is past the changed items. Retry with offset 0.',
  );
});

it('handles identical revisions in one fetch and returns found: false when no predecessor or revision exists', async () => {
  const baseMeta = wireLaw(lawId, 'Act', '個人情報の保護に関する法律');
  const seen: string[] = [];
  stubFetch((url) => {
    seen.push(url.pathname);
    if (url.pathname === `/api/2/law_revisions/${lawId}`) {
      return Response.json({
        law_info: baseMeta.law_info,
        revisions: [{ ...baseMeta.revision_info, law_revision_id: rev1 }],
      });
    }
    if (url.pathname === `/api/2/law_data/${rev1}`) {
      return Response.json(
        wireDoc(rev1, `<MainProvision>${article('1', '第一条', para(1, '本文'))}</MainProvision>`),
      );
    }
    return Response.json({ code: '404004', message: '法令なし' }, { status: 404 });
  });

  // Same revision ID: single fetch, 0 changes
  const same = await runToolContract(compareRevisions, {
    from_revision_id: rev1,
    to_revision_id: rev1,
  });
  expectJsonResult(same, { found: true, count: 0, total_count: 0, next_offset: null, changes: [] });
  expect(seen).toEqual([`/api/2/law_data/${rev1}`]);

  // Earliest revision has no predecessor
  const oldest = await runToolContract(compareRevisions, { to_revision_id: rev1 });
  expectJsonResult(oldest, {
    found: false,
    law: { law_id: lawId },
    guidance: expect.stringContaining('no predecessor'),
    count: 0,
    total_count: 0,
    next_offset: null,
  });

  // to_revision_id absent from history
  const missingInHistory = await runToolContract(compareRevisions, { to_revision_id: rev2 });
  expectJsonResult(missingInHistory, {
    found: false,
    guidance: expect.stringContaining('not found in this law'),
  });

  // Explicit missing revision (404004)
  const missingDoc = await runToolContract(compareRevisions, {
    from_revision_id: rev1,
    to_revision_id: rev2,
  });
  expectJsonResult(missingDoc, {
    found: false,
    count: 0,
    total_count: 0,
    guidance: expect.stringContaining('jplaw_list_revisions'),
  });
});

it('validates conflicting laws before fetching and fails retryably on deadline expiry without partial changes', async () => {
  const fetchMock = stubFetch(() => {
    throw new Error('Unexpected fetch');
  });

  // Different laws in from_revision_id vs to_revision_id rejected before fetching
  const crossLaw = await runToolContract(compareRevisions, {
    from_revision_id: otherRev,
    to_revision_id: rev2,
  });
  expectError(crossLaw, JsonRpcErrorCode.ValidationError, 'jplaw_list_revisions');
  expect(crossLaw.structuredContent).toMatchObject({
    error: { data: { reason: 'conflicting_revision' } },
  });
  expect(fetchMock).not.toHaveBeenCalled();

  // law selector pointing to a different law than to_revision_id
  const wrongLaw = await runToolContract(compareRevisions, {
    law: otherLawId,
    from_revision_id: rev1,
    to_revision_id: rev2,
  });
  expectError(wrongLaw, JsonRpcErrorCode.ValidationError, 'jplaw_list_revisions');
  expect(wrongLaw.structuredContent).toMatchObject({
    error: { data: { reason: 'conflicting_revision' } },
  });

  // Deadline expiry while one revision hangs -> typed retryable comparison_timeout with NO changes
  const nativeTimeout = AbortSignal.timeout.bind(AbortSignal);
  const deadline = new AbortController();
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) =>
    ms === 47_000 ? deadline.signal : nativeTimeout(ms),
  );
  let abortedSecondLeg = false;
  let resolveSecondLegStarted!: () => void;
  const secondLegStarted = new Promise<void>((resolve) => {
    resolveSecondLegStarted = resolve;
  });
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url,
      );
      if (url.pathname === `/api/2/law_data/${rev1}`) {
        return Promise.resolve(
          Response.json(
            wireDoc(
              rev1,
              `<MainProvision>${article('1', '第一条', para(1, '本文'))}</MainProvision>`,
            ),
          ),
        );
      }
      resolveSecondLegStarted();
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener(
          'abort',
          () => {
            abortedSecondLeg = true;
            reject(init.signal?.reason);
          },
          { once: true },
        );
      });
    }),
  );

  const pendingTimeout = runToolContract(compareRevisions, {
    from_revision_id: rev1,
    to_revision_id: rev2,
  });
  await secondLegStarted;
  deadline.abort(new DOMException('The operation timed out.', 'TimeoutError'));
  const timedOut = await pendingTimeout;
  expectError(timedOut, JsonRpcErrorCode.Timeout, 'Retry jplaw_compare_revisions');
  expect(timedOut.structuredContent).toMatchObject({
    error: { data: { reason: 'comparison_timeout', retryable: true } },
  });
  expect(timedOut.structuredContent).not.toHaveProperty('changes');
  expect(abortedSecondLeg).toBe(true);
  vi.restoreAllMocks();

  // Upstream HTTP 400 surfaces as upstream_rejected_query with upstream code
  vi.stubGlobal(
    'fetch',
    vi.fn(() =>
      Promise.resolve(
        Response.json({ code: '400001', message: '不正なリクエスト' }, { status: 400 }),
      ),
    ),
  );
  const rejected = await runToolContract(compareRevisions, {
    from_revision_id: rev1,
    to_revision_id: rev2,
  });
  expectError(rejected, JsonRpcErrorCode.InvalidParams, 'upstream_errors');
  expect(rejected.structuredContent).toMatchObject({
    error: { data: { reason: 'upstream_rejected_query', upstream_code: '400001' } },
  });

  // Caller cancellation propagates as RequestCancelled, never comparison_timeout
  const caller = new AbortController();
  vi.stubGlobal(
    'fetch',
    vi.fn((_input: string | URL | Request, init?: RequestInit) => {
      caller.abort(new DOMException('Caller cancelled comparison', 'AbortError'));
      return new Promise<Response>((_resolve, reject) => {
        if (init?.signal?.aborted) {
          reject(init.signal.reason);
          return;
        }
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
      });
    }),
  );
  const cancelled = await runToolContract(
    compareRevisions,
    { from_revision_id: rev1, to_revision_id: rev2 },
    { context: { signal: caller.signal } },
  );
  expectError(cancelled, JsonRpcErrorCode.RequestCancelled, 'Caller cancelled comparison');
});
