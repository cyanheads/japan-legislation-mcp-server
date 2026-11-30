/** Fixed-origin JSON transport for the e-Gov Law API. */

import { z } from '@cyanheads/mcp-ts-core';
import {
  invalidParams,
  JsonRpcErrorCode,
  McpError,
  serializationError,
  serviceUnavailable,
} from '@cyanheads/mcp-ts-core/errors';
import { fetchWithTimeout, requestContextService, withRetry } from '@cyanheads/mcp-ts-core/utils';

const baseUrl = 'https://laws.e-gov.go.jp/api/2/';
const maxConcurrency = 2;
const attemptTimeoutMs = 27_000;
const totalDeadlineMs = 47_000;
const retryableStatuses: ReadonlySet<number> = new Set([408, 429, 500, 502, 503, 504]);
const errorEnvelope = z.object({ code: z.string().regex(/^\d{6}$/), message: z.string() });
const endpointPattern =
  /^(?:laws|keyword|(?:law_revisions|law_data)\/[0-9A-Z]{15}(?:_[0-9]{8}_[0-9A-Z]{15})?)$/;
const rejectedQueryRecovery =
  'Call jplaw_list_reference with topic upstream_errors to check the reported code.';

/** Domain responses that callers can interpret as empty results or missing elements. */
export class EgovError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, status: number) {
    super(`e-Gov reported ${code} (HTTP ${status}).`);
    this.name = 'EgovError';
    this.code = code;
    this.status = status;
  }
}

let active = 0;
const waiting = new Set<() => void>();

/** Abortable FIFO wait for a process-wide permit. Each waiter is bounded by the request deadline. */
async function acquire(signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  if (active < maxConcurrency) {
    active += 1;
    return;
  }
  await new Promise<void>((resolve, reject) => {
    const resume = () => {
      waiting.delete(resume);
      signal.removeEventListener('abort', abort);
      resolve();
    };
    const abort = () => {
      waiting.delete(resume);
      reject(signal.reason);
    };
    waiting.add(resume);
    signal.addEventListener('abort', abort, { once: true });
  });
}

function release(): void {
  const next = waiting.values().next().value;
  if (next) next();
  else active -= 1;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw serializationError('e-Gov returned malformed JSON.');
  }
}

function interpretHttpError(error: McpError, endpoint: string): never {
  const status = error.data?.status;
  const body = error.data?.body;
  if (status !== 400 && status !== 404) throw error;
  const parsed = typeof body === 'string' ? errorEnvelope.safeParse(parseJson(body)) : undefined;
  if (!parsed?.success) throw serializationError('e-Gov returned a malformed error envelope.');

  const { code } = parsed.data;
  if (
    (status === 400 && code === '400021' && endpoint.startsWith('law_data/')) ||
    (status === 404 && code === '404001' && endpoint === 'keyword') ||
    (status === 404 && code === '404004' && /^(law_data|law_revisions)\//.test(endpoint))
  ) {
    throw new EgovError(code, status);
  }
  throw invalidParams(`e-Gov rejected the query with code ${code}.`, {
    reason: 'upstream_rejected_query',
    status,
    upstream_code: code,
    recovery: { hint: rejectedQueryRecovery },
  });
}

/** Read JSON from an admitted e-Gov endpoint. Services validate their operation's success envelope. */
export async function get(
  endpoint: string,
  params: Record<string, string | number | boolean | undefined>,
  signal: AbortSignal,
): Promise<unknown> {
  if (!endpointPattern.test(endpoint)) throw new TypeError('Unsupported e-Gov endpoint.');
  const url = new URL(endpoint, baseUrl);
  for (const [name, value] of Object.entries(params)) {
    if (value !== undefined) url.searchParams.set(name, String(value));
  }
  url.searchParams.set('response_format', 'json');
  const operation = `e-Gov ${endpoint.split('/')[0]}`;
  const context = requestContextService.createRequestContext({ operation });

  return await withRetry(
    async ({ signal: attemptSignal, remainingMs }) => {
      await acquire(attemptSignal);
      try {
        const response = await fetchWithTimeout(
          url,
          Math.min(attemptTimeoutMs, remainingMs),
          context,
          {
            signal: attemptSignal,
            redirect: 'error',
            headers: { accept: 'application/json' },
            expectedStatuses: [400, 404],
          },
        );
        let body: string;
        try {
          body = await response.text();
        } catch (error) {
          attemptSignal.throwIfAborted();
          if (error instanceof McpError) throw error;
          if (!(error instanceof TypeError)) throw error;
          throw serviceUnavailable('The e-Gov response body could not be read.', undefined, {
            cause: error,
          });
        }
        if (
          response.headers.get('content-type')?.startsWith('text/html') ||
          /^(?:<!doctype\s+html\b|<html\b)/i.test(body.trimStart())
        ) {
          throw serviceUnavailable('e-Gov returned a non-JSON outage page.');
        }
        return parseJson(body);
      } catch (error) {
        attemptSignal.throwIfAborted();
        if (error instanceof McpError) interpretHttpError(error, endpoint);
        throw error;
      } finally {
        release();
      }
    },
    {
      operation,
      context,
      signal,
      deadlineMs: totalDeadlineMs,
      maxRetries: 2,
      maxDelayMs: 5_000,
      isTransient(error) {
        if (!(error instanceof McpError) || error.data?.retryable === false) return false;
        const status = error.data?.status;
        if (typeof status === 'number') return retryableStatuses.has(status);
        return (
          error.code === JsonRpcErrorCode.Timeout ||
          error.code === JsonRpcErrorCode.ServiceUnavailable
        );
      },
    },
  );
}
