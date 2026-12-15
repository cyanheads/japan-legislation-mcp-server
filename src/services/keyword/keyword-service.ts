/**
 * @fileoverview Page through e-Gov's grouped keyword previews without losing upstream offsets.
 * @module services/keyword/keyword-service
 */
import { z } from '@cyanheads/mcp-ts-core';
import { serializationError } from '@cyanheads/mcp-ts-core/errors';
import { EgovError, get } from '@/services/egov/egov-client.js';
import {
  normalizeLaw,
  normalizeRevision,
  rawLawInfoSchema,
  rawRevisionSchema,
} from '@/services/egov/types.js';

const responseSchema = z.object({
  total_count: z.int().nonnegative().optional(),
  next_offset: z.int().nonnegative().nullish(),
  items: z.array(
    z.object({
      law_info: rawLawInfoSchema,
      revision_info: rawRevisionSchema,
      sentences: z.array(z.object({ position: z.string(), text: z.string() })),
    }),
  ),
});

export const previewSchema = z
  .object({
    section: z.string().describe('Section label reported by e-Gov.'),
    excerpt: z.string().describe('Japanese search preview with highlight markup removed.'),
    highlights: z
      .array(
        z
          .object({
            start: z.int().describe('Inclusive Unicode code-point offset in the excerpt.'),
            end: z.int().describe('Exclusive Unicode code-point offset in the excerpt.'),
          })
          .describe('One highlighted range.'),
      )
      .describe('Highlighted ranges within the excerpt.'),
    upstream_preview_length: z
      .int()
      .describe('Code points in the upstream preview before local clipping, excluding tags.'),
    excerpted: z.boolean().describe('Whether this server shortened the upstream preview.'),
  })
  .describe('Search preview supplied by e-Gov, which may itself omit surrounding source text.');

function preview(marked: string, section: string) {
  const characters: string[] = [];
  const ranges: { start: number; end: number }[] = [];
  let start: number | undefined;
  for (const part of marked.split(/(<\/?mark>)/u)) {
    if (part === '<mark>') start = characters.length;
    else if (part === '</mark>') {
      if (start !== undefined) ranges.push({ start, end: characters.length });
      start = undefined;
    } else for (const character of part) characters.push(character);
  }
  if (start !== undefined) ranges.push({ start, end: characters.length });
  const before = Math.max(0, Math.min(characters.length - 240, (ranges[0]?.start ?? 0) - 120));
  const after = Math.min(characters.length, before + 240);
  return {
    fullPreview: characters.join(''),
    snippet: {
      section,
      excerpt: characters.slice(before, after).join(''),
      highlights: ranges
        .filter((range) => range.start < after && range.end > before)
        .map((range) => ({
          start: Math.max(0, range.start - before),
          end: Math.min(after, range.end) - before,
        })),
      upstream_preview_length: characters.length,
      excerpted: after - before < characters.length,
    },
  };
}

interface KeywordQuery {
  asof?: string | undefined;
  categories?: readonly string[] | undefined;
  keyword: string;
  law_types?: readonly string[] | undefined;
}

async function page(query: KeywordQuery, offset: number, limit: number, signal: AbortSignal) {
  let response: unknown;
  try {
    response = await get(
      'keyword',
      {
        keyword: query.keyword,
        law_type: query.law_types?.length
          ? [...new Set(query.law_types.flatMap((value) => value.split(',')))].join(',')
          : undefined,
        category_cd: query.categories?.length ? query.categories.join(',') : undefined,
        asof: query.asof,
        offset,
        limit,
        sentence_text_size: 1000,
        highlight_tag: 'mark',
      },
      signal,
    );
  } catch (error) {
    if (error instanceof EgovError && error.code === '404001')
      return { hits: [], next: null, total: offset === 0 ? 0 : undefined };
    throw error;
  }
  const parsed = responseSchema.safeParse(response);
  if (!parsed.success) throw serializationError('e-Gov returned an invalid keyword page.');
  const { items, next_offset, total_count } = parsed.data;
  if (next_offset != null && next_offset <= offset)
    throw serializationError('e-Gov returned a non-advancing keyword offset.');
  const hits = items.flatMap((item) => {
    const law = normalizeLaw(item.law_info, item.revision_info);
    const revision = normalizeRevision(item.revision_info);
    return item.sentences.map((sentence) => ({
      law,
      revision,
      ...preview(sentence.text, sentence.position),
    }));
  });
  if (hits.length > limit) throw serializationError('e-Gov returned more snippets than requested.');
  return { hits, next: next_offset ?? null, total: total_count };
}

/** e-Gov's largest keyword page, in sentences. */
export const maxPageSize = 1000;

/**
 * e-Gov groups sentences by law after slicing. Recreate the same upstream pages within each
 * window before resuming at a grouped position. Only locally filtered pages can stop mid-slice.
 * The subordinate-law scan consumes the entire stream and never resumes inside a page.
 */
export async function scan(
  query: KeywordQuery,
  sections: readonly string[] | undefined,
  offset: number,
  limit: number,
  signal: AbortSignal,
) {
  type Hit = Awaited<ReturnType<typeof page>>['hits'][number];
  const hits: Hit[] = [];
  let total: number | undefined;
  const replay =
    limit <= maxPageSize &&
    (Boolean(sections?.length) || Boolean(query.law_types?.some((type) => type.includes(','))));
  let next: number | null = replay ? offset - (offset % maxPageSize) : offset;
  const timer = AbortSignal.timeout(44_000);
  const deadline = AbortSignal.any([signal, timer]);
  while (next !== null && hits.length < limit) {
    if (timer.aborted) {
      signal.throwIfAborted();
      break;
    }
    try {
      const pageOffset: number = next;
      const size = replay
        ? maxPageSize - (pageOffset % maxPageSize)
        : Math.min(maxPageSize, limit - hits.length);
      const result = await page(query, pageOffset, size, deadline);
      total ??= result.total;
      next = result.next;
      for (const [index, hit] of result.hits.entries()) {
        if (pageOffset + index < offset) continue;
        if (hits.length === limit) {
          next = pageOffset + index;
          break;
        }
        if (sections?.length && !sections.includes(hit.snippet.section)) continue;
        // A comma in e-Gov's query means OR, even when the caller requested a compound Potsdam type.
        if (
          query.law_types?.length &&
          !query.law_types.some(
            (type) => hit.law.law_types.includes(type) || hit.law.law_types.join(',') === type,
          )
        )
          continue;
        hits.push(hit);
      }
    } catch (error) {
      signal.throwIfAborted();
      if (timer.aborted) break;
      throw error;
    }
  }
  // A timeout during replay must never send the caller back over consumed sentences.
  if (next !== null && next < offset) next = offset;
  return { hits, next, total, incomplete: next !== null && hits.length < limit };
}
