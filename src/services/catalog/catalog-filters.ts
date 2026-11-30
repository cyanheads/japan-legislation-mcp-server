/**
 * @fileoverview Shared date and local paging contracts for catalog and revision lists.
 * @module services/catalog/catalog-filters
 */

import { z } from '@cyanheads/mcp-ts-core';

/** Optional date allowing an unset form control. */
export const optionalDate = z.preprocess(
  (value) => (value === '' ? undefined : value),
  z.iso.date().optional(),
);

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

/** Inclusive ISO date restriction. Missing dates cannot satisfy an active window. */
export function dateInRange(
  date: string | undefined,
  from: string | undefined,
  to: string | undefined,
) {
  if (!from && !to) return true;
  return date !== undefined && (!from || date >= from) && (!to || date <= to);
}
