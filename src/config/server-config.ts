/**
 * @fileoverview Operator policy for oversized page requests.
 * @module config/server-config
 */
import { z } from '@cyanheads/mcp-ts-core';
import { parseEnvConfig } from '@cyanheads/mcp-ts-core/config';

const schema = z.object({ clampLimits: z.stringbool().default(true) });
let config: z.infer<typeof schema> | undefined;

/** Validate before the transport starts, so invalid settings fail startup. */
export function loadServerConfig() {
  config = parseEnvConfig(schema, { clampLimits: 'JPLAW_CLAMP_LIMITS' });
}

/** Tool registration inspects field metadata before setup loads the operator's settings. */
export function clampLimits() {
  return config?.clampLimits ?? true;
}
