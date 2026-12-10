/**
 * @fileoverview Literal, addressable keyword search over one indexed law revision.
 * @module services/keyword/scoped-search
 */
import { z } from '@cyanheads/mcp-ts-core';
import type { Element } from '@xmldom/xmldom';
import type { LawIndex } from '@/services/law/law-index.js';
import { provisionInputSchema } from '@/services/law/provision-address.js';

/** A hit can be reopened by selector, with provision coordinates when available. */
export const scopedMatchSchema = z
  .object({
    selector: z.string().describe('Canonical part selector in the pinned revision.'),
    address: provisionInputSchema
      .pick({ article: true, paragraph: true, supplement: true })
      .optional()
      .describe(
        'Pass as a provisions entry to jplaw_get_provision. Omitted for standalone paragraphs.',
      ),
    label: z.string().describe('Japanese provision label.'),
    excerpt: z.string().describe('Plain-text window of up to 240 Unicode code points.'),
    highlights: z
      .array(
        z
          .object({
            start: z.int().describe('Inclusive code-point offset.'),
            end: z.int().describe('Exclusive code-point offset.'),
          })
          .describe('One highlighted range.'),
      )
      .describe('Matching ranges in the excerpt, measured in Unicode code points.'),
  })
  .describe('One provision matching the literal terms.');

const kanjiDigits = '〇一二三四五六七八九';
const placeUnits = ['千', '百', '十', ''];
const excerptSize = 240;
const sentenceContainers = new Set([
  'Paragraph',
  'Item',
  'Column',
  'ParagraphSentence',
  'ItemSentence',
  'List',
  'ListSentence',
  'TableStruct',
  'Table',
  'TableRow',
  'TableHeaderRow',
  'TableColumn',
  'Remarks',
  'Part',
  'Chapter',
  'Section',
  'Subsection',
  'Division',
  'Article',
]);
const numberedContainer = /^(?:Subitem[1-9]\d*|Sublist[1-3])(?:Sentence)?$/u;
const textElements = new Set([
  'Sentence',
  'ArticleCaption',
  'ParagraphCaption',
  'TableHeaderColumn',
  'TableStructTitle',
  'RemarksLabel',
]);
const inlineElements = new Set(['Line', 'Ruby', 'Sup', 'Sub', 'ArithFormula']);

function paragraphNumber(number: number): string {
  const digits = String(number);
  if (digits.length > placeUnits.length) return digits;
  return [...digits.padStart(placeUnits.length, '0')]
    .map((digit, place) =>
      digit === '0'
        ? ''
        : `${digit === '1' && place < 3 ? '' : kanjiDigits[Number(digit)]}${placeUnits[place]}`,
    )
    .join('');
}

function sentenceText(node: Element): string {
  let result = '';
  for (const child of node.childNodes) {
    if (child.nodeType === 3 || child.nodeType === 4) result += child.nodeValue ?? '';
    if (child.nodeType !== 1) continue;
    const element = child as Element;
    if (
      element.tagName !== 'Rt' &&
      element.tagName !== 'QuoteStruct' &&
      element.tagName !== 'AmendProvision'
    )
      result += sentenceText(element);
  }
  return result;
}

function provisionText(root: Element): string {
  const sentences: string[] = [];
  const append = (value: string) => {
    const text = value.trim();
    if (text) sentences.push(text);
  };
  const visit = (node: Element) => {
    if (textElements.has(node.tagName)) {
      append(sentenceText(node));
      return;
    }
    const cell = node.tagName === 'TableColumn';
    let direct = '';
    for (const child of node.childNodes) {
      if (child.nodeType === 3 || child.nodeType === 4) {
        if (cell) direct += child.nodeValue ?? '';
        continue;
      }
      if (child.nodeType !== 1) continue;
      const element = child as Element;
      const tag = element.tagName;
      if (cell && inlineElements.has(tag)) {
        direct += sentenceText(element);
      } else if (
        textElements.has(tag) ||
        sentenceContainers.has(tag) ||
        numberedContainer.test(tag)
      ) {
        if (direct) append(direct);
        direct = '';
        visit(element);
      }
    }
    if (direct) append(direct);
  };
  visit(root);
  return sentences.join('\n');
}

function excerptOf(source: string, terms: string[], first: number) {
  const characters = [...source];
  const from = Math.max(
    0,
    Math.min(characters.length - excerptSize, [...source.slice(0, first)].length - excerptSize / 2),
  );
  const excerpt = characters.slice(from, from + excerptSize).join('');
  const left = characters.slice(0, from).join('').length;
  const right = left + excerpt.length;
  const offsets = new Map<number, number>();
  let units = 0;
  let points = 0;
  for (const character of excerpt) {
    offsets.set(units, points++);
    units += character.length;
  }
  offsets.set(units, points);

  const highlights: { start: number; end: number }[] = [];
  for (const term of terms) {
    let at = source.indexOf(term, Math.max(0, left - term.length + 1));
    while (at !== -1 && at < right) {
      const start = offsets.get(Math.max(0, at - left));
      const end = offsets.get(Math.min(right, at + term.length) - left);
      if (start !== undefined && end !== undefined) highlights.push({ start, end });
      at = source.indexOf(term, at + term.length);
    }
  }
  highlights.sort((a, b) => a.start - b.start || a.end - b.end);
  return {
    excerpt,
    highlights: highlights.filter(
      (range, i) =>
        range.start !== highlights[i - 1]?.start || range.end !== highlights[i - 1]?.end,
    ),
  };
}

/** Scan addressable provisions in source order, retaining excerpts only for the current page. */
export function searchScopedProvisions(
  index: LawIndex,
  keyword: string,
  offset: number,
  limit: number,
  signal: AbortSignal,
) {
  const terms = [...new Set(keyword.split(/\s+/u))];
  const matches: z.output<typeof scopedMatchSchema>[] = [];
  let total = 0;
  for (const {
    element,
    selector,
    label,
    address,
    standaloneNumber,
  } of index.searchableProvisions()) {
    signal.throwIfAborted();
    const source = provisionText(element);
    let first = source.length;
    for (const term of terms) {
      const at = source.indexOf(term);
      if (at < 0) {
        first = -1;
        break;
      }
      first = Math.min(first, at);
    }
    if (first < 0) continue;
    if (total++ < offset || matches.length >= limit) continue;
    const number = address?.paragraph ?? standaloneNumber;
    const paragraph =
      number && Number.isSafeInteger(number) && number > 0 ? `第${paragraphNumber(number)}項` : '';
    matches.push({
      selector,
      ...(address ? { address } : {}),
      label: label + paragraph,
      ...excerptOf(source, terms, first),
    });
  }
  return { matches, total };
}
