/**
 * @fileoverview Fixed-origin JSON transport for the e-Gov Law API.
 * @module services/egov/egov-client
 */

import { z } from '@cyanheads/mcp-ts-core';
import { config } from '@cyanheads/mcp-ts-core/config';
import {
  invalidParams,
  JsonRpcErrorCode,
  McpError,
  serializationError,
  serviceUnavailable,
  timeout,
} from '@cyanheads/mcp-ts-core/errors';
import {
  httpErrorFromResponse,
  requestContextService,
  withRetry,
} from '@cyanheads/mcp-ts-core/utils';

const baseUrl = 'https://laws.e-gov.go.jp/api/2/';
const maxConcurrency = 2;
const attemptTimeoutMs = 27_000;
const totalDeadlineMs = 47_000;
const maxErrorEnvelopeBytes = 16_384;
const retryableStatuses: ReadonlySet<number> = new Set([408, 429, 500, 502, 503, 504]);
const errorEnvelope = z.object({ code: z.string().regex(/^\d{6}$/), message: z.string() });
const endpointPattern =
  /^(?:laws|keyword|(?:law_revisions|law_data)\/[0-9A-Z]{15}(?:_[0-9]{8}_[0-9A-Z]{15})?)$/;
const rejectedQueryRecovery =
  'Call jplaw_list_reference with topic upstream_errors to check the reported code.';
const repositoryUrl = 'https://github.com/cyanheads/japan-legislation-mcp-server';

/** `name/version (+repo)` from the package metadata the framework config reads. A product token cannot carry the npm scope. */
function userAgent(): string {
  return `${config.pkg.name.replace(/^@[^/]+\//, '')}/${config.pkg.version} (+${repositoryUrl})`;
}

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

/** Read the complete envelope within the byte budget. A prefix cannot identify a domain error. */
async function readErrorEnvelope(response: Response): Promise<string> {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let sizeBytes = 0;
  let text = '';
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) return text + decoder.decode();
      sizeBytes += chunk.value.byteLength;
      if (sizeBytes > maxErrorEnvelopeBytes) {
        await reader.cancel();
        throw serializationError('e-Gov returned an oversized error envelope.');
      }
      text += decoder.decode(chunk.value, { stream: true });
    }
  } finally {
    reader.releaseLock();
  }
}

function interpretErrorEnvelope(body: string, status: number, endpoint: string): never {
  const parsed = errorEnvelope.safeParse(parseJson(body));
  if (!parsed.success) throw serializationError('e-Gov returned a malformed error envelope.');

  const { code } = parsed.data;
  if (
    (status === 400 && code === '400021' && endpoint.startsWith('law_data/')) ||
    (status === 404 &&
      code === '404001' &&
      (endpoint === 'keyword' || endpoint.startsWith('law_revisions/'))) ||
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
      const fetchDeadline = AbortSignal.timeout(
        Math.max(1, Math.floor(Math.min(attemptTimeoutMs, remainingMs))),
      );
      const fetchSignal = AbortSignal.any([attemptSignal, fetchDeadline]);
      try {
        fetchSignal.throwIfAborted();
        const response = await fetch(url, {
          signal: fetchSignal,
          redirect: 'error',
          headers: { accept: 'application/json', 'user-agent': userAgent() },
        });
        fetchSignal.throwIfAborted();
        if (response.status === 400 || response.status === 404) {
          const body = await readErrorEnvelope(response);
          fetchSignal.throwIfAborted();
          interpretErrorEnvelope(body, response.status, endpoint);
        }
        if (!response.ok) {
          await response.body?.cancel();
          // HTTP reason phrases are upstream text too. Keep only the status and retry hint.
          const statusResponse = new Response(null, {
            status: response.status,
            headers: response.headers,
          });
          throw await httpErrorFromResponse(statusResponse, {
            captureBody: false,
            service: operation,
          });
        }
        const body = await response.text();
        fetchSignal.throwIfAborted();
        if (
          response.headers.get('content-type')?.startsWith('text/html') ||
          /^(?:<!doctype\s+html\b|<html\b)/i.test(body.trimStart())
        ) {
          throw serviceUnavailable('e-Gov returned a non-JSON outage page.');
        }
        return parseJson(body);
      } catch (error) {
        attemptSignal.throwIfAborted();
        if (fetchDeadline.aborted) throw timeout(`${operation} timed out.`);
        if (error instanceof TypeError)
          throw serviceUnavailable(`${operation} could not be reached or read.`);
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
