/**
 * @fileoverview Compare two revisions of one Japanese national law by provision address.
 * @module mcp-server/tools/definitions/compare-revisions.tool
 */
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { resolve, revisions } from '@/services/catalog/catalog-service.js';
import {
  attribution,
  type LawIdentity,
  lawIdentitySchema,
  type RevisionRef,
  revisionIdSchema,
} from '@/services/egov/types.js';
import { diffLawIndices } from '@/services/law/compare-revisions.js';
import { document, versionFields } from '@/services/law/law-service.js';
import { provisionAddressSchema } from '@/services/law/provision-address.js';
import { optionalPageLimit } from '@/services/page-limit.js';

const compareDeadlineMs = 47_000;
const defaultLimitWithText = 10;
const defaultLimitWithoutText = 25;
const revisionIdPattern = /^[A-Za-z0-9]{15}_[0-9]{8}_[A-Za-z0-9]{15}$/;

const changesPerPage = optionalPageLimit(
  100,
  'changed items',
  `Defaults to ${defaultLimitWithText} when include_text is true, or ${defaultLimitWithoutText} otherwise.`,
);

const comparedRevisionSchema = z
  .object({
    law_revision_id: revisionIdSchema.describe('Exact pinned revision ID.'),
    updated: z.string().describe('Observed revision update timestamp from e-Gov.'),
    enforcement_date_placeholder: z
      .literal(true)
      .optional()
      .describe(
        'True when e-Gov places this revision at a provisional enforcement date that is not yet fixed.',
      ),
  })
  .describe('Metadata for one compared revision.');

const changeSchema = z
  .object({
    status: z
      .enum(['added', 'removed', 'modified'])
      .describe('Whether the provision or appendix was added, removed, or modified.'),
    address: provisionAddressSchema
      .optional()
      .describe(
        'Canonical provision coordinates (article with branch, paragraph, and supplement when applicable). Omitted for standalone paragraphs and appendices.',
      ),
    label: z.string().describe('Japanese provision or appendix label.'),
    before_markdown: z
      .string()
      .optional()
      .describe(
        'Rendered Markdown in from_revision when include_text is true (removed or modified provisions only; omitted for appendices).',
      ),
    after_markdown: z
      .string()
      .optional()
      .describe(
        'Rendered Markdown in to_revision when include_text is true (added or modified provisions only; omitted for appendices).',
      ),
  })
  .describe('One changed provision or appendix in document order.');

function summarizeRevision(revision: RevisionRef): z.output<typeof comparedRevisionSchema> {
  return {
    law_revision_id: revision.law_revision_id,
    updated: revision.updated,
    ...(revision.enforcement_date_placeholder && { enforcement_date_placeholder: true as const }),
  };
}

function emptyMiss(
  guidance: string,
  extra: { law?: LawIdentity; candidates?: LawIdentity[] } = {},
) {
  return {
    found: false as const,
    ...(extra.law && { law: extra.law }),
    ...(extra.candidates && { candidates: extra.candidates }),
    guidance,
    count: 0,
    total_count: 0,
    next_offset: null,
    truncated: false,
    attribution,
  };
}

/** Compare two revisions of one law by provision address and appendix label. */
export const compareRevisions = tool('jplaw_compare_revisions', {
  title: 'Compare Japanese Law Revisions',
  description:
    'Compare two revisions of one Japanese national law and list added, removed, or modified main provisions, original supplementary provisions, and appendices. Omit from_revision_id to compare to_revision_id against its immediate predecessor in jplaw_list_revisions order. Rows are keyed by provision address rather than positional selector, ignore whitespace-only differences, exclude amending-Act supplementary provisions, and omit appendix text even when include_text is true. Page with offset and limit using the same revision IDs.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  input: z.object({
    law: versionFields.law.describe(
      'Exact e-Gov law ID, Japanese law number, title, or abbreviation. Optional; verifies ownership of the supplied revision IDs.',
    ),
    from_revision_id: z
      .preprocess(
        (value) => (typeof value === 'string' ? value.trim() || undefined : value),
        z
          .string()
          .regex(revisionIdPattern)
          .transform((value) => value.toUpperCase())
          .optional(),
      )
      .describe(
        'Earlier revision ID to compare from. Defaults to the immediate predecessor of to_revision_id in jplaw_list_revisions order.',
      ),
    to_revision_id: z
      .string()
      .trim()
      .regex(revisionIdPattern)
      .transform((value) => value.toUpperCase())
      .describe('Target revision ID to compare to (from jplaw_list_revisions or a law read).'),
    include_text: z
      .boolean()
      .default(false)
      .describe(
        'Include before_markdown and after_markdown for changed provisions on this page. Appendices never include text.',
      ),
    offset: z
      .int()
      .nonnegative()
      .default(0)
      .describe('Number of changed items to skip when continuing a comparison.'),
    limit: changesPerPage.input,
  }),
  output: z.object({
    found: z.boolean().describe('Whether both revisions were resolved and compared for one law.'),
    law: lawIdentitySchema.optional().describe('Identity of the compared law.'),
    from_revision: comparedRevisionSchema.optional().describe('Earlier revision compared from.'),
    to_revision: comparedRevisionSchema.optional().describe('Target revision compared to.'),
    changes: z
      .array(changeSchema)
      .optional()
      .describe('Changed provisions and appendices on this page in document order.'),
    count: z.int().nonnegative().describe('Changed items returned on this page.'),
    total_count: z.int().nonnegative().describe('Total changed items across the full comparison.'),
    next_offset: z
      .int()
      .nonnegative()
      .nullable()
      .describe('Next offset to continue paging, or null at the end.'),
    truncated: z.boolean().describe('Whether more changed items follow this page.'),
    candidates: z
      .array(lawIdentitySchema.describe('One equally exact law match.'))
      .optional()
      .describe('Equally exact law matches when law was ambiguous.'),
    guidance: z
      .string()
      .optional()
      .describe(
        'How to recover from an unavailable revision, missing predecessor, or ambiguous law.',
      ),
    attribution: z.string().describe('Source attribution and transformation notice.'),
  }),
  enrichment: {
    notice: z
      .string()
      .optional()
      .describe('Reduced limit notice, remaining change count, or past-end restart guidance.'),
  },
  errors: [
    {
      reason: 'conflicting_revision',
      code: JsonRpcErrorCode.ValidationError,
      when: 'from_revision_id and to_revision_id belong to different laws, or law refers to a different law.',
      recovery:
        'Call jplaw_list_revisions for one law and pass revision IDs that belong to that law.',
    },
    {
      reason: 'comparison_timeout',
      code: JsonRpcErrorCode.Timeout,
      retryable: true,
      when: 'Fetching and parsing both revisions did not complete inside the request deadline.',
      recovery:
        'Retry jplaw_compare_revisions with the same revision IDs or read each revision separately with jplaw_get_law.',
    },
    {
      reason: 'upstream_rejected_query',
      code: JsonRpcErrorCode.InvalidParams,
      thrownBy: 'service',
      when: 'e-Gov rejected a catalog, revision history, or law text query.',
      recovery: 'Call jplaw_list_reference with topic upstream_errors to check the reported code.',
    },
  ],
  async handler(input, ctx) {
    const { from_revision_id, to_revision_id, include_text, offset } = input;
    const lawSelector = input.law || undefined;
    const toLawId = to_revision_id.split('_')[0] ?? '';

    if (from_revision_id && from_revision_id.split('_')[0] !== toLawId) {
      throw ctx.fail(
        'conflicting_revision',
        'from_revision_id and to_revision_id refer to different laws.',
      );
    }

    const defaultLimit = include_text ? defaultLimitWithText : defaultLimitWithoutText;
    const { limit, notice: limitNotice } = changesPerPage.apply(input.limit, defaultLimit, ctx);

    const deadlineSignal = AbortSignal.timeout(compareDeadlineMs);
    const combinedSignal = AbortSignal.any([ctx.signal, deadlineSignal]);

    try {
      if (lawSelector) {
        const resolved = await resolve(lawSelector, combinedSignal);
        if (!resolved.found) {
          if (limitNotice) ctx.enrich.notice(limitNotice);
          return emptyMiss(resolved.guidance, {
            ...(resolved.candidates && { candidates: resolved.candidates }),
          });
        }
        if (resolved.law_id !== toLawId) {
          throw ctx.fail(
            'conflicting_revision',
            'The law selector and revision IDs refer to different laws.',
          );
        }
      }

      let resolvedFromId = from_revision_id;
      let historyLaw: LawIdentity | undefined;
      if (!resolvedFromId) {
        const history = await revisions(toLawId, combinedSignal);
        if (!history.found) {
          if (limitNotice) ctx.enrich.notice(limitNotice);
          return emptyMiss(history.guidance);
        }
        historyLaw = history.law;
        const toIndex = history.revisions.findIndex(
          (row) => row.law_revision_id === to_revision_id,
        );
        if (toIndex < 0) {
          if (limitNotice) ctx.enrich.notice(limitNotice);
          return emptyMiss(
            'to_revision_id was not found in this law’s revision history. Call jplaw_list_revisions to choose valid revision IDs.',
            { law: history.law },
          );
        }
        const predecessor = history.revisions[toIndex + 1];
        if (!predecessor) {
          if (limitNotice) ctx.enrich.notice(limitNotice);
          return emptyMiss(
            'to_revision_id is the earliest available revision in e-Gov history and has no predecessor to compare against.',
            { law: history.law },
          );
        }
        resolvedFromId = predecessor.law_revision_id;
      }

      let fromDoc: Awaited<ReturnType<typeof document>>;
      let toDoc: Awaited<ReturnType<typeof document>>;

      if (resolvedFromId === to_revision_id) {
        const single = await document({ law_revision_id: to_revision_id }, combinedSignal);
        fromDoc = single;
        toDoc = single;
      } else {
        const abortPair = new AbortController();
        const legSignal = AbortSignal.any([combinedSignal, abortPair.signal]);
        let missingResult:
          | Extract<Awaited<ReturnType<typeof document>>, { found: false }>
          | undefined;
        const fetchLeg = async (revisionId: string) => {
          try {
            const res = await document({ law_revision_id: revisionId }, legSignal);
            if (!res.found) {
              missingResult ??= res;
              abortPair.abort();
            }
            return res;
          } catch (error) {
            if (missingResult && abortPair.signal.aborted && !combinedSignal.aborted) {
              return missingResult;
            }
            abortPair.abort();
            throw error;
          }
        };
        [fromDoc, toDoc] = await Promise.all([fetchLeg(resolvedFromId), fetchLeg(to_revision_id)]);
      }

      combinedSignal.throwIfAborted();

      if (!fromDoc.found) {
        if (limitNotice) ctx.enrich.notice(limitNotice);
        return emptyMiss(fromDoc.guidance, { ...(historyLaw && { law: historyLaw }) });
      }
      if (!toDoc.found) {
        if (limitNotice) ctx.enrich.notice(limitNotice);
        return emptyMiss(toDoc.guidance, { ...(historyLaw && { law: historyLaw }) });
      }

      const { changes, total } =
        resolvedFromId === to_revision_id
          ? { changes: [], total: 0 }
          : diffLawIndices(fromDoc.index, toDoc.index, {
              includeText: include_text,
              offset,
              limit,
            });

      const nextOffset = offset + changes.length < total ? offset + changes.length : null;
      const notices: string[] = [];
      if (limitNotice) notices.push(limitNotice);
      if (nextOffset !== null) {
        const remaining = total - (offset + changes.length);
        notices.push(
          `${remaining} more changed ${remaining === 1 ? 'item remains' : 'items remain'}. Call jplaw_compare_revisions again with offset ${nextOffset} and the same revision IDs.`,
        );
      } else if (total > 0 && offset >= total) {
        notices.push('This offset is past the changed items. Retry with offset 0.');
      }
      if (notices.length) ctx.enrich.notice(notices.join(' '));

      return {
        found: true as const,
        law: toDoc.law,
        from_revision: summarizeRevision(fromDoc.revision),
        to_revision: summarizeRevision(toDoc.revision),
        changes,
        count: changes.length,
        total_count: total,
        next_offset: nextOffset,
        truncated: nextOffset !== null,
        attribution,
      };
    } catch (error) {
      ctx.signal.throwIfAborted();
      if (
        deadlineSignal.aborted ||
        (error instanceof Error && error.name === 'TimeoutError') ||
        (error instanceof McpError && error.code === JsonRpcErrorCode.Timeout)
      ) {
        throw ctx.fail('comparison_timeout');
      }
      throw error;
    }
  },
  format: (result) => [{ type: 'text', text: JSON.stringify(result) }],
});
