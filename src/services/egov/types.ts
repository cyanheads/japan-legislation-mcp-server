/**
 * @fileoverview Shared e-Gov wire schemas and normalized metadata contracts.
 * @module services/egov/types
 */

import { z } from '@cyanheads/mcp-ts-core';
import { repealStatuses, revisionStatuses } from './reference.js';

/** Credit and transformation notice required for reformatted source data. */
export const attribution =
  '出典：e-Gov法令検索 (https://laws.e-gov.go.jp/)。japan-legislation-mcp-server reformats the source data.';

/** Stable law identifier, including the Constitution's exceptional identifier. */
export const lawIdSchema = z.string().regex(/^[A-Z0-9]{15}$/);

/** The law ID, version date component, and amending law ID or zero placeholder. */
export const revisionIdSchema = z.string().regex(/^[A-Z0-9]{15}_[0-9]{8}_[A-Z0-9]{15}$/);

/** e-Gov can also return the no-amendment revision suffix in amendment_law_id. */
export const noAmendmentId = '000000000000000';

const wireText = z.string().nullish();
const revisionStatus = z.enum(revisionStatuses);
const repealStatus = z.enum(repealStatuses);
const amendmentFields = {
  amendment_law_id: wireText,
  amendment_law_num: wireText,
  amendment_law_title: wireText,
  amendment_promulgate_date: wireText,
  amendment_enforcement_date: wireText,
  amendment_scheduled_enforcement_date: wireText,
  amendment_enforcement_comment: wireText,
};

/** Revision-independent law metadata returned by e-Gov. */
export const rawLawInfoSchema = z.object({
  law_id: lawIdSchema,
  law_num: z.string(),
  law_type: wireText,
  law_num_era: wireText,
  law_num_year: z
    .union([z.int().nonnegative(), z.string().regex(/^\d+$/).transform(Number).pipe(z.int())])
    .nullish(),
  law_num_type: wireText,
  law_num_num: wireText,
  promulgation_date: wireText,
});

/** Metadata shared by law, revisions, and keyword responses. */
export const rawRevisionSchema = z.object({
  law_revision_id: revisionIdSchema,
  law_title: z.string(),
  law_type: wireText,
  abbrev: wireText,
  category: wireText,
  repeal_status: repealStatus.nullish(),
  repeal_date: wireText,
  remain_in_force: z.boolean().nullish(),
  current_revision_status: revisionStatus,
  updated: z.iso.datetime({ offset: true }),
  ...amendmentFields,
});

/** Accept the explicit null triple only in catalog snapshots, subject to an exact-ID recheck. */
export const rawCatalogRevisionSchema = z.union([
  rawRevisionSchema,
  rawRevisionSchema.extend({
    current_revision_status: z.null(),
    updated: z.null(),
    repeal_status: z.null(),
  }),
]);

type CatalogRevision = z.infer<typeof rawCatalogRevisionSchema>;

/** Stable law identifiers joined with metadata from the selected revision. */
export const lawIdentitySchema = z
  .object({
    law_id: lawIdSchema.describe('Stable e-Gov law ID.'),
    law_num: z.string().describe('Published Japanese law number.'),
    law_title: z.string().describe('Japanese title at this revision.'),
    law_types: z
      .array(z.string().describe('e-Gov type code.'))
      .describe('Law types, with compound types split.'),
    promulgation_date: z.string().optional().describe('Original law promulgation date.'),
    abbreviations: z
      .array(z.string().describe('A published Japanese abbreviation.'))
      .optional()
      .describe('Published title abbreviations.'),
    category: z.string().optional().describe('Japanese subject classification.'),
    repeal_status: repealStatus
      .optional()
      .describe('Repeal or equivalent status at the selected revision.'),
    repeal_date: z
      .string()
      .optional()
      .describe('Date of repeal or e-Gov processing date, as labeled.'),
    repeal_date_kind: z
      .enum(['repeal_date', 'processing_date'])
      .optional()
      .describe('Meaning of the reported repeal date.'),
    remain_in_force: z.boolean().optional().describe('Still effective after repeal.'),
  })
  .meta({ id: 'LawIdentity' });

/** Revision identity and amendment metadata suitable for historical reads. */
export const revisionRefSchema = z
  .object({
    law_revision_id: revisionIdSchema.describe('Exact revision ID for reading this version.'),
    current_revision_status: revisionStatus.describe('Enforcement status relative to today.'),
    updated: z.string().describe('Source metadata timestamp (ISO 8601 with offset).'),
    law_title: z.string().describe('Published title at this revision.'),
    amendment_law_id: z.string().optional().describe('Amending law ID.'),
    amendment_law_num: z.string().optional().describe('Published amending law number.'),
    amendment_law_title: z.string().optional().describe('Published amending law title.'),
    amendment_promulgate_date: z
      .string()
      .optional()
      .describe('Date the amending law was promulgated.'),
    amendment_enforcement_date: z
      .string()
      .optional()
      .describe(
        'Reported enforcement date. Provisional when enforcement_date_placeholder is true.',
      ),
    amendment_scheduled_enforcement_date: z
      .string()
      .optional()
      .describe(
        'e-Gov’s placeholder enforcement date (擬似的な施行期日), not necessarily the actual date. Set while the date is not yet fixed, such as 政令で定める日.',
      ),
    amendment_enforcement_comment: z
      .string()
      .optional()
      .describe('Source explanation of amendment timing.'),
    enforcement_date_placeholder: z
      .boolean()
      .optional()
      .describe(
        'True when e-Gov supplies a provisional date without a different reported enforcement date. Omitted otherwise.',
      ),
  })
  .meta({ id: 'LawRevision' });

const missingMetadata =
  'e-Gov did not report current_revision_status, updated or repeal_status. All three are unknown.';

/** Catalog results alone may lack both status and timestamp after an exact-law recheck. */
export const catalogRevisionSchema = revisionRefSchema
  .partial({ current_revision_status: true, updated: true })
  .extend({
    metadata_notice: z
      .literal(missingMetadata)
      .optional()
      .describe('Identifies unknown metadata after checking this revision by law ID.'),
  });

/** Normalized law identity. */
export type LawIdentity = z.infer<typeof lawIdentitySchema>;

/** Normalized revision metadata. */
export type RevisionRef = z.infer<typeof revisionRefSchema>;

/** Summary of a not-yet-enforced law revision ordered after the served revision. */
export const upcomingRevisionSchema = z
  .object({
    law_revision_id: revisionIdSchema.describe(
      'Exact revision ID for reading this future version.',
    ),
    amendment_law_num: z
      .string()
      .optional()
      .describe('Published amending law number, when present.'),
    amendment_law_title: z
      .string()
      .optional()
      .describe('Published amending law title, when present.'),
    amendment_enforcement_date: z
      .string()
      .optional()
      .describe(
        'Reported enforcement date. Provisional when enforcement_date_placeholder is true.',
      ),
    amendment_scheduled_enforcement_date: z
      .string()
      .optional()
      .describe(
        'e-Gov’s placeholder enforcement date (擬似的な施行期日), not a fixed schedule. Set while the date is not yet fixed, such as 政令で定める日.',
      ),
    enforcement_date_placeholder: z
      .literal(true)
      .optional()
      .describe(
        'True when the enforcement date is e-Gov’s placeholder for an unfixed date rather than a fixed schedule. Omitted otherwise.',
      ),
  })
  .describe(
    'One law-level not-yet-enforced revision after the served revision; does not imply any specific provision changes.',
  );

/** Normalized summary of a later not-yet-enforced revision. */
export type UpcomingRevision = z.infer<typeof upcomingRevisionSchema>;

/** Combine a law's stable fields with its selected revision fields. */
export function normalizeLaw(
  law: z.infer<typeof rawLawInfoSchema>,
  revision: CatalogRevision,
): LawIdentity {
  const lawType = revision.law_type || law.law_type;
  const repealDate = revision.repeal_date || undefined;
  return {
    law_id: law.law_id,
    law_num: law.law_num,
    law_title: revision.law_title,
    law_types: lawType ? lawType.split(',').map((value) => value.trim()) : [],
    promulgation_date: law.promulgation_date || undefined,
    abbreviations: revision.abbrev
      ?.split(',')
      .map((value) => value.trim())
      .filter(Boolean),
    category: revision.category || undefined,
    repeal_status: revision.repeal_status ?? undefined,
    repeal_date: repealDate,
    repeal_date_kind: repealDate
      ? revision.repeal_status === 'Expire' || revision.repeal_status === 'LossOfEffectiveness'
        ? 'processing_date'
        : 'repeal_date'
      : undefined,
    remain_in_force: revision.remain_in_force ?? undefined,
  };
}

/**
 * Keep reported and placeholder dates distinct, without interpreting the ID's date component.
 * e-Gov sets `amendment_scheduled_enforcement_date` only for a pseudo date (擬似的な施行期日)
 * and reports the same placeholder as `amendment_enforcement_date`; a different reported date
 * is taken as fixed.
 */
function revisionDetails(revision: CatalogRevision) {
  const placeholder = revision.amendment_scheduled_enforcement_date;
  const reported = revision.amendment_enforcement_date;
  return {
    law_revision_id: revision.law_revision_id,
    law_title: revision.law_title,
    ...(revision.amendment_law_id &&
      revision.amendment_law_id !== noAmendmentId && {
        amendment_law_id: revision.amendment_law_id,
      }),
    amendment_law_num: revision.amendment_law_num || undefined,
    amendment_law_title: revision.amendment_law_title || undefined,
    amendment_promulgate_date: revision.amendment_promulgate_date || undefined,
    amendment_enforcement_date: revision.amendment_enforcement_date || undefined,
    amendment_scheduled_enforcement_date:
      revision.amendment_scheduled_enforcement_date || undefined,
    amendment_enforcement_comment: revision.amendment_enforcement_comment || undefined,
    ...(placeholder &&
      (!reported || reported === placeholder) && { enforcement_date_placeholder: true }),
  };
}

/** History, text and keyword records always carry a timestamp and current status. */
export function normalizeRevision(revision: z.infer<typeof rawRevisionSchema>): RevisionRef {
  return {
    ...revisionDetails(revision),
    current_revision_status: revision.current_revision_status,
    updated: revision.updated,
  };
}

/** Preserve metadata uncertainty only after confirming the same catalog revision. */
export function normalizeCatalogRevision(
  revision: CatalogRevision,
): z.infer<typeof catalogRevisionSchema> {
  return revision.current_revision_status === null
    ? { ...revisionDetails(revision), metadata_notice: missingMetadata }
    : normalizeRevision(revision);
}
