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

function limitBase(cap: number) {
  return z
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
    });
}

function limitMeta(cap: number, units: string, defaultNote?: string) {
  const suffix = defaultNote ? ` ${defaultNote}` : '';
  return {
    type: 'integer' as const,
    get maximum() {
      return clampLimits() ? undefined : cap;
    },
    get description() {
      return clampLimits()
        ? `Maximum ${units} per page. Larger requests return up to ${cap} with a notice.${suffix}`
        : `Maximum ${units} per page, up to ${cap}.${suffix}`;
    },
  };
}

function clamp(requested: number, cap: number, units: string, ctx: Pick<Context, 'log'>) {
  if (requested <= cap) return { limit: requested };
  ctx.log.info('Reduced page limit', { requested, applied: cap, units });
  clamps.add(1, { units });
  return { limit: cap, notice: `Requested limit ${requested} reduced to ${cap}.` };
}

/** Accept large whole counts even beyond the safe integer range, then slice only at the cap. */
export function pageLimit(cap: number, units: string) {
  const input = limitBase(cap).default(25).meta(limitMeta(cap, units));
  return {
    input,
    apply(requested: number, ctx: Pick<Context, 'log'>) {
      return clamp(requested, cap, units, ctx);
    },
  };
}

/** Page limit whose effective default depends on another input flag. */
export function optionalPageLimit(cap: number, units: string, defaultNote: string) {
  const input = limitBase(cap)
    .optional()
    .meta(limitMeta(cap, units, defaultNote));
  return {
    input,
    apply(requested: number | undefined, defaultLimit: number, ctx: Pick<Context, 'log'>) {
      return clamp(requested ?? defaultLimit, cap, units, ctx);
    },
  };
}
