/**
 * @fileoverview Page size contracts at the SDK input boundary.
 * @module tests/config/page-limit.test
 */
import { z } from '@cyanheads/mcp-ts-core';
import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, expect, it, vi } from 'vitest';
import { loadServerConfig } from '@/config/server-config.js';
import { getLaw } from '@/mcp-server/tools/definitions/get-law.tool.js';
import { searchLaws } from '@/mcp-server/tools/definitions/search-laws.tool.js';
import { searchText } from '@/mcp-server/tools/definitions/search-text.tool.js';
import { pageLimit } from '@/services/page-limit.js';

const limits = [
  [searchLaws, 1000],
  [searchText, 1000],
  [getLaw, 150],
] as const;

afterEach(() => {
  vi.unstubAllEnvs();
  loadServerConfig();
});

it.each(limits)('defaults to 25 and rejects nonpositive or fractional limits (case %#)', (tool) => {
  const field = tool.input.shape.limit;
  expect(field.parse(undefined)).toBe(25);
  expect(field.parse(1)).toBe(1);
  for (const invalid of [0, -1, 1.5, 20.000000000000004]) {
    expect(field.safeParse(invalid).success).toBe(false);
  }
});

it.each(limits)('accepts oversized integer limits for clamping (case %#)', (tool, cap) => {
  const field = tool.input.shape.limit;
  const schema = JSON.parse(JSON.stringify(z.toJSONSchema(field, { io: 'input' })));
  expect(schema).toMatchObject({ type: 'integer', minimum: 1, default: 25 });
  expect(schema).not.toHaveProperty('maximum');
  for (const value of [cap, cap + 1, 1e20]) expect(field.parse(value)).toBe(value);
});

it.each(limits)('advertises and enforces the strict maximum (case %#)', (tool, cap) => {
  vi.stubEnv('JPLAW_CLAMP_LIMITS', 'false');
  loadServerConfig();
  const field = tool.input.shape.limit;
  expect(z.toJSONSchema(field, { io: 'input' })).toMatchObject({
    type: 'integer',
    minimum: 1,
    maximum: cap,
    default: 25,
  });
  expect(field.parse(cap)).toBe(cap);
  for (const value of [0, 1.5, cap + 1, 1e20]) expect(field.safeParse(value).success).toBe(false);
});

it('names an invalid operator setting at startup', () => {
  vi.stubEnv('JPLAW_CLAMP_LIMITS', 'invalid');
  expect(loadServerConfig).toThrow(/JPLAW_CLAMP_LIMITS/);
});

it('logs exactly one reduction and leaves an exact request alone', () => {
  const ctx = createMockContext();
  const info = vi.spyOn(ctx.log, 'info');
  const policy = pageLimit(150, 'entries');
  expect(policy.apply(150, ctx)).toEqual({ limit: 150 });
  expect(policy.apply(1e20, ctx)).toEqual({
    limit: 150,
    notice: 'Requested limit 100000000000000000000 reduced to 150.',
  });
  expect(info).toHaveBeenCalledExactlyOnceWith('Reduced page limit', {
    requested: 1e20,
    applied: 150,
    units: 'entries',
  });
});
