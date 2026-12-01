/**
 * @fileoverview Japanese provision address syntax and canonical coordinates.
 * @module services/law/provision-address
 */
import { z } from '@cyanheads/mcp-ts-core';

const positiveInteger = z.number().int().positive();
const branch = /^[1-9]\d*(?:_[1-9]\d*)*$/u;
const itemBranch = /^[1-9]\d*(?:_[1-9]\d*)+$/u;
const inputCoordinate = /^[1-9１-９][0-9０-９]*(?:_[1-9１-９][0-9０-９]*)*$/u;
const itemCoordinate = z.union([
  positiveInteger.describe('Positive item number.'),
  z
    .string()
    .regex(/^[1-9１-９][0-9０-９]*(?:_[1-9１-９][0-9０-９]*)+$/u)
    .describe('Item branch with underscore-separated numbers.'),
]);

/** Validate each component before using a branch as an index coordinate. */
export function isItemBranch(value: string): boolean {
  return value.includes('_') && isProvisionNumber(value);
}

/** Check that each component of an XML article or item number is a positive safe integer. */
export function isProvisionNumber(value: string): boolean {
  return branch.test(value) && value.split('_').every((part) => Number.isSafeInteger(Number(part)));
}

/** Structured coordinates emitted by a provision outline. */
export const provisionChildAddressSchema = z
  .strictObject({
    article: z
      .union([
        positiveInteger.describe('Positive article number.'),
        z
          .string()
          .regex(inputCoordinate)
          .describe('Article number with optional underscore-separated branches.'),
      ])
      .describe('Article number or branch, such as 4_3_2.'),
    paragraph: positiveInteger.optional().describe('Paragraph number (項).'),
    item: itemCoordinate
      .optional()
      .describe(
        'Item number (号) or branch such as 3_2. Omit the paragraph only for a sole first paragraph.',
      ),
    supplement: positiveInteger
      .optional()
      .describe('Occurrence of 附則 in the selected revision outline.'),
  })
  .describe('Structured Japanese provision coordinates.');

/** Public object input retains decimal strings so submitted and deferred addresses round-trip. */
export const provisionInputSchema = provisionChildAddressSchema
  .extend({
    item: z
      .union([
        positiveInteger.describe('Positive item number.'),
        z
          .string()
          .regex(inputCoordinate)
          .describe('Positive decimal item number or underscore-separated item branch.'),
      ])
      .optional()
      .describe(
        'Item number (号) such as 3 or "3", or branch such as "3_2". Omit the paragraph only for a sole first paragraph.',
      ),
  })
  .describe('Structured Japanese provision coordinates.');

/** Parsed coordinates use a string for all article numbers, including branches. */
export const provisionAddressSchema = provisionChildAddressSchema.extend({
  article: z
    .string()
    .regex(branch)
    .describe('Canonical article number, with underscore-separated branches.'),
  item: z
    .union([
      positiveInteger.describe('Positive item number.'),
      z
        .string()
        .regex(itemBranch)
        .describe('Canonical item branch with underscore-separated numbers.'),
    ])
    .optional()
    .describe('Canonical item number or branch.'),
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
const addressPattern = `(附則)?第(${numeral})(${component})条(${component})(?:第(${numeral})項)?(?:第(${numeral})号(${component}))?$`;
const address = new RegExp(`^${addressPattern}`, 'u');
const trailingAddress = new RegExp(addressPattern, 'u');

/** Find valid trailing addresses in citation order, using original string offsets. */
export function citationAddresses(
  citation: string,
): { index: number; address: ProvisionAddress }[] {
  const match = trailingAddress.exec(citation.normalize('NFKC').replace(/\s/gu, ''));
  if (!match) return [];
  const parsed = parseAddressMatch(match);
  if (!parsed) return [];

  // Each paragraph and item owns one 第 after the article marker.
  let index = citation.lastIndexOf('第');
  if (parsed.item) index = citation.lastIndexOf('第', index - 1);
  if (parsed.paragraph) index = citation.lastIndexOf('第', index - 1);
  const main = { index, address: { ...parsed, scope: 'main' as const } };
  if (parsed.scope === 'main') return [main];
  const supplement = /附\s*則\s*$/u.exec(citation.slice(0, index));
  return supplement ? [{ index: supplement.index, address: parsed }, main] : [main];
}

/** Convert decimal, written kanji, and digit-by-digit kanji numerals without lossy rounding. */
export function parseJapaneseNumber(input: string): number | undefined {
  const text = input.normalize('NFKC').replace(/零/gu, '〇');
  if (!isNumeral.test(text)) return undefined;
  if (/^\d+$/u.test(text)) {
    const value = Number(text);
    return Number.isSafeInteger(value) ? value : undefined;
  }
  if (/\d/u.test(text)) return undefined;
  const characters = [...text];
  if (characters.every((char) => digits.includes(char))) {
    const value = Number(characters.map((char) => digits.indexOf(char)).join(''));
    return Number.isSafeInteger(value) ? value : undefined;
  }
  let value = 0;
  let group = 0;
  let pending: number | undefined;
  let previousUnit = Infinity;
  let previousLargeUnit = Infinity;
  for (const char of characters) {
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
    const article = String(input.article).normalize('NFKC');
    if (!isProvisionNumber(article)) return undefined;
    let item = input.item;
    if (typeof item === 'string') {
      const coordinate = item.normalize('NFKC');
      if (!isProvisionNumber(coordinate)) return undefined;
      item = coordinate.includes('_') ? coordinate : Number(coordinate);
    }
    return {
      ...input,
      article,
      ...(item === undefined ? {} : { item }),
      scope: input.supplement === undefined ? 'main' : 'supplement',
    };
  }
  const match = address.exec(input.normalize('NFKC').replace(/\s/gu, ''));
  return match ? parseAddressMatch(match) : undefined;
}

function parseAddressMatch(match: RegExpExecArray): ProvisionAddress | undefined {
  const [, suppl, first, prefix, suffix, para, item, itemSuffix] = match;
  if (!first || (prefix && suffix)) return undefined;
  const numbers = [first, ...(prefix || suffix || '').split('の').slice(1)].map(
    parseJapaneseNumber,
  );
  const paragraph = para ? parseJapaneseNumber(para) : undefined;
  const itemNumber = item ? parseJapaneseNumber(item) : undefined;
  const itemParts = (itemSuffix ?? '').split('の').slice(1).map(parseJapaneseNumber);
  if (
    numbers.some((number) => !number) ||
    (para && !paragraph) ||
    (item && !itemNumber) ||
    itemParts.some((number) => !number)
  )
    return undefined;
  const itemAddress = itemParts.length ? [itemNumber, ...itemParts].join('_') : itemNumber;
  return {
    article: numbers.join('_'),
    scope: suppl ? 'supplement' : 'main',
    ...(paragraph ? { paragraph } : {}),
    ...(itemAddress ? { item: itemAddress } : {}),
  };
}
