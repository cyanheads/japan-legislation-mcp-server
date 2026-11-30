/**
 * @fileoverview Resolve Japanese citations and parse attached provision addresses.
 * @module mcp-server/tools/definitions/lookup-citation.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';

import { resolve, revisions } from '@/services/catalog/catalog-service.js';
import { attribution, lawIdentitySchema } from '@/services/egov/types.js';
import {
  citationAddresses,
  type ProvisionAddress,
  provisionAddressSchema,
} from '@/services/law/provision-address.js';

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
const batchSize = 25;
const citationsSchema = z.array(z.string());

async function lookup(
  citation: string,
  signal: AbortSignal,
): Promise<z.infer<typeof resultSchema>> {
  const exact = citation.trim();
  let resolution = await resolve(exact, signal);
  let address: ProvisionAddress | undefined;
  let provision: string | undefined;

  if (!resolution.found && !resolution.candidates) {
    for (const match of citationAddresses(exact)) {
      const selector = exact.slice(0, match.index).trim();
      if (!selector) continue;
      const selected = await resolve(selector, signal);
      if (!selected.found && !selected.candidates) continue;

      address = match.address;
      provision = exact.slice(match.index);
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
    'Resolve exact Japanese law titles, abbreviations, law IDs, and published numbers, optionally followed by a 条/項/号 address. Process the first 25 citations and return the rest for continuation. Accept Japanese eras or Gregorian law-number years and Arabic or kanji numerals. Call jplaw_get_provision to confirm the address in a specific revision.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  input: z.object({
    citations: citationsSchema
      .min(1)
      .describe(
        'Citations in caller order, for example 平成15年法律第57号 or 個人情報保護法第二十七条第一項.',
      ),
  }),
  output: z.object({
    results: z
      .array(resultSchema.describe('The result for one submitted citation.'))
      .describe('One result per processed citation, in caller order.'),
    deferred: citationsSchema.optional().describe('Unprocessed citations in caller order.'),
    attribution: z.string().describe('Source and reformatting credit.'),
  }),
  enrichment: {
    notice: z.string().optional().describe('How to continue a batch with deferred citations.'),
  },
  errors: [
    {
      reason: 'upstream_rejected_query',
      code: JsonRpcErrorCode.InvalidParams,
      thrownBy: 'service',
      when: 'e-Gov rejected a catalog or identifier query.',
      recovery: 'Call jplaw_list_reference with topic upstream_errors to check the reported code.',
    },
  ],
  async handler({ citations }, ctx) {
    const prefix = citations.slice(0, batchSize);
    const results: z.infer<typeof resultSchema>[] = [];
    const concurrency = 4;
    for (let start = 0; start < prefix.length; start += concurrency) {
      ctx.signal.throwIfAborted();
      const batch = prefix.slice(start, start + concurrency);
      results.push(...(await Promise.all(batch.map((citation) => lookup(citation, ctx.signal)))));
    }
    const deferred = citations.slice(batchSize);
    if (deferred.length) {
      ctx.enrich.notice(
        `Processed ${results.length} of ${citations.length} citations. Call again with deferred.`,
      );
    }
    return { results, ...(deferred.length && { deferred }), attribution };
  },
  format: (result) => [{ type: 'text', text: JSON.stringify(result) }],
});
