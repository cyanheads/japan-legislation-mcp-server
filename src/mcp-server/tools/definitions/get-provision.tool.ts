/**
 * @fileoverview Read operative Japanese provisions in a single pinned law revision.
 * @module mcp-server/tools/definitions/get-provision
 */
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { lawIdentitySchema, revisionRefSchema } from '@/services/egov/types.js';
import { document, versionFields } from '@/services/law/law-service.js';
import { figureSchema } from '@/services/law/law-xml.js';
import {
  parseAddress,
  provisionAddressSchema,
  provisionInputSchema,
} from '@/services/law/provision-address.js';

const submitted = z
  .union([
    z.string().describe('Japanese display address in 条/項/号 notation.'),
    provisionInputSchema,
  ])
  .describe('Japanese 条/項/号 address or provision coordinates.');
const outcomeFields = {
  submitted,
  canonical_address: provisionAddressSchema.describe(
    'Parsed coordinates; supplementary occurrences are pinned where resolved.',
  ),
};
const outcomeSchema = z
  .discriminatedUnion('status', [
    z
      .object({
        ...outcomeFields,
        status: z.literal('found').describe('The provision has text in this revision.'),
        selector: z.string().describe('Canonical part selector in this revision.'),
        label: z.string().describe('Official provision label.'),
        caption: z.string().optional().describe('Published provision caption.'),
        markdown: z.string().describe('Japanese provision text, rendered as Markdown.'),
        figures: z.array(figureSchema).describe('Revision-specific figures in the provision.'),
      })
      .describe('Provision with Japanese text.'),
    z
      .object({
        ...outcomeFields,
        status: z.literal('deleted').describe('The provision falls within an explicit deletion.'),
        selector: z.string().describe('Canonical selector for the deletion entry.'),
        deletion_label: z.string().describe('Published deletion label or range.'),
      })
      .describe('Provision deleted in this revision.'),
    z
      .object({
        ...outcomeFields,
        status: z.literal('not_found').describe('The provision is absent or ambiguous.'),
        guidance: z.string().describe('How to locate the provision or select another revision.'),
        candidate_selectors: z
          .array(z.string())
          .optional()
          .describe('Canonical selectors when original supplements are ambiguous.'),
      })
      .describe('Address that could not be uniquely resolved.'),
    z
      .object({
        ...outcomeFields,
        status: z.literal('outline').describe('The provision is available through smaller reads.'),
        selector: z
          .string()
          .describe('Pass this part selector to jplaw_get_law to read the entire provision.'),
        label: z.string().describe('Official provision label.'),
        caption: z.string().optional().describe('Published provision caption.'),
        children: z
          .array(
            z
              .object({
                selector: z.string().describe('Canonical part selector for this child.'),
                label: z.string().describe('Published label or number.'),
                address: provisionInputSchema.describe(
                  'Coordinates to pass in provisions to read this child.',
                ),
                character_count: z
                  .int()
                  .nonnegative()
                  .describe('Rendered size in Unicode code points.'),
              })
              .describe('One direct child of a large provision.'),
          )
          .describe('Directly addressable children in source order.'),
      })
      .describe('Outline for a long provision.'),
  ])
  .describe('One result for a submitted provision address.');

const missingGuidance =
  'Call jplaw_get_law with this law_revision_id for the outline, or jplaw_list_revisions for other versions.';

/** Read up to ten provisions without fetching the entire law into the client. */
export const getProvision = tool('jplaw_get_provision', {
  title: 'Read Japanese Law Provisions',
  description:
    'Read up to ten 条, 項, or 号 in Japanese from one e-Gov law revision. Use jplaw_get_law for a revision outline, supplementary occurrences, tables, or text pages.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  input: z.object({
    ...versionFields,
    provisions: z
      .array(submitted)
      .min(1)
      .max(10)
      .describe(
        'Provision addresses in caller order. Example: 第十三条第一項第一号 or 附則第二条.',
      ),
  }),
  output: z.object({
    found: z.boolean().describe('Whether the law revision was resolved.'),
    law: lawIdentitySchema.optional().describe('Identity of the selected law.'),
    revision: revisionRefSchema.optional().describe('Pinned text revision.'),
    asof: z.string().optional().describe('Requested as-of date.'),
    provisions: z
      .array(outcomeSchema)
      .optional()
      .describe('One result for each submitted address, in caller order.'),
    candidates: z
      .array(lawIdentitySchema.describe('One equally exact law match.'))
      .optional()
      .describe('Equally exact law matches for an ambiguous selector.'),
    guidance: z.string().optional().describe('How to recover from a law or revision lookup miss.'),
    attribution: z.string().describe('Source attribution and transformation notice.'),
  }),
  errors: [
    {
      reason: 'invalid_provision_address',
      code: JsonRpcErrorCode.ValidationError,
      when: 'A submitted address cannot be parsed as a provision.',
      recovery: 'Call jplaw_list_reference with topic provision_addresses for valid address forms.',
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
    const addresses = input.provisions.map((submitted, position) => {
      const parsed = parseAddress(submitted);
      if (!parsed)
        throw ctx.fail(
          'invalid_provision_address',
          `Provision ${position + 1} has an invalid address.`,
        );
      return { submitted, parsed };
    });
    const result = await document(input, ctx.signal);
    if (!result.found) return result;
    const { law, revision, asof, index, attribution } = result;
    const provisions = addresses.map(({ submitted, parsed }): z.output<typeof outcomeSchema> => {
      ctx.signal.throwIfAborted();
      const matches = index.locate(parsed);
      const match = matches[0];
      if (!match || matches.length > 1) {
        return {
          status: 'not_found',
          submitted,
          canonical_address: parsed,
          guidance:
            matches.length > 1
              ? 'Choose a supplementary occurrence from the candidate selectors in the law outline.'
              : missingGuidance,
          ...(matches.length > 1
            ? { candidate_selectors: matches.map(({ node }) => node.entry.selector) }
            : {}),
        };
      }
      const { node, scope } = match;
      const { selector, label, caption, deletion_label } = node.entry;
      const canonical_address = scope.occurrence
        ? { ...parsed, supplement: scope.occurrence }
        : parsed;
      if (deletion_label)
        return { status: 'deleted', submitted, canonical_address, selector, deletion_label };
      const { children, markdown, figures } = index.renderProvision(node, canonical_address);
      if (children.length)
        return {
          status: 'outline',
          submitted,
          canonical_address,
          selector,
          label,
          caption,
          children,
        };
      return {
        status: 'found',
        submitted,
        canonical_address,
        selector,
        label,
        caption,
        markdown,
        figures,
      };
    });
    return { found: true, law, revision, asof, provisions, attribution };
  },
});
