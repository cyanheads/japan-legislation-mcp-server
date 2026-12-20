/**
 * @fileoverview Offline reference for Japanese legislation and e-Gov Law API vocabulary.
 * @module mcp-server/tools/definitions/list-reference.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import {
  categories,
  coverageFloor,
  eras,
  lawNumberTypes,
  lawTypes,
  repealStatusLabels,
  revisionStatusLabels,
  specificationUrl,
} from '@/services/egov/reference.js';

const topics = {
  law_types: 'Law types and enforcement or repeal statuses.',
  categories: 'The 50 Japanese subject classification codes (事項別分類).',
  law_numbers: 'Law-number types, era boundaries and numeral styles.',
  identifiers: 'Law IDs and revision IDs.',
  provision_addresses: 'Japanese provision addresses, branch numbers and deleted ranges.',
  keyword_syntax: 'Full-text query operators and wildcard syntax.',
  coverage: 'Covered laws and dates, and how to find amendments.',
  upstream_errors: 'e-Gov error codes and recovery steps.',
} as const;

const topicSchema = z.enum(Object.keys(topics) as (keyof typeof topics)[]);
const entrySchema = z.object({
  code: z.string().describe('Reference code, form or term.'),
  label: z.string().describe('Japanese label or description of what the entry means.'),
  detail: z.string().optional().describe('Usage, scope or recovery guidance.'),
});

type Entry = z.infer<typeof entrySchema>;

function entries(labels: Readonly<Record<string, string>>): Entry[] {
  return Object.entries(labels).map(([code, label]) => ({ code, label }));
}

const reference: Record<z.infer<typeof topicSchema>, Entry[]> = {
  law_types: [
    ...entries(lawTypes),
    ...entries(revisionStatusLabels),
    ...entries(repealStatusLabels),
    {
      code: 'current_revision_status',
      label: 'Revision status',
      detail:
        'CurrentEnforced, PreviousEnforced, UnEnforced, or Repeal describe the revision relative to the present, even on a historical read.',
    },
    {
      code: 'repeal_status',
      label: 'Repeal status',
      detail:
        'None means no repeal or equivalent status. A revision can still be UnEnforced. The in_force filter requires None and excludes reported enforcement dates after asof or today in Japan. It uses the provisional date when the reported date is absent and retains undated rows. Expire and LossOfEffectiveness can report an e-Gov processing date.',
    },
  ],
  categories: entries(categories),
  law_numbers: [
    ...entries(lawNumberTypes),
    ...eras.map(({ code, label, start_date, year_offset }) => ({
      code,
      label,
      detail: `Starts ${start_date}${code === 'Meiji' ? ' (Gregorian proclamation date)' : ''}. Add ${year_offset} to the era year to get the Gregorian year.`,
    })),
    {
      code: '平成十五年法律第五十七号',
      label: 'Published Japanese law number (法令番号)',
      detail:
        'jplaw_lookup_citation accepts positional or digit-by-digit kanji, Arabic or full-width digits, Gregorian years, and 元年 for year one. Give the issuing authority in 府省令 or 規則 citations when possible.',
    },
    {
      code: '法律名（法令番号）',
      label: 'Title with parenthesized law number',
      detail:
        'jplaw_lookup_citation accepts full-width or half-width parentheses after a title (optionally followed by a provision address) when whole-string title lookup does not match. The law number resolves the law or confirms an amending Act; a title that resolves to a different law returns a conflict naming both laws, and an unrecognized title resolves with a notice naming the current title.',
    },
  ],
  identifiers: [
    {
      code: '415AC0000000057',
      label: 'Law ID (法令ID)',
      detail: 'Exactly 15 ASCII capital letters or digits. The Constitution uses 321CONSTITUTION.',
    },
    {
      code: '415AC0000000057_20261102_508AC0000000062',
      label: 'Law revision ID (法令履歴ID)',
      detail:
        'Three underscore-delimited components are the law ID, an eight-digit version date component, and the amending law ID. 000000000000000 marks no amending law. Keep that suffix in revision IDs and omit it from amendment_law_id filters. Use a real amendment_law_id in jplaw_list_revisions to see each stage for one law. The date component is not a confirmed enforcement date. For timing, read the revision’s amendment_enforcement_date and comment. When enforcement_date_placeholder is true, amendment_scheduled_enforcement_date gives e-Gov’s provisional date even if amendment_enforcement_date is absent. The actual date is not yet fixed.',
    },
  ],
  provision_addresses: [
    {
      code: '第三条の二',
      label: 'Article 3-2',
      detail: 'Use article 3_2 in a structured address. 第四条の三の二 maps to 4_3_2.',
    },
    {
      code: '第十三条第一項第一号',
      label: 'Article 13, paragraph 1, item 1',
      detail: 'Give the paragraph (項) for articles with multiple paragraphs.',
    },
    {
      code: '第二条第三号の二',
      label: 'Article 2, item 3-2 of its sole first paragraph',
      detail:
        'Use {"article": 2, "item": "3_2"} when the selected revision has only paragraph 1. For an ordinary item, use a positive integer such as 3 or a decimal string such as "3" or "３".',
    },
    {
      code: '附則第二条',
      label: 'Article 2 of the original supplementary provisions',
      detail:
        'To select a specific supplement, use the 1-based occurrence reported by jplaw_get_law.',
    },
    {
      code: '第二条第一項第三十号イ（１）ただし書',
      label: 'Sub-item markers and clause qualifiers in citations',
      detail:
        'jplaw_lookup_citation recognizes sub-item markers after 号 (single Iroha katakana such as イ and parenthesized numerals, kanji, Roman, katakana, or Latin markers such as （１）, （一）, （ｉ）, （イ）, （ａ）) and clause qualifiers (本文, ただし書/ただし書き/但書/但し書/但し書き, 前段, 中段, 後段, 柱書/柱書き, 各号, 各号列記以外の部分). It returns the enclosing 条/項/号 in provision and the trimmed suffix in qualifier; pass provision to jplaw_get_provision and locate the qualifier in its text.',
    },
    {
      code: '38:84',
      label: 'Deleted range from article 38 to article 84',
      detail:
        'A single XML article can encode the entire range. Use the same revision in jplaw_get_law to find deleted ranges and canonical selectors.',
    },
  ],
  keyword_syntax: [
    {
      code: '保険 給付',
      label: 'AND',
      detail:
        'Separate Japanese terms with a space. When law or law_revision_id selects a revision, all terms must occur in one provision and ASCII width and case are folded. The operators below apply to cross-law search.',
    },
    { code: '保険|共済', label: 'OR', detail: 'Separate alternatives with |.' },
    { code: '保険 !給付', label: 'NOT', detail: 'Prefix the excluded term with !.' },
    {
      code: '保*料',
      label: 'Wildcards',
      detail:
        '* matches zero or more characters, and ? matches exactly one. Use wildcards separately from Boolean syntax.',
    },
    {
      code: 'A|Ａ',
      label: 'ASCII width and case',
      detail:
        'Cross-law e-Gov search matches ASCII letters and digits literally by width and case, and statutes use both half-width and full-width forms. Retry the other width or case, or use A|Ａ for a single non-wildcard term. Scoped search (with law or law_revision_id) folds ASCII width and case automatically.',
    },
  ],
  coverage: [
    {
      code: 'national',
      label: 'National legislation',
      detail:
        'e-Gov covers 憲法, 法律, 政令, 勅令, 府省令 and 規則. Prefectural and municipal 条例 are outside the corpus.',
    },
    {
      code: coverageFloor,
      label: 'Earliest supported historical date',
      detail:
        'Coverage starts with the revision in force on this date, which can carry an earlier date. Coverage of later laws begins with their first available revision. Future revisions may be available and are marked UnEnforced; jplaw_get_law and jplaw_get_provision list law-level later UnEnforced revisions in upcoming_revisions when available. A future asof places a revision whose enforcement date is not yet fixed at e-Gov’s placeholder date, marked enforcement_date_placeholder.',
    },
    {
      code: '一部改正法',
      label: 'Amending Acts',
      detail:
        'Pass a whole Act number such as 令和8年法律第60号 or its exact ID, 508AC0000000060, to jplaw_lookup_citation to confirm amending_act.amendment_law_id even when e-Gov omits the Act as a standalone document. Pass an amendment_law_id from jplaw_lookup_citation or jplaw_list_revisions to jplaw_search_laws with status all to include every repeal status. The default view may omit pending amendments but can return new laws awaiting enforcement under status all. Set asof on or after the expected enforcement date to look for a pending amendment. Pass the amending law number directly as jplaw_get_law part to read that amendment 附則.',
    },
  ],
  upstream_errors: [
    {
      code: '400001',
      label: 'Invalid enumerated value',
      detail: 'Use law_types or categories in jplaw_list_reference to check supported filters.',
    },
    {
      code: '400004',
      label: 'Invalid date',
      detail: 'Use a real calendar date in YYYY-MM-DD form.',
    },
    {
      code: '400005',
      label: 'Invalid keyword limit',
      detail: 'Use a keyword page limit in the range 1–1000.',
    },
    {
      code: '400015',
      label: 'Invalid sort field',
      detail: 'Use the sort choices exposed by jplaw_search_laws.',
    },
    {
      code: '400019',
      label: 'Missing or invalid keyword expression',
      detail: 'Call jplaw_list_reference with topic keyword_syntax to check the query.',
    },
    {
      code: '400021',
      label: 'Element absent at the selected revision',
      detail:
        'Use the same revision in jplaw_get_law to find available addresses and deleted ranges.',
    },
    {
      code: '400044',
      label: 'Date before the coverage floor',
      detail: `Use an asof date on or after ${coverageFloor}.`,
    },
    {
      code: '404001',
      label: 'No keyword hits at this offset, or no revision history for this law ID',
      detail:
        'Keyword search: Restart at offset 0 or adjust Japanese keywords and filters. For a revision lookup, use jplaw_search_laws to find the law ID.',
    },
    {
      code: '404003',
      label: 'Attachment absent',
      detail: 'Use a figure link returned for the same revision.',
    },
    {
      code: '404004',
      label: 'Law or revision absent',
      detail:
        'Resolve the law identifier with jplaw_lookup_citation or inspect the history with jplaw_list_revisions.',
    },
    {
      code: '500001',
      label: 'e-Gov internal error',
      detail: 'Retry the same request after the service recovers.',
    },
  ],
};

/** Look up accepted filters, citation syntax and coverage without making a network request. */
export const listReference = tool('jplaw_list_reference', {
  title: 'List Japanese Legislation Reference',
  description:
    'Look up e-Gov law types, category codes, Japanese law numbers, revision IDs, provision addresses, full-text query syntax, coverage, and upstream errors. Omit topic to see the available topics.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  input: z.object({ topic: topicSchema.optional().describe('Reference topic to expand.') }),
  output: z.object({
    topic: topicSchema.optional().describe('Selected topic.'),
    entries: z
      .array(entrySchema.describe('An entry with its code and usage details.'))
      .describe('Reference entries for the selected topic, or the topic list.'),
    specification_url: z
      .string()
      .describe('HTTPS URL of the official e-Gov Law API specification.'),
  }),
  handler({ topic }) {
    return {
      ...(topic && { topic }),
      entries: topic ? reference[topic] : entries(topics),
      specification_url: specificationUrl,
    };
  },
  format(result) {
    const rows = result.entries.map(
      ({ code, label, detail }) => `- \`${code}\` — ${label}${detail ? `. ${detail}` : ''}`,
    );
    return [
      {
        type: 'text',
        text: [
          result.topic && `## \`${result.topic}\`\n`,
          ...rows,
          `\n[e-Gov Law API specification](${result.specification_url})`,
        ]
          .filter(Boolean)
          .join('\n'),
      },
    ];
  },
});
