/**
 * @fileoverview Search Japanese statutory previews or addressable text within a pinned revision.
 * @module mcp-server/tools/definitions/search-text
 */
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import {
  echoedDate,
  hasPreviousRevision,
  optionalDate,
  staleRevisionNotice,
} from '@/services/catalog/catalog-filters.js';
import { categoryCodeSchema, coverageFloor, lawTypeSchema } from '@/services/egov/reference.js';
import { attribution, lawIdentitySchema, revisionRefSchema } from '@/services/egov/types.js';
import { maxPageSize, previewSchema, scan } from '@/services/keyword/keyword-service.js';
import { scopedMatchSchema, searchScopedProvisions } from '@/services/keyword/scoped-search.js';
import { document, versionFields } from '@/services/law/law-service.js';
import { pageLimit } from '@/services/page-limit.js';

const matchesPerPage = pageLimit(maxPageSize, 'snippets or scoped matches');

const queryFields = {
  keyword: z
    .string()
    .trim()
    .min(1)
    .describe(
      'Japanese body text. Across laws use space (AND), | (OR), ! (NOT), or * and ? wildcards; e-Gov matches ASCII width and case literally. In one revision, join terms by whitespace (AND within one provision, ASCII width- and case-folded).',
    ),
  law_types: z
    .array(lawTypeSchema.describe('An e-Gov law type.'))
    .optional()
    .describe('Cross-law filter for law types.'),
  categories: z
    .array(categoryCodeSchema.describe('A three-digit category code.'))
    .optional()
    .describe('Cross-law filter for category codes from jplaw_list_reference.'),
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
    .describe('Cross-law snippet sections. The search scans later pages to fill the limit.'),
  asof: optionalDate.describe(
    'Calendar date YYYY-MM-DD from 2017-04-01. Omit for e-Gov’s default view.',
  ),
};
const groupSchema = z
  .object({
    law: lawIdentitySchema.describe('Law containing these previews.'),
    revision: revisionRefSchema.describe('Version in which the previews occur.'),
    snippets: z.array(previewSchema).describe('Previews in e-Gov order.'),
  })
  .describe('One law revision with matching previews.');

const scopedSchema = z
  .discriminatedUnion('found', [
    z
      .object({
        found: z.literal(true).describe('The law revision resolved.'),
        law: lawIdentitySchema.describe('Law selected for the search.'),
        revision: revisionRefSchema.describe('Exact revision searched.'),
        matches: z.array(scopedMatchSchema).describe('Matching provisions in source order.'),
        total_count: z.int().nonnegative().describe('Matching provisions before paging.'),
      })
      .describe('Search completed against a resolved revision.'),
    z
      .object({
        found: z.literal(false).describe('The law or revision did not resolve uniquely.'),
        candidates: z
          .array(lawIdentitySchema.describe('One equally exact law match.'))
          .optional()
          .describe('Equally exact law matches.'),
        guidance: z.string().describe('How to select the law or revision.'),
      })
      .describe('The requested law or revision could not be selected.'),
  ])
  .optional()
  .describe('Result when searching one law revision.');

export const searchText = tool('jplaw_search_text', {
  title: 'Search Japanese Law Text',
  description:
    'Search Japanese statutes across laws for highlighted previews grouped by law. Filter with sections and continue with next_offset and the same filters. Read exact text with jplaw_get_law or jplaw_get_provision. Supply law or law_revision_id for single-revision search (ASCII width- and case-folded; no Boolean or wildcard operators) of paragraphs with their headings, inline tables and lists, and article captions. Reopen a scoped match with its selector as jplaw_get_law.part or, when present, its address as a jplaw_get_provision.provisions entry. Pin the returned revision for reads and paging. Restart if revision.updated changes.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  input: z.object({
    ...queryFields,
    law: versionFields.law.describe(
      'Exact law ID, Japanese number, title, or abbreviation for scoped search.',
    ),
    law_revision_id: versionFields.law_revision_id.describe(
      'Exact revision ID for scoped search. Mutually exclusive with asof.',
    ),
    offset: z
      .int()
      .nonnegative()
      .default(0)
      .describe(
        'Snippet position before section or compound law-type filtering, or scoped match offset. Pass the previous next_offset with the same filters.',
      ),
    limit: matchesPerPage.input,
  }),
  output: z.object({
    groups: z
      .array(groupSchema)
      .describe(
        'Cross-law previews grouped by law and revision in law-ID order within each upstream page. Order can restart across pages. Empty in scoped mode.',
      ),
    scoped: scopedSchema,
    query: z
      .object({
        ...queryFields,
        asof: echoedDate,
        law: z.string().optional().describe('Exact law selector requested for scoped search.'),
        law_revision_id: z.string().optional().describe('Revision ID requested for scoped search.'),
      })
      .describe('Applied search expression, filters and date.'),
    offset: z.int().describe('Requested offset.'),
    limit: z.int().describe('Effective page limit.'),
    count: z.int().describe('Snippets or scoped matches on this page.'),
    truncated: z.boolean().describe('Whether this search has a continuation.'),
    next_offset: z
      .int()
      .nullable()
      .describe(
        'First unread snippet position in grouped page order before local filters, or next scoped match offset. Null when exhausted.',
      ),
    upstream_total_count: z
      .int()
      .optional()
      .describe('Total reported by e-Gov before section or compound law-type filtering.'),
    incomplete: z
      .boolean()
      .describe(
        'True if a cross-law scan reached its deadline. Continue with next_offset and the same filters.',
      ),
    notices: z
      .array(z.string().describe('Interpretation or continuation note.'))
      .describe('Guidance on search interpretation or continuation.'),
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
      reason: 'invalid_scoped_keyword_syntax',
      code: JsonRpcErrorCode.ValidationError,
      when: 'A scoped keyword uses |, !, parentheses, * or ?.',
      recovery:
        'Use literal terms separated by whitespace, or omit the law selectors for e-Gov syntax.',
    },
    {
      reason: 'scoped_search_filters',
      code: JsonRpcErrorCode.ValidationError,
      when: 'A scoped search supplies nonempty sections, law_types or categories.',
      recovery: 'Remove sections, law_types and categories for a single-law search.',
    },
    {
      reason: 'conflicting_revision',
      code: JsonRpcErrorCode.ValidationError,
      thrownBy: 'service',
      when: 'Both asof and law_revision_id are supplied, or law and law_revision_id identify different laws.',
      recovery: 'Supply one version selector and confirm the revision belongs to the selected law.',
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
  async handler({ offset, limit: requested, asof, law, law_revision_id, ...fields }, ctx) {
    if (asof && asof < coverageFloor) throw ctx.fail('asof_before_coverage');
    const { limit, notice } = matchesPerPage.apply(requested, ctx);
    if (law || law_revision_id) {
      if (/[|!()*?]/u.test(fields.keyword)) throw ctx.fail('invalid_scoped_keyword_syntax');
      if (fields.sections?.length || fields.law_types?.length || fields.categories?.length)
        throw ctx.fail('scoped_search_filters');
      const result = await document({ law, law_revision_id, asof }, ctx.signal);
      const query = {
        keyword: fields.keyword,
        ...(law ? { law } : {}),
        ...(law_revision_id ? { law_revision_id } : {}),
        ...(asof ? { asof } : {}),
      };
      const base = { groups: [], query, offset, limit, incomplete: false, attribution };
      const notices = notice ? [notice] : [];
      if (!result.found) {
        const { candidates, guidance } = result;
        return {
          ...base,
          scoped: { found: false as const, candidates, guidance },
          count: 0,
          truncated: false,
          next_offset: null,
          notices,
        };
      }
      const { matches, total } = searchScopedProvisions(
        result.index,
        fields.keyword,
        offset,
        limit,
        ctx.signal,
      );
      const next = offset + matches.length < total ? offset + matches.length : null;
      if (!total) notices.push('No provisions match all terms in this revision.');
      else if (offset >= total) notices.push('Restart at offset zero to read available matches.');
      return {
        ...base,
        scoped: {
          found: true as const,
          law: result.law,
          revision: result.revision,
          matches,
          total_count: total,
        },
        count: matches.length,
        truncated: next !== null,
        next_offset: next,
        notices,
      };
    }
    if (/[*?]/u.test(fields.keyword) && /[\s!|()]/u.test(fields.keyword))
      throw ctx.fail('invalid_keyword_syntax');
    const query = { ...fields, ...(asof ? { asof } : {}) };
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
      'Search previews are in law-ID order within each upstream page. Order can restart across pages. e-Gov can shorten the source before the server receives it. Use jplaw_get_law to locate the full text.',
    ];
    if (notice) notices.push(next === null ? notice : `${notice} Follow next_offset to continue.`);
    if (!asof && groups.some(hasPreviousRevision)) notices.push(staleRevisionNotice);
    if (incomplete)
      notices.push(
        'The scan reached its deadline. Continue from next_offset with the same filters.',
      );
    else if (!hits.length) {
      if (offset > 0 && total === undefined)
        notices.push('Retry at offset zero to check whether this search has matches.');
      else if (total && offset >= total)
        notices.push('This offset is past the results. Retry with offset 0.');
      else {
        notices.push(
          'Try Japanese terms, fewer section or law filters, or jplaw_search_laws for titles.',
        );
        if (/[A-Za-z0-9Ａ-Ｚａ-ｚ０-９]/u.test(fields.keyword)) {
          notices.push(
            'Cross-law e-Gov search matches ASCII width and case literally, and statutes use both half-width and full-width forms. Retry with the other width or case, or use A|Ａ for a single non-wildcard term.',
          );
        }
      }
    }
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
