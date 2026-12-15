/**
 * @fileoverview Pinned law retrieval, source identity validation, and parsed-index reuse.
 * @module services/law/law-service
 */
import { z } from '@cyanheads/mcp-ts-core';
import { serializationError, validationError } from '@cyanheads/mcp-ts-core/errors';
import { optionalDate } from '@/services/catalog/catalog-filters.js';
import { resolve, revisions } from '@/services/catalog/catalog-service.js';
import { EgovError, get } from '@/services/egov/egov-client.js';
import { coverageFloor } from '@/services/egov/reference.js';
import {
  attribution,
  normalizeLaw,
  normalizeRevision,
  rawLawInfoSchema,
  rawRevisionSchema,
  revisionIdSchema,
  type UpcomingRevision,
} from '@/services/egov/types.js';
import { LawIndex } from './law-index.js';
import { downloadFormats, downloadUrl, type Figure, figureUrl, parseLawXml } from './law-xml.js';

/** Shared input fields for provision and law reads. */
export const versionFields = {
  law: z
    .string()
    .trim()
    .optional()
    .describe(
      'Exact e-Gov law ID, Japanese law number, title, or abbreviation. Required unless a revision ID is supplied.',
    ),
  asof: optionalDate.describe(
    'Calendar date on or after 2017-04-01. Mutually exclusive with law_revision_id.',
  ),
  law_revision_id: z
    .preprocess(
      (value) => (typeof value === 'string' ? value.trim() || undefined : value),
      z
        .string()
        .regex(/^[A-Za-z0-9]{15}_[0-9]{8}_[A-Za-z0-9]{15}$/)
        .transform((value) => value.toUpperCase())
        .optional(),
    )
    .describe(
      'Exact pinned revision ID from a law read or revision list. Mutually exclusive with asof.',
    ),
};

type VersionInput = z.output<z.ZodObject<typeof versionFields>>;
const lawEnvelope = z.object({
  law_info: rawLawInfoSchema,
  revision_info: rawRevisionSchema,
  law_full_text: z.string().min(1),
  attached_files_info: z
    .object({
      attached_files: z
        .array(
          z.object({
            src: z.string().min(1),
            law_revision_id: revisionIdSchema.nullish(),
            updated: z.string().nullish(),
          }),
        )
        .nullish(),
    })
    .nullish(),
});

const indexLifetimeMs = 5 * 60_000;
const maxCachedDocuments = 4;
const cache = new Map<
  string,
  {
    expiresAt: number;
    updated: string;
    attachments: string;
    index: LawIndex;
  }
>();

/** Resolve the requested version and read consolidated XML from e-Gov. */
export async function document(input: VersionInput, callerSignal: AbortSignal) {
  const { law, asof, law_revision_id } = input;
  if (asof && law_revision_id) {
    throw validationError('Choose either asof or law_revision_id.', {
      reason: 'conflicting_revision',
    });
  }
  if (asof && asof < coverageFloor) {
    throw validationError(`e-Gov asof coverage starts on ${coverageFloor}.`, {
      reason: 'asof_before_coverage',
    });
  }
  if (!law && !law_revision_id) {
    throw validationError('Provide law or law_revision_id.', { reason: 'missing_law' });
  }
  const signal = AbortSignal.any([callerSignal, AbortSignal.timeout(47_000)]);
  const resolved = law ? await resolve(law, signal) : undefined;
  if (resolved?.found === false) return { ...resolved, attribution };
  const revisionLaw = law_revision_id?.split('_')[0];
  if (resolved && revisionLaw && resolved.law_id !== revisionLaw) {
    throw validationError('The law and law_revision_id refer to different laws.', {
      reason: 'conflicting_revision',
    });
  }
  const lawId = resolved?.law_id ?? revisionLaw;
  const identifier = law_revision_id ?? lawId;
  let response: unknown;
  try {
    response = await get(
      `law_data/${identifier}`,
      {
        asof,
        law_full_text_format: 'xml',
        omit_amendment_suppl_provision: false,
        include_attached_file_content: false,
      },
      signal,
    );
  } catch (error) {
    if (error instanceof EgovError && error.code === '404004') {
      return {
        found: false as const,
        guidance:
          'No law text matched this selection. Call jplaw_search_laws for a law ID or jplaw_list_revisions for available revisions.',
        attribution,
      };
    }
    throw error;
  }
  signal.throwIfAborted();
  const result = lawEnvelope.safeParse(response);
  if (!result.success) {
    throw serializationError('e-Gov returned malformed law text metadata.', undefined, {
      cause: result.error,
    });
  }
  const { law_info, revision_info, law_full_text, attached_files_info } = result.data;
  const revisionId = revision_info.law_revision_id;
  if (
    law_info.law_id !== lawId ||
    !revisionId.startsWith(`${lawId}_`) ||
    (law_revision_id && revisionId !== law_revision_id)
  ) {
    throw serializationError('e-Gov returned law text for an unexpected law or revision.');
  }
  if (
    revision_info.current_revision_status === 'UnEnforced' &&
    (!revision_info.amendment_enforcement_date || !revision_info.amendment_enforcement_comment)
  ) {
    const history = await revisions(law_info.law_id, signal);
    const match = history.found
      ? history.revisions.find((row) => row.law_revision_id === revisionId)
      : undefined;
    const textDate =
      revision_info.amendment_enforcement_date ||
      revision_info.amendment_scheduled_enforcement_date;
    const historyDate =
      match?.amendment_enforcement_date ?? match?.amendment_scheduled_enforcement_date;
    // History can lag a corrected text revision. Its timing fields describe the date in its own row.
    if (match && (!textDate || !historyDate || textDate === historyDate)) {
      revision_info.amendment_enforcement_date ||= match.amendment_enforcement_date;
      revision_info.amendment_scheduled_enforcement_date ||=
        match.amendment_scheduled_enforcement_date;
      revision_info.amendment_enforcement_comment ||= match.amendment_enforcement_comment;
    }
  }
  const revision = normalizeRevision(revision_info);
  const attached = new Map<string, Figure>();
  for (const file of attached_files_info?.attached_files ?? []) {
    if (file.law_revision_id && file.law_revision_id !== revisionId) {
      throw serializationError(
        'e-Gov returned attachment metadata for an unexpected law revision.',
      );
    }
    attached.set(file.src, {
      src: file.src,
      url: figureUrl(revisionId, file.src),
      ...(file.updated ? { updated: file.updated } : {}),
    });
  }

  const cached = cache.get(revisionId);
  const attachments = [...attached.values()];
  const attachmentKey = JSON.stringify(attachments);
  cache.delete(revisionId);
  const current =
    cached &&
    cached.updated === revision.updated &&
    cached.attachments === attachmentKey &&
    cached.expiresAt > Date.now()
      ? cached
      : {
          index: new LawIndex(
            parseLawXml(law_full_text, law_info.law_id, law_info.law_num),
            revisionId,
            attached,
          ),
          updated: revision.updated,
          attachments: attachmentKey,
          expiresAt: Date.now() + indexLifetimeMs,
        };
  const oldest = cache.keys().next().value;
  if (oldest && cache.size >= maxCachedDocuments) cache.delete(oldest);
  cache.set(revisionId, current);

  return {
    found: true as const,
    law: normalizeLaw(law_info, revision_info),
    revision,
    ...(asof ? { asof } : {}),
    index: current.index,
    attachments,
    downloads: downloadFormats.map((format) => ({ format, url: downloadUrl(format, revisionId) })),
    attribution,
  };
}

const upcomingRevisionsTimeoutMs = 5_000;

/**
 * Look up law-level UnEnforced revisions ordered after the served revision (earliest first).
 * Degrades best-effort on history misses, upstream failures, or a local timeout while always
 * propagating caller aborts.
 */
export async function upcomingRevisions(
  lawId: string,
  revisionId: string,
  callerSignal: AbortSignal,
): Promise<
  { notice: string; upcoming?: never } | { notice?: never; upcoming: UpcomingRevision[] }
> {
  callerSignal.throwIfAborted();
  const unavailable = {
    notice: `Could not verify upcoming revisions for ${lawId}. Retry with jplaw_list_revisions using this law ID.`,
  };
  const localSignal = AbortSignal.any([
    callerSignal,
    AbortSignal.timeout(upcomingRevisionsTimeoutMs),
  ]);
  let history: Awaited<ReturnType<typeof revisions>>;
  try {
    history = await revisions(lawId, localSignal, 'optional');
  } catch {
    callerSignal.throwIfAborted();
    return unavailable;
  }
  callerSignal.throwIfAborted();
  if (!history?.found) return unavailable;
  const servedIndex = history.revisions.findIndex((row) => row.law_revision_id === revisionId);
  if (servedIndex < 0) return unavailable;
  const upcoming = history.revisions
    .slice(0, servedIndex)
    .filter((row) => row.current_revision_status === 'UnEnforced')
    .reverse()
    .map(
      (row): UpcomingRevision => ({
        law_revision_id: row.law_revision_id,
        ...(row.amendment_law_num && { amendment_law_num: row.amendment_law_num }),
        ...(row.amendment_law_title && { amendment_law_title: row.amendment_law_title }),
        ...(row.amendment_enforcement_date && {
          amendment_enforcement_date: row.amendment_enforcement_date,
        }),
        ...(row.amendment_scheduled_enforcement_date && {
          amendment_scheduled_enforcement_date: row.amendment_scheduled_enforcement_date,
        }),
        ...(row.enforcement_date_placeholder && { enforcement_date_placeholder: true as const }),
      }),
    );
  return { upcoming };
}
