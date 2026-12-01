/**
 * @fileoverview Complete e-Gov metadata snapshots, exact law resolution, and revision history.
 * @module services/catalog/catalog-service
 */

import { z } from '@cyanheads/mcp-ts-core';
import { serializationError, serviceUnavailable } from '@cyanheads/mcp-ts-core/errors';

import { EgovError, get } from '@/services/egov/egov-client.js';
import { eras } from '@/services/egov/reference.js';
import {
  lawIdentitySchema,
  lawIdSchema,
  normalizeLaw,
  normalizeRevision,
  rawLawInfoSchema,
  rawRevisionSchema,
  revisionIdSchema,
  revisionRefSchema,
} from '@/services/egov/types.js';
import { foldLawName } from './fold-law-name.js';
import { parseLawNumber } from './law-number.js';

const catalogEnvelope = z.object({
  total_count: z.int().nonnegative(),
  count: z.int().nonnegative(),
  next_offset: z.int().nonnegative().nullish(),
  laws: z.array(
    z.object({
      law_info: rawLawInfoSchema,
      revision_info: rawRevisionSchema,
      current_revision_info: z
        .object({
          law_revision_id: revisionIdSchema.nullish(),
          current_revision_status: z.unknown().optional(),
        })
        .nullish(),
    }),
  ),
});

const historyEnvelope = z.object({
  law_info: rawLawInfoSchema,
  revisions: z.array(rawRevisionSchema).min(1),
});

/** Public catalog fields shared by law search and subordinate-law lookup. */
export const catalogRowSchema = z.object({
  law: lawIdentitySchema.describe('Law identity in the selected metadata view.'),
  revision: revisionRefSchema.describe('Revision in the selected metadata view.'),
  current_law_revision_id: revisionIdSchema
    .optional()
    .describe('Current revision ID, if provided.'),
  law_num_arabic: z.string().optional().describe('Published law number with Arabic numerals.'),
  law_num_gregorian_year: z
    .int()
    .optional()
    .describe('Gregorian year of the published law number.'),
});

type CatalogRow = z.infer<typeof catalogRowSchema> & {
  numberMetadata: Pick<
    z.infer<typeof rawLawInfoSchema>,
    'law_num_era' | 'law_num_year' | 'law_num_type' | 'law_num_num'
  >;
  parsedNumber: ReturnType<typeof parseLawNumber>;
};

type Snapshot = { rows: CatalogRow[]; fetched_at: string };
type LawIdentity = z.infer<typeof lawIdentitySchema>;
type RevisionRef = z.infer<typeof revisionRefSchema>;
type ResolutionMiss = { found: false; candidates?: LawIdentity[]; guidance: string };
type Resolution =
  | {
      found: true;
      law_id: string;
      law?: LawIdentity;
      matched_form: 'law_id' | 'law_num' | 'law_title' | 'abbreviation';
    }
  | ResolutionMiss;
type History = { found: true; law: LawIdentity; revisions: RevisionRef[] } | ResolutionMiss;
type Cached<T> = { value: T; expiresAt: number };

const latestKey = '';
const catalogLifetimeMs = 2 * 60 * 60 * 1000;
const historyLifetimeMs = 5 * 60 * 1000;
const catalogRefreshTimeoutMs = 2 * 60 * 1000;
const historyRefreshTimeoutMs = 30 * 1000;
const maxHistoricalSnapshots = 2;
const maxHistoryEntries = 64;
const maxHistoryRefreshes = 4;
const largePageSize = 10_000;
const snapshots = new Map<string, Cached<Snapshot>>();
const catalogRefreshes = new Map<string, Promise<Snapshot>>();
const histories = new Map<string, Cached<History>>();
const historyRefreshes = new Map<string, Promise<History>>();
const missedSelectorGuidance =
  'Call jplaw_search_laws with a Japanese title fragment or jplaw_list_reference with topic law_numbers for citation syntax.';

function awaitRefresh<T>(refresh: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) onAbort();
    const detach = () => signal.removeEventListener('abort', onAbort);
    refresh.then(
      (value) => {
        detach();
        resolve(value);
      },
      (error: unknown) => {
        detach();
        reject(error);
      },
    );
  });
}

async function loadSnapshot(
  asof: string | undefined,
  signal: AbortSignal,
  amendmentLawId?: string,
): Promise<Snapshot> {
  const rows = new Map<string, CatalogRow>();
  let offset = 0;
  let expectedTotal: number | undefined;

  for (;;) {
    signal.throwIfAborted();
    const response = catalogEnvelope.safeParse(
      await get(
        'laws',
        {
          asof,
          amendment_law_id: amendmentLawId,
          limit: largePageSize,
          offset,
          order: 'law_info.law_id',
        },
        signal,
      ),
    );
    if (!response.success) {
      throw serializationError('e-Gov returned malformed law catalog metadata.', undefined, {
        cause: response.error,
      });
    }
    const page = response.data;
    expectedTotal ??= page.total_count;
    if (page.total_count !== expectedTotal || page.count !== page.laws.length) {
      throw serializationError('e-Gov returned inconsistent law catalog counts.');
    }

    for (const row of page.laws) {
      const info = row.law_info;
      if (rows.has(info.law_id)) {
        throw serializationError('e-Gov returned a duplicate law ID while paging the catalog.');
      }
      const law = normalizeLaw(info, row.revision_info);
      const revision = normalizeRevision(row.revision_info);
      if (amendmentLawId && revision.amendment_law_id !== amendmentLawId) {
        throw serializationError('e-Gov returned a revision for an unexpected amendment ID.');
      }
      const era = eras.find(({ code }) => code === info.law_num_era);
      const parsedNumber = parseLawNumber(law.law_num);
      // Without asof, an amendment lookup can echo a superseded revision as current.
      const current = row.current_revision_info;
      const currentId = current?.law_revision_id;
      rows.set(info.law_id, {
        law,
        revision,
        ...(currentId &&
          (!amendmentLawId || current.current_revision_status === 'CurrentEnforced') && {
            current_law_revision_id: currentId,
          }),
        ...(parsedNumber && { law_num_arabic: parsedNumber.arabic }),
        ...(era &&
          info.law_num_year != null && {
            law_num_gregorian_year: info.law_num_year + era.year_offset,
          }),
        numberMetadata: info,
        parsedNumber,
      });
    }

    if (page.next_offset == null) break;
    if (page.next_offset <= offset || page.next_offset > expectedTotal) {
      throw serializationError('e-Gov returned an invalid continuation for the law catalog.');
    }
    offset = page.next_offset;
  }

  if (rows.size !== expectedTotal) {
    throw serializationError('e-Gov returned an incomplete law catalog.');
  }
  return { rows: Array.from(rows.values()), fetched_at: new Date().toISOString() };
}

/** Load a filtered e-Gov revision view without populating or evicting date snapshots. */
export function amendmentSnapshot(
  amendmentLawId: string,
  asof: string | undefined,
  signal: AbortSignal,
): Promise<Snapshot> {
  return loadSnapshot(
    asof,
    AbortSignal.any([signal, AbortSignal.timeout(catalogRefreshTimeoutMs)]),
    amendmentLawId,
  );
}

/** Load an exact-date catalog view. A cancelled caller stops waiting without affecting other callers. */
export async function snapshot(asof: string | undefined, signal: AbortSignal): Promise<Snapshot> {
  signal.throwIfAborted();
  const key = asof ?? latestKey;
  const cached = snapshots.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.value;
  snapshots.delete(key);
  const pending = catalogRefreshes.get(key);
  if (pending) return awaitRefresh(pending, signal);

  const historicalRefreshCount = catalogRefreshes.size - Number(catalogRefreshes.has(latestKey));
  if (asof && historicalRefreshCount >= maxHistoricalSnapshots) {
    throw serviceUnavailable('Historical e-Gov catalog views are loading. Retry shortly.');
  }

  const refresh = loadSnapshot(asof, AbortSignal.timeout(catalogRefreshTimeoutMs))
    .then((value) => {
      const historicalKeys = Array.from(snapshots.keys()).filter((date) => date !== latestKey);
      const oldest = historicalKeys[0];
      if (asof && oldest && historicalKeys.length >= maxHistoricalSnapshots) {
        snapshots.delete(oldest);
      }
      snapshots.set(key, { value, expiresAt: Date.now() + catalogLifetimeMs });
      return value;
    })
    .finally(() => catalogRefreshes.delete(key));
  catalogRefreshes.set(key, refresh);
  return await awaitRefresh(refresh, signal);
}

function issuerMatches(cited: string, published: string, lawNumberType: string | null | undefined) {
  if (!cited || cited === published) return true;
  if (cited === '府省令') return lawNumberType === 'MinisterialOrdinance';
  if (cited === '省令' || cited === '府令') {
    return lawNumberType === 'MinisterialOrdinance' && published.endsWith(cited);
  }
  return cited === '規則' && lawNumberType === 'Rule';
}

/** Resolve a selector across all statuses. Fold titles and aliases only after an exact miss. */
export async function resolve(selector: string, signal: AbortSignal): Promise<Resolution> {
  signal.throwIfAborted();
  const exact = selector.trim();
  const id = lawIdSchema.safeParse(exact.toUpperCase());
  if (id.success) return { found: true, law_id: id.data, matched_form: 'law_id' };

  if (!exact) return { found: false, guidance: missedSelectorGuidance };
  const cited = parseLawNumber(exact);
  const catalog = await snapshot(undefined, signal);
  const hits: Extract<Resolution, { found: true }>[] = [];
  for (const { law, parsedNumber, numberMetadata, law_num_gregorian_year } of catalog.rows) {
    let matchedForm: Extract<Resolution, { found: true }>['matched_form'] | undefined;
    if (
      law.law_num === exact ||
      (cited &&
        parsedNumber &&
        cited.gregorianYear === law_num_gregorian_year &&
        (!cited.era || cited.era === numberMetadata.law_num_era) &&
        (!cited.date || cited.date === law.promulgation_date) &&
        cited.serialKey === parsedNumber.serialKey &&
        issuerMatches(cited.issuer, parsedNumber.issuer, numberMetadata.law_num_type))
    ) {
      matchedForm = 'law_num';
    } else if (law.law_title === exact) {
      matchedForm = 'law_title';
    } else if (law.abbreviations?.includes(exact)) {
      matchedForm = 'abbreviation';
    }
    if (matchedForm) {
      hits.push({ found: true, law_id: law.law_id, law, matched_form: matchedForm });
    }
  }

  if (!hits.length) {
    const folded = foldLawName(exact);
    for (const { law } of catalog.rows) {
      const matchedForm =
        foldLawName(law.law_title) === folded
          ? 'law_title'
          : law.abbreviations?.some((name) => foldLawName(name) === folded)
            ? 'abbreviation'
            : undefined;
      if (matchedForm) {
        hits.push({ found: true, law_id: law.law_id, law, matched_form: matchedForm });
      }
    }
  }

  if (hits.length === 1 && hits[0]) return hits[0];
  if (hits.length > 1) {
    return {
      found: false,
      candidates: hits.flatMap(({ law }) => (law ? [law] : [])),
      guidance: 'Choose a candidate law_id and use that exact ID.',
    };
  }
  return { found: false, guidance: missedSelectorGuidance };
}

async function loadHistory(lawId: string, signal: AbortSignal): Promise<History> {
  let raw: unknown;
  try {
    raw = await get(`law_revisions/${encodeURIComponent(lawId)}`, {}, signal);
  } catch (error) {
    if (error instanceof EgovError && (error.code === '404001' || error.code === '404004')) {
      return { found: false, guidance: 'Call jplaw_search_laws to find an available law ID.' };
    }
    throw error;
  }
  const result = historyEnvelope.safeParse(raw);
  if (!result.success) {
    throw serializationError('e-Gov returned malformed law revision metadata.', undefined, {
      cause: result.error,
    });
  }
  const { law_info, revisions: rows } = result.data;
  const current = rows.find((row) => row.current_revision_status === 'CurrentEnforced');
  const latest =
    current ?? rows.find((row) => row.current_revision_status !== 'UnEnforced') ?? rows[0];
  if (!latest || law_info.law_id !== lawId) {
    throw serializationError('e-Gov returned revision metadata for an unexpected law ID.');
  }
  return {
    found: true,
    law: normalizeLaw(law_info, latest),
    revisions: rows.map(normalizeRevision),
  };
}

/** Retrieve complete revision history in e-Gov's original newest-first order. */
export async function revisions(lawId: string, signal: AbortSignal): Promise<History> {
  signal.throwIfAborted();
  const cached = histories.get(lawId);
  if (cached && cached.expiresAt > Date.now()) return cached.value;
  histories.delete(lawId);
  const pending = historyRefreshes.get(lawId);
  if (pending) return awaitRefresh(pending, signal);
  if (historyRefreshes.size >= maxHistoryRefreshes) {
    throw serviceUnavailable('e-Gov law histories are loading. Retry shortly.');
  }
  const refresh = loadHistory(lawId, AbortSignal.timeout(historyRefreshTimeoutMs))
    .then((value) => {
      const oldest = histories.keys().next().value;
      if (oldest && histories.size >= maxHistoryEntries) histories.delete(oldest);
      histories.set(lawId, { value, expiresAt: Date.now() + historyLifetimeMs });
      return value;
    })
    .finally(() => historyRefreshes.delete(lawId));
  historyRefreshes.set(lawId, refresh);
  return await awaitRefresh(refresh, signal);
}
