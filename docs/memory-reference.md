# Cosmos DB memory reference

**All three memory levels live in `memory → vaults`.** In Azure Data Explorer, open **vaults → Items** and enter `WHERE c.kind = "views"` in the filter beside `SELECT * FROM c`. Look for `views_overview` and `views_context`. The detailed records have IDs such as `claims_<uuid>`.

[Memory levels](#which-memory-level-should-i-use) · [Document catalog](#document-catalog) · [Data Explorer queries](#read-only-data-explorer-queries) · [Troubleshooting](#if-the-views-look-wrong)

The default database has two containers.

| Container | Partition key | Contents |
| --- | --- | --- |
| `vaults` | `/vault_id` | Memories, evidence, forms, derived views and records for processing changes. Each vault has its own logical partition. |
| `identities` | `/id` | Access mappings. In family mode, `family` points to the shared vault. Each member grant maps a hashed identity to a vault and a person (`self_id`). |

In family mode, members share vault access. The subject identifies **who a fact describes**. Filtering by subject helps separate people's answers within that shared vault.

## Which memory level should I use?

| Level | Question | Where the answer comes from | Example MCP `recall` arguments |
| --- | --- | --- | --- |
| L0 · Overview | What topics are available? | `views_overview` groups claims by subject and domain. Each group has a count, example predicates and a sample claim ID. | `{"question":"overview","level":0,"mode":"fast"}` |
| L1 · Context | What do we know about this topic? | `views_context` stores searchable terms, dates, claim IDs and short descriptions when available. | `{"question":"preferences","level":1,"mode":"fast"}` |
| L2 · Detail | What exact answer can I reuse? | The original claims, related entities, evidence and sources. There is no `views_detail` document. | `{"question":"preferred color","level":2,"mode":"fast"}` |

The level controls detail. The mode controls retrieval. A targeted fast lookup at any level searches L1, then fetches matching claims and supporting evidence. The L0 overview request uses the directory. `auto` can switch to model-based recall for ambiguous questions. `fast` falls back to keyword candidates. Check the returned `mode`, dates and conflicts before reusing an answer.

## How to read a document ID

Most items use `<kind>_<logical-id>`. Filter on `c.kind` for a whole type. Use `c.id` for the full Cosmos item ID and `c.data.id` for the logical ID used in references and MCP calls. Some kinds contain underscores, so splitting an ID at the first underscore can give the wrong type.

For example, if a fictional claim has `c.id = "claims_12345678-1234-4123-8123-123456789abc"`, its evidence stores just `12345678-1234-4123-8123-123456789abc` in `data.claim_id`. The example below uses abbreviated IDs for readability.

| Item | Key fields for “My preferred color is teal” |
| --- | --- |
| `entities_P` | `data.id = P` identifies the person. |
| `claims_C` | `data.subject_id = P`, `data.predicate = preferred_color`, `data.value = teal`. |
| `claim_evidence_E` | `data.claim_id = C`, `data.source_id = S`, `data.relation = supports`. The quote preserves the wording. |
| `sources_S` | `data.kind = statement`. The source stores the original text and when it was supplied. |

One statement can support multiple claims. A repeated statement can add evidence to an existing claim. Count claims when measuring how many facts are stored, and check their status.

## Document catalog

Angle brackets mark variable parts of IDs. The two view names and `vault` are fixed within each partition.

### What counts as L2?

L2 is the detail returned for a memory. Several types of documents contribute to one answer. A document can also support more than one level.

| Role | IDs or prefixes | How to interpret them |
| --- | --- | --- |
| L0 and L1 | `views_overview`, `views_context` | Derived indexes that help locate relevant memories. |
| L2 facts | `claims_` | Each claim describes a specific fact, relationship, or event. Count these to measure facts, filtering by status. |
| L2 supporting records | `claim_evidence_`, `sources_`, `entities_` | Explain who the claim describes and where it came from. Recall can also return them at L0 and L1. |
| Form history | `form_sessions_`, `form_fields_`, `form_revisions_` | A separate record of answers and edits. Use `get_form` for exact prior answers. Only supported facts extracted at finalization and approved when required become claims. |
| Operations and recovery | `proposals_`, `operations_`, `deletion_receipts_`, `field_tombstones_`, `journal_`, `vault` | Track approvals, retries, deletion and consistency. These records have no memory level. |

For example, changing a form answer twice can leave one current field and several revisions. A resulting claim and its evidence count as one fact, regardless of how many edits led to it.

### Knowledge and indexes

| Cosmos ID | `c.kind` | What it stores |
| --- | --- | --- |
| `views_overview` | `views` | L0 topic directory for the vault. |
| `views_context` | `views` | L1 search index for the vault. |
| `entities_<uuid>` | `entities` | A person, place, organization or other named thing. `data.kind` describes the entity type. |
| `claims_<uuid>` | `claims` | One assertion about a subject. A literal uses `data.value`. A relationship uses `data.object_id` to reference another entity. |
| `claim_evidence_<uuid>` | `claim_evidence` | A claim-to-source link, quote, text offsets and any linked form field keys. Relations include `supports`, `context`, `ends`, `corrects` and `retracts`. |
| `sources_<uuid>` | `sources` | Source text, time context and redaction flag. `data.kind` is `statement` or `form`. A form source includes `data.form_session_id`. |

**Interpreting a claim.** The domain groups related facts, and the predicate names the property or relationship. `data.modality` distinguishes `asserted`, `planned`, `uncertain` and `negated`. A plan can have `active` status. Check modality, qualifiers and the effective dates (`valid_from` inclusive, `valid_to` exclusive) separately from `recorded_at`, the time the service saved the record.

| `data.status` | Meaning | Included in L0 and L1? |
| --- | --- | --- |
| `active` | A live claim. Check its effective dates before reuse. | Yes |
| `historical` | A claim about an earlier period, such as a previous residence. | Yes |
| `corrected` | An earlier assertion was mistaken. The replacement shares its `lineage_id`. | No |
| `retracted` | An assertion was withdrawn. | No |

### Forms and prior answers

| Cosmos ID | `c.kind` | What it stores |
| --- | --- | --- |
| `form_sessions_<uuid>` | `form_sessions` | One subject, website origin, form title, `draft` or `finalized` status, revision and snapshot checkpoint. |
| `form_fields_<hash>` | `form_fields` | Latest captured answer for one field in one session, including the label, raw value, display text and capture time. |
| `form_revisions_<event-uuid>` | `form_revisions` | One accepted capture event. Multiple revisions can refer to the same field. |
| `field_tombstones_<hash>` | `field_tombstones` | A marker that blocks old queued events from restoring a forgotten field. |

The field and its tombstone use the same suffix, a SHA-256 hash of the JSON array `[session_id, field_key]`. Match revisions by both `data.session_id` and `data.field_key`.

Drafts retain edits. When a repeated control disappears from the same live form, capture records a removal event. The field keeps its key and revision history with `data.removed = true`. Current answers, form history and finalization skip that field. Removing a row on the page is different from asking MCP to forget its history.

Once the user confirms the answers are final, the service checks the latest snapshot and processes supported facts. Finalization is independent of website submission. Some answers remain specific to the form and never become claims.

For exact prior answers, call `get_form` with `{"history":{"labels":["preferred language"],"limit":10}}`. This searches up to the last 25 finalized sessions for one subject, defaulting to the signed-in member. Check `truncated` and use `{"session_id":"<session-uuid>"}` to inspect one session. A blank is unanswered. Preserve explicit `false` and `0` values.

### Changes, deletion and recovery

| Cosmos ID | `c.kind` | What it stores |
| --- | --- | --- |
| `vault` | Absent | Vault metadata. `revision`, `active` and optional `maintenance` are top-level fields. |
| `operations_<request-uuid>` | `operations` | Request state and result for safe retries of a memory write. |
| `proposals_<uuid>` | `proposals` | A proposed edit, forget request or form discard, its approval state and expiry. Its compressed payload can contain sensitive data. Pending changes stay out of recall. |
| `deletion_receipts_<uuid>` | `deletion_receipts` | Identifiers needed to reapply deletions after a [restore](restore.md). |
| `journal_<uuid>` | `journal` | Temporary instructions for completing a large write across batches. The service removes the journal when the write finishes. |

## Read-only Data Explorer queries

Open **New SQL Query** on `memory → vaults` for the full queries below. Replace placeholders such as `<vault-id>` with the corresponding values, keeping the quotes. The examples omit source text, field answers and embeddings. Use MCP for changes so approvals, evidence, indexes and deletion records stay consistent.

### 1. Locate the vault and check both views

```sql
SELECT c.vault_id, c.id, c.revision AS vaultRevision,
       c.data.revision AS viewRevision, c.data.version AS viewVersion,
       c.data.overflow, IS_DEFINED(c.data.payload_gzip) AS hasPayload
FROM c
WHERE c.id IN ("vault", "views_overview", "views_context")
```

Compare rows with the same `vault_id`. After a completed update, both `viewRevision` values should match `vaultRevision` on the `vault` row. `viewVersion` describes the encoding format. Expect `hasPayload` to be true for both populated views and false for the `vault` row. Use MCP to read the compressed views in plain language.

### 2. Count documents by type in one vault

```sql
SELECT c.kind, COUNT(1) AS total
FROM c
WHERE c.vault_id = "<vault-id>" AND IS_DEFINED(c.kind)
GROUP BY c.kind
```

This excludes the untyped `vault` row. A count of two for `views` represents the two indexes, regardless of the number of facts.

### 3. Find the claims eligible for the views

```sql
SELECT c.id, c.data.id AS claimId, c.data.subject_id, c.data.domain,
       c.data.predicate, c.data.status, c.data.modality,
       c.data.valid_from, c.data.valid_to
FROM c
WHERE c.vault_id = "<vault-id>" AND c.kind = "claims"
  AND c.data.status IN ("active", "historical")
```

To narrow the result to one person, append `AND c.data.subject_id = "<subject-id>"`. To browse by prefix in **Items**, use `WHERE STARTSWITH(c.id, "claims_")`.

### 4. Trace a claim to its source

Use the unprefixed `claimId` from query 3.

```sql
SELECT c.data.relation, c.data.source_id, c.data.field_keys
FROM c
WHERE c.vault_id = "<vault-id>" AND c.kind = "claim_evidence"
  AND c.data.claim_id = "<claim-id>"
```

Use a `source_id` from a `supports` row to check the source type and any linked form.

```sql
SELECT c.id, c.data.kind AS sourceType, c.data.recorded_at,
       c.data.redacted, c.data.form_session_id
FROM c
WHERE c.vault_id = "<vault-id>" AND c.id = "sources_<source-id>"
```

### 5. Inspect a form without displaying answers

Use the `form_session_id` from a form source or the session UUID from MCP. The current field and its edits share a field key. Repeated captures can produce several revision rows for one field.

```sql
SELECT c.kind, c.data.field_key, c.data.origin, c.data.observed_at, c.data.removed
FROM c
WHERE c.vault_id = "<vault-id>" AND c.data.session_id = "<session-id>"
  AND c.kind IN ("form_fields", "form_revisions")
ORDER BY c.data.observed_at DESC
```

## If the views look wrong

The service updates both views with the claims in one conditional batch or a recoverable journal. A lookup that needs a missing, outdated or damaged view rebuilds it from active and historical claims. Try the L0 overview and a targeted L1 lookup, then rerun query 1.

If `data.overflow` is true, the service has replaced both payloads with markers. The current limits are 2,000 eligible claims per vault, 4 MiB of raw JSON per view and 480 KiB of Base64-encoded compressed data per view. The original claims remain available through the fallback paths.

Implementation references include [storage and IDs](../src/db.ts), [view construction](../src/views.ts), [claims and retrieval](../src/memory.ts), [form capture](../src/forms.ts) and [MCP inputs](../src/app.ts).
