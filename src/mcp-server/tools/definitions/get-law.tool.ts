/**
 * @fileoverview Browse a Japanese law's outline or page through complete text units.
 * @module mcp-server/tools/definitions/get-law
 */
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import {
  lawIdentitySchema,
  revisionRefSchema,
  upcomingRevisionSchema,
} from '@/services/egov/types.js';
import { canonicalSelector, outlineEntrySchema } from '@/services/law/law-index.js';
import { document, upcomingRevisions, versionFields } from '@/services/law/law-service.js';
import { downloadFormats, figureSchema } from '@/services/law/law-xml.js';

/** Browse the available parts of one revision and read text in document order. */
export const getLaw = tool('jplaw_get_law', {
  title: 'Browse Japanese Law Text',
  description:
    'Browse a whole-law or selected-part outline, optionally limited to headings, or read complete text units. Pin law_revision_id and keep the same part and view controls when following next_offset. Check updated for corrections.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  input: z.object({
    ...versionFields,
    part: z
      .string()
      .trim()
      .optional()
      .describe(
        'Japanese part label (such as 本則, 制定文, 目次, or 別表第1), structure path, amending law number (such as 令和八年法律第四十五号), or canonical selector from this revision. Use 全部 for the whole law.',
      ),
    view: z
      .enum(['outline', 'text'])
      .optional()
      .describe(
        'Defaults to an outline without part and text with part. Choose outline with part to browse its descendants, or text without part to read the whole law.',
      ),
    outline: z
      .enum(['full', 'headings'])
      .optional()
      .describe(
        'Outline detail level. Defaults to full. Use headings to omit article and paragraph detail. Applies only to outline views.',
      ),
    include_amendment_suppl: z
      .boolean()
      .default(false)
      .describe(
        'Include amending supplementary provisions in whole-law text. Outlines include them within the selected scope. Explicit supplement selections always include the selected supplement.',
      ),
    offset: z
      .int()
      .nonnegative()
      .default(0)
      .describe('Number of outline entries or text units to skip.'),
    limit: z
      .int()
      .positive()
      .default(25)
      .describe('Maximum complete outline entries or text units per page.'),
  }),
  output: z.object({
    found: z.boolean().describe('Whether the law revision and requested part were resolved.'),
    law: lawIdentitySchema.optional().describe('Identity of the selected law.'),
    revision: revisionRefSchema
      .optional()
      .describe('Pinned text revision and its observed update timestamp.'),
    upcoming_revisions: z
      .array(upcomingRevisionSchema)
      .optional()
      .describe(
        'Law-level not-yet-enforced revisions ordered after the served revision, earliest first. Presence does not imply any specific provision changes; placeholder dates are not fixed schedules. Omitted when none exist or revision history is unavailable.',
      ),
    selection: z
      .object({
        asof: z.string().optional().describe('Requested as-of date.'),
        part: z.string().optional().describe('Submitted part selector.'),
        selector: z.string().optional().describe('Canonical XML selector for the resolved part.'),
        outline: z
          .enum(['full', 'headings'])
          .optional()
          .describe('Requested outline detail level.'),
        include_amendment_suppl: z
          .boolean()
          .describe('Whether the view includes amendment supplements.'),
        offset: z.int().nonnegative().describe('Requested number of entries to skip.'),
        limit: z.int().positive().describe('Requested maximum entries per page.'),
      })
      .optional()
      .describe('Selection and paging inputs used for the view.'),
    view: z.enum(['outline', 'text']).optional().describe('Type of paged result.'),
    outline: z.array(outlineEntrySchema).optional().describe('Outline entries in document order.'),
    units: z
      .array(
        z
          .object({
            selector: z.string().describe('Canonical XML selector for this text unit.'),
            kind: z.string().describe('Japanese law XML element kind.'),
            label: z.string().describe('Published label when available.'),
            markdown: z.string().describe('Japanese text rendered as Markdown.'),
            figures: z.array(figureSchema).describe('Figures referenced from this unit.'),
          })
          .describe('One complete rendered text unit.'),
      )
      .optional()
      .describe('Complete Japanese text units in document order.'),
    attachments: z
      .array(figureSchema)
      .optional()
      .describe('Attachment descriptors for the pinned revision.'),
    downloads: z
      .array(
        z
          .object({
            format: z.enum(downloadFormats).describe('Download file format.'),
            url: z.string().describe('Revision-specific e-Gov file download URL.'),
          })
          .describe('Download for one file format.'),
      )
      .optional()
      .describe('Downloads for the complete pinned law.'),
    count: z.int().nonnegative().optional().describe('Entries on this page.'),
    total_count: z.int().nonnegative().optional().describe('Exact total entries for this view.'),
    truncated: z.boolean().describe('Whether further entries are available after this page.'),
    next_offset: z
      .int()
      .nonnegative()
      .nullable()
      .optional()
      .describe('First unread entry, or null at the end.'),
    candidates: z
      .array(lawIdentitySchema.describe('One equally exact law match.'))
      .optional()
      .describe('Equally exact law matches for an ambiguous selector.'),
    candidate_selectors: z
      .array(z.string())
      .optional()
      .describe('Canonical part selectors for an ambiguous part label.'),
    guidance: z
      .string()
      .optional()
      .describe('How to recover from a miss or an offset beyond the end.'),
    attribution: z.string().describe('Source attribution and transformation notice.'),
  }),
  errors: [
    {
      reason: 'invalid_part',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The part is neither recognized Japanese part syntax nor a canonical selector.',
      recovery: 'Call jplaw_get_law without part to get the available selectors.',
    },
    {
      reason: 'missing_law',
      code: JsonRpcErrorCode.ValidationError,
      thrownBy: 'service',
      when: 'Neither law nor law_revision_id was supplied.',
      recovery:
        'Call jplaw_get_law again with law (a law ID, number, title, or abbreviation) or a law_revision_id.',
    },
    {
      reason: 'conflicting_revision',
      code: JsonRpcErrorCode.ValidationError,
      thrownBy: 'service',
      when: 'Both version selectors are present or the law and revision refer to different laws.',
      recovery:
        'Supply one version selector. For law_revision_id, call jplaw_list_revisions for the law and use one returned revision ID.',
    },
    {
      reason: 'asof_before_coverage',
      code: JsonRpcErrorCode.ValidationError,
      thrownBy: 'service',
      when: 'The requested date predates e-Gov coverage.',
      recovery: 'Call jplaw_list_reference with topic coverage for the earliest supported date.',
    },
    {
      reason: 'upstream_rejected_query',
      code: JsonRpcErrorCode.InvalidParams,
      thrownBy: 'service',
      when: 'e-Gov rejected the query.',
      recovery: 'Call jplaw_list_reference with topic upstream_errors to check the reported code.',
    },
  ],
  async handler(input, ctx) {
    const { offset, limit, include_amendment_suppl } = input;
    const part = input.part || undefined;
    const view = input.view ?? (part ? 'text' : 'outline');
    if (part?.startsWith('LawBody') && !canonicalSelector.test(part))
      throw ctx.fail('invalid_part');
    const result = await document(input, ctx.signal);
    if (!result.found) return { ...result, truncated: false };
    const { law, revision, asof, index, downloads, attachments, attribution } = result;
    const base = { law, revision, downloads, attachments, attribution };
    const selection = {
      asof,
      part,
      offset,
      limit,
      include_amendment_suppl: view === 'outline' || include_amendment_suppl,
      ...(view === 'outline' && input.outline ? { outline: input.outline } : {}),
    };
    const page = (count: number, total: number) => ({
      count,
      total_count: total,
      truncated: offset + count < total,
      next_offset: offset + count < total ? offset + count : null,
      ...(offset >= total && offset > 0
        ? { guidance: 'Restart at offset zero to read the available entries.' }
        : {}),
    });
    const match = part || view === 'text' ? index.select(part ?? '全部') : undefined;
    if (match?.kind === 'invalid') throw ctx.fail('invalid_part');
    if (match?.kind === 'miss') {
      return {
        found: false,
        ...base,
        truncated: false,
        selection,
        ...(match.candidates.length ? { candidate_selectors: match.candidates } : {}),
        guidance:
          'Call jplaw_get_law without part using this law_revision_id and choose a canonical selector.',
      };
    }
    const selector = match?.node.entry.selector;
    const upcoming = await upcomingRevisions(law.law_id, revision.law_revision_id, ctx.signal);
    const resolvedBase = upcoming ? { ...base, upcoming_revisions: upcoming } : base;
    if (!match || view === 'outline') {
      const entries = index
        .outline()
        .filter(
          (entry) =>
            (!selector || entry.ancestors.includes(selector)) &&
            (input.outline !== 'headings' ||
              !/^(?:Article|Paragraph|TOCArticle)$/u.test(entry.kind)),
        );
      const outline = entries.slice(offset, offset + limit);
      return {
        found: true,
        ...resolvedBase,
        selection: selector ? { ...selection, selector } : selection,
        view: 'outline' as const,
        outline,
        ...page(outline.length, entries.length),
      };
    }
    const { units, total } = index.textUnits(match.node, include_amendment_suppl, offset, limit);
    return {
      found: true,
      ...resolvedBase,
      selection: {
        ...selection,
        selector,
        include_amendment_suppl: include_amendment_suppl || index.isAmendmentSupplement(match.node),
      },
      view: 'text' as const,
      units,
      ...page(units.length, total),
    };
  },
  format: (result) => [{ type: 'text', text: JSON.stringify(result) }],
});
