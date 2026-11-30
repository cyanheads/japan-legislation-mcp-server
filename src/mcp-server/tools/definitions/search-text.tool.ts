/**
 * @fileoverview Search Japanese statutory text with section-filtered snippet pagination.
 * @module mcp-server/tools/definitions/search-text
 */
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { categoryCodeSchema, coverageFloor, lawTypeSchema } from '@/services/egov/reference.js';
import { attribution, lawIdentitySchema, revisionRefSchema } from '@/services/egov/types.js';
import { previewSchema, scan } from '@/services/keyword/keyword-service.js';

const queryFields = {
  keyword: z
    .string()
    .trim()
    .min(1)
    .describe(
      'Japanese body text. Join terms by space (AND), | (OR), or ! (NOT), or use * and ? wildcards.',
    ),
  law_types: z
    .array(lawTypeSchema.describe('An e-Gov law type.'))
    .optional()
    .describe('Limit searches to these law types.'),
  categories: z
    .array(categoryCodeSchema.describe('A three-digit category code.'))
    .optional()
    .describe('Category codes from jplaw_list_reference.'),
  sections: z
    .array(
      z
        .enum([
          'mainprovision',
          'supplprovision',
          'amendsupplprovision',
          'caption',
          'enactstatement',
          'relatedarticlenum',
        ])
        .describe('Section label.'),
    )
    .optional()
    .describe('Retain snippets in these sections, scanning subsequent pages as needed.'),
  asof: z
    .union([z.literal(''), z.iso.date().describe('ISO calendar date.')])
    .optional()
    .describe('Calendar date YYYY-MM-DD from 2017-04-01. Omit for the current version.'),
};
const groupSchema = z
  .object({
    law: lawIdentitySchema.describe('Law containing these previews.'),
    revision: revisionRefSchema.describe('Version in which the previews occur.'),
    snippets: z.array(previewSchema).describe('Previews in e-Gov order.'),
  })
  .describe('One law revision with matching previews.');

export const searchText = tool('jplaw_search_text', {
  title: 'Search Japanese Law Text',
  description:
    'Search Japanese statute text and return highlighted previews grouped by law. Use sections to restrict matches and next_offset to continue. For exact article text, use jplaw_get_law or jplaw_get_provision.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  input: z.object({
    ...queryFields,
    offset: z
      .int()
      .nonnegative()
      .default(0)
      .describe('Upstream snippet offset; pass the previous next_offset.'),
    limit: z
      .int()
      .positive()
      .default(25)
      .meta({ maximum: 1000 })
      .describe('Maximum matching snippets per page. Values above 1000 are served at 1000.'),
  }),
  output: z.object({
    groups: z
      .array(groupSchema)
      .describe('Matches grouped by law and revision in upstream law-ID order.'),
    query: z.object(queryFields).describe('Applied search expression, filters and date.'),
    offset: z.int().describe('Requested upstream offset.'),
    limit: z.int().describe('Effective snippet limit.'),
    count: z.int().describe('Matching snippets on this page.'),
    truncated: z.boolean().describe('Whether the upstream search has a continuation.'),
    next_offset: z
      .int()
      .nullable()
      .describe('Next upstream snippet offset, or null when exhausted.'),
    upstream_total_count: z
      .int()
      .optional()
      .describe('Total reported by e-Gov before section filtering.'),
    incomplete: z
      .boolean()
      .describe(
        'True if the scan reached its deadline. Continue with next_offset and the same filters.',
      ),
    notices: z
      .array(z.string().describe('Interpretation or continuation note.'))
      .describe('Guidance on previews and filtering.'),
    attribution: z.string().describe('Source credit and processing statement.'),
  }),
  errors: [
    {
      reason: 'invalid_keyword_syntax',
      code: JsonRpcErrorCode.ValidationError,
      when: 'A wildcard expression contains whitespace, parentheses, ! or |.',
      recovery:
        'Call jplaw_list_reference with topic keyword_syntax before retrying jplaw_search_text.',
    },
    {
      reason: 'asof_before_coverage',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The requested date precedes the coverage floor.',
      recovery: 'Call jplaw_list_reference with topic coverage for the earliest supported date.',
    },
    {
      reason: 'upstream_rejected_query',
      thrownBy: 'service',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'e-Gov rejects a search parameter.',
      recovery: 'Call jplaw_list_reference with topic upstream_errors to check the reported code.',
    },
  ],
  async handler({ offset, limit: requested, asof, ...fields }, ctx) {
    if (asof && asof < coverageFloor) throw ctx.fail('asof_before_coverage');
    if (/[*?]/u.test(fields.keyword) && /[\s!|()]/u.test(fields.keyword))
      throw ctx.fail('invalid_keyword_syntax');
    const query = { ...fields, ...(asof ? { asof } : {}) };
    const limit = Math.min(requested, 1000);
    const { hits, next, total, incomplete } = await scan(
      query,
      fields.sections,
      offset,
      limit,
      ctx.signal,
    );
    const groups: z.infer<typeof groupSchema>[] = [];
    for (const hit of hits) {
      const previous = groups.at(-1);
      if (previous && previous.revision.law_revision_id === hit.revision.law_revision_id)
        previous.snippets.push(hit.snippet);
      else groups.push({ law: hit.law, revision: hit.revision, snippets: [hit.snippet] });
    }
    const notices = [
      'Search previews are in law-ID order. e-Gov can shorten the source before the server receives it. Use jplaw_get_law to locate the full text.',
    ];
    if (requested > limit)
      notices.push('This call serves up to 1000 snippets. Follow next_offset to continue.');
    if (incomplete)
      notices.push(
        'The scan reached its deadline. Continue from next_offset with the same filters.',
      );
    else if (!hits.length)
      notices.push(
        'Try Japanese terms, fewer section or law filters, or jplaw_search_laws for titles.',
      );
    return {
      groups,
      query,
      offset,
      limit,
      count: hits.length,
      truncated: next !== null,
      next_offset: next,
      ...(total === undefined ? {} : { upstream_total_count: total }),
      incomplete,
      notices,
      attribution,
    };
  },
  format: (result) => [{ type: 'text', text: JSON.stringify(result) }],
});
