/**
 * @fileoverview Ordered law selectors, operative addresses, and text paging.
 * @module services/law/law-index
 */
import { z } from '@cyanheads/mcp-ts-core';
import type { Element } from '@xmldom/xmldom';
import { parseLawDate, parseLawNumber } from '@/services/catalog/law-number.js';
import { elements, type Figure, renderXml } from './law-xml.js';
import {
  isItemBranch,
  isProvisionNumber,
  numeral,
  type ProvisionAddress,
  parseJapaneseNumber,
} from './provision-address.js';

const characterBudget = 12000;
const headings = new Set(['Part', 'Chapter', 'Section', 'Subsection', 'Division']);
const mainContainers = new Set([...headings, 'MainProvision']);
const defaultLabels = new Map([
  ['TOC', '目次'],
  ['MainProvision', '本則'],
  ['Preamble', '前文'],
  ['EnactStatement', '制定文'],
  ['LawBody', '全部'],
]);
const appendix = /^(?:SupplProvision)?Appdx(?!.*Title$)/u;
const rootPartKinds = new Map([...defaultLabels].map(([kind, label]) => [label, kind]));
const appendixLabel = '(?:別記様式|別[表記図紙]|附則(?:別[表記図紙]|様式)|附[表図]|様式)';
const recognizedLabel = new RegExp(`^(?:前文|附則|${appendixLabel})`, 'u');
const appendixOrdinal = new RegExp(`^(${appendixLabel})第?(${numeral}(?:の${numeral})*)`, 'u');
/** Revision-relative paths emitted by the XML index. */
export const canonicalSelector = /^LawBody\[1\](?:\/[A-Za-z][A-Za-z0-9]*\[[1-9]\d*\])*$/u;
const structureToken = new RegExp(`第(${numeral})(編|章|節|款|目)((?:の${numeral})*)`, 'gu');
const leadingStructureToken = new RegExp(`^${structureToken.source}`, 'u');
const leadingEraDate = new RegExp(
  `^(明治|大正|昭和|平成|令和)(元|${numeral})年(${numeral})月(${numeral})日`,
  'u',
);

/** Canonical selector and human context for a unit of the selected revision. */
export const outlineEntrySchema = z
  .object({
    selector: z.string().describe('Canonical XML selector in this revision.'),
    kind: z.string().describe('Japanese law XML element kind.'),
    label: z.string().describe('Published label when available.'),
    ancestors: z.array(z.string()).describe('Ancestor selectors, outermost first.'),
    article_range: z
      .string()
      .optional()
      .describe('Published article range from the matching table of contents.'),
    caption: z.string().optional().describe('Published caption.'),
    deletion_label: z.string().optional().describe('Official deletion label.'),
    amending_law_num: z
      .string()
      .optional()
      .describe('Amending law number on this supplementary provision.'),
  })
  .describe('One indexed law outline entry.');
type OutlineEntry = z.output<typeof outlineEntrySchema>;

type IndexedNode = {
  element: Element;
  parent?: IndexedNode;
  children: IndexedNode[];
  entry: OutlineEntry;
};

type OperativeScope = {
  occurrence?: number;
  amendment?: string;
  articles: Map<string, IndexedNode>;
  ranges: { start: string; end: string; node: IndexedNode }[];
};

const kanjiDigits = '〇一二三四五六七八九';
const placeUnits = ['千', '百', '十', ''];
const sentinelRevision = '_';
const emptyAttachments: ReadonlyMap<string, Figure> = new Map();

/** Render a positive paragraph number in standard Japanese kanji numerals. */
export function formatParagraphNumber(number: number): string {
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

function normalizeComparisonText(markdown: string): string {
  return markdown.replace(/\s+/gu, ' ').trim();
}

/** One comparable provision or appendix unit extracted from a pinned revision. */
export type ComparableUnit = {
  key: string;
  kind: 'provision' | 'appendix';
  label: string;
  address?: ProvisionAddress;
  normalizedText: string;
  render: () => string;
};

type SearchableProvision = {
  element: Element;
  selector: string;
  label: string;
  standaloneNumber?: number;
  address?: Pick<ProvisionAddress, 'article' | 'paragraph' | 'supplement'>;
};

function child(node: Element, name: string): Element | undefined {
  return elements(node).find((element) => element.tagName === name);
}

function text(node: Element | undefined): string | undefined {
  return node?.textContent?.trim() || undefined;
}

function normalizeLabel(label: string): string {
  return label.normalize('NFKC').replace(/\s/gu, '');
}

function parseAmendmentLawNumber(raw: string) {
  const normalized = normalizeLabel(raw);
  const prefix = leadingEraDate.exec(normalized);
  if (prefix?.[2]) {
    // Central Government Reform instruments prefix a promulgation date before a separate era-year number.
    const trailing = parseLawNumber(normalized.slice(prefix[0].length));
    if (trailing) {
      const date = parseLawDate(prefix[1], prefix[2], prefix[3], prefix[4])?.date;
      return { ...trailing, date };
    }
  }
  return parseLawNumber(normalized);
}

function amendmentLawNumberMatches(
  submitted: NonNullable<ReturnType<typeof parseLawNumber>>,
  target: NonNullable<ReturnType<typeof parseLawNumber>>,
): boolean {
  return (
    submitted.gregorianYear === target.gregorianYear &&
    (!submitted.era || !target.era || submitted.era === target.era) &&
    submitted.issuer === target.issuer &&
    submitted.serialKey === target.serialKey
  );
}

function stripRelationSuffix(label: string): string | undefined {
  if (!label.endsWith('関係)')) return undefined;
  let depth = 0;
  for (let i = label.length - 1; i >= 0; i--) {
    const ch = label[i];
    if (ch === ')') depth++;
    else if (ch === '(') {
      depth--;
      if (depth === 0) return i > 0 ? label.slice(0, i) : undefined;
    }
  }
  return undefined;
}

function normalizeAppendixOrdinal(label: string): string {
  return label.replace(appendixOrdinal, (match, prefix: string, ordinal: string) => {
    const numbers = ordinal.split('の').map(parseJapaneseNumber);
    return numbers.every((number) => number !== undefined && number > 0)
      ? prefix + numbers.join('の')
      : match;
  });
}

function structurePath(value: string, exact = false): string[] | undefined {
  const source = value.normalize('NFKC').replace(/[\s/／]/gu, '');
  const matches = [...source.matchAll(structureToken)];
  if (!matches.length || (exact && matches.map((match) => match[0]).join('') !== source))
    return undefined;
  const tokens = matches.map((match) => {
    const numbers = [match[1] ?? '', ...(match[3] ?? '').split('の').slice(1)].map(
      parseJapaneseNumber,
    );
    return numbers.every(Boolean) ? `${numbers.join('_')}${match[2]}` : undefined;
  });
  return tokens.every((token) => token !== undefined) ? tokens : undefined;
}

function structureLabel(label: string): string | undefined {
  const match = leadingStructureToken.exec(normalizeLabel(label));
  return match ? structurePath(match[0], true)?.[0] : undefined;
}

function compareArticle(left: string, right: string): number {
  const a = left.split('_').map(Number);
  const b = right.split('_').map(Number);
  for (let index = 0; index < Math.min(a.length, b.length); index++) {
    const delta = (a[index] ?? 0) - (b[index] ?? 0);
    if (delta !== 0) return delta;
  }
  return a.length - b.length;
}

function indexedEntry(element: Element, selector: string, ancestors: string[]): OutlineEntry {
  const kind = element.tagName;
  const title = elements(element).find((element) => /(?:Title|Label)$/u.test(element.tagName));
  const num = element.getAttribute('Num');
  const label =
    text(title) ??
    text(child(element, `${kind}Num`)) ??
    (num || undefined) ??
    defaultLabels.get(kind) ??
    kind;
  const entry = { selector, kind, label, ancestors };
  const caption = text(child(element, `${kind}Caption`));
  const amendment = element.getAttribute('AmendLawNum')?.trim();
  const articleRange = text(child(element, 'ArticleRange'));
  const deletionText =
    kind === 'Article' && text(child(child(element, 'Paragraph') ?? element, 'ParagraphSentence'));
  return {
    ...entry,
    ...(caption ? { caption } : {}),
    ...(amendment ? { amending_law_num: amendment } : {}),
    ...(articleRange ? { article_range: articleRange } : {}),
    ...(kind === 'Article' &&
    (element.getAttribute('Delete') === 'true' ||
      num?.includes(':') ||
      label.endsWith('削除') ||
      deletionText === '削除')
      ? {
          deletion_label:
            deletionText === '削除' && !label.endsWith('削除') ? `${label}${deletionText}` : label,
        }
      : {}),
  };
}

function numberedParagraphs(paragraphs: IndexedNode[]) {
  return paragraphs.flatMap((node) => {
    const number = Number(node.element.getAttribute('Num'));
    return Number.isSafeInteger(number) && number > 0 ? [{ node, number }] : [];
  });
}

function directParagraphs(node: IndexedNode) {
  return node.children.filter(({ entry }) => entry.kind === 'Paragraph');
}

function numberedItems(paragraph: IndexedNode) {
  return paragraph.children.flatMap((node) => {
    if (node.entry.kind !== 'Item') return [];
    const raw = node.element.getAttribute('Num') ?? '';
    const number: number | string = isItemBranch(raw) ? raw : Number(raw);
    return typeof number === 'string' || (Number.isSafeInteger(number) && number > 0)
      ? [{ node, number }]
      : [];
  });
}

function codePointCount(text: string): number {
  let count = 0;
  for (const _character of text) count++;
  return count;
}

function canSplit(node: IndexedNode): boolean {
  if (
    !node.children.length ||
    node.entry.kind === 'TableRow' ||
    node.entry.kind === 'TableHeaderRow'
  )
    return false;
  if (
    node.entry.kind === 'Table' &&
    node.children.some(({ entry }) => entry.kind !== 'TableHeaderRow' && entry.kind !== 'TableRow')
  )
    return false;
  for (let child = node.element.firstChild; child; child = child.nextSibling) {
    if ((child.nodeType === 3 || child.nodeType === 4) && child.nodeValue?.trim()) return false;
  }
  return !node.children.some((child) =>
    /^(?:Ruby|Rt|Sup|Sub|Line|QuoteStruct|Sentence)$/u.test(child.entry.kind),
  );
}

function* tableGroups(table: IndexedNode): Generator<IndexedNode[]> {
  const rows = table.children;
  let group: IndexedNode[] = [];
  let endExclusive = 0;
  for (const [position, row] of rows.entries()) {
    group.push(row);
    endExclusive = Math.max(endExclusive, position + 1);
    for (const cell of row.children) {
      const span = cell.element.getAttribute('rowspan');
      if (span && /^[1-9]\d*$/u.test(span))
        endExclusive = Math.max(endExclusive, position + Number(span));
    }
    if (position + 1 === Math.min(endExclusive, rows.length)) {
      yield group;
      group = [];
    }
  }
}

/** Ordered selectors and address index for one pinned law document. */
export class LawIndex {
  private readonly root: IndexedNode;
  private readonly nodes = new Map<string, IndexedNode>();
  private readonly outlineNodes: IndexedNode[] = [];
  private readonly main: OperativeScope = { articles: new Map(), ranges: [] };
  private readonly supplements: OperativeScope[] = [];
  private readonly operativeNodes: {
    node: IndexedNode;
    scope: OperativeScope;
  }[] = [];
  private readonly attachments: ReadonlyMap<string, Figure>;
  private readonly revision: string;

  constructor(body: Element, revision: string, attachments: ReadonlyMap<string, Figure>) {
    this.revision = revision;
    this.attachments = attachments;
    this.root = this.index(body, 'LawBody[1]');
    this.buildOutline();
  }

  private index(element: Element, selector: string, parent?: IndexedNode): IndexedNode {
    const ancestors = parent ? [...parent.entry.ancestors, parent.entry.selector] : [];
    const node: IndexedNode = {
      element,
      ...(parent ? { parent } : {}),
      children: [],
      entry: indexedEntry(element, selector, ancestors),
    };
    this.nodes.set(selector, node);
    const counts = new Map<string, number>();
    for (const direct of elements(element)) {
      const count = (counts.get(direct.tagName) ?? 0) + 1;
      counts.set(direct.tagName, count);
      node.children.push(this.index(direct, `${selector}/${direct.tagName}[${count}]`, node));
    }
    return node;
  }

  private buildOutline() {
    const toc = this.root.children.find((node) => node.entry.kind === 'TOC');
    const tocHeadings = new Map<string, IndexedNode[]>();
    const matched = new Set<IndexedNode>();
    const matchKey = (node: IndexedNode) => {
      const labels: string[] = [];
      for (let ancestor: IndexedNode | undefined = node; ancestor; ancestor = ancestor.parent) {
        if (headings.has(ancestor.entry.kind.replace(/^TOC/u, '')))
          labels.unshift(normalizeLabel(ancestor.entry.label));
      }
      return labels.join('/');
    };
    const gatherToc = (node: IndexedNode) => {
      if (headings.has(node.entry.kind.replace(/^TOC/u, ''))) {
        const key = matchKey(node);
        const entries = tocHeadings.get(key) ?? [];
        entries.push(node);
        tocHeadings.set(key, entries);
      }
      for (const child of node.children) gatherToc(child);
    };
    if (toc) gatherToc(toc);

    const addOperative = (node: IndexedNode, scope: OperativeScope) => {
      const { kind } = node.entry;
      this.outlineNodes.push(node);
      if (kind === 'Article') {
        const num = node.element.getAttribute('Num');
        if (!num) return;
        const [start, end] = num.split(':');
        if (start && end && node.entry.deletion_label) scope.ranges.push({ start, end, node });
        else {
          scope.articles.set(num, node);
          this.operativeNodes.push({ node, scope });
        }
      } else if (kind === 'Paragraph') {
        this.operativeNodes.push({ node, scope });
      } else if (mainContainers.has(kind) || kind === 'SupplProvision') {
        if (headings.has(kind) && scope === this.main) {
          const entries = tocHeadings.get(matchKey(node));
          if (entries?.length === 1 && entries[0]) {
            matched.add(entries[0]);
            if (entries[0].entry.article_range)
              node.entry.article_range = entries[0].entry.article_range;
          }
        }
        for (const child of node.children) {
          const childKind = child.entry.kind;
          if (
            headings.has(childKind) ||
            childKind === 'Article' ||
            childKind === 'Paragraph' ||
            appendix.test(childKind)
          )
            addOperative(child, scope);
        }
      }
    };
    let tocPosition = 0;
    for (const node of this.root.children) {
      const { kind, amending_law_num } = node.entry;
      if (node === toc) tocPosition = this.outlineNodes.length;
      else if (kind === 'MainProvision') addOperative(node, this.main);
      else if (kind === 'SupplProvision') {
        const scope: OperativeScope = {
          occurrence: this.supplements.length + 1,
          ...(amending_law_num ? { amendment: amending_law_num } : {}),
          articles: new Map(),
          ranges: [],
        };
        this.supplements.push(scope);
        addOperative(node, scope);
      } else if (kind === 'Preamble' || kind === 'EnactStatement' || appendix.test(kind))
        this.outlineNodes.push(node);
    }
    if (toc) {
      const missing: IndexedNode[] = [];
      const collect = (node: IndexedNode) => {
        if (
          !matched.has(node) &&
          /^TOC(?:Part|Chapter|Section|Subsection|Division|Article|SupplProvision)$/u.test(
            node.entry.kind,
          )
        )
          missing.push(node);
        for (const child of node.children) collect(child);
      };
      collect(toc);
      if (missing.length) this.outlineNodes.splice(tocPosition, 0, toc, ...missing);
    }
  }

  /** Entries from the body plus TOC entries that have no matching body heading. */
  outline(): OutlineEntry[] {
    return this.outlineNodes.map((node) => node.entry);
  }

  /** Yield addressable operative text units in document order, pinned to their supplement. */
  *searchableProvisions(): Generator<SearchableProvision> {
    for (const { node, scope } of this.operativeNodes) {
      const number = node.element.getAttribute('Num');
      if (node.entry.kind === 'Paragraph') {
        yield {
          element: node.element,
          selector: node.entry.selector,
          label: scope.occurrence ? '附則' : '本則',
          standaloneNumber: Number(number),
        };
        continue;
      }
      if (
        !number ||
        node.entry.deletion_label ||
        scope.articles.get(number) !== node ||
        !isProvisionNumber(number)
      )
        continue;
      const address = {
        article: number,
        ...(scope.occurrence && { supplement: scope.occurrence }),
      };
      const label = `${scope.occurrence ? '附則' : ''}${node.entry.label}`;
      const paragraphs = numberedParagraphs(directParagraphs(node));
      if (!paragraphs.length) {
        yield { element: node.element, selector: node.entry.selector, label, address };
        continue;
      }
      const caption = child(node.element, 'ArticleCaption');
      if (caption) yield { element: caption, selector: node.entry.selector, label, address };
      const seen = new Set<number>();
      for (const { node: paragraph, number } of paragraphs) {
        if (seen.has(number)) continue;
        seen.add(number);
        yield {
          element: paragraph.element,
          selector: paragraph.entry.selector,
          label,
          address: { ...address, paragraph: number },
        };
      }
    }
  }

  /**
   * Extract operative provisions and appendices in document order for revision comparison.
   * Excludes deleted articles/ranges and amending-Act supplementary provisions.
   */
  comparableUnits(): ComparableUnit[] {
    const units: ComparableUnit[] = [];
    const origSupplOrder = new Map<IndexedNode, { origIndex: number; scope: OperativeScope }>();
    let origSupplCount = 0;
    let supplSeen = 0;
    for (const node of this.root.children) {
      if (node.entry.kind !== 'SupplProvision') continue;
      const scope = this.supplements[supplSeen++];
      if (scope && !scope.amendment) {
        origSupplOrder.set(node, { origIndex: ++origSupplCount, scope });
      }
    }

    const standaloneOrdinals = new Map<string, number>();
    const appendixCounts = new Map<string, number>();

    const renderUnit = (
      element: Element,
      caption: Element | undefined,
      revision: string,
      attachments: ReadonlyMap<string, Figure>,
    ) => {
      const body = renderXml(element, revision, attachments).markdown;
      if (!caption) return body;
      const cap = renderXml(caption, revision, attachments).markdown;
      return cap && body ? `${cap}\n\n${body}` : cap || body;
    };

    const enclosingSupplement = (node: IndexedNode): IndexedNode | undefined => {
      for (let current: IndexedNode | undefined = node.parent; current; current = current.parent) {
        if (current.entry.kind === 'SupplProvision') return current;
      }
      return undefined;
    };

    for (const node of this.outlineNodes) {
      const { kind } = node.entry;
      const supplNode = enclosingSupplement(node);
      if (supplNode?.entry.amending_law_num) continue;
      const origInfo = supplNode ? origSupplOrder.get(supplNode) : undefined;
      if (supplNode && !origInfo) continue;

      const scope = origInfo ? origInfo.scope : this.main;
      const scopeKey = origInfo ? `suppl:${origInfo.origIndex}` : 'main';
      const scopePrefix = origInfo
        ? origSupplCount > 1
          ? `附則（${origInfo.origIndex}）`
          : '附則'
        : '';

      if (appendix.test(kind)) {
        const appdxScope = origInfo ? scopeKey : 'root';
        const baseKey = `appdx:${appdxScope}:${normalizeLabel(node.entry.label)}`;
        const occurrence = (appendixCounts.get(baseKey) ?? 0) + 1;
        appendixCounts.set(baseKey, occurrence);
        const key = occurrence === 1 ? baseKey : `${baseKey}#${occurrence}`;
        units.push({
          key,
          kind: 'appendix',
          label: node.entry.label,
          normalizedText: normalizeComparisonText(
            renderXml(node.element, sentinelRevision, emptyAttachments).markdown,
          ),
          render: () => '',
        });
        continue;
      }

      if (kind === 'Paragraph') {
        const rawNum = Number(node.element.getAttribute('Num'));
        const hasValidNum = Number.isSafeInteger(rawNum) && rawNum > 0;
        const ordinal = (standaloneOrdinals.get(scopeKey) ?? 0) + 1;
        standaloneOrdinals.set(scopeKey, ordinal);
        const keySuffix = hasValidNum ? String(rawNum) : `pos_${ordinal}`;
        const labelBase = origInfo ? scopePrefix : '本則';
        const paraSuffix = hasValidNum ? `第${formatParagraphNumber(rawNum)}項` : '';
        units.push({
          key: `${scopeKey}:standalone:${keySuffix}`,
          kind: 'provision',
          label: `${labelBase}${paraSuffix}`,
          normalizedText: normalizeComparisonText(
            renderXml(node.element, sentinelRevision, emptyAttachments).markdown,
          ),
          render: () => renderXml(node.element, this.revision, this.attachments).markdown,
        });
        continue;
      }

      if (kind !== 'Article') continue;
      const number = node.element.getAttribute('Num');
      if (
        !number ||
        node.entry.deletion_label ||
        scope.articles.get(number) !== node ||
        !isProvisionNumber(number)
      )
        continue;

      const baseAddress: ProvisionAddress = {
        scope: origInfo ? 'supplement' : 'main',
        article: number,
        ...(origInfo?.scope.occurrence && { supplement: origInfo.scope.occurrence }),
      };
      const articleLabel = `${scopePrefix}${node.entry.label}`;
      const paragraphs = numberedParagraphs(directParagraphs(node));
      if (!paragraphs.length) {
        units.push({
          key: `${scopeKey}:article:${number}`,
          kind: 'provision',
          label: articleLabel,
          address: baseAddress,
          normalizedText: normalizeComparisonText(
            renderXml(node.element, sentinelRevision, emptyAttachments).markdown,
          ),
          render: () => renderXml(node.element, this.revision, this.attachments).markdown,
        });
        continue;
      }

      const caption = child(node.element, 'ArticleCaption');
      const seen = new Set<number>();
      let isFirstParagraph = true;
      for (const { node: paragraph, number: paraNum } of paragraphs) {
        if (seen.has(paraNum)) continue;
        seen.add(paraNum);
        const attachedCaption = isFirstParagraph ? caption : undefined;
        isFirstParagraph = false;
        units.push({
          key: `${scopeKey}:article:${number}:p:${paraNum}`,
          kind: 'provision',
          label: `${articleLabel}第${formatParagraphNumber(paraNum)}項`,
          address: { ...baseAddress, paragraph: paraNum },
          normalizedText: normalizeComparisonText(
            renderUnit(paragraph.element, attachedCaption, sentinelRevision, emptyAttachments),
          ),
          render: () =>
            renderUnit(paragraph.element, attachedCaption, this.revision, this.attachments),
        });
      }
    }

    return units;
  }

  private selected(node: IndexedNode, suppliedDate?: string) {
    let amendingLawNum: string | undefined;
    for (let current: IndexedNode | undefined = node; current; current = current.parent) {
      if (current.entry.kind === 'SupplProvision') {
        amendingLawNum = current.entry.amending_law_num;
        break;
      }
    }
    const publishedDate =
      suppliedDate && amendingLawNum ? parseAmendmentLawNumber(amendingLawNum)?.date : undefined;
    const dateNotice =
      publishedDate && publishedDate !== suppliedDate
        ? `The supplied promulgation date is ${suppliedDate}. The selected supplement lists ${publishedDate}.`
        : undefined;
    return { kind: 'found' as const, node, amendingLawNum, dateNotice };
  }

  /** Resolve a Japanese part label or the XML selector returned by this revision. */
  select(
    part: string,
  ):
    | { kind: 'invalid' }
    | { kind: 'miss'; candidates: string[] }
    | ReturnType<LawIndex['selected']> {
    if (canonicalSelector.test(part)) {
      const node = this.nodes.get(part);
      return node ? this.selected(node) : { kind: 'miss', candidates: [] };
    }
    const label = normalizeLabel(part);
    if (label === '全部') return this.selected(this.root);
    const rootKind = rootPartKinds.get(label);
    const path = structurePath(part, true);
    const ordinal = normalizeAppendixOrdinal(label);
    const submittedLawNumber = parseAmendmentLawNumber(label);
    const candidates = rootKind ? this.root.children : this.outlineNodes;
    let matches = candidates.filter((node) => {
      if (rootKind) return node.entry.kind === rootKind;
      if (path) {
        if (!headings.has(node.entry.kind)) return false;
        const actual = [
          node,
          ...node.entry.ancestors.toReversed().map((selector) => this.nodes.get(selector)),
        ]
          .flatMap((element) => {
            const label =
              element && headings.has(element.entry.kind)
                ? structureLabel(element.entry.label)
                : undefined;
            return label ? [label] : [];
          })
          .reverse();
        return actual.slice(-path.length).join('/') === path.join('/');
      }
      if (label === '附則')
        return node.entry.kind === 'SupplProvision' && !node.entry.amending_law_num;
      if (node.entry.kind === 'SupplProvision' && node.entry.amending_law_num) {
        if (normalizeLabel(node.entry.amending_law_num) === label) return true;
        if (submittedLawNumber) {
          const target = parseAmendmentLawNumber(node.entry.amending_law_num);
          if (target && amendmentLawNumberMatches(submittedLawNumber, target)) return true;
        }
      }
      const candidateLabel = normalizeLabel(node.entry.label);
      if (appendix.test(node.entry.kind))
        return normalizeAppendixOrdinal(candidateLabel) === ordinal;
      return (
        (headings.has(node.entry.kind) || node.entry.kind === 'SupplProvision') &&
        candidateLabel === label
      );
    });
    if (!matches.length && !rootKind && !path && !label.includes('(')) {
      matches = candidates.filter((node) => {
        if (!appendix.test(node.entry.kind)) return false;
        const stripped = stripRelationSuffix(normalizeLabel(node.entry.label));
        return stripped !== undefined && normalizeAppendixOrdinal(stripped) === ordinal;
      });
    }
    if (
      !matches.length &&
      !rootKind &&
      !path &&
      !recognizedLabel.test(label) &&
      !submittedLawNumber
    )
      return { kind: 'invalid' };
    return matches.length === 1 && matches[0]
      ? this.selected(matches[0], submittedLawNumber?.date)
      : { kind: 'miss', candidates: matches.map((node) => node.entry.selector) };
  }

  /** Locate a provision within the operative text, including an explicit deletion range. */
  locate(address: ProvisionAddress) {
    const scopes =
      address.scope === 'main'
        ? [this.main]
        : address.supplement === undefined
          ? this.supplements.filter((scope) => !scope.amendment)
          : this.supplements.filter((scope) => scope.occurrence === address.supplement);
    const matches: { node: IndexedNode; address: ProvisionAddress }[] = [];
    let needsParagraph = false;
    for (const scope of scopes) {
      const node =
        scope.articles.get(address.article) ??
        scope.ranges.find(
          ({ start, end }) =>
            compareArticle(start, address.article) <= 0 &&
            compareArticle(address.article, end) <= 0,
        )?.node;
      if (!node) continue;
      const scopedAddress = scope.occurrence
        ? { ...address, supplement: scope.occurrence }
        : address;
      if (
        node.entry.deletion_label ||
        (address.paragraph === undefined && address.item === undefined)
      ) {
        matches.push({ node, address: scopedAddress });
        continue;
      }
      const paragraphs = directParagraphs(node);
      if (address.paragraph === undefined && paragraphs.length > 1) {
        needsParagraph = true;
        continue;
      }
      const number = address.paragraph ?? 1;
      const paragraph = numberedParagraphs(paragraphs).find(
        (candidate) => candidate.number === number,
      )?.node;
      if (!paragraph) continue;
      const target =
        address.item === undefined
          ? paragraph
          : numberedItems(paragraph).find((candidate) => candidate.number === address.item)?.node;
      if (target) matches.push({ node: target, address: { ...scopedAddress, paragraph: number } });
    }
    return { matches, needsParagraph };
  }

  /** Render one result and identify smaller complete addresses for a long provision. */
  renderProvision(node: IndexedNode, address: ProvisionAddress) {
    const rendered = renderXml(node.element, this.revision, this.attachments);
    if (codePointCount(rendered.markdown) <= characterBudget || address.item !== undefined)
      return { ...rendered, children: [] };
    const { article, paragraph, supplement } = address;
    const numbered =
      paragraph === undefined ? numberedParagraphs(directParagraphs(node)) : numberedItems(node);
    // A repeated XML number cannot reopen both children. Preserve the complete parent text instead.
    if (new Set(numbered.map(({ number }) => number)).size !== numbered.length)
      return { ...rendered, children: [] };
    const children = numbered.map(({ node: child, number }) => ({
      selector: child.entry.selector,
      label: child.entry.label,
      address: {
        article,
        ...(supplement && { supplement }),
        ...(paragraph === undefined ? { paragraph: Number(number) } : { paragraph, item: number }),
      },
      character_count: codePointCount(
        renderXml(child.element, this.revision, this.attachments).markdown,
      ),
    }));
    return { ...rendered, children };
  }

  /** Expand large text at structural boundaries while preserving leaf text and figures. */
  textUnits(node: IndexedNode, includeAmendments: boolean, offset: number, limit: number) {
    const units: (ReturnType<typeof renderXml> & {
      selector: string;
      kind: string;
      label: string;
    })[] = [];
    let total = 0;
    const omit = (element: Element) =>
      node === this.root &&
      !includeAmendments &&
      element.tagName === 'SupplProvision' &&
      element.parentNode === this.root.element &&
      !!element.getAttribute('AmendLawNum')?.trim();
    const onPage = () => total >= offset && units.length < limit;
    const append = (current: IndexedNode, rendered: ReturnType<typeof renderXml>) => {
      const { selector, kind, label } = current.entry;
      units.push({ selector, kind, label, ...rendered });
    };
    const visitTable = (table: IndexedNode, selectedRow?: IndexedNode) => {
      const headers = table.children.filter(({ entry }) => entry.kind === 'TableHeaderRow');
      for (const group of tableGroups(table)) {
        if (selectedRow && !group.includes(selectedRow)) continue;
        const [first] = group;
        if (!first) continue;
        if (onPage()) {
          const context = first.entry.kind === 'TableRow' ? headers : [];
          const tableRows = [...context, ...group].map(({ element }) => element);
          append(
            selectedRow ?? first,
            renderXml(table.element, this.revision, this.attachments, { tableRows }),
          );
        }
        total++;
        if (selectedRow) break;
      }
    };
    const visit = (current: IndexedNode) => {
      if (omit(current.element)) return;
      const rendered = renderXml(current.element, this.revision, this.attachments, { omit });
      if (codePointCount(rendered.markdown) > characterBudget && canSplit(current)) {
        if (current.entry.kind === 'Table') visitTable(current);
        else for (const child of current.children) visit(child);
      } else if (rendered.markdown) {
        if (onPage()) append(current, rendered);
        total++;
      }
    };
    if (node.entry.kind === 'TableRow' && node.parent?.entry.kind === 'Table')
      visitTable(node.parent, node);
    else visit(node);
    return { units, total };
  }
}
