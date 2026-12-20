/**
 * @fileoverview Offline e-Gov reference contracts.
 * @module tests/egov/list-reference.test
 */
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, expect, it, vi } from 'vitest';
import { listReference } from '@/mcp-server/tools/definitions/list-reference.tool.js';
import { expectError, responseText, stubFetch } from '../keyword/fixtures.js';

afterEach(() => vi.unstubAllGlobals());

const specification = 'https://laws.e-gov.go.jp/api/2/swagger-ui/lawapi-v2.yaml';
const topics = [
  'law_types',
  'categories',
  'law_numbers',
  'identifiers',
  'provision_addresses',
  'keyword_syntax',
  'coverage',
  'upstream_errors',
] as const;

it('lists all supported topics offline', async () => {
  const fetchMock = stubFetch(() => {
    throw new Error('Unexpected fetch');
  });
  const result = await runToolContract(listReference, {});
  expect(result.isError).not.toBe(true);
  expect(result.structuredContent).toMatchObject({
    entries: topics.map((code) => ({ code, label: expect.any(String) })),
    specification_url: specification,
  });
  const rendered = responseText(result);
  for (const topic of topics) expect(rendered).toContain(`\`${topic}\``);
  expect(rendered).toContain(specification);
  expect(fetchMock).not.toHaveBeenCalled();
});

it('returns every official category code in order, with Japanese labels on both surfaces', async () => {
  const result = await runToolContract(listReference, { topic: 'categories' });
  const codes = Array.from({ length: 50 }, (_, index) => String(index + 1).padStart(3, '0'));
  expect(result.isError).not.toBe(true);
  expect(result.structuredContent).toMatchObject({
    topic: 'categories',
    entries: codes.map((code) => ({ code, label: expect.stringMatching(/\p{Script=Han}/u) })),
    specification_url: specification,
  });
  const rendered = responseText(result);
  for (const code of codes) expect(rendered).toMatch(new RegExp(`\`${code}\` — .+`, 'u'));
  expect(rendered).toContain('`001` — 憲法');
  expect(rendered).toContain('`024` — 金融・保険');
  expect(rendered).toContain('`050` — 外事');
});

it.each([
  ['law_types', 'Act,MinisterialOrdinance', '法律・府省令（ポツダム命令）'],
  ['law_numbers', 'Reiwa', '2019-05-01'],
  ['identifiers', '415AC0000000057', '321CONSTITUTION'],
  ['provision_addresses', '第三条の二', '4_3_2'],
  ['provision_addresses', '第二条第三号の二', '"item": "3_2"'],
  ['provision_addresses', '第二条第三号の二', 'decimal string such as "3" or "３"'],
  ['provision_addresses', '第二条第一項第三十号イ（１）ただし書', 'qualifier'],
  ['coverage', '2017-04-01', 'upcoming_revisions'],
  ['coverage', '一部改正法', 'jplaw_get_law part'],
  ['upstream_errors', '404001', 'Restart at offset 0'],
] as const)('returns reference entries for %s', async (topic, code, fragment) => {
  const result = await runToolContract(listReference, { topic });
  expect(result.isError).not.toBe(true);
  expect(result.structuredContent).toMatchObject({
    topic,
    entries: expect.arrayContaining([expect.objectContaining({ code })]),
    specification_url: specification,
  });
  const rendered = responseText(result);
  expect(rendered).toContain(`\`${topic}\``);
  expect(rendered).toContain(`\`${code}\``);
  expect(rendered).toContain(fragment);
  expect(rendered).toContain(specification);
});

it('explains e-Gov keyword error 400019 offline on both response surfaces', async () => {
  const fetchMock = stubFetch(() => {
    throw new Error('Unexpected fetch');
  });
  const detail = 'Call jplaw_list_reference with topic keyword_syntax to check the query.';
  const result = await runToolContract(listReference, { topic: 'upstream_errors' });
  const entry = { code: '400019', label: 'Missing or invalid keyword expression', detail };
  expect(result.structuredContent).toMatchObject({
    entries: expect.arrayContaining([entry]),
  });
  expect(responseText(result)).toContain(`- \`400019\` — ${entry.label}. ${detail}`);
  expect(fetchMock).not.toHaveBeenCalled();
});

it.each([
  ['law_types', 'repeal_status', /None.*UnEnforced.*in_force.*asof.*Japan/u],
  ['coverage', '一部改正法', /may omit pending amendments.*new laws awaiting enforcement.*asof/u],
] as const)('distinguishes repeal from enforcement in %s', async (topic, code, pattern) => {
  const result = await runToolContract(listReference, { topic });
  expect(result.structuredContent).toMatchObject({
    entries: expect.arrayContaining([
      expect.objectContaining({ code, detail: expect.stringMatching(pattern) }),
    ]),
  });
  expect(responseText(result)).toMatch(pattern);
});

it('identifies the provisional date even when the reported date is missing', async () => {
  const result = await runToolContract(listReference, { topic: 'identifiers' });
  const fallback = /enforcement_date_placeholder.*amendment_scheduled_enforcement_date/u;
  expect(result.structuredContent).toMatchObject({
    entries: expect.arrayContaining([
      expect.objectContaining({ detail: expect.stringMatching(fallback) }),
    ]),
  });
  expect(responseText(result)).toMatch(fallback);
});

it('links an amending Act in revision history to the affected laws', async () => {
  const result = await runToolContract(listReference, { topic: 'coverage' });
  const pivot = /amendment_law_id.*jplaw_search_laws.*status.*all/u;
  expect(result.structuredContent).toMatchObject({
    entries: expect.arrayContaining([
      expect.objectContaining({ code: '一部改正法', detail: expect.stringMatching(pivot) }),
    ]),
  });
  expect(responseText(result)).toMatch(pivot);
});

it('lists supported cross-law keyword examples in both response surfaces', async () => {
  const result = await runToolContract(listReference, { topic: 'keyword_syntax' });
  const examples = [
    { code: '保険 給付', label: 'AND' },
    { code: '保険|共済', label: 'OR' },
    { code: '保険 !給付', label: 'NOT' },
    { code: '保*料', label: 'Wildcards' },
    { code: 'A|Ａ', label: 'ASCII width and case' },
  ];
  expect(result.structuredContent).toMatchObject({ entries: examples });
  for (const { code, label } of examples)
    expect(responseText(result)).toContain(`- \`${code}\` — ${label}`);
  expect(responseText(result)).toContain('ASCII letters and digits literally by width and case');
  expect(responseText(result)).not.toContain('(保険|共済) 給付');
});

it('rejects a blank form value as an invalid topic', async () => {
  const input = listReference.input.safeParse({ topic: '' });
  expect(input.success).toBe(false);
  const result = await runToolContract(listReference, { topic: '' } as never);
  expectError(result, JsonRpcErrorCode.InvalidParams, 'topic');
});
