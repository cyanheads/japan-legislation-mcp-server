/**
 * @fileoverview List a Japanese national law's enforced and not-yet-enforced revisions.
 * @module mcp-server/tools/definitions/list-revisions.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';

import {
  amendmentIdFilter,
  dateInRange,
  echoedDate,
  noAmendmentError,
  optionalDate,
  pageSchema,
  paginate,
  renderAppliedFilters,
} from '@/services/catalog/catalog-filters.js';
import { resolve, revisions } from '@/services/catalog/catalog-service.js';
import { coverageFloor, revisionStatuses } from '@/services/egov/reference.js';
import {
  attribution,
  lawIdentitySchema,
  noAmendmentId,
  revisionRefSchema,
} from '@/services/egov/types.js';

const filters = z.object({
  amendment_law_id: amendmentIdFilter.describe(
    'Match every stage of one amending Act by its 15-character e-Gov ID from jplaw_lookup_citation or a revision. The all-zero placeholder identifies no Act.',
  ),
  enforcement_from: optionalDate.describe(
    'Earliest reported amendment enforcement date, inclusive. A date not yet fixed matches at e-Gov’s placeholder and is marked enforcement_date_placeholder.',
  ),
  enforcement_to: optionalDate.describe(
    'Latest reported amendment enforcement date, inclusive. A date not yet fixed matches at e-Gov’s placeholder and is marked enforcement_date_placeholder.',
  ),
  promulgation_from: optionalDate.describe('Earliest amendment promulgation date, inclusive.'),
  promulgation_to: optionalDate.describe('Latest amendment promulgation date, inclusive.'),
  statuses: z
    .array(z.enum(revisionStatuses))
    .optional()
    .describe('Accept any listed revision status. Status is relative to the present.'),
});

/** Retrieve dated revisions and exact identifiers for subsequent text reads. */
export const listRevisions = tool('jplaw_list_revisions', {
  title: 'List Japanese Law Revisions',
  description:
    'Trace past, current, and not-yet-enforced versions of one national law, in e-Gov’s newest-first order. Use law_revision_id with jplaw_get_law or jplaw_get_provision to read that exact version. Use amendment_law_id with jplaw_search_laws to find other laws changed by the same amendment.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  input: filters.extend({
    law: z
      .string()
      .trim()
      .min(1)
      .describe('Exact law ID, number, Japanese title, or abbreviation.'),
    offset: z
      .int()
      .nonnegative()
      .default(0)
      .describe('Zero-based offset or next_offset from the previous call.'),
    limit: z.int().positive().default(25).describe('Maximum number of revisions to return.'),
  }),
  output: z.object({
    found: z.boolean().describe('Whether exactly one law and its revision history were found.'),
    law: lawIdentitySchema.optional().describe('Identity of the resolved law.'),
    candidates: z
      .array(lawIdentitySchema.describe('One matching law identity.'))
      .optional()
      .describe('Law identities that matched an ambiguous selector.'),
    guidance: z.string().optional().describe('How to recover from an absent or ambiguous law.'),
    revisions: z
      .array(revisionRefSchema.describe('One enforced or not-yet-enforced revision.'))
      .optional()
      .describe('Page of revisions, provided on a successful law lookup.'),
    page: pageSchema.optional().describe('Paging information for the filtered history.'),
    coverage_floor: z
      .string()
      .describe(
        'Earliest supported asof date. The baseline revision can have an earlier enforcement date. For laws promulgated after the floor, history begins with the first available revision.',
      ),
    attribution: z.string().describe('Source and reformatting credit.'),
  }),
  enrichment: {
    applied_filters: filters
      .extend({
        amendment_law_id: z.string().optional().describe('Applied amending law ID, in uppercase.'),
        enforcement_from: echoedDate,
        enforcement_to: echoedDate,
        promulgation_from: echoedDate,
        promulgation_to: echoedDate,
      })
      .describe('Effective amendment, date and status filters.'),
    notice: z.string().optional().describe('How to recover from an empty or overshot page.'),
    truncated: z
      .boolean()
      .optional()
      .describe('Whether more matching revisions can be read using page.next_offset.'),
  },
  enrichmentTrailer: { applied_filters: { render: renderAppliedFilters } },
  errors: [
    noAmendmentError,
    {
      reason: 'invalid_date_range',
      code: JsonRpcErrorCode.ValidationError,
      when: 'A date window has a from date after its to date.',
      recovery: 'Call jplaw_list_revisions with each from date on or before its to date.',
    },
    {
      reason: 'upstream_rejected_query',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'e-Gov rejected the revision or catalog query.',
      recovery: 'Call jplaw_list_reference with topic upstream_errors to check the reported code.',
      thrownBy: 'service',
    },
  ],
  async handler({ law, offset, limit, ...input }, ctx) {
    if (input.amendment_law_id === noAmendmentId) throw ctx.fail('no_amending_law');
    if (
      (input.enforcement_from &&
        input.enforcement_to &&
        input.enforcement_from > input.enforcement_to) ||
      (input.promulgation_from &&
        input.promulgation_to &&
        input.promulgation_from > input.promulgation_to)
    ) {
      throw ctx.fail('invalid_date_range', 'A date window starts after it ends.');
    }

    if (input.amendment_law_id === undefined) delete input.amendment_law_id;
    ctx.enrich({ applied_filters: input });
    const common = { coverage_floor: coverageFloor, attribution };
    const resolution = await resolve(law, ctx.signal);
    if (!resolution.found) return { ...resolution, ...common };
    const history = await revisions(resolution.law_id, ctx.signal);
    if (!history.found) return { ...history, ...common };

    const matching = history.revisions.filter(
      (row) =>
        (!input.amendment_law_id || row.amendment_law_id === input.amendment_law_id) &&
        (!input.statuses?.length || input.statuses.includes(row.current_revision_status)) &&
        dateInRange(
          row.amendment_promulgate_date,
          input.promulgation_from,
          input.promulgation_to,
        ) &&
        dateInRange(
          row.amendment_enforcement_date ??
            (row.current_revision_status === 'UnEnforced'
              ? row.amendment_scheduled_enforcement_date
              : undefined),
          input.enforcement_from,
          input.enforcement_to,
        ),
    );
    const { items, page } = paginate(matching, offset, limit);
    if (page.next_offset !== null) ctx.enrich({ truncated: true });
    if (!matching.length) {
      ctx.enrich.notice(
        input.amendment_law_id
          ? 'Try jplaw_list_revisions without amendment_law_id or with fewer date or status filters.'
          : 'Try jplaw_list_revisions with fewer date or status filters.',
      );
    } else if (offset >= matching.length) {
      ctx.enrich.notice('This offset is past the results. Retry with offset 0.');
    }
    return { found: true, law: history.law, revisions: items, page, ...common };
  },
  format: (result) => [{ type: 'text', text: JSON.stringify(result) }],
});
