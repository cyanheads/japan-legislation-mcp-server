/**
 * @fileoverview Literal, addressable keyword search over one indexed law revision.
 * @module services/keyword/scoped-search
 */
import { z } from '@cyanheads/mcp-ts-core';
import type { Element } from '@xmldom/xmldom';
import type { LawIndex } from '@/services/law/law-index.js';
import { elements } from '@/services/law/law-xml.js';
import { provisionInputSchema } from '@/services/law/provision-address.js';

/** A hit can be reopened with the same pinned revision and its input-ready coordinates. */
export const scopedMatchSchema = z
  .object({
    selector: z.string().describe('Canonical part selector in the pinned revision.'),
    address: provisionInputSchema
      .pick({ article: true, paragraph: true, supplement: true })
      .describe('Pass as a provisions entry to jplaw_get_provision.'),
    label: z.string().describe('Japanese provision address label.'),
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
  .describe('One addressable provision matching the literal terms.');

const kanjiDigits = '〇一二三四五六七八九';
const placeUnits = ['千', '百', '十', ''];
const excerptSize = 240;
const sentenceContainers = new Set([
  'Paragraph',
  'Item',
  'Column',
  'ParagraphSentence',
  'ItemSentence',
]);
const subitemContainer = /^Subitem[1-9]\d*(?:Sentence)?$/u;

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
  const visit = (node: Element) => {
    for (const child of elements(node)) {
      const tag = child.tagName;
      if (tag === 'Sentence') {
        const text = sentenceText(child).trim();
        if (text) sentences.push(text);
      } else if (sentenceContainers.has(tag) || subitemContainer.test(tag)) {
        visit(child);
      }
    }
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
  for (const { element, selector, articleLabel, address } of index.searchableProvisions()) {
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
    const prefix = address.supplement === undefined ? '' : '附則';
    const paragraph = 'paragraph' in address ? `第${paragraphNumber(address.paragraph)}項` : '';
    matches.push({
      selector,
      address,
      label: `${prefix}${articleLabel}${paragraph}`,
      ...excerptOf(source, terms, first),
    });
  }
  return { matches, total };
}
