/**
 * @fileoverview Resolve Japanese citations and parse attached provision addresses.
 * @module mcp-server/tools/definitions/lookup-citation.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';

import { resolve, revisions } from '@/services/catalog/catalog-service.js';
import { attribution, lawIdentitySchema } from '@/services/egov/types.js';
import { parseAddress, provisionAddressSchema } from '@/services/law/provision-address.js';

const resultSchema = z.object({
  citation: z.string().describe('Citation exactly as submitted.'),
  found: z.boolean().describe('Whether the citation resolved to a single law.'),
  ambiguous: z.literal(true).optional().describe('Whether multiple laws matched exactly.'),
  law: lawIdentitySchema.optional().describe('Identity of the resolved law.'),
  matched_form: z
    .enum(['law_id', 'law_num', 'law_title', 'abbreviation'])
    .optional()
    .describe('Exact form that resolved the citation.'),
  candidates: z
    .array(lawIdentitySchema.describe('One matching law identity.'))
    .optional()
    .describe('Every law that matched an ambiguous citation.'),
  address: provisionAddressSchema
    .optional()
    .describe('Canonical coordinates parsed from the citation.'),
  provision: z
    .string()
    .optional()
    .describe('Japanese address ready to pass as an item in provisions in jplaw_get_provision.'),
  guidance: z.string().optional().describe('How to recover or verify a parsed address.'),
});

async function lookup(
  citation: string,
  signal: AbortSignal,
): Promise<z.infer<typeof resultSchema>> {
  const exact = citation.trim();
  let resolution = await resolve(exact, signal);
  let address: ReturnType<typeof parseAddress>;
  let provision: string | undefined;

  if (!resolution.found && !resolution.candidates) {
    for (const match of exact.matchAll(/附則(?=\s*第)|第/gu)) {
      const selector = exact.slice(0, match.index).trim();
      if (!selector) continue;
      const suffix = exact.slice(match.index);
      const parsed = parseAddress(suffix);
      if (!parsed) continue;
      const selected = await resolve(selector, signal);
      if (!selected.found && !selected.candidates) continue;

      address = parsed;
      provision = suffix;
      resolution = selected;
      break;
    }
  }

  if (!resolution.found) {
    return {
      citation,
      ...resolution,
      ...(resolution.candidates && { ambiguous: true }),
      address,
      provision,
    };
  }

  let law = resolution.law;
  if (!law) {
    const confirmed = await revisions(resolution.law_id, signal);
    if (!confirmed.found) {
      return {
        citation,
        found: false,
        guidance:
          'Call jplaw_search_laws to find an available law ID or jplaw_list_reference with topic law_numbers for citation syntax.',
      };
    }
    law = confirmed.law;
  }
  return {
    citation,
    found: true,
    law,
    matched_form: resolution.matched_form,
    address,
    provision,
    ...(address && {
      guidance:
        'Call jplaw_get_provision to verify that this address exists in the intended revision.',
    }),
  };
}

/** Preserve input order and keep ambiguous or missing citations as per-item results. */
export const lookupCitation = tool('jplaw_lookup_citation', {
  title: 'Look Up Japanese Law Citations',
  description:
    'Resolve exact Japanese law titles, abbreviations, law IDs, and published numbers, optionally followed by a 条/項/号 address. Accept Japanese eras or Gregorian law-number years and Arabic or kanji numerals. Call jplaw_get_provision to confirm the address in a specific revision.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  input: z.object({
    citations: z
      .array(z.string())
      .min(1)
      .max(25)
      .describe(
        'One to 25 citations, for example 平成15年法律第57号 or 個人情報保護法第二十七条第一項.',
      ),
  }),
  output: z.object({
    results: z
      .array(resultSchema.describe('The result for one submitted citation.'))
      .describe('One result per citation, in input order.'),
    attribution: z.string().describe('Source and reformatting credit.'),
  }),
  errors: [
    {
      reason: 'upstream_rejected_query',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'e-Gov rejected a catalog or identifier query.',
      recovery: 'Call jplaw_list_reference with topic upstream_errors to check the reported code.',
    },
  ],
  async handler({ citations }, ctx) {
    const results: z.infer<typeof resultSchema>[] = [];
    const concurrency = 4;
    for (let start = 0; start < citations.length; start += concurrency) {
      ctx.signal.throwIfAborted();
      const batch = citations.slice(start, start + concurrency);
      results.push(...(await Promise.all(batch.map((citation) => lookup(citation, ctx.signal)))));
    }
    return { results, attribution };
  },
  format: (result) => [{ type: 'text', text: JSON.stringify(result) }],
});
