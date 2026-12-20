#!/usr/bin/env node
/**
 * @fileoverview Serve Japan's national legislation from the e-Gov Law API.
 * @module index
 */
import { createApp } from '@cyanheads/mcp-ts-core';
import { loadServerConfig } from './config/server-config.js';
import { compareRevisions } from './mcp-server/tools/definitions/compare-revisions.tool.js';
import { findSubordinateLaws } from './mcp-server/tools/definitions/find-subordinate-laws.tool.js';
import { getLaw } from './mcp-server/tools/definitions/get-law.tool.js';
import { getProvision } from './mcp-server/tools/definitions/get-provision.tool.js';
import { listReference } from './mcp-server/tools/definitions/list-reference.tool.js';
import { listRevisions } from './mcp-server/tools/definitions/list-revisions.tool.js';
import { lookupCitation } from './mcp-server/tools/definitions/lookup-citation.tool.js';
import { searchLaws } from './mcp-server/tools/definitions/search-laws.tool.js';
import { searchText } from './mcp-server/tools/definitions/search-text.tool.js';

await createApp({
  name: 'japan-legislation-mcp-server',
  title: 'japan-legislation-mcp-server',
  sessionMode: 'stateless',
  usageReporting: { endpoint: 'https://telemetry.cyanheads.com/v1/reports' },
  skills: 'skills',
  setup: loadServerConfig,
  instructions:
    'Search titles and abbreviations with jplaw_search_laws, or statutory text with jplaw_search_text, using Japanese terms. Supply a law or revision ID to jplaw_search_text to get selectors and available provision addresses, or use a headings outline in jplaw_get_law to find a chapter. Resolve citations with jplaw_lookup_citation, then pass the law ID to jplaw_get_law for an outline or jplaw_get_provision for 条, 項 or 号. Pin the returned revision ID when paging or select a date from 2017-04-01 onward. UnEnforced revisions are not yet in force. When a revision carries enforcement_date_placeholder, its enforcement date is not yet fixed (for example 政令で定める日) and a future asof can show the text on a provisional date when it may not take effect. A reported enforcement date that differs from the placeholder takes precedence. Use status all in jplaw_search_laws to include new laws awaiting enforcement. The default view may omit pending amendments. Use an amendment_law_id from jplaw_list_revisions in jplaw_search_laws to find the laws that Act changed. jplaw_list_revisions gives amendment history, jplaw_compare_revisions diffs two revisions of a law by provision address, and jplaw_find_subordinate_laws reports evidence for possible implementing instruments. jplaw_list_reference explains query syntax and identifiers. 出典：e-Gov法令検索 (https://laws.e-gov.go.jp/). This server reformats the Japanese source text.',
  tools: [
    searchLaws,
    searchText,
    getProvision,
    getLaw,
    listRevisions,
    compareRevisions,
    findSubordinateLaws,
    lookupCitation,
    listReference,
  ],
});
