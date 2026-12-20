# japan-legislation-mcp-server — Design

## MCP surface

| Tool | Purpose | Main inputs |
|---|---|---|
| `jplaw_get_provision` | Read one or more articles, paragraphs, or items from a single revision. | Law, provision addresses, revision or date |
| `jplaw_get_law` | Browse the law's outline or page through a selected part in document order. | Law, part, revision or date, offset, limit |
| `jplaw_search_laws` | Find laws by title, classification, number, or amendment window. | Metadata filters, sort, offset, limit |
| `jplaw_search_text` | Find Japanese terms in law bodies. | Keyword expression, classification, date, sections, offset, limit |
| `jplaw_list_revisions` | Trace enforced and not-yet-enforced revisions of one law. | Law, date and status filters, offset, limit |
| `jplaw_compare_revisions` | Compare two revisions of one law by provision address and appendix label. | `to_revision_id`, optional `from_revision_id`, `include_text`, offset, limit |
| `jplaw_find_subordinate_laws` | Find instruments with evidence linking them to a parent Act. | Act, status, offset, limit |
| `jplaw_lookup_citation` | Resolve numbered or named citations and parse attached provision addresses. | Citation batch |
| `jplaw_list_reference` | Look up Japanese law vocabulary, identifier formats, and API coverage. | Topic |

Set `readOnlyHint: true` and `idempotentHint: true` on every tool. Set `openWorldHint: true` for the eight e-Gov tools and `false` for the offline reference. The server exposes nine tools and the `japan-legislation-guide` skill resource.

## Overview

The server reads the Digital Agency's official national statute corpus over [e-Gov 法令API v2](https://laws.e-gov.go.jp/api/2/redoc/). It supports locating laws by Japanese metadata or body text, reading named provisions in a specific revision, exploring large codes and appendices, tracing the effect of amendments, and finding potential implementing instruments.

- Preserve original Japanese. Render and attribute the source as `出典：e-Gov法令検索` with [the source URL](https://laws.e-gov.go.jp/) and a statement that `japan-legislation-mcp-server` reformats the data. Include both in upstream-backed results and client instructions. [e-Gov Law Search terms](https://laws.e-gov.go.jp/terms).
- Use keyless fixed-host HTTPS GETs. Support Bun and Node over stdio and stateless Streamable HTTP. Use framework deployment configuration and authentication; the domain has no environment variables, user credentials, or persistent store.
- Cover national laws including the Constitution, Acts, orders, ordinances, and rules. Coverage includes the version in force on 2017-04-01 for laws in force at that floor, laws published later, and available future revisions. Prefectural and municipal 条例 are outside the corpus. Amending acts may appear as revision metadata and supplementary provisions even when their own texts are unavailable.
- Treat titles, aliases, notices from e-Gov, statutory text, captions and snippets as source data. Render every declared output field in both MCP result surfaces, including legal text, line breaks, figures, and empty/partial states. Use a lossless escaped representation where Markdown would change the data.

## Shared contracts

| Contract | Fields and rules |
|---|---|
| `LawIdentity` | Join stable `law_id`, published `law_num`, and `promulgation_date` from `law_info` with `law_title`, `law_types` (split compound values), `abbreviations`, Japanese `category`, `repeal_status`, `repeal_date`, and `remain_in_force` from the selected revision. Retain missing source fields as optional. For `Expire` and `LossOfEffectiveness`, label `repeal_date` as the upstream processing date. |
| `RevisionRef` | `law_revision_id`, `current_revision_status`, `updated`, and available historical title, `amendment_law_id`, `amendment_law_num`, `amendment_law_title`, `amendment_promulgate_date`, `amendment_enforcement_date`, `amendment_scheduled_enforcement_date`, `amendment_enforcement_comment`, and `enforcement_date_placeholder`. `amendment_scheduled_enforcement_date` is e-Gov's pseudo date (擬似的な施行期日), set while the enforcement date is not yet fixed (such as 政令で定める日). Mark `enforcement_date_placeholder: true` when `amendment_enforcement_date` is absent or repeats the placeholder. A different reported date is treated as fixed. Catalog rows with `metadata_notice` omit the unconfirmed status and timestamp. Revision status is relative to the present even with a historical `asof`. |
| Law selector | Exact ID, law number, title, or abbreviation. Trim outer space; normalize case for ID-shaped strings, width for numeric syntax, and numeral style only in parsed number/address tokens. No fuzzy ranking. Retain all equally exact matches. Latest-catalog resolution includes inactive laws. |
| Version selector | Optional `asof` or `law_revision_id`, mutually exclusive. Require a real ISO calendar date at or after 2017-04-01. A revision ID can identify the law when `law` is omitted; when both are supplied, the law ID must agree. Blank date controls are omitted. Revision IDs accept ASCII letters in either case and normalize to uppercase. Dates select consolidated text on that day. Omission uses e-Gov's default revision and returns its actual status. Repealed laws may serve their last text; future versions are marked `UnEnforced`, and a date can select one at e-Gov's placeholder enforcement date, marked `enforcement_date_placeholder`. |
| Resolution miss | Return `{ found: false, guidance }` for a well-formed unmatched law or revision. An ambiguous selector also returns `candidates`; direct callers use a candidate `law_id`. Distinguish invalid input from no match. |
| Lists and pages | `offset` is a nonnegative safe integer. `limit` is a positive integer, restricted to safe integers on uncapped tools. Return `count`, `next_offset` or null, and any known exact `total_count`. Echo filters and defaults. Total and offset refer to the filtered collection except for keyword search. Keep complete items and continue at the first unread position. Only suggest restarting at zero for an overshot positive total. |

The two searches, `jplaw_get_law`, and `jplaw_compare_revisions` accept oversized integer limits by default. Each reduction produces one log, one `jplaw.limit.clamps` increment and a notice with both counts, alongside any other guidance. `JPLAW_CLAMP_LIMITS=false` advertises and enforces the maxima instead. The caps keep typical large pages around a megabyte per surface, without cutting off individual items or imposing a byte limit.

For `UnEnforced` revisions with a missing date on `/law_data`, fill the missing date, comment, or placeholder mark from the exact matching revision row when available, keeping the text endpoint's `updated`. Never infer a confirmed effective date from the date component of the revision ID. A law promulgated after the queried date can be absent from both the catalog view and the text endpoint.

## Tools in detail

### `jplaw_get_provision`

| Input | Contract |
|---|---|
| `law`, `asof`, `law_revision_id` | Shared selectors. |
| `provisions` | One or more inputs in caller order. Process the first ten and return remaining inputs in `deferred` with the resolved revision ID. A Japanese address such as `第三条の二`, `第十三条第一項第一号`, or `附則第二条`; or an object with `article` (positive integer or branch string such as `4_3_2`), optional positive `paragraph` and `item` as a positive integer, a decimal string (ASCII or full-width digits), or a branch string (such as `3_2` for 第三号の二), and optional `supplement` (1-based occurrence from the selected revision's outline). An item can omit 項 for a sole first paragraph. A multi-paragraph article requires an explicit 項. An address beginning with 附則 and no explicit occurrence selects the original supplement. |

Return the resolved law, revision, requested date when given, optional law-level `upcoming_revisions`, and one outcome per processed input, preserving duplicates and order. When `/law_revisions` holds `UnEnforced` revisions ordered ahead of the served revision (sliced strictly by position before `servedIndex` in e-Gov's newest-first list, reversed to earliest-first), include them in `upcoming_revisions` with optional `amendment_law_num`, `amendment_law_title`, plain-string dates, and `enforcement_date_placeholder: true` when applicable. Both law readers omit the list when the check finds none. If history is missing, malformed, deferred, displaced, fails to load within five seconds or lacks the served revision, keep the successful read and combine a retry notice naming the law ID with any other notice. Propagate caller cancellation. Required timing lookups remain separate. `upcoming_revisions` is law-level and does not imply that a read provision changes. An outcome carries its submitted address and canonical address when parsed. Use XML `Num` components to index addresses; parse the Japanese display form separately. A suffix after 条 or prefixed before 条 resolves to the same branch when the numeric components agree. Supplement occurrences count direct `LawBody/SupplProvision` nodes in document order, even when earlier nodes are amendment supplements. Identify original supplements using the absence of a nonempty `AmendLawNum`; when multiple original supplements match an address, return candidate occurrence selectors instead of choosing one.

| Outcome | Fields |
|---|---|
| `found` | Official label, available caption, Japanese Markdown text, and figure references. |
| `deleted` | Official deletion label, including a containing range such as `第三十八条から第八十四条まで削除`. Determine from the same revision's article index. |
| `not_found` | Guidance to inspect the same revision using `jplaw_get_law` or see another revision with `jplaw_list_revisions`. |
| `outline` | For an article or paragraph with more than 12,000 Unicode code points of rendered text and directly addressable children, return its canonical part selector plus those children with labels, addresses and rendered character counts. Re-call with these addresses to read the full children. Use `jplaw_get_law` with the parent selector to read text outside child addresses and nested content. An address with no directly addressable children returns its full text. |

An invalid address yields `invalid_provision_address` (`ValidationError`) with “Call jplaw_list_reference with topic provision_addresses for valid address forms.” A well-formed address absent from the selected law yields its per-input outcome.

### `jplaw_get_law`

| Input | Contract |
|---|---|
| `law`, `asof`, `law_revision_id` | Shared selectors. |
| `view`, `outline` | By default, omitting the part returns a full outline and selecting one returns text. With `view: "outline"`, a selected part returns only its descendants. `outline: "headings"` filters out article and paragraph detail before paging. `view: "text"` without a part reads the whole law. |
| `part` | Omitted for the default outline; `全部` for the whole law; Japanese structure path (編/章/節/款/目), `本則`, `制定文`, `目次`, `前文`, `附則`, a numbered appendix label such as `別表第一`, `別表第1`, `別記様式1`, `附則別表第1`, or `附則様式1` (exact normalized-ordinal match first, then falling back to stripping a balanced trailing `（…関係）` suffix when the submitted label has no parenthesized qualifier so distinct non-relation qualifiers like `別記第十二の二（配置図）` are preserved), an amending law number in undated `amendment_law_num`, dated XML `AmendLawNum`, or Arabic/Gregorian form (such as `令和八年法律第四十五号`) resolving to matching amendment `SupplProvision` entries (returning `candidate_selectors` on duplicates and `found: false` when absent, echoing `include_amendment_suppl: true` in both `text` and `outline` views), or a canonical selector returned by an outline. Resolve Japanese labels by their parsed path or exact match; require the canonical selector when labels collide. |
| `include_amendment_suppl` | Default false for whole-law text. An explicit amendment supplement selector includes that supplement and echoes the selection. The default outline always lists amendment supplements with their amending law numbers so they stay discoverable. |
| `include_attachments` | Default false. When true on a `found: true` read, include the full law-wide `attachments` array of binary figure/file links; always report `attachments_count` and keep unit-scoped `figures` on returned text units. Omit `attachments` on `found: false` part misses. |
| `offset`, `limit` | Defaults 0 and 25. Cap at 150 whole outline entries or text units and echo the applied `selection.limit`. |

Return law, revision, optional law-level `upcoming_revisions` (same position-sliced, earliest-first, best-effort contract as `jplaw_get_provision`), selection, and `view: 'outline' | 'text'`. Outline entries in document order carry a canonical selector, kind, label, ancestor selectors, and available article range, caption, deletion label, or amending law number. Derive selectors from XML element paths with 1-based sibling occurrences within each tag and scope them to the pinned revision. Use the same selectors for outline entries, text units and provision overflow. Use TOC ranges as metadata for matching body headings; provide real body targets even for laws without a TOC, and keep unmatched TOC entries under the TOC with their own selectors. Include every main-provision article, preamble when present, original and amendment supplements, and all appended material (tables, forms, notes, figures and other schema-supported appendices). Include standalone enactment statements in whole-law text. Add revision-specific attachment and XML/JSON/HTML/RTF/DOCX download URLs following the [API spec](https://laws.e-gov.go.jp/api/2/swagger-ui/lawapi-v2.yaml).

For a selected amendment supplement or descendant, return the published `selection.amending_law_num`. A supplied date never breaks a tie. If the supplied and published promulgation dates both parse but conflict, report both in `notice`. In double-era labels, the leading date identifies promulgation and the trailing year belongs to the instrument.

For text, expand a container into document-ordered whole units (its headings and standalone prose, whole articles, or appendix table rows and captions as appropriate). Group inline markup with its containing unit. Use the selected part as one unit when it fits 12,000 Unicode code points; expand over-size composites at structural boundaries until the caller can retrieve each unit via paging. Preserve intervening prose, child order, table relationships and figures. A leaf is always whole. Every page returns unit selectors and Markdown plus relevant figure references. Emit pinned `law_revision_id` and the observed `updated` so clients can verify that consecutive pages came from the same source version; the original XML is also available from the revision's download URL. An offset beyond a positive total returns that total and advice to restart at zero. For an empty outline suggest text, plus a full outline if only headings were requested. Empty text carries neither suggestion.

An invalid selector yields `invalid_part` (`ValidationError`) with “Call jplaw_get_law without part to get the available selectors.” A well-formed but missing or ambiguous part returns `found: false`, guidance, and candidate selectors if applicable.

### `jplaw_search_laws`

| Input | Mapping |
|---|---|
| `title` | Substring of the published title or any abbreviation. Compare full-width and half-width ASCII alike and fold ASCII letter case. Preserve original text in results. |
| `amendment_law_id` | Query the e-Gov catalog for the revisions introduced by this Act. Blank and whitespace-only values normalize to unset. Validate 15 ASCII letters/digits before uppercasing. The all-zero placeholder yields `no_amending_law` before any request. Keep the suffix in revision IDs but omit it from normalized amendment fields. Forward an explicit `asof` and leave an omitted date absent. |
| `law_types`, `categories` | Law types from reference, including exact composite types; category codes 001–050 map to upstream Japanese categories. |
| `law_num_era`, `law_num_year` | Era and era year in normalized law-number metadata. |
| `promulgation_from`, `promulgation_to` | Inclusive law promulgation dates. |
| `status` | `in_force` (default), `all`, or a specific non-None repeal status. Both law and subordinate searches require `repeal_status=None` for `in_force`. Exclude dates after `asof` or today in Japan, preferring the reported enforcement date to a placeholder. Keep undated records under the repeal filter. |
| `amendment_promulgation_from/to`, `amendment_enforcement_from/to` | Inclusive window on the listed revision by date dimension. For enforcement, use the reported date, or e-Gov's placeholder when the reported date is absent; a date not yet fixed matches at its placeholder and carries `enforcement_date_placeholder`. A comment or missing date cannot match. |
| `asof` | Select the historical or future metadata view from `/laws`. |
| `sort` | `law_number` (default, ascending era, numeric era year, law-number type, numeric serial), `promulgated` (newest first), `amended` (newest promulgated amendment first). Sort locally with law ID as final tie-break. Missing sort values sort last. |
| `offset`, `limit` | Defaults 0 and 25. Cap at 1,000 laws. |

Return `LawIdentity`, Arabic-form law number and Gregorian law-number year when derivable, matched revision with amendment metadata, current revision ID when available, applied query, page metadata, and catalog fetch time. A law appears once. Amendment date filters inspect the revision listed in the selected metadata view. An amending Act ID selects the affected revisions even when other amendments have since superseded them. Report a same-law `current_law_revision_id` only for a confirmed `CurrentEnforced` pointer or, outside amendment searches, a terminal `Repeal` pointer. Warn about `PreviousEnforced` rows on returned default pages of law search, cross-law text search and subordinate search. A dated view or an amendment match can select superseded text by design. Use `jplaw_list_revisions` for all stages.

Whenever `amendment_law_id`, `amendment_enforcement_from`, or `amendment_enforcement_to` is set without `asof`, explain that the default view may omit pending amendments while including new instruments awaiting enforcement. Set `asof` on or after the expected date. On empty results, that `asof` notice replaces “Try jplaw_search_laws with status all or fewer filters.” (still noting `status all` when `status !== 'all'`), alongside “Check the spelling of the title or abbreviation in jplaw_search_laws.” and “Try jplaw_search_text for words in the body.” An offset past a positive total preserves the total and advises offset 0. Inverted dates yield `invalid_date_range` (`ValidationError`), “Call jplaw_search_laws with each from date on or before its to date.”

### `jplaw_search_text`

Supply `law` or `law_revision_id` to search literal terms inside one revision. All whitespace-separated terms must occur in one search unit. Fold ASCII width and letter case (`foldLawName`, 1:1 on UTF-16 code units) on both terms and text when matching and highlighting while slicing excerpts from the law's published text. Include nested items, inline tables and lists in paragraph text. Include each paragraph’s heading in that paragraph’s search unit, including standalone main and supplementary paragraphs. Article captions remain separate matches. Every match carries a revision-relative selector and Unicode code-point highlight ranges. A match with a provision coordinate also carries `address`. Use the selector in `jplaw_get_law` to reopen standalone paragraphs. Pin `scoped.revision.law_revision_id` for paging and provision reads. Unresolved laws carry guidance and any exact candidates. Recommend restarting at offset zero for an exhausted scoped page only when the revision has matches.

Without a law selector the tool uses the e-Gov keyword endpoint, which is width- and case-sensitive for ASCII letters and digits. On a completed zero-hit cross-law query whose `keyword` contains ASCII or full-width ASCII alphanumerics, append a notice advising OR-joining width/case variants (`|`) or scoping with `law`.

| Input | Mapping |
|---|---|
| `keyword` | Japanese e-Gov expression with plain term, AND/OR/NOT or `*` and `?` wildcards. Validate the documented incompatible forms. |
| `law_types`, `categories`, `asof` | `law_type`, `category_cd`, `asof`. |
| `sections` | Optional allowlist of upstream `position` values: `mainprovision`, `supplprovision`, `amendsupplprovision`, `caption`, `enactstatement`, `relatedarticlenum`. Preserve other upstream position strings when the filter is omitted. |
| `offset`, `limit` | Defaults 0 and 25. Cap at 1,000 snippets or scoped matches. For cross-law searches, offsets count positions before local filtering. |

Across laws, group adjacent snippets by law and revision. Law-ID order holds within each upstream page and can restart across pages. Include law, revision, original position, plain excerpt, half-open highlight ranges by Unicode code point, upstream preview character count, and whether further local clipping occurred. Set a fixed markup tag for matching, decode it as data, and never render upstream HTML. Request sufficient preview space with `sentence_text_size` (e.g. 1000, which includes highlight tags); avoid `sentences_limit`, which can omit matches within a page. Return up to 240 code points centered on the first highlight (start of preview when no highlight is present); clip ranges to the returned excerpt. e-Gov can clip its preview before returning it, without reporting full sentence length. Label the result as a search preview on both surfaces. Position conveys a section; the API has no reliable article locator. Route to `jplaw_get_law` and then `jplaw_get_provision` for full text.

Reject non-advancing upstream offsets. Without a local filter, request at most the unfilled snippet count. e-Gov groups previews after slicing, so a position inside a grouped page cannot serve as a raw continuation. For a section or compound law-type filter, replay from the start of the 1,000-position window containing the offset. Follow short upstream continuations within the window, requesting at most its remaining capacity. Skip grouped positions before the requested offset, then filter. Continue at the first unread position, even on timeout. Echo `upstream_total_count` when reported and never represent it as a filtered total. Treat HTTP 404 with code `404001` as exhausted (observed for zero hits and a past-end offset); infer total zero only at offset zero. When the shared request deadline would prevent another fetch, return an explicitly incomplete page with the next unread position and a notice. Zero snippets with continuation means scanning can continue; with exhausted continuation, suggest removing section or law filters, using Japanese terms, or using `jplaw_search_laws` for titles. An e-Gov HTTP 400 with code `400019` yields `upstream_rejected_query`. Locally detected incompatible syntax yields `invalid_keyword_syntax` (`ValidationError`), “Call jplaw_list_reference with topic keyword_syntax before retrying jplaw_search_text.”

### `jplaw_list_revisions`

| Input | Mapping |
|---|---|
| `law` | Current-catalog law selector resolved to exact law ID. |
| `amendment_law_id` | Same normalization and placeholder rejection as law search. Match the amendment ID in each loaded history row before paging and echo the normalized filter. |
| `enforcement_from/to`, `promulgation_from/to`, `statuses` | Inclusive date windows and revision status filter over the rows from `/law_revisions`. Match the reported enforcement date, or e-Gov's placeholder on `UnEnforced` rows when the reported date is absent; a date comment alone cannot satisfy a date filter. |
| `offset`, `limit` | Defaults 0 and 25, newest first in upstream history order. |

Return law, `RevisionRef` rows, filters, page, and coverage floor. Explain that a baseline revision may bear an earlier date and that a later-promulgated law begins with its first available revision. An empty filter result suggests calling `jplaw_list_revisions` with fewer filters. Inverted dates yield `invalid_date_range` (`ValidationError`), “Call jplaw_list_revisions with each from date on or before its to date.”

### `jplaw_compare_revisions`

| Input | Mapping |
|---|---|
| `to_revision_id`, `from_revision_id`, `law` | `to_revision_id` is required (ASCII letters case-normalized to uppercase). `from_revision_id` defaults to the immediate predecessor in `/law_revisions`. Optional `law` must resolve to the same law ID as the revision ID(s); conflicts fail with `conflicting_revision` before fetching law XML. |
| `include_text` | Default false. When true, attach rendered `before_markdown` and/or `after_markdown` only for changed provisions on the returned page; never attach Markdown for changed appendices. |
| `offset`, `limit` | Default offset 0; dynamic default limit 25 when `include_text` is false and 10 when `include_text` is true; cap at 100 (clamped by default under `JPLAW_CLAMP_LIMITS`). |

Fetch both revisions in parallel under a shared 47-second deadline (aborting the sibling leg on failure or timeout); short-circuit identical revision IDs to a single document fetch with zero changes. Key comparable units by provision address (main provisions and original-supplement provisions keyed by original-supplement ordinal, plus standalone paragraphs and non-amendment appendices), excluding amending-Act `SupplProvision` blocks and deleted articles/ranges. Compare normalized text rendered with a sentinel revision ID so identical figures with revision-specific URLs do not produce false positives, and emit `removed`, `added`, and `modified` entries in document order (`removed` before `added` at a replacement slot). Return `found: false` with guidance when the revision is missing or `to_revision_id` is the earliest revision with no predecessor; fail retryably with `comparison_timeout` (no partial changes) if the shared deadline expires.

### `jplaw_find_subordinate_laws`

| Input | Mapping |
|---|---|
| `law` | Resolve an Act by the shared selector, then use its published law number and exact title/abbreviation stems. |
| `status` | `in_force` by default or `all`. |
| `offset`, `limit` | Defaults 0 and 25. Count unique laws. |

Union eligible cabinet orders, ministerial ordinances, and rules whose 制定文 hit cites the exact canonical Act number, and catalog laws extending an Act's exact title/alias with an implementing suffix (施行令, 施行規則 or 施行細則). Query the exact published number via `/keyword` with eligible law types and select `enactstatement` hits; test the number on the upstream preview before local clipping. Join by law ID and apply status from the catalog. Deduplicate laws and statements, sort by law ID, and return law and revision plus evidence signals `enactment_statement` and/or `title_extension`, matched title/abbreviation where relevant, and any excerpt with the search-text provenance fields. Retain the keyword result's revision ID on each statement if it differs from the catalog revision. Body-only citations do not qualify. Phrase the results as evidence, since a 制定文 can cite a law in passing and e-Gov exposes no parent relationship.

If the search cannot exhaust its upstream pages within the deadline, return a typed timeout for this union so pagination cannot silently skip evidence. Omit the evidence notice when the parent is unresolved. When a positive total is exhausted, direct the caller to offset zero. For no candidates suggest `jplaw_search_text` with the law number for citations in other sections. A resolved non-Act yields `not_an_act` (`ValidationError`), “Call jplaw_search_laws with law_types Act to find the parent Act.”

### `jplaw_lookup_citation`

| Input | Mapping |
|---|---|
| `citations` | One or more strings. Resolve 25 per call and return remaining strings in `deferred` with a continuation notice. Preserve the submitted string for each result, in input order. |

Preserve exact title and alias matches first, then try width- and case-folded ASCII for whole-string title and alias matching. Resolve the entire string first so a published title containing ordinal text or parenthesized qualifiers (such as `人事院規則二―一五（…）`) is preserved. Where necessary, parse a trailing Japanese address (optionally followed by sub-item markers after `号` and/or clause qualifiers such as `ただし書`, `本文`, `前段`, `各号`) and resolve the remaining law selector, returning the enclosing `条`/`項`/`号` in `provision` and the trimmed suffix in optional `qualifier` (including on `ambiguous` matches). If the law selector does not match directly, split a trailing parenthesized law number (`法律名（法令番号）`, full-width or ASCII parens, strictly linear scan) and resolve the inner law number (falling back to amending-Act confirmation when appropriate): when the outer title matches the resolved law's current title or abbreviation, return `found: true`; when the outer title resolves to a different law (including an ambiguous title whose candidates exclude the numbered law), return `found: false` naming both laws; when the outer title matches no current catalog law (such as a former title of a renamed law), resolve by the law number and attach a `notice` naming the current title. Accept canonical kanji, positional or digit-by-digit kanji, Arabic digits including full-width, named era and era year including 元年, and Gregorian law-number years. Compare Gregorian years using catalog law-number metadata; retain ambiguity across eras or issuers. For dated amendment notations such as `令和元年五月一日法律第一号`, parse the era date with its transition-day boundaries and compare it against the candidate instrument's promulgation date. A year-only citation can match either era in a transition year. Use full exact issuer names where supplied and preserve all candidates when the issuer is missing. Case-normalize ID-shaped strings.

After an exact whole Act ID misses in revision history, check that ID directly with the same bounded amendment probe used for Act numbers. Share its result across ID and number citations in the batch. Reuse completed confirmations even after the probe budget expires. If a citation’s ID history is unavailable, malformed, throttled or times out, return retry guidance for that citation without probing for an amendment. Preserve the other results. A rejected required query, catalog failure or caller cancellation still fails the call.

When a whole-citation Act number (`法律`) matches no catalog law, derive candidate IDs across e-Gov's three bill-origin codes (`0000000`, `1000000`, `0100000`) per matching era and confirm with `/api/2/laws` (`asof=9999-12-31`, `limit=1`), verifying exact `amendment_law_id` and cited promulgation date when present. Start the shared 15-second amendment budget lazily on the first actual uncached probe (never during a cold catalog load) and allow five seconds per probe. Distinguish `{ status: 'budget_exceeded' }` (budget already expired before sending a probe) from `{ status: 'failed' }` (a probe was sent and failed/timed out) so retry guidance blames e-Gov only when an actual request failed. Treat missing evidence, mismatched IDs, failed probes or an expired budget before a required check as unavailable and advise a retry. Never guess uniqueness across eras. Propagate caller cancellation. A valid empty response, a contradicted date or two confirmed eras yield a plain miss. A unique match returns `found: false` with `amending_act` and any published number and title.

Return per item `found` with law identity, matched form, optional parsed provision ready for `jplaw_get_provision`, and optional `qualifier`; `ambiguous` with all candidates; or `found: false` with optional `amending_act` or guidance for unparseable or absent citations. Citation parsing confirms a law and address grammar; use the provision tool to establish whether that address exists in the intended revision. For a miss suggest `jplaw_search_laws` for title fragments and `jplaw_list_reference` with topic `law_numbers` for syntax.

### `jplaw_list_reference`

Accept optional `topic` from `law_types`, `categories`, `law_numbers`, `identifiers`, `provision_addresses`, `keyword_syntax`, `coverage`, `upstream_errors`. Return supported topics and short descriptions on omission; a selected topic returns its vocabulary, Japanese labels, syntax and recovery calls. Use shared constants for all 50 category codes from the official spec, accepted law types (including the three observed Potsdam composites), the law-number type codes, era offsets and transition dates, and status vocabularies. Explain the exact 15-character ID including `321CONSTITUTION`, the three revision ID components, nested branch addresses, deleted ranges, source scope and revision floor. If corpus counts are shown, label them with the observation date. Cite [the upstream OpenAPI spec](https://laws.e-gov.go.jp/api/2/swagger-ui/lawapi-v2.yaml); reference is static and testable offline.

### Shared errors

| Reason | Code | When | Recovery |
|---|---|---|---|
| `asof_before_coverage` | `ValidationError` | Date precedes 2017-04-01. Applies to both text reads and both searches. | Call jplaw_list_reference with topic coverage for the earliest supported date. |
| `missing_law` | `ValidationError` | Neither `law` nor `law_revision_id` was sent. Applies to both text reads. | Call the same tool again with law (a law ID, number, title, or abbreviation) or a law_revision_id. |
| `conflicting_revision` | `ValidationError` | Both version selectors were sent, or resolved law ID conflicts with revision ID. Applies to law and provision reads, revision-scoped search, and revision comparison. | Call jplaw_list_revisions for the law and use one returned revision ID. |
| `upstream_rejected_query` | `InvalidParams` | e-Gov rejects an otherwise valid query after recognized domain responses are handled. | Call jplaw_list_reference with topic upstream_errors to check the reported code. |

Interpret HTTP 404/`404004` as an identifier lookup miss when reading a law or its revisions. HTTP 404/`404001` indicates a missing revision history on `law_revisions/` and an exhausted page on `keyword`. Treat `400021` as an element miss, checking deletion before declaring a provision absent. Classify unexpected envelopes after inspecting HTTP status and the upstream code, with framework codes for throttling, transient outage, timeout, cancellation, and serialization. Propagate source failures except for the per-citation and optional history checks described above.

## Services and boundaries

| Module | Interface and ownership |
|---|---|
| `src/services/egov/egov-client.ts` | `get(endpoint, params, signal): Promise<unknown>` for the validated e-Gov endpoint union with typed parameter allowlists supplied by each operation. Centralizes URL building, retries, pacing/concurrency, JSON envelope reading, and HTTP/error classification. Keep this independent of tool schemas and law XML. Endpoint-facing services validate their own response bodies once. Attachment and download links are constructed locally for the known public host. |
| `src/services/egov/types.ts` | Runtime contracts and inferred identity/revision types, shared e-Gov envelope schemas for law and revision metadata, normalization at the service boundary. Any joining by law or revision ID uses exact matches. |
| `src/services/catalog/catalog-service.ts` | `snapshot(asof, signal)` returns validated normalized rows and fetched timestamp; `resolve(selector, signal)` returns exact matched law or miss/ambiguity; `revisions(lawId, signal)` returns complete normalized history or miss. Metadata filtering/sorting and citation parsing live alongside catalog code. The law and keyword lanes can depend on this interface immediately. |
| `src/services/law/law-service.ts` | `document(lawId, version, signal)` returns resolved identity/revision, ordered XML index, and attachment descriptors; `provision(document, address)` and `part(document, selection)` are pure indexed operations. Address parse/format lives alongside the XML index and is shared with citation tools. |
| `src/services/keyword/scoped-search.ts` | Search revision text with literal terms and return selectors, any available coordinates, and excerpt-relative highlights. |
| `src/services/keyword/keyword-service.ts` | `page(query, offset, limit, signal)` returns normalized law/revision groups or flattened hits with actual upstream next offset and total; `scan(query, sections, offset, count, signal)` fills or explicitly continues a filtered page. Subordinate search consumes this scanner and catalog snapshot; neither service depends on the subordinate tool. |

Wire dependencies once in `createApp()` setup; handlers translate validated input and call these boundaries. Each tool declares its own applicable error contracts. Use fixed-origin GET with redirects disabled, the server's own `User-Agent` (`japan-legislation-mcp-server/<version> (+repository URL)`, no contact address), and an attempt timeout through body consumption, wrapped in `withRetry`; propagate caller cancellation through fetch and retry/queue waits. Validate complete HTTP 400/404 error envelopes up to 16 KiB, and use `httpErrorFromResponse` without body capture for other failures. Retry only transient network/timeout, 408, 429 and eligible 5xx failures; honor bounded Retry-After. Use a total deadline under 50 seconds and at most two concurrent requests per process. Use a shared request deadline across multi-call scans. HTML outage pages are transient; malformed complete JSON/XML is a serialization failure. The spec provides no rate limit; the concurrency bound limits simultaneous upstream work.

Fetch a complete snapshot in law-ID order, 1,000 laws at a time, with one 47-second deadline for the full refresh including exact-ID checks. Larger historical pages can lack status and timestamp metadata. Follow `next_offset` until omitted or null. Reject non-advancing cursors, duplicates and inconsistent counts before caching. If revision status, update timestamp and repeal status are all explicitly null, confirm the law and revision with an exact-ID read under the same filters and deadline. Keep a confirmed sparse catalog row with `revision.metadata_notice`, no invented values and no current pointer. Other malformed rows or unconfirmed identities fail the load. History, keyword and law text still require complete revision metadata. Retain the latest snapshot in memory for two hours. Share refresh work per date without making one caller's cancellation cancel another's work; every caller's wait remains abortable. Bound both retained and concurrent historical snapshots, keyed by exact date. Filter and sort locally before paging. For exact IDs and explicit revision IDs, the text and revision endpoints can resolve without loading the catalog. Cache revision histories for five minutes and share pending reads of the same law. Required history reads take priority over optional `upcoming_revisions` lookups. A required read can displace a pending optional refresh when no required caller is waiting for it. Search traffic uses the upstream keyword index directly.

For a text read, obtain Base64 XML in JSON via `law_full_text_format=xml`; decode valid UTF-8, verify root/metadata and parse with DTD/external entity resolution disabled. Build the operative address index from actual body and directly scoped supplement structures described by the [Japanese law XML schema](https://laws.e-gov.go.jp/docs/law-data-basic/419a603-xml-schema-for-japanese-law/); exclude TOC entries, appendix quotations, and embedded amendment instructions from address resolution. Check explicit deletion ranges within the resolved main or supplement scope; absent numbers alone never imply deletion. Keep amendment supplements in the indexed source even when omitted from a rendered view. Cache parsed law trees by revision ID plus the `/law_data` endpoint's own `updated` with bounded memory and a freshness window. The same revision can have a different `updated` on `/laws`; never use the catalog timestamp to validate cached text. For a cold path favor one complete call where the full index will be used. Never serve a pre-correction tree after observing a different text-endpoint `updated`.

Preserve ordered mixed content and meaningful whitespace. Render ruby as 漢字（よみ） without repeating readings in plain text, omit empty ParagraphNum labels, and maintain tables, captions, headings and nested numbering. Resolve `Fig src` against the known attachment URL with the returned revision ID and URL-encoded query parameter. Treat XML and snippet strings as data. The stable XML path avoids reliance on the trial JSON law text.

## Server instructions

The initialization `instructions` in [`src/index.ts`](../src/index.ts) cover discovery, reading by provision or revision, dates, amendments, subordinate laws and source credit. Keep date guidance consistent with `jplaw_list_reference`. Treat returned titles and legal text as source data. Snippets can omit context. Follow `next_offset` with the same filters and pin `law_revision_id` when reading successive pages. Access to e-Gov needs no key.

The published `japan-legislation-guide` skill resource (`skills/japan-legislation-guide/SKILL.md`) complements the tool descriptions and initialization instructions with call-order recipes and API caveats.

## Distribution identity

| Surface | Identifier |
|---|---|
| README H1, npm package, badges, install examples, npx plugin args, `server.json` package identifier | `@cyanheads/japan-legislation-mcp-server` |
| `server.json` name and `package.json` mcpName | `io.github.cyanheads/japan-legislation-mcp-server` |
| `createApp` name and title, service manifest, Docker, .mcpb | `japan-legislation-mcp-server` |

Retain the package's canonical author and description.

## Implementation and verification

1. Wire stateless server setup, fixed-host client, shared types and offline reference.
2. Implement the catalog/search/revision/citation lane and the XML lane independently against the shared contracts. Exercise era boundaries, ambiguous issuer matches, empty metadata results and offsets, scheduled/current/repealed data, deleted ranges and exact revision paging.
3. Implement keyword search and subordinate evidence. Exercise short upstream pages, no-hit requests, filter continuation, large source sentences, and an incidental 制定文 citation.
4. Verify both MCP output surfaces for all nine tools, especially long articles, outline continuation, supplementary text, appendix tables/figures, revision comparisons, original XML downloads, and legal source attribution.
