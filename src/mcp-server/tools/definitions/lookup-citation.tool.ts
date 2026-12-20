/**
 * @fileoverview Resolve Japanese citations and parse attached provision addresses.
 * @module mcp-server/tools/definitions/lookup-citation.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';

import {
  type AmendmentBudget,
  type AmendmentProbeCache,
  amendingActSchema,
  amendmentBatchBudgetMs,
  confirmAmendingAct,
  confirmAmendingActId,
  resolve,
  revisions,
} from '@/services/catalog/catalog-service.js';
import { foldLawName } from '@/services/catalog/fold-law-name.js';
import { splitParenthesizedLawNumber } from '@/services/catalog/law-number.js';
import { attribution, type LawIdentity, lawIdentitySchema } from '@/services/egov/types.js';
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
  amending_act: amendingActSchema
    .optional()
    .describe(
      'Confirmed amending Act metadata when a whole-citation Act number or Act ID has no standalone law.',
    ),
  address: provisionAddressSchema
    .optional()
    .describe('Canonical coordinates parsed from the citation.'),
  provision: z
    .string()
    .optional()
    .describe('Japanese address ready to pass as an item in provisions in jplaw_get_provision.'),
  qualifier: z
    .string()
    .optional()
    .describe(
      'Sub-item marker or clause qualifier preserved from the citation (for example イ, （１）, ただし書, 本文, 前段, or 各号). Not passed to jplaw_get_provision.',
    ),
  notice: z
    .string()
    .optional()
    .describe(
      'Additional context for this citation, such as a renamed law’s current title when resolved by its parenthesized law number.',
    ),
  guidance: z
    .string()
    .optional()
    .describe(
      'How to retry an unavailable confirmation, resolve a miss or conflict, or verify a parsed address.',
    ),
});
const batchSize = 25;
const citationsSchema = z.array(z.string());
const retryAmendment = 'e-Gov could not complete amending Act confirmation. Retry this citation.';
const retryAmendmentBudget =
  'Amending Act confirmation reached the batch time budget before this citation was checked. Retry this citation.';

type AddressParts = {
  address?: ProvisionAddress;
  provision?: string;
  qualifier?: string;
};

function addressGuidance(address?: ProvisionAddress, qualifier?: string) {
  if (!address) return;
  return qualifier
    ? 'Call jplaw_get_provision with provision to verify the enclosing address in the intended revision and locate the qualifier in its text.'
    : 'Call jplaw_get_provision to verify that this address exists in the intended revision.';
}

function titleMatchesLaw(title: string, law: LawIdentity): boolean {
  if (law.law_title === title || law.abbreviations?.includes(title)) return true;
  const folded = foldLawName(title);
  return (
    foldLawName(law.law_title) === folded ||
    (law.abbreviations?.some((abbr) => foldLawName(abbr) === folded) ?? false)
  );
}

function titleMatchesText(title: string, target: string | undefined): boolean {
  if (!target) return false;
  return title === target || foldLawName(title) === foldLawName(target);
}

function formatLawRef(law: LawIdentity): string {
  return `${law.law_title} (${law.law_id})`;
}

async function resolveParenthesized(
  citation: string,
  title: string,
  numberText: string,
  parts: AddressParts,
  signal: AbortSignal,
  amendmentCache: AmendmentProbeCache,
  amendmentBudget: AmendmentBudget,
): Promise<z.infer<typeof resultSchema> | undefined> {
  const numResolution = await resolve(numberText, signal);
  if (numResolution.found && numResolution.law) {
    const law = numResolution.law;
    const guidance = addressGuidance(parts.address, parts.qualifier);
    if (titleMatchesLaw(title, law)) {
      return {
        citation,
        found: true,
        law,
        matched_form: 'law_num',
        ...(parts.address && { address: parts.address }),
        ...(parts.provision && { provision: parts.provision }),
        ...(parts.qualifier && { qualifier: parts.qualifier }),
        ...(guidance && { guidance }),
      };
    }
    const titleResolution = await resolve(title, signal);
    if (titleResolution.found && titleResolution.law_id !== law.law_id) {
      const titleRef = titleResolution.law
        ? formatLawRef(titleResolution.law)
        : titleResolution.law_id;
      return {
        citation,
        found: false,
        guidance: `Title resolves to ${titleRef}, while law number resolves to ${formatLawRef(law)}. Verify the citation and pass the intended law_id or law number.`,
      };
    }
    if (!titleResolution.found && titleResolution.candidates?.length) {
      const candidateRefs = titleResolution.candidates.map(formatLawRef).join(', ');
      return {
        citation,
        found: false,
        guidance: `Title matches ${candidateRefs}, while law number resolves to ${formatLawRef(law)}. Verify the citation and pass the intended law_id or law number.`,
      };
    }
    return {
      citation,
      found: true,
      law,
      matched_form: 'law_num',
      ...(parts.address && { address: parts.address }),
      ...(parts.provision && { provision: parts.provision }),
      ...(parts.qualifier && { qualifier: parts.qualifier }),
      notice: `Cited title "${title}" did not match the catalog; resolved by law number to current title "${law.law_title}" (${law.law_id}).`,
      ...(guidance && { guidance }),
    };
  }
  if (!numResolution.found && numResolution.candidates?.length) {
    return {
      citation,
      ...numResolution,
      ambiguous: true,
      ...(parts.address && { address: parts.address }),
      ...(parts.provision && { provision: parts.provision }),
      ...(parts.qualifier && { qualifier: parts.qualifier }),
    };
  }
  if (!parts.address) {
    const outcome = await confirmAmendingAct(numberText, signal, amendmentCache, amendmentBudget);
    if (outcome.status === 'hit') {
      const amendment = outcome.amendment;
      if (titleMatchesText(title, amendment.amendment_law_title)) {
        return { citation, found: false, amending_act: amendment };
      }
      const titleResolution = await resolve(title, signal);
      const amendmentRef = amendment.amendment_law_title
        ? `${amendment.amendment_law_title} (${amendment.amendment_law_id})`
        : amendment.amendment_law_id;
      if (titleResolution.found) {
        const titleRef = titleResolution.law
          ? formatLawRef(titleResolution.law)
          : titleResolution.law_id;
        return {
          citation,
          found: false,
          guidance: `Title resolves to ${titleRef}, while law number identifies amending Act ${amendmentRef}. Verify the citation and pass the intended law_id or amendment_law_id.`,
        };
      }
      if (titleResolution.candidates?.length) {
        const candidateRefs = titleResolution.candidates.map(formatLawRef).join(', ');
        return {
          citation,
          found: false,
          guidance: `Title matches ${candidateRefs}, while law number identifies amending Act ${amendmentRef}. Verify the citation and pass the intended law_id or amendment_law_id.`,
        };
      }
      return {
        citation,
        found: false,
        amending_act: amendment,
        ...(amendment.amendment_law_title && {
          notice: `Cited title "${title}" did not match the catalog; confirmed by law number as amending Act "${amendment.amendment_law_title}" (${amendment.amendment_law_id}).`,
        }),
      };
    }
    if (outcome.status === 'failed') {
      return { citation, found: false, guidance: retryAmendment };
    }
    if (outcome.status === 'budget_exceeded') {
      return { citation, found: false, guidance: retryAmendmentBudget };
    }
  }
  return undefined;
}

function historyUnavailable(error: unknown): boolean {
  if (error instanceof Error && error.name === 'TimeoutError') return true;
  if (!(error instanceof McpError) || error.data?.reason === 'upstream_rejected_query')
    return false;
  return (
    typeof error.data?.status === 'number' ||
    error.code === JsonRpcErrorCode.ServiceUnavailable ||
    error.code === JsonRpcErrorCode.SerializationError ||
    error.code === JsonRpcErrorCode.Timeout ||
    error.code === JsonRpcErrorCode.RateLimited
  );
}

async function lookup(
  citation: string,
  signal: AbortSignal,
  amendmentCache: AmendmentProbeCache,
  amendmentBudget: AmendmentBudget,
): Promise<z.infer<typeof resultSchema>> {
  const exact = citation.trim();
  let resolution = await resolve(exact, signal);
  let address: ProvisionAddress | undefined;
  let provision: string | undefined;
  let qualifier: string | undefined;

  if (!resolution.found && !resolution.candidates) {
    const addressMatches = citationAddresses(exact);
    for (const match of addressMatches) {
      const selector = exact.slice(0, match.index).trim();
      if (!selector) continue;
      const selected = await resolve(selector, signal);
      if (!selected.found && !selected.candidates) continue;

      address = match.address;
      provision = match.provision;
      qualifier = match.qualifier;
      resolution = selected;
      break;
    }

    if (!resolution.found && !resolution.candidates) {
      for (const match of addressMatches) {
        const selector = exact.slice(0, match.index).trim();
        const split = selector ? splitParenthesizedLawNumber(selector) : undefined;
        if (!split) continue;
        const resolved = await resolveParenthesized(
          citation,
          split.title,
          split.numberText,
          {
            address: match.address,
            provision: match.provision,
            ...(match.qualifier && { qualifier: match.qualifier }),
          },
          signal,
          amendmentCache,
          amendmentBudget,
        );
        if (resolved) return resolved;
      }

      const splitWhole = splitParenthesizedLawNumber(exact);
      if (splitWhole) {
        const resolved = await resolveParenthesized(
          citation,
          splitWhole.title,
          splitWhole.numberText,
          {},
          signal,
          amendmentCache,
          amendmentBudget,
        );
        if (resolved) return resolved;
      }
    }
  }

  if (!resolution.found) {
    if (!resolution.candidates && !address) {
      const outcome = await confirmAmendingAct(exact, signal, amendmentCache, amendmentBudget);
      if (outcome.status === 'hit') {
        return { citation, found: false, amending_act: outcome.amendment };
      }
      if (outcome.status === 'failed') {
        return { citation, found: false, guidance: retryAmendment };
      }
      if (outcome.status === 'budget_exceeded') {
        return { citation, found: false, guidance: retryAmendmentBudget };
      }
    }
    return {
      citation,
      ...resolution,
      ...(resolution.candidates && { ambiguous: true }),
      ...(address && { address }),
      ...(provision && { provision }),
      ...(qualifier && { qualifier }),
    };
  }

  let law = resolution.law;
  if (!law) {
    let confirmed: Awaited<ReturnType<typeof revisions>>;
    try {
      confirmed = await revisions(resolution.law_id, signal);
    } catch (error) {
      signal.throwIfAborted();
      if (!historyUnavailable(error)) throw error;
      return {
        citation,
        found: false,
        guidance: 'e-Gov could not confirm this law ID in revision history. Retry this citation.',
      };
    }
    if (!confirmed.found) {
      if (!address) {
        const outcome = await confirmAmendingActId(
          resolution.law_id,
          signal,
          amendmentCache,
          amendmentBudget,
        );
        if (outcome.status === 'hit') {
          return { citation, found: false, amending_act: outcome.amendment };
        }
        if (outcome.status === 'failed') {
          return { citation, found: false, guidance: retryAmendment };
        }
        if (outcome.status === 'budget_exceeded') {
          return { citation, found: false, guidance: retryAmendmentBudget };
        }
      }
      return {
        citation,
        found: false,
        guidance:
          'Call jplaw_search_laws to find an available law ID or jplaw_list_reference with topic law_numbers for citation syntax.',
      };
    }
    law = confirmed.law;
  }
  const guidance = addressGuidance(address, qualifier);
  return {
    citation,
    found: true,
    law,
    matched_form: resolution.matched_form,
    ...(address && { address }),
    ...(provision && { provision }),
    ...(qualifier && { qualifier }),
    ...(guidance && { guidance }),
  };
}

/** Preserve input order and keep ambiguous or missing citations as per-item results. */
export const lookupCitation = tool('jplaw_lookup_citation', {
  title: 'Look Up Japanese Law Citations',
  description:
    'Resolve exact Japanese law titles, abbreviations, law IDs, published numbers, and title-plus-parenthesized law numbers (法律名（法令番号） or 法律名(法令番号)), optionally with a 条/項/号 address and sub-item or clause qualifier (イ, （１）, ただし書, 本文, 前段, 各号). Confirm unmatched whole-citation Act numbers or Act IDs as amending Acts in amending_act for jplaw_search_laws. Process 25 citations per call and return the rest in deferred. Accept era or Gregorian years and Arabic or kanji numerals. Call jplaw_get_provision to confirm the address in a revision.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  input: z.object({
    citations: citationsSchema
      .min(1)
      .describe(
        'Citations in caller order, for example 平成15年法律第57号, 個人情報保護法第二十七条第一項, or 著作権法（昭和45年法律第48号）.',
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
    const amendmentCache: AmendmentProbeCache = new Map();
    let amendmentBudgetSignal: AbortSignal | undefined;
    const amendmentBudget: AmendmentBudget = () =>
      (amendmentBudgetSignal ??= AbortSignal.timeout(amendmentBatchBudgetMs));
    const concurrency = 4;
    for (let start = 0; start < prefix.length; start += concurrency) {
      ctx.signal.throwIfAborted();
      const batch = prefix.slice(start, start + concurrency);
      results.push(
        ...(await Promise.all(
          batch.map((citation) => lookup(citation, ctx.signal, amendmentCache, amendmentBudget)),
        )),
      );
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
