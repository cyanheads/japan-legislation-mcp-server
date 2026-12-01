---
name: japan-legislation-guide
description: Use jplaw_* to verify a Japanese legal citation, turn a statutory search preview into a quotable provision, trace a revision or amendment supplement, or check evidence that an order implements an Act.
license: Apache-2.0
metadata:
  author: "cyanheads"
  version: "1.1"
---

## Scope

Use the keyless e-Gov corpus for Japanese national legislation. Use a local source for prefectural or municipal 条例. Check `coverage` in `jplaw_list_reference` before drawing conclusions from gaps in historical or amendment coverage.

## Identifiers

| Value | Where to get it |
|:------|:----------------|
| Law ID | Copy the matched identity from `jplaw_lookup_citation` or `jplaw_search_laws`. Resolve any returned candidates using the published law number, issuer, or title before reading text. |
| Revision ID | Copy the exact ID from `jplaw_list_revisions`, a law or provision read, or the matching `jplaw_search_text` result. A keyword preview belongs to the revision reported with that preview. |
| Part selector or supplement occurrence | Find the canonical part selector in a `jplaw_get_law` outline. Number supplement occurrences from 1 in document order, across both original and amendment supplements. Use either value only with the revision that supplied it. |
| Provision address | Reuse the `provision` string from `jplaw_lookup_citation`, an `address` supplied by a scoped `jplaw_search_text` match, or the child `address` from a `jplaw_get_provision` outline outcome. |

## Gates

- Verify a parsed citation in the intended revision before quoting it. `jplaw_lookup_citation` can resolve the law and parse an address even when that provision is absent or deleted in the revision you need. Use the deletion label when the selected revision reports a deleted article or range.
- Use cross-law previews to find candidates. The reported section does not locate an article. When filtering by section, keep following `next_offset` even on an empty page. `upstream_total_count` is the count before section filtering.
- Check `updated` when assembling text from multiple `jplaw_get_law` pages. Restart from the first page if it changes for the same revision ID.
- Verify the enabling text before calling an instrument subordinate. An extended title or an enactment statement citing the Act is evidence of a possible relationship. Use the revision ID on the statement to inspect that evidence if it differs from the instrument's listed revision.

## Core chain

For a citation such as `平成十五年法律第五十七号第二条`, resolve the law with `jplaw_lookup_citation`, then pass its `provision` string to `jplaw_get_provision` in the requested revision. If you have only a title fragment, resolve it through `jplaw_search_laws` first. Try all repeal statuses if the title search misses a historical law.

## Workflows

- **Find the source of a phrase.** Use `keyword_syntax` in `jplaw_list_reference` for e-Gov's cross-law Boolean and wildcard syntax. After selecting a candidate revision, switch to literal Japanese terms in `jplaw_search_text`. Terms must occur in one search unit. Paragraphs include their inline tables and lists. A caption can match at article scope. Pass a hit’s `selector` and revision to `jplaw_get_law` to read it, including a standalone paragraph with no `address`. If the hit supplies an `address`, you can also read it with `jplaw_get_provision`. Use `jplaw_get_law` for material in detached appendices.
- **Recover a passage from an outline.** If an oversized provision returns child addresses, read the relevant child with `jplaw_get_provision`. If the passage includes surrounding prose or nested material, pass the outline's parent selector to `jplaw_get_law` and page through the text. For a repeated Japanese part label, choose among the returned canonical selectors using the same revision's outline.
- **Trace an amendment.** A catalog date filter checks the single revision selected for each law. To find every revision in a window for one law, use `jplaw_list_revisions` and page through the filtered history. To find the other laws changed by that Act, copy `amendment_law_id` from the revision into `jplaw_search_laws` with `status: "all"`. Start with `asof` omitted. A dated view may select different revisions or return fewer laws. Open a returned revision and use the amending law number to find its supplement in the `jplaw_get_law` outline.
