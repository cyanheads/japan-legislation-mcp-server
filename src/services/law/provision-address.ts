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

const irohaKatakana = new Set(
  'イロハニホヘトチリヌルヲワカヨタレソツネナラムウヰノオクヤマケフコエテアサキユメミシヱヒモセスン',
);
const katakanaChar = /^[\p{Script=Katakana}ー・゛゜ﾞﾟ]$/u;
const positiveDecimal = /^[1-9]\d*$/;
const asciiLetter = /^[A-Za-z]$/;
const strictRoman = /^(?:m{0,3})(?:cm|cd|d?c{0,3})(?:xc|xl|l?x{0,3})(?:ix|iv|v?i{0,3})$/i;
const maxParenMarkerChars = 32;
const clauseQualifiers = [
  '各号列記以外の部分',
  'ただし書き',
  'ただし書',
  '但し書き',
  '但し書',
  '但書',
  '柱書き',
  '柱書',
  '本文',
  '前段',
  '中段',
  '後段',
  '各号',
] as const;

function skipSpacesBack(text: string, pos: number): number {
  let cursor = pos;
  while (cursor > 0 && /\s/u.test(text.charAt(cursor - 1))) cursor -= 1;
  return cursor;
}

function codePointStartBack(text: string, end: number): number {
  const last = text.charCodeAt(end - 1);
  const previous = text.charCodeAt(end - 2);
  return last >= 0xdc00 && last <= 0xdfff && previous >= 0xd800 && previous <= 0xdbff
    ? end - 2
    : end - 1;
}

function markerBack(text: string, pos: number, marker: string): number | undefined {
  const end = skipSpacesBack(text, pos);
  if (end === 0) return undefined;
  const start = codePointStartBack(text, end);
  return text.slice(start, end).normalize('NFKC') === marker ? start : undefined;
}

function isValidParenMarker(rawInner: string): boolean {
  const inner = rawInner.trim().normalize('NFKC');
  if (!inner) return false;
  if (positiveDecimal.test(inner)) return Number.isSafeInteger(Number(inner));
  if (asciiLetter.test(inner) || strictRoman.test(inner)) return true;
  if (inner.length === 1 && irohaKatakana.has(inner)) return true;
  const kanji = parseJapaneseNumber(inner);
  return kanji !== undefined && kanji > 0;
}

function stripSubitemMarkersBack(text: string, endPos: number): number | undefined {
  let cursor = endPos;
  let firstStart: number | undefined;
  let lastWasBareKatakana = false;

  for (;;) {
    const tokenEnd = skipSpacesBack(text, cursor);
    if (tokenEnd === 0) break;
    const tail = text[tokenEnd - 1];
    if (tail === '）' || tail === ')') {
      const expectedOpen = tail === '）' ? '（' : '(';
      const limit = Math.max(0, tokenEnd - 2 - maxParenMarkerChars);
      let matchedStart: number | undefined;
      for (let i = tokenEnd - 2; i >= limit; i -= 1) {
        const ch = text[i];
        if (ch === '）' || ch === ')') break;
        if (ch === expectedOpen) {
          if (isValidParenMarker(text.slice(i + 1, tokenEnd - 1))) matchedStart = i;
          break;
        }
      }
      if (matchedStart === undefined) break;
      cursor = matchedStart;
      firstStart = matchedStart;
      lastWasBareKatakana = false;
      continue;
    }

    if (!lastWasBareKatakana && tail) {
      const normalized = tail.normalize('NFKC');
      const prev = tokenEnd >= 2 ? text[tokenEnd - 2] : undefined;
      if (
        normalized.length === 1 &&
        irohaKatakana.has(normalized) &&
        (!prev || !katakanaChar.test(prev))
      ) {
        cursor = tokenEnd - 1;
        firstStart = cursor;
        lastWasBareKatakana = true;
        continue;
      }
    }
    break;
  }

  return firstStart;
}

function readNumeralBack(
  text: string,
  endPos: number,
): { start: number; token: string } | undefined {
  // One source code point can expand into several normalized digits. Keep source offsets.
  let start = endPos;
  while (start > 0) {
    const end = skipSpacesBack(text, start);
    if (end === 0) break;
    const digitStart = codePointStartBack(text, end);
    if (!isNumeral.test(text.slice(digitStart, end).normalize('NFKC'))) break;
    start = digitStart;
  }
  if (start === endPos) return undefined;
  return { start, token: text.slice(start, endPos).replace(/\s/gu, '') };
}

function readPrefixedNumeralBack(
  text: string,
  endPos: number,
): { start: number; token: string } | undefined {
  const num = readNumeralBack(text, endPos);
  if (!num) return undefined;
  const prefix = markerBack(text, num.start, '第');
  return prefix === undefined ? undefined : { start: prefix, token: num.token };
}

function readBranchesBack(text: string, endPos: number): { pos: number; tokens: string[] } {
  const tokens: string[] = [];
  let pos = endPos;
  for (;;) {
    const num = readNumeralBack(text, pos);
    if (!num) break;
    const separator = markerBack(text, num.start, 'の');
    if (separator === undefined) break;
    tokens.push(num.token);
    pos = separator;
  }
  tokens.reverse();
  return { pos, tokens };
}

function buildProvisionAddress(
  scope: ProvisionAddress['scope'],
  articleTokens: readonly string[],
  paragraphToken?: string,
  itemToken?: string,
  itemBranchTokens: readonly string[] = [],
): ProvisionAddress | undefined {
  const articleNumbers = articleTokens.map(parseJapaneseNumber);
  const paragraph = paragraphToken ? parseJapaneseNumber(paragraphToken) : undefined;
  const itemNumber = itemToken ? parseJapaneseNumber(itemToken) : undefined;
  const itemParts = itemBranchTokens.map(parseJapaneseNumber);
  if (
    articleNumbers.some((number) => !number) ||
    (paragraphToken && !paragraph) ||
    (itemToken && !itemNumber) ||
    itemParts.some((number) => !number)
  ) {
    return undefined;
  }
  const itemAddress = itemParts.length ? [itemNumber, ...itemParts].join('_') : itemNumber;
  return {
    article: articleNumbers.join('_'),
    scope,
    ...(paragraph ? { paragraph } : {}),
    ...(itemAddress ? { item: itemAddress } : {}),
  };
}

/** Find valid trailing addresses in citation order, using original string offsets. */
export function citationAddresses(
  citation: string,
): { index: number; provision: string; address: ProvisionAddress; qualifier?: string }[] {
  const end = skipSpacesBack(citation, citation.length);
  if (end === 0) return [];

  let cursor = end;
  let qualifierStart: number | undefined;
  for (const clause of clauseQualifiers) {
    if (citation.endsWith(clause, cursor)) {
      cursor -= clause.length;
      qualifierStart = cursor;
      break;
    }
  }

  const subitemsStart = stripSubitemMarkersBack(citation, cursor);
  if (subitemsStart !== undefined) {
    cursor = subitemsStart;
    qualifierStart = subitemsStart;
  }

  const addressEnd = skipSpacesBack(citation, cursor);
  if (addressEnd === 0) return [];

  let pos = addressEnd;
  let itemToken: string | undefined;
  let itemBranchTokens: string[] = [];

  const maybeItemBranches = readBranchesBack(citation, pos);
  const itemMarker = markerBack(citation, maybeItemBranches.pos, '号');
  if (itemMarker !== undefined) {
    const item = readPrefixedNumeralBack(citation, itemMarker);
    if (!item) return [];
    itemToken = item.token;
    itemBranchTokens = maybeItemBranches.tokens;
    pos = item.start;
  } else if (subitemsStart !== undefined) {
    return [];
  }

  let paragraphToken: string | undefined;
  const paragraphMarker = markerBack(citation, pos, '項');
  if (paragraphMarker !== undefined) {
    const para = readPrefixedNumeralBack(citation, paragraphMarker);
    if (!para) return [];
    paragraphToken = para.token;
    pos = para.start;
  }

  const suffixBranches = readBranchesBack(citation, pos);
  const articleMarker = markerBack(citation, suffixBranches.pos, '条');
  if (articleMarker === undefined) return [];
  const prefixBranches = readBranchesBack(citation, articleMarker);
  if (prefixBranches.tokens.length && suffixBranches.tokens.length) return [];
  const article = readPrefixedNumeralBack(citation, prefixBranches.pos);
  if (!article) return [];
  const mainIndex = article.start;

  const mainAddress = buildProvisionAddress(
    'main',
    [article.token, ...prefixBranches.tokens, ...suffixBranches.tokens],
    paragraphToken,
    itemToken,
    itemBranchTokens,
  );
  if (!mainAddress) return [];

  const qualifier = qualifierStart !== undefined ? citation.slice(qualifierStart, end) : undefined;
  const main = {
    index: mainIndex,
    provision: citation.slice(mainIndex, addressEnd),
    address: mainAddress,
    ...(qualifier && { qualifier }),
  };

  const supplementEnd = markerBack(citation, mainIndex, '則');
  if (supplementEnd !== undefined) {
    const supplIndex = markerBack(citation, supplementEnd, '附');
    if (supplIndex !== undefined) {
      return [
        {
          index: supplIndex,
          provision: citation.slice(supplIndex, addressEnd),
          address: { ...mainAddress, scope: 'supplement' as const },
          ...(qualifier && { qualifier }),
        },
        main,
      ];
    }
  }
  return [main];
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
  return buildProvisionAddress(
    suppl ? 'supplement' : 'main',
    [first, ...(prefix || suffix || '').split('の').slice(1)],
    para,
    item,
    (itemSuffix ?? '').split('の').slice(1),
  );
}
