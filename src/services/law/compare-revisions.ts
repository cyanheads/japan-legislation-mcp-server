/**
 * @fileoverview Address-keyed revision comparison over two parsed LawIndex instances.
 * @module services/law/compare-revisions
 */
import type { ComparableUnit, LawIndex } from './law-index.js';
import type { ProvisionAddress } from './provision-address.js';

export type RevisionChangeStatus = 'added' | 'removed' | 'modified';

export type RevisionChange = {
  status: RevisionChangeStatus;
  address?: ProvisionAddress;
  label: string;
  before_markdown?: string;
  after_markdown?: string;
};

type RawChange = {
  status: RevisionChangeStatus;
  kind: 'provision' | 'appendix';
  address?: ProvisionAddress;
  label: string;
  before?: ComparableUnit;
  after?: ComparableUnit;
};

/**
 * Compare two revisions of one law in document order, keyed by provision address or appendix label.
 * Only renders Markdown for changes on the requested page when includeText is true.
 */
export function diffLawIndices(
  fromIndex: LawIndex,
  toIndex: LawIndex,
  {
    includeText,
    offset,
    limit,
  }: {
    includeText: boolean;
    offset: number;
    limit: number;
  },
): { changes: RevisionChange[]; total: number } {
  const fromUnits = fromIndex.comparableUnits();
  const toUnits = toIndex.comparableUnits();
  const fromMap = new Map(fromUnits.map((unit) => [unit.key, unit]));
  const toMap = new Map(toUnits.map((unit) => [unit.key, unit]));

  const all: RawChange[] = [];
  const emittedRemoved = new Set<string>();
  let fromCursor = 0;

  const flushRemovedBefore = (anchorKey?: string) => {
    while (fromCursor < fromUnits.length) {
      const candidate = fromUnits[fromCursor];
      if (!candidate) break;
      if (anchorKey !== undefined && candidate.key === anchorKey) {
        fromCursor++;
        break;
      }
      if (!toMap.has(candidate.key)) {
        if (!emittedRemoved.has(candidate.key)) {
          emittedRemoved.add(candidate.key);
          all.push({
            status: 'removed',
            kind: candidate.kind,
            ...(candidate.address && { address: candidate.address }),
            label: candidate.label,
            before: candidate,
          });
        }
        fromCursor++;
        continue;
      }
      if (anchorKey === undefined) {
        fromCursor++;
        continue;
      }
      break;
    }
  };

  for (const toUnit of toUnits) {
    const fromUnit = fromMap.get(toUnit.key);
    if (!fromUnit) {
      // Flush removed units at the current slot before emitting an added unit so replacements
      // read removed-then-added in document order.
      while (fromCursor < fromUnits.length) {
        const candidate = fromUnits[fromCursor];
        if (!candidate || toMap.has(candidate.key)) break;
        if (!emittedRemoved.has(candidate.key)) {
          emittedRemoved.add(candidate.key);
          all.push({
            status: 'removed',
            kind: candidate.kind,
            ...(candidate.address && { address: candidate.address }),
            label: candidate.label,
            before: candidate,
          });
        }
        fromCursor++;
      }
      all.push({
        status: 'added',
        kind: toUnit.kind,
        ...(toUnit.address && { address: toUnit.address }),
        label: toUnit.label,
        after: toUnit,
      });
      continue;
    }
    flushRemovedBefore(toUnit.key);
    if (fromUnit.normalizedText !== toUnit.normalizedText) {
      all.push({
        status: 'modified',
        kind: toUnit.kind,
        ...(toUnit.address && { address: toUnit.address }),
        label: toUnit.label,
        before: fromUnit,
        after: toUnit,
      });
    }
  }
  flushRemovedBefore();

  const page = all.slice(offset, offset + limit).map((item): RevisionChange => {
    const withText = includeText && item.kind === 'provision';
    return {
      status: item.status,
      ...(item.address && { address: item.address }),
      label: item.label,
      ...(withText && item.before ? { before_markdown: item.before.render() } : {}),
      ...(withText && item.after ? { after_markdown: item.after.render() } : {}),
    };
  });

  return { changes: page, total: all.length };
}
