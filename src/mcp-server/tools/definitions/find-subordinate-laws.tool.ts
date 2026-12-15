/**
 * @fileoverview Find candidate implementing instruments using evidence in titles and enactment statements.
 * @module mcp-server/tools/definitions/find-subordinate-laws
 */
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, timeout } from '@cyanheads/mcp-ts-core/errors';
import {
  catalogStatusFilter,
  hasPreviousRevision,
  paginate,
  staleRevisionNotice,
} from '@/services/catalog/catalog-filters.js';
import { resolve, snapshot } from '@/services/catalog/catalog-service.js';
import { attribution, catalogRevisionSchema, lawIdentitySchema } from '@/services/egov/types.js';
import { previewSchema, scan } from '@/services/keyword/keyword-service.js';

const eligible = ['CabinetOrder', 'MinisterialOrdinance', 'Rule'];
const suffixes = ['施行令', '施行規則', '施行細則'];
const statementSchema = z
  .object({
    law_revision_id: z.string().describe('Revision in which this statement matched.'),
    preview: previewSchema,
  })
  .describe('An enactment statement citing the parent law number.');
const matchSchema = z
  .object({
    law: lawIdentitySchema.describe('The potentially subordinate instrument.'),
    revision: catalogRevisionSchema.describe('Its listed revision.'),
    signals: z
      .array(z.enum(['title_extension', 'enactment_statement']).describe('Evidence type.'))
      .describe('Signals supporting a possible relationship.'),
    matched_titles: z
      .array(z.string().describe('Matching published title or abbreviation.'))
      .describe('Titles extending a parent name.'),
    statements: z
      .array(statementSchema)
      .describe('Enactment statements citing the parent, with search-preview provenance.'),
  })
  .describe('A possible implementing instrument.');
const input = z.object({
  law: z
    .string()
    .trim()
    .min(1)
    .describe('Exact Japanese Act title, abbreviation, law number, or law ID.'),
  status: z
    .enum(['in_force', 'all'])
    .default('in_force')
    .describe(
      'in_force requires repeal status None and excludes enforcement dates after today in Japan. Uses the reported date first, then the provisional date. Undated instruments with None qualify. Use all to include pending, inactive and unknown statuses.',
    ),
  offset: z
    .int()
    .nonnegative()
    .default(0)
    .describe('Zero-based offset in the deduplicated law list. Pass next_offset to continue.'),
  limit: z.int().positive().default(25).describe('Number of unique instruments to return.'),
});

export const findSubordinateLaws = tool('jplaw_find_subordinate_laws', {
  title: 'Find Possible Implementing Instruments',
  description:
    'Find candidate cabinet orders, ministerial ordinances and rules implementing a Japanese Act. Results identify matching titles and enactment statements; e-Gov has no official parent link. For citations anywhere in a law, use jplaw_search_text.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  input,
  output: z.object({
    found: z.boolean().describe('Whether the parent Act was resolved.'),
    parent: lawIdentitySchema.optional().describe('Resolved parent Act.'),
    candidates: z
      .array(lawIdentitySchema.describe('Candidate parent law.'))
      .optional()
      .describe('Exact parent matches when the selector is ambiguous.'),
    guidance: z
      .string()
      .optional()
      .describe('Recovery for unresolved parents, empty results, or offsets past the results.'),
    instruments: z.array(matchSchema).describe('Matching instruments in law-ID order.'),
    query: input.describe('Applied selector, status and pagination.'),
    count: z.int().describe('Number of instruments returned.'),
    truncated: z.boolean().describe('Whether additional instruments remain after this page.'),
    total_count: z.int().optional().describe('Total unique instruments after filtering.'),
    next_offset: z.int().nullable().describe('Offset of the next instrument, or null.'),
    attribution: z.string().describe('Source credit and processing statement.'),
  }),
  enrichment: { notice: z.string().optional().describe('How to interpret the evidence.') },
  errors: [
    {
      reason: 'not_an_act',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The supplied parent resolves to an instrument without Act force.',
      recovery: 'Call jplaw_search_laws with law_types Act to find the parent Act.',
    },
    {
      reason: 'upstream_rejected_query',
      thrownBy: 'service',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'e-Gov rejects a catalog or enactment-statement query.',
      recovery: 'Call jplaw_list_reference with topic upstream_errors to check the reported code.',
    },
  ],
  async handler(query, ctx) {
    const deadline = AbortSignal.timeout(48_000);
    const signal = AbortSignal.any([deadline, ctx.signal]);
    try {
      const resolved = await resolve(query.law, signal);
      const base = { query, attribution };
      const missing = {
        ...base,
        found: false,
        instruments: [],
        count: 0,
        truncated: false,
        next_offset: null,
      };
      if (!resolved.found)
        return { ...missing, candidates: resolved.candidates, guidance: resolved.guidance };
      const catalog = await snapshot(undefined, signal);
      const parent = catalog.rows.find((row) => row.law.law_id === resolved.law_id)?.law;
      if (!parent)
        return { ...missing, guidance: 'Use jplaw_lookup_citation to resolve the parent Act.' };
      if (!parent.law_types.includes('Act')) throw ctx.fail('not_an_act');
      const queryTitles = new Set(
        [parent.law_title, ...(parent.abbreviations ?? [])].flatMap((name) =>
          suffixes.map((suffix) => name + suffix),
        ),
      );
      const result = await scan(
        { keyword: parent.law_num, law_types: eligible },
        ['enactstatement'],
        0,
        Number.MAX_SAFE_INTEGER,
        signal,
      );
      if (result.incomplete)
        throw timeout('e-Gov did not finish the enactment-statement scan. Retry the same Act.');
      const statements = new Map<string, z.infer<typeof statementSchema>[]>();
      const distinctStatements = new Set<string>();
      for (const hit of result.hits) {
        if (!hit.fullPreview.includes(parent.law_num)) continue;
        const id = hit.law.law_id;
        const identity = JSON.stringify([hit.revision.law_revision_id, hit.fullPreview]);
        if (distinctStatements.has(identity)) continue;
        distinctStatements.add(identity);
        const current = statements.get(id) ?? [];
        current.push({ law_revision_id: hit.revision.law_revision_id, preview: hit.snippet });
        statements.set(id, current);
      }
      const matches: z.infer<typeof matchSchema>[] = [];
      const matchesStatus = catalogStatusFilter(query.status);
      for (const { law, revision } of catalog.rows) {
        if (!law.law_types.some((type) => eligible.includes(type)) || !matchesStatus(law, revision))
          continue;
        const matched_titles = [law.law_title, ...(law.abbreviations ?? [])].filter((name) =>
          queryTitles.has(name),
        );
        const sources = statements.get(law.law_id) ?? [];
        const signals: z.infer<typeof matchSchema>['signals'] = [];
        if (matched_titles.length) signals.push('title_extension');
        if (sources.length) signals.push('enactment_statement');
        if (signals.length)
          matches.push({ law, revision, signals, matched_titles, statements: sources });
      }
      matches.sort((a, b) => a.law.law_id.localeCompare(b.law.law_id, 'en'));
      const { items: instruments, page } = paginate(matches, query.offset, query.limit);
      const evidence =
        'A title extension or an enactment-statement citation is evidence of a possible relationship. e-Gov provides no official parent link.';
      ctx.enrich({
        notice: instruments.some(hasPreviousRevision)
          ? `${evidence} ${staleRevisionNotice}`
          : evidence,
      });
      let guidance: string | undefined;
      if (!matches.length)
        guidance =
          'Use jplaw_search_text with the published law number for citations in other sections.';
      else if (query.offset >= matches.length)
        guidance = 'This offset is past the results. Retry with offset 0.';
      return {
        ...base,
        found: true,
        parent,
        instruments,
        count: page.count,
        truncated: page.next_offset !== null,
        total_count: page.total_count,
        next_offset: page.next_offset,
        ...(guidance ? { guidance } : {}),
      };
    } catch (error) {
      ctx.signal.throwIfAborted();
      if (deadline.aborted)
        throw timeout(
          'e-Gov did not finish the implementing-instrument lookup. Retry the same Act.',
          undefined,
          { cause: error },
        );
      throw error;
    }
  },
  format: (result) => [{ type: 'text', text: JSON.stringify(result) }],
});
