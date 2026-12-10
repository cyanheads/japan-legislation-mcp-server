/**
 * @fileoverview Priority decisions for the in-process history cache.
 * @module tests/catalog/history-refresh-admission.test
 */

import { expect, it } from 'vitest';
import { historyRefreshAdmission } from '@/services/catalog/history-refresh-admission.js';

it('admits a cold optional refresh when capacity is free', () => {
  expect(historyRefreshAdmission(new Map(), 1, 'optional')).toEqual({ status: 'admit' });
});

it('lets required work replace only a refresh with no required readers', () => {
  const existing = { requiredWaiters: 0 };
  const active = new Map([['existing', existing]]);

  expect(historyRefreshAdmission(active, 1, 'optional')).toEqual({ status: 'defer' });
  expect(historyRefreshAdmission(active, 1, 'required')).toEqual({
    status: 'replace',
    lawId: 'existing',
    refresh: existing,
  });

  existing.requiredWaiters += 1;
  expect(historyRefreshAdmission(active, 1, 'required')).toEqual({ status: 'defer' });
});
