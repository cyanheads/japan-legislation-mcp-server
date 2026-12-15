/**
 * @fileoverview Shared date, local paging, and applied-filter contracts for catalog and revision lists.
 * @module services/catalog/catalog-filters
 */

import { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { markdown } from '@cyanheads/mcp-ts-core/utils';
import type { catalogRevisionSchema, LawIdentity } from '@/services/egov/types.js';

type Revision = z.infer<typeof catalogRevisionSchema>;
const japanDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' });

/** Resolve the inclusive cutoff once per call, even when the catalog is cached across midnight. */
export function catalogStatusFilter(
  status: 'all' | 'in_force' | NonNullable<LawIdentity['repeal_status']>,
  asof?: string,
) {
  const cutoff = asof ?? japanDate.format(new Date());
  return (law: LawIdentity, revision: Revision) => {
    if (status === 'all') return true;
    if (status !== 'in_force') return law.repeal_status === status;
    const date =
      revision.amendment_enforcement_date ?? revision.amendment_scheduled_enforcement_date;
    return law.repeal_status === 'None' && (!date || date <= cutoff);
  };
}

/** A default page can contain a superseded revision even when the current pointer is valid. */
export function hasPreviousRevision({ revision }: { revision: Revision }) {
  return revision.current_revision_status === 'PreviousEnforced';
}

/** Guidance for default pages only, where the caller did not select a historical revision. */
export const staleRevisionNotice =
  'A PreviousEnforced revision on this page may be stale. Check jplaw_list_revisions with its law ID.';

/** Check ASCII before case folding so a Unicode expansion cannot become a valid ID. */
export const amendmentIdFilter = z.preprocess(
  (value) => (typeof value === 'string' ? value.trim() || undefined : value),
  z
    .string()
    .regex(/^[A-Za-z0-9]{15}$/u, 'Use a 15-character amending law ID with ASCII letters or digits.')
    .toUpperCase()
    .optional(),
);

/** The zero revision suffix is syntactically valid but identifies no amending law. */
export const noAmendmentError = {
  reason: 'no_amending_law',
  code: JsonRpcErrorCode.ValidationError,
  when: 'amendment_law_id is the all-zero placeholder for no amending law.',
  recovery: 'Use a nonzero amendment_law_id from jplaw_list_revisions or omit the filter.',
} as const;

/** Optional date allowing an unset form control. */
export const optionalDate = z.preprocess(
  (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
  z.iso.date().optional(),
);

/**
 * A validated input date echoed back in output. Output schemas describe what the server returns,
 * so they carry no input pattern; each ISO validator would otherwise repeat in `tools/list`.
 */
export const echoedDate = z.string().optional().describe('Applied ISO date (YYYY-MM-DD).');

/** Count and position in a complete locally filtered collection. */
export const pageSchema = z.object({
  offset: z.int().nonnegative().describe('Zero-based offset into the filtered collection.'),
  limit: z.int().positive().describe('Effective maximum number of results in this page.'),
  count: z.int().nonnegative().describe('Number of results returned in this page.'),
  total_count: z.int().nonnegative().describe('Total results before pagination.'),
  next_offset: z
    .int()
    .nonnegative()
    .nullable()
    .describe('Offset of the first unread result, or null at the end.'),
});

/** Return exactly the requested page plus its continuation, if any. */
export function paginate<T>(rows: T[], offset: number, limit: number) {
  const items = rows.slice(offset, offset + limit);
  const end = offset + items.length;
  return {
    items,
    page: {
      offset,
      limit,
      count: items.length,
      total_count: rows.length,
      next_offset: end < rows.length ? end : null,
    },
  };
}

/**
 * Render effective filters as one labeled Markdown line for the `content[]` trailer. Each value is
 * a code span, so caller-supplied text reads back as written; unset filters are left out.
 */
export function renderAppliedFilters(filters: Readonly<Record<string, unknown>>) {
  const line = markdown().text('**Applied filters:** ');
  const applied = Object.entries(filters).filter(([, value]) => value !== undefined);
  if (!applied.length) return line.text('none').build();
  for (const [index, [key, value]] of applied.entries()) {
    line.text(`${index ? ' · ' : ''}${key} `);
    if (Array.isArray(value) && !value.length) line.inlineCode('[]');
    for (const [position, item] of (Array.isArray(value) ? value : [value]).entries()) {
      const literal = String(item);
      // CommonMark normalizes line endings in code spans. JSON preserves the original characters.
      const encoded = JSON.stringify(literal);
      line
        .text(position ? ', ' : '')
        .inlineCode(!literal || encoded.slice(1, -1) !== literal ? encoded : literal);
    }
  }
  return line.build();
}

/** Inclusive ISO date restriction. Missing dates cannot satisfy an active window. */
export function dateInRange(
  date: string | undefined,
  from: string | undefined,
  to: string | undefined,
) {
  if (!from && !to) return true;
  return date !== undefined && (!from || date >= from) && (!to || date <= to);
}
