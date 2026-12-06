/**
 * @fileoverview Lossless XML reading and rendering for e-Gov law text.
 * @module services/law/law-xml
 */
import { Buffer } from 'node:buffer';
import { z } from '@cyanheads/mcp-ts-core';
import { serializationError } from '@cyanheads/mcp-ts-core/errors';
import { DOMParser, type Element, type Node, onWarningStopParsing } from '@xmldom/xmldom';

const apiUrl = 'https://laws.e-gov.go.jp/api/2/';
const textDecoder = new TextDecoder('utf-8', { fatal: true });
const inline = new Set(['Ruby', 'Rt', 'Sup', 'Sub', 'Line', 'QuoteStruct']);
const invalidLawXmlMessage = 'e-Gov returned invalid law XML or inconsistent law metadata.';

/** Upstream figure file and pinned public URL. */
export const figureSchema = z
  .object({
    src: z.string().describe('Figure source path in the e-Gov law XML.'),
    url: z.string().describe('Revision-specific e-Gov figure URL.'),
    updated: z.string().optional().describe('Attachment update timestamp when supplied by e-Gov.'),
  })
  .describe('One attachment referenced by the law.');
export type Figure = z.output<typeof figureSchema>;

/** Resolve an XML source path as data in the e-Gov attachment endpoint's query. */
export function figureUrl(revision: string, src: string): string {
  const url = new URL(`attachment/${encodeURIComponent(revision)}`, apiUrl);
  url.searchParams.set('src', src);
  return url.href;
}

/** Fetchable file formats for a pinned law revision. */
export const downloadFormats = ['xml', 'json', 'html', 'rtf', 'docx'] as const;

/** Build an e-Gov file download URL from a pinned revision. */
export function downloadUrl(format: (typeof downloadFormats)[number], revision: string): string {
  return new URL(`law_file/${format}/${encodeURIComponent(revision)}`, apiUrl).href;
}

/** Return direct child elements in document order. */
export function elements(parent: Element): Element[] {
  const children: Element[] = [];
  for (let child = parent.firstChild; child; child = child.nextSibling) {
    if (isElement(child)) children.push(child);
  }
  return children;
}

function isElement(node: Node): node is Element {
  return node.nodeType === 1;
}

function isValidBase64(encoded: string): boolean {
  let nonWhitespace = 0;
  let padding = 0;
  for (let i = 0; i < encoded.length; i++) {
    const code = encoded.charCodeAt(i);
    if (code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0c || code === 0x0d) {
      continue;
    }
    if (code === 0x3d) {
      padding++;
      if (padding > 2) return false;
      nonWhitespace++;
      continue;
    }
    if (
      (code >= 0x41 && code <= 0x5a) ||
      (code >= 0x61 && code <= 0x7a) ||
      (code >= 0x30 && code <= 0x39) ||
      code === 0x2b ||
      code === 0x2f
    ) {
      if (padding > 0) return false;
      nonWhitespace++;
      continue;
    }
    return false;
  }
  return nonWhitespace > 0 && (nonWhitespace & 3) === 0;
}

/** Decode strict UTF-8 and validate the XML document's identity before indexing. */
export function parseLawXml(encoded: string, lawId: string, lawNum?: string): Element {
  if (!isValidBase64(encoded)) {
    throw serializationError(invalidLawXmlMessage);
  }
  const bytes = Buffer.from(encoded, 'base64');
  let xml: string;
  try {
    xml = textDecoder.decode(bytes);
  } catch (cause) {
    throw serializationError(invalidLawXmlMessage, undefined, { cause });
  }
  if (/<!DOCTYPE\b/u.test(xml)) {
    throw serializationError(invalidLawXmlMessage);
  }
  let document: ReturnType<DOMParser['parseFromString']>;
  try {
    document = new DOMParser({
      onError: onWarningStopParsing,
      normalizeLineEndings: (source) => source.replace(/\r\n?/gu, '\n'),
    }).parseFromString(xml, 'application/xml');
  } catch (cause) {
    throw serializationError(invalidLawXmlMessage, undefined, { cause });
  }
  const root = document.documentElement;
  if (root?.tagName !== 'Law' || document.doctype) {
    throw serializationError(invalidLawXmlMessage);
  }
  const children = elements(root);
  const body = children.filter((child) => child.tagName === 'LawBody');
  const number = children.find((child) => child.tagName === 'LawNum')?.textContent;
  if (root.hasAttribute('LawId') && root.getAttribute('LawId') !== lawId) {
    throw serializationError(invalidLawXmlMessage);
  }
  if (body.length !== 1 || !body[0] || !number || (lawNum && number.trim() !== lawNum.trim())) {
    throw serializationError(invalidLawXmlMessage);
  }
  return body[0];
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/gu, '&amp;')
    .replace(/</gu, '&lt;')
    .replace(/>/gu, '&gt;')
    .replace(/"/gu, '&quot;');
}

function escapeMarkdown(text: string): string {
  return text
    .replace(/[\\`*_{}[\]<>]/gu, '\\$&')
    .replace(/^(\s*)([#>+-]|\d+[.)])(?= )/gmu, '$1\\$2');
}

function renderTableTag(tag: string, node: Element, contents: string): string {
  const attributes = ['rowspan', 'colspan'].flatMap((attribute) => {
    const value = node.getAttribute(attribute);
    return value && /^[1-9]\d*$/u.test(value) ? [` ${attribute}="${value}"`] : [];
  });
  return `<${tag}${attributes.join('')}>${contents}</${tag}>`;
}

const tableTags = new Map([
  ['Table', 'table'],
  ['TableRow', 'tr'],
  ['TableHeaderRow', 'tr'],
  ['TableColumn', 'td'],
  ['TableHeaderColumn', 'th'],
]);

/** Render an element in source order, optionally using selected rows of a table. */
export function renderXml(
  element: Element,
  revision: string,
  attachments: ReadonlyMap<string, Figure>,
  { omit, tableRows }: { omit?: (node: Element) => boolean; tableRows?: readonly Element[] } = {},
) {
  const figures = new Map<string, Figure>();

  function render(node: Element, html = false, plain = false): string {
    const kind = node.tagName;
    if (omit?.(node) || kind === 'Rt') return '';
    const tableTag = tableTags.get(kind);
    const inHtml = !plain && (html || tableTag !== undefined);
    const escapeText = plain ? (str: string) => str : inHtml ? escapeHtml : escapeMarkdown;
    if (kind === 'Fig') {
      const src = node.getAttribute('src');
      if (!src) return '';
      const figure = attachments.get(src) ?? { src, url: figureUrl(revision, src) };
      figures.set(src, figure);
      if (plain) return src;
      const label = escapeHtml(src);
      const url = escapeHtml(figure.url);
      if (html)
        return /\.pdf$/iu.test(src)
          ? `<a href="${url}">${label}</a>`
          : `<img src="${url}" alt="${label}">`;
      return `${/\.pdf$/iu.test(src) ? '' : '!'}[${escapeMarkdown(src)}](<${figure.url}>)`;
    }
    const parts: { block: boolean; value: string }[] = [];
    const mixed =
      kind === 'Ruby' ||
      kind === 'Sentence' ||
      inline.has(kind) ||
      !elements(node).some((child) => !inline.has(child.tagName));
    for (const child of (node === element ? tableRows : undefined) ?? node.childNodes) {
      if (isElement(child)) {
        if (kind === 'Ruby' && child.tagName === 'Rt') {
          parts.push({ block: false, value: `（${escapeText(child.textContent ?? '')}）` });
          continue;
        }
        const value = render(child, inHtml, plain);
        if (value)
          parts.push({
            block: !mixed && !inline.has(child.tagName) && child.tagName !== 'Sentence',
            value,
          });
      } else if (child.nodeType === 3 || child.nodeType === 4) {
        const value = child.nodeValue ?? '';
        if (mixed || value.trim()) parts.push({ block: false, value: escapeText(value) });
      }
    }
    let body = '';
    let previousBlock = false;
    for (const { block, value } of parts) {
      if (body && (block || previousBlock))
        body += inHtml
          ? tableTag && tableTag !== 'td' && tableTag !== 'th'
            ? ''
            : '<br>'
          : '\n\n';
      body += value;
      previousBlock = block;
    }
    if (tableTag && !plain) {
      const tagged = renderTableTag(tableTag, node, body);
      return !html && tableTag === 'tr' ? `<table>${tagged}</table>` : tagged;
    }
    if (!plain && (kind === 'Sup' || kind === 'Sub')) {
      const tag = kind.toLowerCase();
      return `<${tag}>${body}</${tag}>`;
    }
    return body;
  }

  return { markdown: render(element), figures: [...figures.values()] };
}
