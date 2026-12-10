/**
 * @fileoverview Shared date, local paging, and applied-filter contracts for catalog and revision lists.
 * @module services/catalog/catalog-filters
 */

import { z } from '@cyanheads/mcp-ts-core';
import { markdown } from '@cyanheads/mcp-ts-core/utils';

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
