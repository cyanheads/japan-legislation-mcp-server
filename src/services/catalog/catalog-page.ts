/**
 * @fileoverview Validate e-Gov catalog pages and confirm incomplete revision metadata.
 * @module services/catalog/catalog-page
 */
import { z } from '@cyanheads/mcp-ts-core';
import { serializationError } from '@cyanheads/mcp-ts-core/errors';
import { get } from '@/services/egov/egov-client.js';
import {
  rawCatalogRevisionSchema,
  rawLawInfoSchema,
  rawRevisionSchema,
  revisionIdSchema,
} from '@/services/egov/types.js';

const rowSchema = z.object({
  law_info: rawLawInfoSchema,
  revision_info: rawRevisionSchema,
  current_revision_info: z
    .object({
      law_revision_id: revisionIdSchema.nullish(),
      current_revision_status: z.unknown().optional(),
    })
    .nullish(),
});

/** Amendment probes require complete revision metadata without additional lookups. */
export const catalogEnvelope = z.object({
  total_count: z.int().nonnegative(),
  count: z.int().nonnegative(),
  next_offset: z.int().nonnegative().nullish(),
  laws: z.array(rowSchema),
});

const snapshotPage = catalogEnvelope.extend({
  laws: z.array(rowSchema.extend({ revision_info: rawCatalogRevisionSchema })),
});

type View = { asof: string | undefined; amendment_law_id: string | undefined };
type Row = z.infer<typeof snapshotPage>['laws'][number];

/** Larger pages can lose revision metadata even for rows with complete exact-ID responses. */
export async function catalogPage(
  view: View,
  offset: number,
  signal: AbortSignal,
  law_id?: string,
) {
  const response = snapshotPage.safeParse(
    await get('laws', { ...view, law_id, limit: 1000, offset, order: 'law_info.law_id' }, signal),
  );
  if (!response.success) {
    throw serializationError('e-Gov returned malformed law catalog metadata.', undefined, {
      cause: response.error,
    });
  }
  return response.data;
}

/** Recheck the triple-null case once in the same view, sharing the refresh deadline. */
export async function confirmCatalogRow(row: Row, view: View, signal: AbortSignal): Promise<Row> {
  const id = row.law_info.law_id;
  const revisionId = row.revision_info.law_revision_id;
  const page = await catalogPage(view, 0, signal, id);
  const [match] = page.laws;
  if (
    page.total_count !== 1 ||
    page.count !== 1 ||
    page.laws.length !== 1 ||
    page.next_offset != null ||
    !match ||
    match.law_info.law_id !== id ||
    !revisionId.startsWith(`${id}_`) ||
    match.revision_info.law_revision_id !== revisionId ||
    (view.amendment_law_id && match.revision_info.amendment_law_id !== view.amendment_law_id)
  ) {
    throw serializationError(
      'e-Gov did not confirm the incomplete catalog revision. Retry the same query.',
    );
  }
  return match;
}
