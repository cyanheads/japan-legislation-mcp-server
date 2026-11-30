/**
 * @fileoverview Japanese provision address syntax and canonical coordinates.
 * @module services/law/provision-address
 */
import { z } from '@cyanheads/mcp-ts-core';

const positiveInteger = z.number().int().positive();
const branch = /^[1-9]\d*(?:_[1-9]\d*)*$/u;

/** Public object form of a provision address. */
export const provisionInputSchema = z
  .strictObject({
    article: z
      .union([
        positiveInteger.describe('Positive article number.'),
        z
          .string()
          .regex(/^[1-9１-９][0-9０-９]*(?:_[1-9１-９][0-9０-９]*)*$/u)
          .describe('Article number with optional underscore-separated branches.'),
      ])
      .describe('Article number or branch, such as 4_3_2.'),
    paragraph: positiveInteger.optional().describe('Paragraph number (項).'),
    item: positiveInteger.optional().describe('Item number (号); requires paragraph.'),
    supplement: positiveInteger
      .optional()
      .describe('Occurrence of 附則 in the selected revision outline.'),
  })
  .describe('Structured Japanese provision coordinates.');

/** Parsed coordinates use a string for all article numbers, including branches. */
export const provisionAddressSchema = provisionInputSchema.extend({
  article: z
    .string()
    .regex(branch)
    .describe('Canonical article number, with underscore-separated branches.'),
  scope: z.enum(['main', 'supplement']).describe('Main provisions or supplementary provisions.'),
});

export type ProvisionAddress = z.output<typeof provisionAddressSchema>;

const digits = '〇一二三四五六七八九';
const units = new Map([
  ['千', 1000],
  ['百', 100],
  ['十', 10],
]);
/** Numeral syntax shared by Japanese part and provision labels. */
export const numeral = '[0-9〇零一二三四五六七八九十百千万億兆]+';
const isNumeral = new RegExp(`^${numeral}$`, 'u');
const largeUnits = new Map([
  ['万', 10_000],
  ['億', 100_000_000],
  ['兆', 1_000_000_000_000],
]);
const component = `(?:の${numeral})*`;
const address = new RegExp(
  `^(附則)?第(${numeral})(${component})条(${component})(?:第(${numeral})項)?(?:第(${numeral})号)?$`,
  'u',
);

/** Convert decimal, written kanji, and digit-by-digit kanji numerals without lossy rounding. */
export function parseJapaneseNumber(input: string): number | undefined {
  const text = input.normalize('NFKC').replace(/零/gu, '〇');
  if (!isNumeral.test(text)) return undefined;
  if (/^\d+$/u.test(text)) return Number.isSafeInteger(Number(text)) ? Number(text) : undefined;
  if (/\d/u.test(text)) return undefined;
  if (![...text].some((char) => units.has(char) || largeUnits.has(char))) {
    const value = Number([...text].map((char) => digits.indexOf(char)).join(''));
    return Number.isSafeInteger(value) ? value : undefined;
  }
  let value = 0;
  let group = 0;
  let pending: number | undefined;
  let previousUnit = Infinity;
  let previousLargeUnit = Infinity;
  for (const char of text) {
    const unit = units.get(char);
    const largeUnit = largeUnits.get(char);
    if (unit !== undefined) {
      if (unit >= previousUnit) return undefined;
      group += (pending ?? 1) * unit;
      previousUnit = unit;
      pending = undefined;
    } else if (largeUnit !== undefined) {
      const count = group + (pending ?? 0);
      if (largeUnit >= previousLargeUnit || !count) return undefined;
      value += count * largeUnit;
      previousLargeUnit = largeUnit;
      previousUnit = Infinity;
      group = 0;
      pending = undefined;
    } else {
      const digit = digits.indexOf(char);
      if (pending !== undefined || digit <= 0) return undefined;
      pending = digit;
    }
  }
  const total = value + group + (pending ?? 0);
  return Number.isSafeInteger(total) ? total : undefined;
}

/** Parse an exact Japanese 条/項/号 address or its structured equivalent. */
export function parseAddress(
  input: string | z.output<typeof provisionInputSchema>,
): ProvisionAddress | undefined {
  if (typeof input !== 'string') {
    if (input.item !== undefined && input.paragraph === undefined) return undefined;
    const article = String(input.article).normalize('NFKC');
    if (
      !branch.test(article) ||
      article.split('_').some((part) => !Number.isSafeInteger(Number(part)))
    )
      return undefined;
    return {
      ...input,
      article,
      scope: input.supplement === undefined ? 'main' : 'supplement',
    };
  }
  const match = address.exec(input.normalize('NFKC').replace(/\s/gu, ''));
  if (!match) return undefined;
  const [, suppl, first, prefix, suffix, para, item] = match;
  if (!first || (prefix && suffix) || (item && !para)) return undefined;
  const numbers = [first, ...(prefix || suffix || '').split('の').slice(1)].map(
    parseJapaneseNumber,
  );
  const paragraph = para ? parseJapaneseNumber(para) : undefined;
  const itemNumber = item ? parseJapaneseNumber(item) : undefined;
  if (numbers.some((number) => !number) || (para && !paragraph) || (item && !itemNumber))
    return undefined;
  return {
    article: numbers.join('_'),
    scope: suppl ? 'supplement' : 'main',
    ...(paragraph ? { paragraph } : {}),
    ...(itemNumber ? { item: itemNumber } : {}),
  };
}
