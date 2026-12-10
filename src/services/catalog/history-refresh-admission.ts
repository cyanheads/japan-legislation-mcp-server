/**
 * @fileoverview Admission policy for bounded required and optional history refreshes.
 * @module services/catalog/history-refresh-admission
 */

/** Whether a refresh supplies required data or optional enrichment. */
export type HistoryPriority = 'required' | 'optional';

/** Admit within the bound, replacing optional-only work for required reads when necessary. */
export function historyRefreshAdmission<Refresh extends { requiredWaiters: number }>(
  active: ReadonlyMap<string, Refresh>,
  limit: number,
  priority: HistoryPriority,
) {
  if (active.size < limit) return { status: 'admit' } as const;
  if (priority === 'required') {
    for (const [lawId, refresh] of active) {
      if (refresh.requiredWaiters === 0) return { status: 'replace', lawId, refresh } as const;
    }
  }
  return { status: 'defer' } as const;
}
