# System Design Problem Template

Every problem file must contain every section below, in this order, with these exact `##`
heading prefixes. Cover what the round needs, no padding: no section, answer or list has a minimum
length. If a section matters little for a problem, still write it, in one sentence if that is enough.
Never omit it.

## Completion checklist

Every item is mandatory. `scripts/validate_prep.py` checks the structural items automatically
when Python 3 is available; otherwise check each one by hand for every file. No script checks the
technical consistency items: review them yourself for every file.

Directory:

- [ ] Exactly six files: `00-<company-slug>-company-brief.md` and five
      `0N-<company-slug>-<problem-slug>.md` files numbered 01–05, each under 10 MiB.

Company brief:

- [ ] First line `# <Company>: ...`.
- [ ] `##` sections in order: `What <Company> builds`, `Scale`, `Engineering signals`,
      `Interview format`, `The five practice problems`, `Preparation plan`, `Sources`.
- [ ] `The five practice problems` is a numbered list of exactly five.

Each problem file:

- [ ] First line `# <Company>: <Problem title>`, followed by a `**Likelihood:**` line.
- [ ] All 22 `##` sections below, numbered `1.`–`22.` in order, each heading ending with
      ` - <short problem name>`, and each with content that covers what the round needs, no padding.
- [ ] Scale estimation: opens with a `**Say aloud:**` paragraph giving users, requests per second and
      storage, each with its source or marked as an assumption, then QPS math with numbers, and
      storage both raw and replicated.
- [ ] API design: an endpoint table, HTTP methods (or named RPCs), a fenced example request and
      response, and idempotency for writes.
- [ ] Data model: a fenced DDL or key schema, primary or partition keys, and indexes.
- [ ] High-level architecture: exactly one fenced `d2` diagram with `direction: down`, every
      edge labelled (`a -> b: action`), no D2 reserved word (`index`, `shape`, `label`,
      `style`, `class`, `source`, `target`, and so on) used as a node ID, and numbered flow steps.
- [ ] Follow-up questions: a numbered list.
- [ ] 45-minute walkthrough: at least four timed phases such as `0–5 min`.
- [ ] Any fact only the user knows, such as their own past system, a reason or a lesson, is
      written after the answer as `[confirm: <fact> | say: "<sentence>"]`. The sentence states a
      fact the user gave or a file cites, or is an honest holding line, such as "I'd want to check
      that and come back to you", never a guess. Never leave a bare `[confirm: ...]`. For a
      "how did you" gap, give in front of it the closest true fact and a general approach in first
      person that starts "I would" and says how the user would do it, never that they did it. An
      opinion, lesson or example question gets a direct answer from the user's material, with one
      specific example when the material has one; say a view or lesson the user did not state as what
      they would do, never as "I learned" or "I believe". When the material has nothing, say how the
      user would handle it, then the marker: no invented example and no "I haven't had one". A reason,
      motive or feeling gets neither, only the holding line.
- [ ] No answer says that the user lacks experience or has not done something, unless the user or
      their material says so, and nothing the user would, could or might do is told as done. A soft
      form is still a claim: not "that's not on my CV", "not yet", or "I haven't started one".

Brief and problem files:

- [ ] No paragraph or list block over 1,500 characters outside fenced code.
- [ ] Sources section with URLs, and every `[S#]` cited in the file listed there.

Technical consistency, for each problem file:

- [ ] Every table, field, status value, and index that the API, flows, deep dives, or follow-ups
      use is defined in the data model under the same name, and every API write maps to a write
      in that schema.
- [ ] Every uniqueness or dedupe guarantee is enforceable as written in the chosen store. In
      PostgreSQL, a unique or exclusion constraint on a partitioned table must include the
      partition key, and a sharded store (for example Citus) needs the distribution column in
      it. Global uniqueness across partitions or shards needs its own keyed table or a different
      key.
- [ ] The idempotency key described in the API has the same components as the stored unique key
      that enforces it, including any version or reschedule component.
- [ ] Every state machine is closed: each status a flow sets exists in the schema, and every
      retry, sweeper, lease, and crash point leaves no lost and no duplicated side effect. Say
      where the at-least-once boundary and the dedupe check are.
- [ ] Database claims are valid: partial index and constraint predicates are immutable (no
      `now()`), a failed statement aborts a PostgreSQL transaction unless a savepoint is used,
      and claimed product features (for example task deletion by name) are described correctly.
- [ ] Every estimation chain is recomputed, and the `**Say aloud:**` numbers match it. Each quantity has one value across sections and
      files, and 10× figures are derived from the stated base figures.

Company brief:

- [ ] Its one-line case summaries and "decisions to memorize" match the final case files
      exactly: endpoint paths, table names, keys, indexes, and numbers.

## Write for live retrieval

During the interview, ExtraBrain's System Design copilot answers one phase at a time
(requirements, high-level design, API, data model, storage, caching, consistency, sharding,
queues, search, rate limiting, monitoring). It retrieves imported documents with keyword search,
at most once per answer, receiving about five chunks of roughly 1,600 characters. So:

- End each `##` heading with ` - <short problem name>`, for example
  `## 6. API design - Streaks`, so every chunk names its problem.
- Open each section with one plain sentence that names the company, the problem, and the phase.
  Keep paragraphs and lists under about 1,200 characters, separated by blank lines.
- Use concrete technology names, numbers, and field names. Generic advice is not useful in a
  live interview.
- Use the terms an interviewer would say: endpoint, schema, partition key, TTL, fan-out,
  idempotency key, p99, QPS, replication factor.

## Template

````markdown
# <Company>: <Problem title>

**Likelihood:** <High | Medium | Lower> · **Level:** <level> · **Focus:** <main skills tested>

## 1. Why this fits <Company> - <short name>
What ties the problem to a specific product or flow, citing [S#] sources.

## 2. Interview prompt - <short name>
The prompt as an interviewer would say it, in one short paragraph.

## 3. Clarifying questions - <short name>
**Ask first:** the questions that change the design, covering functional scope, core flows, scale,
read/write ratio, growth horizon, existing stack, and the key non-functional constraint.
**If unanswered, assume:** the bounded assumption for each, labelled as an assumption.

## 4. Requirements - <short name>
- Functional: numbered core user flows in scope; explicitly out of scope.
- Non-functional: availability target, latency budget (p50/p99), consistency per flow,
  durability, privacy, and compliance.

## 5. Scale estimation - <short name>
**Say aloud:** the load estimate as the user would speak it, in three to five sentences with round
numbers: users, requests per second (average and peak), and storage. Say in the same sentence where
each number comes from: a source with [S#], or "I'll assume". For example: "Monzo says it has 10
million customers [S2]. I'll assume each makes two payments a day, so 20 million payments, about 230 a
second. I'll assume a 5 times peak, so about 1,200 a second. At 1 KB each, also an assumption, that is
20 GB a day, about 7 TB a year before replication."

Show each multiplication chain with units: users × actions/user/day = requests/day →
average QPS → peak QPS (state the peak factor). Cover read QPS, write QPS, read:write ratio,
storage per record × records = storage/day → per year, raw and replicated (for example
"2 TB raw, 6 TB with 3× replication"), bandwidth, and cache size. Label sourced numbers [S#]
and every other number as an assumption.

## 6. API design - <short name>
A table with one row per endpoint: method, path, purpose, key request fields, response, status
and error codes. Then one fenced example request and response for the most important call.
State authentication, idempotency keys for writes, pagination (cursor), versioning, and rate
limits. List asynchronous events or webhooks with their payload fields. Choose REST, gRPC,
WebSocket, or SSE per interface and say why.

## 7. Data model and schema - <short name>
Each entity with fields and types, primary key, partition and sort keys, secondary indexes,
and relationships. Give SQL DDL or a key-value/document key schema in a fenced block. Show the
access pattern each index serves and data retention (TTL, archival).

## 8. Storage choice - <short name>
For each data set: the specific store (for example PostgreSQL, DynamoDB, Cassandra, Redis, S3,
Elasticsearch, ClickHouse), why it fits the access pattern, and the alternative you rejected.
Prefer the company's known stack when sources show it.

## 9. High-level architecture - <short name>
The services with one-line responsibilities, synchronous vs asynchronous boundaries, and
external dependencies. Include one fenced `d2` diagram (`direction: down`, 6–12 nodes, every
edge labelled with its action, no D2 reserved words such as `index` as node IDs). Then walk the
main write flow and the main read flow as numbered steps.

## 10. Read/write path and consistency - <short name>
Where strong consistency is required and where eventual consistency is acceptable, and how each
is achieved: transactions, conditional writes, optimistic locking, idempotency, outbox, or
sagas. Name the race conditions and how they are prevented.

## 11. Caching - <short name>
What is cached and where (client, CDN, Redis, in-process), key format, TTL, eviction policy,
cache-aside or write-through, invalidation, expected hit rate, and hot-key mitigation. Note that
deleting a cache key narrows, but does not eliminate, the stale-read window.

## 12. Sharding, partitioning and replication - <short name>
Partition key and why it spreads load, hot-partition handling, resharding, replication factor,
leader/follower or multi-leader, multi-region strategy, failover, RPO/RTO, and backups.

## 13. Async processing, queues and fan-out - <short name>
Queues or streams (for example Kafka, SQS, Kinesis), topics and partitions, consumer groups,
delivery semantics, retries with backoff, dead-letter queues, ordering, backpressure, and
scheduled jobs.

## 14. Search and indexing - <short name>
Search or secondary lookups, the index technology, how the index is updated and how stale it
may be. If the problem has no search component, say so and describe the lookups it does need.

## 15. Security, auth, rate limiting and abuse - <short name>
Authentication and authorization, PII and encryption, rate limits by user and IP, abuse or
fraud vectors specific to this product, and compliance (for example GDPR deletion, PCI).

## 16. Reliability, monitoring and SLOs - <short name>
SLOs with targets, key metrics and alerts, dashboards, tracing, graceful degradation and
fallbacks, load shedding, and rollout safety (canary, feature flags).

## 17. Deep dives - <short name>
The areas the interviewer is most likely to push on for this company. For each: the
problem, two options compared, the choice, and its cost.

## 18. Bottlenecks, trade-offs and evolution - <short name>
What breaks first at 10× scale and the metric that reveals it, key trade-offs made, and how
the design evolves (MVP → current scale → 10×).

## 19. Company-specific twists - <short name>
Constraints particular to <Company>'s market, regulation, product, or known stack that set a
strong answer apart from a generic one.

## 20. Follow-up questions - <short name>
The likely follow-ups, numbered, each with a direct answer.

## 21. 45-minute walkthrough - <short name>
A timed script of what to say: 0–5 min clarify (§3–4), 5–10 estimation (§5), 10–20 API, data
model, and high-level design with a buy-in checkpoint (§6–9), 20–38 deep dives the interviewer
picks (§10–17), 38–45 bottlenecks and wrap-up (§18). For each phase give the one-sentence
recommendation and the one "watch out" to mention.

## 22. Sources - <short name>
Numbered URLs cited in this file as [S1], [S2], and so on. Repeat them in every file so each
document stands alone. Mark search-snippet-only sources `(snippet only)`.
````
