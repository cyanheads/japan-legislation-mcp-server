/**
 * @fileoverview Search full Japanese national law metadata snapshots.
 * @module mcp-server/tools/definitions/search-laws.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';

import {
  dateInRange,
  echoedDate,
  optionalDate,
  pageSchema,
  paginate,
  renderAppliedFilters,
} from '@/services/catalog/catalog-filters.js';
import {
  amendmentSnapshot,
  catalogRowSchema,
  snapshot,
} from '@/services/catalog/catalog-service.js';
import { foldLawName } from '@/services/catalog/fold-law-name.js';
import {
  categories,
  categoryCodeSchema,
  coverageFloor,
  eras,
  lawTypeSchema,
} from '@/services/egov/reference.js';
import { attribution } from '@/services/egov/types.js';

const filters = z.object({
  title: z
    .string()
    .optional()
    .describe('Substring of the Japanese title or an abbreviation. Ignores ASCII case and width.'),
  law_types: z
    .array(lawTypeSchema)
    .optional()
    .describe('Accept any listed law type. A compound value matches the exact composite type.'),
  categories: z
    .array(categoryCodeSchema)
    .optional()
    .describe('Accept any listed Japanese subject category code.'),
  law_num_era: z
    .enum(eras.map(({ code }) => code))
    .optional()
    .describe('Era of the published law number.'),
  law_num_year: z
    .int()
    .positive()
    .optional()
    .describe('Year within the Japanese era of the published law number.'),
  promulgation_from: optionalDate.describe('Earliest law promulgation date, inclusive.'),
  promulgation_to: optionalDate.describe('Latest law promulgation date, inclusive.'),
  amendment_promulgation_from: optionalDate.describe(
    'Earliest promulgation date of the selected revision’s amendment, inclusive.',
  ),
  amendment_promulgation_to: optionalDate.describe(
    'Latest promulgation date of the selected revision’s amendment, inclusive.',
  ),
  amendment_enforcement_from: optionalDate.describe(
    'Earliest reported amendment enforcement date, inclusive. A date not yet fixed matches at e-Gov’s placeholder and is marked enforcement_date_placeholder. Set asof on or after a future enforcement date to include revisions not yet in force.',
  ),
  amendment_enforcement_to: optionalDate.describe(
    'Latest reported amendment enforcement date, inclusive. A date not yet fixed matches at e-Gov’s placeholder and is marked enforcement_date_placeholder. Set asof on or after a future enforcement date to include revisions not yet in force.',
  ),
  amendment_law_id: z
    .preprocess(
      (value) => (typeof value === 'string' ? value.trim() || undefined : value),
      z
        .string()
        .regex(
          /^[A-Za-z0-9]{15}$/u,
          'Use a 15-character amending law ID with ASCII letters or digits.',
        )
        .toUpperCase()
        .optional(),
    )
    .describe(
      'Exact 15-character e-Gov law ID of an amending Act. Select affected laws and their matched revisions. Use status all for every repeal status, and set asof on or after an expected enforcement date to include revisions not yet in force.',
    ),
  status: z
    .enum(['in_force', 'all', 'Repeal', 'Expire', 'Suspend', 'LossOfEffectiveness'])
    .default('in_force')
    .describe('Repeal status. in_force selects e-Gov status None in the selected view.'),
  asof: optionalDate.describe(
    'ISO date for the historical or future metadata view, from 2017-04-01. Omit for the default view.',
  ),
  sort: z
    .enum(['law_number', 'promulgated', 'amended'])
    .default('law_number')
    .describe(
      'Sort by ascending law number, newest law promulgation, or newest amendment promulgation.',
    ),
});

function comparePresent<T extends string | number>(
  a: T | null | undefined,
  b: T | null | undefined,
  order: 'asc' | 'desc' = 'asc',
): number {
  if (a == null) return b == null ? 0 : 1;
  if (b == null) return -1;
  if (a === b) return 0;
  const direction = order === 'asc' ? 1 : -1;
  return a < b ? -direction : direction;
}

const eraRanks = new Map<string, number>(eras.map(({ code }, index) => [code, index]));
const numeric = new Intl.Collator('ja', { numeric: true });

/** Search titles, abbreviations, and metadata in e-Gov's complete law list. */
export const searchLaws = tool('jplaw_search_laws', {
  title: 'Search Japanese Laws',
  description:
    'Search national law metadata by Japanese title or abbreviation, law type, subject, promulgation, repeal status, or amending law ID. Use asof to select a date view. For words in a law’s body, call jplaw_search_text. To see every amendment of one law, call jplaw_list_revisions.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  input: filters.extend({
    offset: z
      .int()
      .nonnegative()
      .default(0)
      .describe('Zero-based offset or next_offset from the previous call.'),
    limit: z
      .int()
      .positive()
      .default(25)
      .meta({ maximum: 500 })
      .describe('Maximum results per page. Values above 500 are served at 500.'),
  }),
  output: z.object({
    laws: z
      .array(catalogRowSchema.describe('A law and its selected revision.'))
      .describe('Matching law identities and selected revisions.'),
    ...pageSchema.shape,
    fetched_at: z.string().describe('When this metadata snapshot finished loading, ISO 8601.'),
    attribution: z.string().describe('Source and reformatting credit.'),
  }),
  enrichment: {
    applied_filters: filters
      .extend({
        promulgation_from: echoedDate,
        promulgation_to: echoedDate,
        amendment_promulgation_from: echoedDate,
        amendment_promulgation_to: echoedDate,
        amendment_enforcement_from: echoedDate,
        amendment_enforcement_to: echoedDate,
        amendment_law_id: z.string().optional().describe('Applied amending law ID, in uppercase.'),
        asof: echoedDate,
      })
      .describe('Effective search filters and sort order.'),
    notice: z
      .string()
      .optional()
      .describe('Paging, date-view, or empty-result guidance when applicable.'),
    truncated: z
      .boolean()
      .optional()
      .describe('Whether more matching laws can be read using next_offset.'),
  },
  enrichmentTrailer: { applied_filters: { render: renderAppliedFilters } },
  errors: [
    {
      reason: 'invalid_date_range',
      code: JsonRpcErrorCode.ValidationError,
      when: 'A date window has a from date after its to date.',
      recovery: 'Call jplaw_search_laws with each from date on or before its to date.',
    },
    {
      reason: 'asof_before_coverage',
      code: JsonRpcErrorCode.ValidationError,
      when: 'asof precedes the earliest supported date.',
      recovery: 'Call jplaw_list_reference with topic coverage for the earliest supported date.',
    },
    {
      reason: 'upstream_rejected_query',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'e-Gov rejected the catalog query.',
      recovery: 'Call jplaw_list_reference with topic upstream_errors to check the reported code.',
      thrownBy: 'service',
    },
  ],
  async handler({ offset, limit: requestedLimit, ...input }, ctx) {
    if (
      (input.promulgation_from &&
        input.promulgation_to &&
        input.promulgation_from > input.promulgation_to) ||
      (input.amendment_promulgation_from &&
        input.amendment_promulgation_to &&
        input.amendment_promulgation_from > input.amendment_promulgation_to) ||
      (input.amendment_enforcement_from &&
        input.amendment_enforcement_to &&
        input.amendment_enforcement_from > input.amendment_enforcement_to)
    ) {
      throw ctx.fail('invalid_date_range', 'A date window starts after it ends.');
    }
    if (input.asof && input.asof < coverageFloor) {
      throw ctx.fail('asof_before_coverage', 'The requested date precedes 2017-04-01.');
    }

    const title = input.title?.trim() || undefined;
    const foldedTitle = title && foldLawName(title);
    const selectedCategories = input.categories?.map((code) => categories[code]);
    const limit = Math.min(requestedLimit, 500);
    const { rows, fetched_at } = input.amendment_law_id
      ? await amendmentSnapshot(input.amendment_law_id, input.asof, ctx.signal)
      : await snapshot(input.asof, ctx.signal);
    const matches = rows.filter(
      ({ law, revision, numberMetadata }) =>
        (!foldedTitle ||
          foldLawName(law.law_title).includes(foldedTitle) ||
          law.abbreviations?.some((name) => foldLawName(name).includes(foldedTitle))) &&
        (!input.law_types?.length ||
          input.law_types.some((type) =>
            type.includes(',') ? law.law_types.join(',') === type : law.law_types.includes(type),
          )) &&
        (!selectedCategories?.length ||
          selectedCategories.some((category) => category === law.category)) &&
        (!input.law_num_era || input.law_num_era === numberMetadata.law_num_era) &&
        (input.law_num_year === undefined || input.law_num_year === numberMetadata.law_num_year) &&
        (input.status === 'all' ||
          law.repeal_status === (input.status === 'in_force' ? 'None' : input.status)) &&
        dateInRange(law.promulgation_date, input.promulgation_from, input.promulgation_to) &&
        dateInRange(
          revision.amendment_promulgate_date,
          input.amendment_promulgation_from,
          input.amendment_promulgation_to,
        ) &&
        dateInRange(
          revision.amendment_enforcement_date ?? revision.amendment_scheduled_enforcement_date,
          input.amendment_enforcement_from,
          input.amendment_enforcement_to,
        ),
    );
    matches.sort((a, b) => {
      const x = a.numberMetadata;
      const y = b.numberMetadata;
      let order: number;
      if (input.sort === 'promulgated') {
        order = comparePresent(a.law.promulgation_date, b.law.promulgation_date, 'desc');
      } else if (input.sort === 'amended') {
        order = comparePresent(
          a.revision.amendment_promulgate_date,
          b.revision.amendment_promulgate_date,
          'desc',
        );
      } else {
        order =
          comparePresent(eraRanks.get(x.law_num_era ?? ''), eraRanks.get(y.law_num_era ?? '')) ||
          comparePresent(x.law_num_year, y.law_num_year) ||
          comparePresent(x.law_num_type, y.law_num_type) ||
          (x.law_num_num && y.law_num_num
            ? numeric.compare(x.law_num_num, y.law_num_num)
            : comparePresent(x.law_num_num, y.law_num_num));
      }
      return order || comparePresent(a.law.law_id, b.law.law_id);
    });

    const { items, page } = paginate(matches, offset, limit);
    const omitsFutureRevisions =
      !input.asof &&
      Boolean(
        input.amendment_law_id ||
          input.amendment_enforcement_from ||
          input.amendment_enforcement_to,
      );
    const futureRevisionsNotice =
      'Without asof, e-Gov omits revisions not yet in force; set asof on or after an expected enforcement date to include them.';
    const notices = [];
    if (requestedLimit !== limit) notices.push('The requested limit was reduced to 500.');
    if (offset && offset >= matches.length) {
      notices.push('This offset is past the results. Retry with offset 0.');
      if (omitsFutureRevisions) notices.push(futureRevisionsNotice);
    } else if (!matches.length) {
      if (omitsFutureRevisions) {
        notices.push(
          input.status === 'all'
            ? futureRevisionsNotice
            : `${futureRevisionsNotice} Also try status all or fewer filters.`,
        );
      } else {
        notices.push('Try jplaw_search_laws with status all or fewer filters.');
      }
      if (title && !/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(title)) {
        notices.push('Check the spelling of the title or abbreviation in jplaw_search_laws.');
      } else if (title) {
        notices.push('Try jplaw_search_text for words in the body.');
      }
    } else if (omitsFutureRevisions) {
      notices.push(futureRevisionsNotice);
    }
    const appliedFilters = { ...input, title };
    if (appliedFilters.amendment_law_id === undefined) delete appliedFilters.amendment_law_id;
    ctx.enrich({ applied_filters: appliedFilters });
    if (page.next_offset !== null) ctx.enrich({ truncated: true });
    if (notices.length) ctx.enrich.notice(notices.join(' '));
    return {
      laws: items.map(
        ({ numberMetadata: _numberMetadata, parsedNumber: _parsedNumber, ...row }) => row,
      ),
      ...page,
      fetched_at,
      attribution,
    };
  },
  format: (result) => [{ type: 'text', text: JSON.stringify(result) }],
});
