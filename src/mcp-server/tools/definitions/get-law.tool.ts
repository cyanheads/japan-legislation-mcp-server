/**
 * @fileoverview Browse a Japanese law's outline or page through complete text units.
 * @module mcp-server/tools/definitions/get-law
 */
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { lawIdentitySchema, revisionRefSchema } from '@/services/egov/types.js';
import { canonicalSelector, outlineEntrySchema } from '@/services/law/law-index.js';
import { document, versionFields } from '@/services/law/law-service.js';
import { downloadFormats, figureSchema } from '@/services/law/law-xml.js';

/** Browse the available parts of one revision and read text in document order. */
export const getLaw = tool('jplaw_get_law', {
  title: 'Browse Japanese Law Text',
  description:
    'Get a Japanese law outline or page through a selected part as complete text units. Pin law_revision_id and check updated when following next_offset.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  input: z.object({
    ...versionFields,
    part: z
      .string()
      .trim()
      .optional()
      .describe(
        'Omit for an outline. Use 全部 for whole-law text, a Japanese part label or structure path, or a canonical selector from this revision.',
      ),
    include_amendment_suppl: z
      .boolean()
      .default(false)
      .describe(
        'Include amending supplementary provisions in whole-law text. Explicit supplement selections always include the selected supplement.',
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
    selection: z
      .object({
        asof: z.string().optional().describe('Requested as-of date.'),
        part: z.string().optional().describe('Submitted part selector.'),
        selector: z.string().optional().describe('Canonical XML selector for the resolved part.'),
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
      include_amendment_suppl: !part || include_amendment_suppl,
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
    if (!part) {
      const entries = index.outline();
      const outline = entries.slice(offset, offset + limit);
      return {
        found: true,
        ...base,
        selection,
        view: 'outline' as const,
        outline,
        ...page(outline.length, entries.length),
      };
    }
    const match = index.select(part);
    if (match.kind === 'invalid') throw ctx.fail('invalid_part');
    if (match.kind === 'miss') {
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
    const { units, total } = index.textUnits(match.node, include_amendment_suppl, offset, limit);
    return {
      found: true,
      ...base,
      selection: {
        ...selection,
        selector: match.node.entry.selector,
        include_amendment_suppl: include_amendment_suppl || index.isAmendmentSupplement(match.node),
      },
      view: 'text' as const,
      units,
      ...page(units.length, total),
    };
  },
});
