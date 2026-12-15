/**
 * @fileoverview Keep the advertised limit, validation and effective page size in sync.
 * @module services/page-limit
 */
import { type Context, z } from '@cyanheads/mcp-ts-core';
import { createCounter } from '@cyanheads/mcp-ts-core/utils';
import { clampLimits } from '@/config/server-config.js';

const clamps = createCounter(
  'jplaw.limit.clamps',
  'Page requests served at the maximum',
  '{request}',
);

/** Accept large whole counts even beyond the safe integer range, then slice only at the cap. */
export function pageLimit(cap: number, units: string) {
  const input = z
    .number()
    .min(1)
    .check(({ value, issues }) => {
      if (!Number.isInteger(value)) {
        issues.push({ code: 'invalid_type', expected: 'int', input: value });
      } else if (!clampLimits() && value > cap) {
        issues.push({
          code: 'too_big',
          origin: 'number',
          maximum: cap,
          inclusive: true,
          input: value,
        });
      }
    })
    .default(25)
    .meta({
      type: 'integer',
      get maximum() {
        return clampLimits() ? undefined : cap;
      },
      get description() {
        return clampLimits()
          ? `Maximum ${units} per page. Larger requests return up to ${cap} with a notice.`
          : `Maximum ${units} per page, up to ${cap}.`;
      },
    });
  return {
    input,
    apply(requested: number, ctx: Pick<Context, 'log'>) {
      if (requested <= cap) return { limit: requested };
      ctx.log.info('Reduced page limit', { requested, applied: cap, units });
      clamps.add(1, { units });
      return { limit: cap, notice: `Requested limit ${requested} reduced to ${cap}.` };
    },
  };
}
