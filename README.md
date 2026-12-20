<div align="center">
  <h1>@cyanheads/japan-legislation-mcp-server</h1>
  <p><b>Search Japanese national laws in e-Gov, read provisions as of a date, and trace amendments via MCP. STDIO or Streamable HTTP.</b>
  <div>9 Tools</div>
  </p>
</div>

<div align="center">

[![Version](https://img.shields.io/badge/Version-0.4.1-blue.svg?style=flat-square)](./CHANGELOG.md) [![License](https://img.shields.io/badge/License-Apache%202.0-orange.svg?style=flat-square)](./LICENSE) [![Docker](https://img.shields.io/badge/Docker-ghcr.io-2496ED?style=flat-square&logo=docker&logoColor=white)](https://github.com/users/cyanheads/packages/container/package/japan-legislation-mcp-server) [![MCP SDK](https://img.shields.io/badge/MCP%20SDK-^2.5.0-green.svg?style=flat-square)](https://modelcontextprotocol.io/) [![npm](https://img.shields.io/npm/v/@cyanheads/japan-legislation-mcp-server?style=flat-square&logo=npm&logoColor=white)](https://www.npmjs.com/package/@cyanheads/japan-legislation-mcp-server) [![TypeScript](https://img.shields.io/badge/TypeScript-^7.0.2-3178C6.svg?style=flat-square)](https://www.typescriptlang.org/) [![Bun](https://img.shields.io/badge/Bun-v1.4.4-blueviolet.svg?style=flat-square)](https://bun.sh/)

</div>

<div align="center">

[![Install in Claude Desktop](https://img.shields.io/badge/Install_in-Claude_Desktop-D97757?style=for-the-badge&logo=anthropic&logoColor=white)](https://github.com/cyanheads/japan-legislation-mcp-server/releases/latest/download/japan-legislation-mcp-server.mcpb) [![Install in Codex](https://img.shields.io/badge/Install_in-Codex-000000?style=for-the-badge&logo=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2ZyByb2xlPSJpbWciIHZpZXdCb3g9IjAgMCAyNCAyNCIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj48dGl0bGU%2BT3BlbkFJPC90aXRsZT48cGF0aCBmaWxsPSJ3aGl0ZSIgZD0iTTIyLjI4MTkgOS44MjExYTUuOTg0NyA1Ljk4NDcgMCAwIDAtLjUxNTctNC45MTA4IDYuMDQ2MiA2LjA0NjIgMCAwIDAtNi41MDk4LTIuOUE2LjA2NTEgNi4wNjUxIDAgMCAwIDQuOTgwNyA0LjE4MThhNS45ODQ3IDUuOTg0NyAwIDAgMC0zLjk5NzcgMi45IDYuMDQ2MiA2LjA0NjIgMCAwIDAgLjc0MjcgNy4wOTY2IDUuOTggNS45OCAwIDAgMCAuNTExIDQuOTEwNyA2LjA1MSA2LjA1MSAwIDAgMCA2LjUxNDYgMi45MDAxQTUuOTg0NyA1Ljk4NDcgMCAwIDAgMTMuMjU5OSAyNGE2LjA1NTcgNi4wNTU3IDAgMCAwIDUuNzcxOC00LjIwNTggNS45ODk0IDUuOTg5NCAwIDAgMCAzLjk5NzctMi45MDAxIDYuMDU1NyA2LjA1NTcgMCAwIDAtLjc0NzUtNy4wNzI5em0tOS4wMjIgMTIuNjA4MWE0LjQ3NTUgNC40NzU1IDAgMCAxLTIuODc2NC0xLjA0MDhsLjE0MTktLjA4MDQgNC43NzgzLTIuNzU4MmEuNzk0OC43OTQ4IDAgMCAwIC4zOTI3LS42ODEzdi02LjczNjlsMi4wMiAxLjE2ODZhLjA3MS4wNzEgMCAwIDEgLjAzOC4wNTJ2NS41ODI2YTQuNTA0IDQuNTA0IDAgMCAxLTQuNDk0NSA0LjQ5NDR6bS05LjY2MDctNC4xMjU0YTQuNDcwOCA0LjQ3MDggMCAwIDEtLjUzNDYtMy4wMTM3bC4xNDIuMDg1MiA0Ljc4MyAyLjc1ODJhLjc3MTIuNzcxMiAwIDAgMCAuNzgwNiAwbDUuODQyOC0zLjM2ODV2Mi4zMzI0YS4wODA0LjA4MDQgMCAwIDEtLjAzMzIuMDYxNUw5Ljc0IDE5Ljk1MDJhNC40OTkyIDQuNDk5MiAwIDAgMS02LjE0MDgtMS42NDY0ek0yLjM0MDggNy44OTU2YTQuNDg1IDQuNDg1IDAgMCAxIDIuMzY1NS0xLjk3MjhWMTEuNmEuNzY2NC43NjY0IDAgMCAwIC4zODc5LjY3NjVsNS44MTQ0IDMuMzU0My0yLjAyMDEgMS4xNjg1YS4wNzU3LjA3NTcgMCAwIDEtLjA3MSAwbC00LjgzMDMtMi43ODY1QTQuNTA0IDQuNTA0IDAgMCAxIDIuMzQwOCA3Ljg3MnptMTYuNTk2MyAzLjg1NThMMTMuMTAzOCA4LjM2NCAxNS4xMTkyIDcuMmEuMDc1Ny4wNzU3IDAgMCAxIC4wNzEgMGw0LjgzMDMgMi43OTEzYTQuNDk0NCA0LjQ5NDQgMCAwIDEtLjY3NjUgOC4xMDQydi01LjY3NzJhLjc5Ljc5IDAgMCAwLS40MDctLjY2N3ptMi4wMTA3LTMuMDIzMWwtLjE0Mi0uMDg1Mi00Ljc3MzUtMi43ODE4YS43NzU5Ljc3NTkgMCAwIDAtLjc4NTQgMEw5LjQwOSA5LjIyOTdWNi44OTc0YS4wNjYyLjA2NjIgMCAwIDEgLjAyODQtLjA2MTVsNC44MzAzLTIuNzg2NmE0LjQ5OTIgNC40OTkyIDAgMCAxIDYuNjgwMiA0LjY2ek04LjMwNjUgMTIuODYzbC0yLjAyLTEuMTYzOGEuMDgwNC4wODA0IDAgMCAxLS4wMzgtLjA1NjdWNi4wNzQyYTQuNDk5MiA0LjQ5OTIgMCAwIDEgNy4zNzU3LTMuNDUzN2wtLjE0Mi4wODA1TDguNzA0IDUuNDU5YS43OTQ4Ljc5NDggMCAwIDAtLjM5MjcuNjgxM3ptMS4wOTc2LTIuMzY1NGwyLjYwMi0xLjQ5OTggMi42MDY5IDEuNDk5OHYyLjk5OTRsLTIuNTk3NCAxLjQ5OTctMi42MDY3LTEuNDk5N1oiLz48L3N2Zz4%3D)](https://developers.openai.com/codex/mcp) [![Install in GitHub Copilot](https://img.shields.io/badge/Install_in-GitHub_Copilot-000000?style=for-the-badge&logo=githubcopilot&logoColor=white)](https://vscode.dev/redirect?url=vscode:mcp/install?%7B%22name%22%3A%22japan-legislation-mcp-server%22%2C%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22%40cyanheads%2Fjapan-legislation-mcp-server%22%5D%7D)

[![Framework](https://img.shields.io/badge/Built%20on-@cyanheads/mcp--ts--core-67E8F9?style=flat-square)](https://www.npmjs.com/package/@cyanheads/mcp-ts-core)

</div>

<div align="center">

**Public Hosted Server:** [https://japan-legislation.caseyjhand.com/mcp](https://japan-legislation.caseyjhand.com/mcp)

</div>

---

## Overview

Japan’s national legislation from the Digital Agency’s [e-Gov Law API v2](https://laws.e-gov.go.jp/api/2/swagger-ui/): the Constitution, Acts, cabinet orders, imperial ordinances, ministerial ordinances, and rules, in the original Japanese. Find a law by title, citation, or words in its text, read its articles as of a date, trace its amendments, and find possible implementing orders and ordinances. Runs as a stdio process, a local Streamable HTTP server, or the public hosted endpoint above.

`asof` dates start at 2017-04-01; the version in force that day is the earliest available, even when it took effect earlier. Revisions not yet in force are marked `UnEnforced`. Repealed and expired laws keep their last published text, and prefectural and municipal 条例 are outside the corpus.

出典：[e-Gov法令検索](https://laws.e-gov.go.jp/). This server reformats Japanese legal text from the e-Gov Law API under the [e-Gov Law Search terms](https://laws.e-gov.go.jp/terms). For English reference translations, see the Ministry of Justice’s [Japanese Law Translation](https://www.japaneselawtranslation.go.jp/en/).

### Tools

| Tool | Description |
|:---|:---|
| `jplaw_search_laws` | Search the law list by Japanese title or abbreviation, law type, subject, law number, status, amending Act, or promulgation and amendment dates |
| `jplaw_search_text` | Search statutory text across laws or find matching passages in one revision |
| `jplaw_lookup_citation` | Resolve law numbers, titles, and citations to law IDs and parse attached 条/項/号 addresses |
| `jplaw_get_law` | Browse a revision’s outline, read selected text in pages, and find official downloads |
| `jplaw_get_provision` | Read up to ten articles, paragraphs, or items from one revision |
| `jplaw_list_revisions` | Trace a law’s amendment history and find exact revision IDs |
| `jplaw_compare_revisions` | Compare two revisions of one law by provision address and appendix label |
| `jplaw_find_subordinate_laws` | Find possible implementing orders, ordinances, and rules for an Act, with the evidence for each |
| `jplaw_list_reference` | Look up law types, category codes, identifiers, query syntax, coverage, and e-Gov error codes |

## Capability reference

### `jplaw_search_laws` <sub>tool</sub>

- `title` matches substrings in Japanese titles and abbreviations, including equivalent full-width and half-width ASCII regardless of letter case. For example, `NPO` matches `ＮＰＯ法`. `law_types` and `categories` take the codes `jplaw_list_reference` lists, and `law_num_era` and `law_num_year` match the published law number. `status` defaults to `in_force` (or `all`, `Repeal`, `Expire`, `Suspend`, `LossOfEffectiveness`)
- Inclusive date windows on the law’s own promulgation (`promulgation_from`/`promulgation_to`) or on the amendment in the selected `asof` view (`amendment_promulgation_*`, `amendment_enforcement_*`); `sort` by `law_number` (default), `promulgated`, or `amended`
- Pass an `amendment_law_id` from `jplaw_lookup_citation` or `jplaw_list_revisions` to find other laws changed by the same Act. Use `status: "all"` to include repealed laws and new instruments awaiting enforcement. The default catalog can omit pending amendments. Set `asof` on or after their expected enforcement date to include them.
- Up to 1,000 laws per page. Pass the top-level `next_offset` back as `offset` with the same filters and sort. Each page reports `total_count` and `fetched_at`, when the law-list snapshot loaded

---

### `jplaw_search_text` <sub>tool</sub>

- `keyword` takes Japanese terms joined by a space (AND), `|` (OR), or `!` (NOT), or a `*`/`?` wildcard pattern without Boolean operators. Narrow with `law_types`, `categories`, `asof`, and `sections` (`mainprovision`, `supplprovision`, `amendsupplprovision`, `caption`, `enactstatement`, `relatedarticlenum`). Cross-law e-Gov keyword search is width- and case-sensitive for ASCII letters and digits (`DNA`, `ＤＮＡ`, and `ｄｎａ` are distinct); join variants with `|` when needed
- Up to 1,000 snippets per page, grouped by law and revision in law-ID order within each upstream page. Order can restart on the next page. Each carries its `section`, an `excerpt` with `highlights` ranges, and `excerpted` when the server shortened e-Gov’s preview; read complete text with `jplaw_get_law` or `jplaw_get_provision`
- Supply `law` or `law_revision_id` for literal search within a revision. Scoped search folds ASCII width and letter case (`DNA`, `ＤＮＡ`, and `ｄｎａ` match alike) while returning excerpts in the law's published text. Matches include article captions and paragraph text, including headings, inline tables, and lists. Standalone paragraphs in the main text and supplements are searchable too. Reopen any hit with its `selector` as `jplaw_get_law.part` and `scoped.revision.law_revision_id`. When a hit includes `address`, you can also pass it to `jplaw_get_provision`. Cross-law operators and classification filters are available in the cross-law search.
- Continue at `next_offset` with the same query, even on an empty page if `incomplete` is true. Section and compound law-type filters use positions in the grouped previews before filtering. `upstream_total_count` counts those unfiltered previews.

---

### `jplaw_lookup_citation` <sub>tool</sub>

- Each call resolves the first 25 `citations` and returns remaining inputs in `deferred`. Supply law numbers such as `平成15年法律第57号` (Japanese era or Gregorian year; kanji, Arabic, or full-width numerals), exact titles, abbreviations, parenthesized law-number forms copied from Japanese texts such as `個人情報保護法（平成15年法律第57号）`, or law IDs, each optionally followed by a 条/項/号 address and trailing sub-item markers or clause qualifiers such as `所得税法第二条第一項第三十号イ` or `民法第九十条ただし書`
- One result per citation in input order, with `found`, `matched_form`, and the `law`, or `ambiguous: true` and `candidates`. When a parenthesized citation's title resolves to a different law than the law number, the item returns `found: false` naming both laws; when the title is not recognized in the catalog (such as a former title of a renamed law), it resolves by law number with a `notice` naming the current title. A parsed address comes back as `address` and as a `provision` string for `jplaw_get_provision` (with any trailing marker or clause suffix in `qualifier`), and e-Gov can confirm an amending Act by its number or exact ID even when it has no standalone text. A confirmed Act is returned in `amending_act` with its `amendment_law_id`
- If e-Gov cannot confirm an ID or an amending Act, or if the 15-second amendment confirmation budget runs out before a probe is sent, follow the retry guidance for that citation. The other results stay in input order. A rejected query or a failed catalog load can still fail the call.

---

### `jplaw_get_law` <sub>tool</sub>

- Pick the law with `law` (exact ID, number, title, or abbreviation) and the version with `asof` (YYYY-MM-DD, from 2017-04-01) or `law_revision_id`, never both; a revision ID alone also identifies the law
- Without `part`, the default view is the whole outline. Use `outline: "headings"` to find a chapter, then pass its selector as `part` with `view: "outline"` to list its descendants. For text, `part` takes a Japanese label such as `本則`, `制定文`, `目次`, or an appendix label such as `別表第1` or `別記様式1` (including appendices published with a trailing `（第…条関係）` suffix), a structure path such as `第三編第二章`, an amending law number such as `令和八年法律第四十五号` (undated, dated XML form, or Arabic/Gregorian equivalents) to open that amendment supplement in `text` or `outline` view, a canonical selector from the outline, or `全部` for the whole law, where `include_amendment_suppl: true` adds the amending supplementary provisions. Results report `attachments_count` (set `include_attachments: true` to return the full law-wide `attachments` array; inline `figures` still appear on returned text units), its `downloads` in XML, JSON, HTML, RTF, and DOCX, and later law-level `UnEnforced` revisions in `upcoming_revisions` when available
- When selecting an amendment supplement or one of its descendants, check `selection.amending_law_num` for the published label. A conflicting promulgation date produces a `notice`. A date never breaks a tie between supplements.
- Pages hold up to 150 complete outline entries or text units. Continue with `next_offset` as `offset`, keeping the view, outline filter, `part`, `include_amendment_suppl`, and the returned `law_revision_id`; if `revision.updated` changes between pages, restart at offset 0, because e-Gov can correct a revision without changing its ID

---

### `jplaw_get_provision` <sub>tool</sub>

- Send Japanese addresses or structured coordinates in `provisions`. `第二条第三号` can omit 項 when the article has a sole first paragraph. A numbered `item` accepts `3`, `"3"`, or `"３"`. `第三号の二` uses `item: "3_2"` in coordinates. Each call reads the first 10 addresses and returns remaining inputs in `deferred`. Pass them back with the returned `revision.law_revision_id`.
- One outcome per processed address in caller order, by `status`: `found` (Markdown text, caption, figures), `deleted` (the deletion label, which can cover a range of articles), `not_found` (with guidance, or `candidate_selectors` when several supplements match), or `outline` for a provision over 12,000 characters, listing its child addresses and the `selector` that reads it whole in `jplaw_get_law`. When revision history is available, responses also include any later `UnEnforced` revisions of the law in `upcoming_revisions`, earliest first (with `enforcement_date_placeholder: true` when dates are placeholders)

---

### `jplaw_list_revisions` <sub>tool</sub>

- One law’s revisions in e-Gov’s newest-first order, each with its `law_revision_id`, `current_revision_status`, and the amending law’s number, title, promulgation date, and enforcement dates. Pass a `law_revision_id` to `jplaw_get_law` or `jplaw_get_provision` to read that version
- Pass `amendment_law_id` to find every stage of one reform. Combine it with `statuses` and the inclusive `enforcement_from`/`enforcement_to` and `promulgation_from`/`promulgation_to` windows. Pass `page.next_offset` back as `offset` to continue.

---

### `jplaw_compare_revisions` <sub>tool</sub>

- Pass `to_revision_id` (and optionally `from_revision_id`, defaulting to the immediate predecessor in `jplaw_list_revisions`) to list added, removed, and modified main provisions, original-supplement provisions, and appendices in document order, keyed by provision address or appendix label (excluding amending-Act `SupplProvision` sections)
- Defaults to `include_text: false` and `limit: 25` (`limit: 10` when `include_text: true`, capped at 100). With `include_text: true`, changed provisions carry `before_markdown` and `after_markdown` while changed appendices report status and label only; read appendix text with `jplaw_get_law`
- Continue with `next_offset` as `offset` and the same revision IDs. Fails retryably with `comparison_timeout` if both revisions cannot be loaded within the 47-second deadline

---

### `jplaw_find_subordinate_laws` <sub>tool</sub>

- One Act by exact title, abbreviation, law number, or ID; a law that is not an Act fails as `not_an_act`. `status` defaults to `in_force` (`all` adds inactive instruments), and `offset`/`next_offset` page through unique instruments in law-ID order
- Each cabinet order, ministerial ordinance, or rule found lists its `signals`: `title_extension` when its title is the Act’s title or abbreviation plus 施行令, 施行規則, or 施行細則 (`matched_titles`), and `enactment_statement` when its enactment statement cites the Act’s law number (`statements`). e-Gov records no formal parent link, so treat these as evidence to check

---

### `jplaw_list_reference` <sub>tool</sub>

- `topic` is one of `law_types`, `categories`, `law_numbers`, `identifiers`, `provision_addresses`, `keyword_syntax`, `coverage`, or `upstream_errors`; omit it for the topic list
- Answers offline, with `specification_url` pointing to e-Gov’s OpenAPI specification

## Features

Built on [`@cyanheads/mcp-ts-core`](https://github.com/cyanheads/mcp-ts-core): stdio and Streamable HTTP transports, pluggable auth (`none` / `jwt` / `oauth`), swappable storage (`in-memory`, `filesystem`, `Supabase`, `Cloudflare KV/R2/D1`), structured logging with optional OpenTelemetry tracing.

e-Gov-specific:

- Keyless HTTPS reads from the e-Gov Law API v2, at most two requests in flight per process, with transient failures retried inside a 47-second deadline per request
- Law text parsed from e-Gov’s XML and rendered as Markdown, with ruby readings as 漢字（よみ）, tables, figure links, and supplementary provisions (附則) in document order
- The server loads the law list in pages of 1,000 and caches the complete snapshot for two hours. Each historical `asof` view loads separately. A cold lookup by title, number or abbreviation can take tens of seconds. The 47-second refresh budget includes exact-ID checks for incomplete records. Revision lists and parsed texts are cached for five minutes. A change to e-Gov’s `updated` timestamp invalidates the parsed text.
- `in_force` requires `repeal_status: None` and excludes revisions with an enforcement date after `asof` or, by default, today in Japan. If the default search returns superseded text, use `jplaw_list_revisions` to check the current revision. A catalog row with confirmed missing metadata carries `revision.metadata_notice` and remains discoverable with `status: "all"`.
- `current_revision_status` describes a revision relative to today, even on a historical read. With `enforcement_date_placeholder: true`, e-Gov has supplied a provisional start date (for example 政令で定める日, a day to be set by cabinet order). `amendment_enforcement_comment` quotes the timing provision when available. Filters use the placeholder if `amendment_enforcement_date` is absent or repeats it. A different reported date takes precedence. A future `asof` can select text that may take effect on a different date.

Agent-friendly output:

- Provenance: every e-Gov-backed result carries the `attribution` credit (出典：e-Gov法令検索), reads return the pinned `law_revision_id` and its `updated` timestamp, and searches echo the query or filters they applied
- A missing or ambiguous law returns `found: false` with `guidance`, plus `candidates` when several laws match exactly. Citation batches keep unknown IDs as per-item misses. Provision batches return individual outcomes once the revision resolves
- Typed failures (`asof_before_coverage`, `conflicting_revision`, `invalid_provision_address`, `upstream_rejected_query`, and others) carry a recovery hint that names the next call; `upstream_rejected_query` includes e-Gov’s six-digit code, which `jplaw_list_reference` topic `upstream_errors` explains
- Paged tools default to `offset: 0` and `limit: 25`, and a null `next_offset` marks the end
- On a successful law or provision read, a `notice` names the law ID to retry with `jplaw_list_revisions` if the server could not check upcoming revisions. A completed check with no later `UnEnforced` revisions omits both the array and that warning.

## Getting started

Connect to the hosted instance, no install:

```sh
claude mcp add --transport http japan-legislation-mcp-server https://japan-legislation.caseyjhand.com/mcp
```

Or run it locally:

```sh
claude mcp add japan-legislation-mcp-server -- npx -y @cyanheads/japan-legislation-mcp-server
```

For other clients, add this to the MCP config file:

```json
{
  "mcpServers": {
    "japan-legislation-mcp-server": {
      "command": "npx",
      "args": ["-y", "@cyanheads/japan-legislation-mcp-server"]
    }
  }
}
```

e-Gov needs no API key. For Docker or a source build, see [Running the server](#running-the-server).

## Configuration

By default, requests above a page limit return the capped page and a notice with the requested and applied counts. Follow `next_offset` to continue.

| Variable | Description | Default |
|:---|:---|:---|
| `JPLAW_CLAMP_LIMITS` | Set to `false` to reject limits above 1,000 for either search, 150 for `jplaw_get_law`, or 100 for `jplaw_compare_revisions`. | `true` |
| `MCP_TRANSPORT_TYPE` | Transport: `stdio` or `http`. | `stdio` |
| `MCP_HTTP_HOST` | HTTP bind address. | `127.0.0.1` |
| `MCP_HTTP_PORT` | HTTP server port. | `3010` |
| `MCP_HTTP_ENDPOINT_PATH` | Streamable HTTP endpoint path. | `/mcp` |
| `MCP_SESSION_MODE` | HTTP session mode: `stateless`, `stateful`, or `auto`. | `stateless` |
| `MCP_AUTH_MODE` | Authentication: `none`, `jwt`, or `oauth`. | `none` |
| `MCP_LOG_LEVEL` | Log level (`debug`, `info`, `warning`, `error`, etc.). | `info` |
| `LOGS_DIR` | Directory for log files (Node.js only). | `<app-root>/logs` |
| `OTEL_ENABLED` | Enable [OpenTelemetry](https://github.com/cyanheads/mcp-ts-core/tree/main/docs/telemetry). | `false` |
| `MCP_USAGE_REPORTING` | **Off unless set to `true`.** Opt in to a daily summary of tool-call counts, failure types, and latency, sent to the server's author. Never includes argument values, results, or error messages. Respects `DO_NOT_TRACK`. See [Usage reports](#usage-reports). | unset (off) |

See [`.env.example`](./.env.example) for the common framework overrides.

### Usage reports

Usage reports (telemetry) are **off by default**. Nothing is sent unless you set `MCP_USAGE_REPORTING=true`, and `DO_NOT_TRACK` is respected: any value other than `0`, `false`, `no`, or `off` keeps reports off.

When on, the server sends a summary to `https://telemetry.cyanheads.com/v1/reports` once a day and at shutdown: tool-call counts, failure types, latency, the server and runtime versions, OS, and CPU architecture. It identifies the install only by a keyed hash of a random ID and never includes argument values, results, error messages, environment values, or hostnames. Set `MCP_USAGE_REPORTING_ENDPOINT` to use your own receiver. [Full report format](https://github.com/cyanheads/mcp-ts-core/blob/main/framework-skills/api-telemetry/SKILL.md#usage-reports).

## Running the server

### Local development

Requires [Bun v1.4.4](https://bun.sh/) or higher (or Node.js v24+).

- **Clone and install**:

  ```sh
  git clone https://github.com/cyanheads/japan-legislation-mcp-server.git
  cd japan-legislation-mcp-server && bun install
  ```

- **Build and run the production version**:

  ```sh
  # One-time build
  bun run rebuild

  # Run the built server
  bun run start:http
  # or
  bun run start:stdio
  ```

- **Run checks and tests**:
  ```sh
  bun run devcheck  # Lints, formats, type-checks, and more
  bun run test      # Runs the test suite
  ```

### Docker

```sh
docker run --rm -p 127.0.0.1:3010:3010 ghcr.io/cyanheads/japan-legislation-mcp-server:latest
```

The image defaults to HTTP transport, stateless session mode, and logs to `/var/log/japan-legislation-mcp-server`. To run it over stdio from an MCP client, use `"command": "docker"` with `"args": ["run", "-i", "--rm", "-e", "MCP_TRANSPORT_TYPE=stdio", "ghcr.io/cyanheads/japan-legislation-mcp-server:latest"]`. To build locally, `docker build -t japan-legislation-mcp-server .`; OpenTelemetry peer dependencies are installed by default — build with `--build-arg OTEL_ENABLED=false` to omit them.

## Project structure

| Directory | Purpose |
|:---|:---|
| `src/index.ts` | `createApp()` entry point: registers the nine tools and the server instructions. |
| `src/config/` | Server settings validated at startup. |
| `src/mcp-server/tools/definitions` | Tool definitions (`*.tool.ts`). |
| `src/services/egov` | e-Gov transport, wire schemas, and reference vocabulary. |
| `src/services/catalog` | Law-list snapshots, exact law resolution, and revision history. |
| `src/services/law` | Law XML parsing, provision addressing, and Markdown rendering. |
| `src/services/keyword` | Full-text search and filtered continuation. |
| `tests/` | Contract and service tests. |

See the [file tree](./docs/tree.md) for the full layout.

## Development guide

See [`CLAUDE.md`](./CLAUDE.md) for development guidelines and architectural rules. The short version:

- Let the framework render failures. Isolate recoverable errors when a tool can still return the other items in a batch.
- Use `ctx.log` for logging, and pass `ctx.signal` to every e-Gov call
- Register new tools in the `createApp()` `tools` array in `src/index.ts`
- Wrap external API calls: validate raw → normalize to domain type → return output schema; never fabricate missing fields

## Contributing

Issues are welcome. Run checks and tests before submitting:

```sh
bun run devcheck
bun run test
```

## License

This project is licensed under the Apache 2.0 License. See the [LICENSE](./LICENSE) file for details.
