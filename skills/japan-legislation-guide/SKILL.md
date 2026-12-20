---
name: japan-legislation-guide
description: Use jplaw_* to verify a Japanese legal citation, turn a statutory search preview into a quotable provision, trace or compare revisions and amendment supplements, or check evidence that an order implements an Act.
license: Apache-2.0
metadata:
  author: "cyanheads"
  version: "1.5"
---

## Scope

Use the keyless e-Gov corpus for Japanese national legislation. Use a local source for prefectural or municipal 条例. Check `coverage` in `jplaw_list_reference` before drawing conclusions from gaps in historical or amendment coverage.

## Identifiers

| Value | Where to get it |
|:------|:----------------|
| Law ID | Copy the matched identity from `jplaw_lookup_citation` or `jplaw_search_laws`. Resolve any returned candidates using the published law number, issuer, or title before reading text. |
| Revision ID | Copy the exact ID from `jplaw_list_revisions`, `upcoming_revisions`, a law or provision read, or the matching `jplaw_search_text` result. A keyword preview belongs to the revision reported with that preview. |
| Part selector or supplement occurrence | Find the canonical part selector in a `jplaw_get_law` outline, or pass an amending law number or appendix label (`別表第一`, `別表第1`, `別記様式1`, including appendices published with a trailing `（第…条関係）` suffix) directly as `jplaw_get_law.part`. Number supplement occurrences from 1 in document order, across both original and amendment supplements. Use canonical selectors and occurrence numbers only with the revision that supplied them. |
| Provision address | Reuse the `provision` string from `jplaw_lookup_citation` (pass `provision`, not `qualifier`, to `jplaw_get_provision` and locate any `qualifier` in the returned text), an `address` supplied by a scoped `jplaw_search_text` match, or the child `address` from a `jplaw_get_provision` outline outcome. |

## Gates

- Verify a parsed citation in the intended revision before quoting it. `jplaw_lookup_citation` can resolve the law and parse an address even when that provision is absent or deleted in the revision you need. Use the deletion label when the selected revision reports a deleted article or range.
- Check `upcoming_revisions` on `jplaw_get_provision` and `jplaw_get_law` responses before quoting current text as final. If `notice` reports an unavailable check, retry with `jplaw_list_revisions` using the law ID. A completed check omits the array when no later `UnEnforced` rows exist. A listed revision can change a different provision in the same law. `enforcement_date_placeholder: true` marks a date e-Gov has not fixed.
- Use cross-law previews to find candidates. The reported section does not locate an article. Continue with the same filters and `next_offset` even on an empty, incomplete page. `upstream_total_count` precedes section and compound law-type filtering.
- Check `updated` when assembling text from multiple `jplaw_get_law` pages. Restart from the first page if it changes for the same revision ID. `jplaw_get_law` omits the law-wide `attachments` array by default and reports `attachments_count` instead; pass `include_attachments: true` only when you need all binary file URLs for the revision (text units still carry their own inline `figures`).
- Verify the enabling text before calling an instrument subordinate. An extended title or an enactment statement citing the Act is evidence of a possible relationship. Use the revision ID on the statement to inspect that evidence if it differs from the instrument's listed revision.

## Core chain

For a citation such as `平成十五年法律第五十七号第二条` or a parenthesized citation copied from Japanese text such as `個人情報保護法（平成15年法律第57号）第二条`, resolve the law with `jplaw_lookup_citation`, then pass its `provision` string to `jplaw_get_provision` in the requested revision. If you have only a title fragment, resolve it through `jplaw_search_laws` first. Try all repeal statuses if the title search misses a historical law.

## Workflows

- **Find the source of a phrase.** Use `keyword_syntax` in `jplaw_list_reference` for e-Gov's cross-law Boolean and wildcard syntax. Cross-law e-Gov keyword search is width- and case-sensitive for ASCII letters and digits (`DNA`, `ＤＮＡ`, and `ｄｎａ` are distinct); join variants with `|` (e.g., `DNA|ＤＮＡ`) when searching across laws. After selecting a candidate revision, switch to literal terms in `jplaw_search_text`, which folds ASCII width and letter case while returning excerpts in the published text. Terms must occur in one search unit. Paragraphs include their inline tables and lists. A paragraph heading belongs to its paragraph. An article caption has its own match. Pass a hit’s `selector` and revision to `jplaw_get_law` to read it, including a standalone paragraph with no `address`. If the hit supplies an `address`, you can also read it with `jplaw_get_provision`. Use `jplaw_get_law` for material in detached appendices.
- **Recover a passage from an outline.** If an oversized provision returns child addresses, read the relevant child with `jplaw_get_provision`. If the passage includes surrounding prose or nested material, pass the outline's parent selector to `jplaw_get_law` and page through the text. For a repeated Japanese part label, choose among the returned canonical selectors using the same revision's outline.
- **Trace or compare revisions.** A catalog date filter checks the single revision selected for each law. To find every revision in a window for one law, use `jplaw_list_revisions` and page through the filtered history. Pass a revision ID to `jplaw_compare_revisions` as `to_revision_id` (omitting `from_revision_id` compares against its immediate predecessor) to list added, removed, and modified main provisions, original-supplement provisions, and appendices in document order (amending-Act `SupplProvision` blocks are excluded). Keep `include_text: false` first to scan the changed addresses, then pass `include_text: true` (or call `jplaw_get_provision` / `jplaw_get_law` for appendices, which never return inline Markdown in `jplaw_compare_revisions`). Pass a whole amending Act number such as `令和8年法律第60号`, or its exact ID `508AC0000000060`, to `jplaw_lookup_citation`. A confirmed Act can have `found: false` and an `amending_act` record because e-Gov lists its amendments without serving its text. If confirmation fails, retry the affected citation. To see all stages for one law, pass its `law` and that `amendment_law_id` to `jplaw_list_revisions`. Keep zero suffixes in revision IDs, but never use `000000000000000` as an amendment filter.
- **Find affected laws.** Pass `amendment_law_id` to `jplaw_search_laws` with `status: "all"`. The default view can include new laws awaiting enforcement while omitting pending amendments. Set `asof` on or after an expected enforcement date to include those amendments. Check `jplaw_list_revisions` for a current version if a search warns about superseded text.
- **Open an amendment supplement.** Pass the amending law number as `jplaw_get_law.part` with the selected revision. Compare `selection.amending_law_num` with the citation. Conflicting dates trigger a notice. Resolve duplicates using `candidate_selectors` in that revision’s outline.
