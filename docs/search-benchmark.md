# Ticket search benchmark

## Current desktop implementation

From the desktop checkout with Node 24 and the project dependencies installed, run either command by itself.

```sh
node --import tsx scripts/benchmark-index.mjs 100000
node --max-old-space-size=4096 --import tsx scripts/benchmark-index.mjs 1000000 --short
```

This runs the actual desktop service on a disposable encrypted SQLite account. The default fixture has three messages and a draft per ticket. The optional short fixture has one short message and no draft. It measures the cost of more rows while keeping disk usage bounded. Both variants use a single database in the OS temporary directory, generate tickets in batches of 2,000, check free space before starting and remove their temporary data on exit. Allow several GB of free memory for the scale run.

The inbox uses a contentless FTS5 trigram index with one stable document number per ticket. New and changed tickets enter an incremental queue. Pending tickets remain searchable while the event loop processes small batches. Literal matching against the current account and department removes false positives, including out-of-order trigrams. Deleting a ticket invalidates its index entry in the same transaction. The renderer filters small inboxes and short search terms locally.

The script checks every expected ID on every query. It reports five samples with the same warm process and the median for returning all matching IDs. The timings exclude UI debounce, IPC, rendering, network and AI. Loading includes constructing the service and reading ticket bodies into memory. Although the service reads in batches of 128, it still retains the visible inbox in memory.

### 100,000 full tickets

On Apple M3 Max with Node 24.18.0, the service loaded in 1.37 seconds. Initial backfill ran for 11.80 seconds and added 43.86 MB after checkpoint. The benchmark process peaked at 560 MiB including generation, load, indexing and search. [Recorded samples](search-benchmark-index.json)

| Literal query | Matching IDs | Median |
| --- | ---: | ---: |
| account | 25,000 | 40.13 ms |
| refund policy | 2,000 | 7.54 ms |
| webhook timeout | 100 | 0.82 ms |
| case9281 | 1 | 0.12 ms |
| nonexistentphrase | 0 | 0.23 ms |

### 1,000,000 short tickets

On the same machine the service loaded in 2.60 seconds. Initial backfill ran for 23.71 seconds and added 130.15 MB after checkpoint. The process peaked at 824 MiB. Broad queries still exceeded 50 ms because the service returns and verifies every match. This fixture uses shorter records than the 100,000-ticket run. [Recorded samples](search-benchmark-index-short.json)

| Literal query | Matching IDs | Median |
| --- | ---: | ---: |
| account | 250,000 | 350.36 ms |
| refund policy | 20,000 | 90.55 ms |
| webhook timeout | 1,000 | 2.49 ms |
| case9281 | 1 | 0.14 ms |
| nonexistentphrase | 0 | 0.24 ms |

## Earlier storage prototypes

Run from the desktop checkout with Node 24, project dependencies and ripgrep on PATH. Use a disposable working environment with a few GB free. Run one command at a time.

```sh
node --expose-gc --import tsx scripts/benchmark-search.mjs 100000 3 > full.json
node --expose-gc --import tsx scripts/benchmark-search.mjs 100000 3 --compact-only > compact.json
```

The program generates synthetic support conversations, creates isolated databases and files in the OS temporary directory, prints timings in milliseconds and removes its data after each run. File sync barriers are skipped only while generating the disposable fixture. These measurements do not compare write durability, migration speed or real-world ingestion. Never point benchmark code at an account. The profile wrapper uses temporary in-memory test keys, while database and record encryption use the desktop implementations.

### What the prototype measures

- **Account load** measures SQLite lookup, optional per-file loading and integrity checks or decryption, JSON parsing and filling the ticket map. It excludes application startup, opening the database, unwrapping keys, IPC and rendering.
- **Renderer fallback** uses the actual ticket matcher from the renderer against all loaded tickets. The first call builds cached lowercase strings. Subsequent queries reuse the same ticket objects. Replacing ticket objects can invalidate that cache.
- **Direct scans** return all matching IDs. SQLite uses a prepared case-sensitive substring query over JSON. A fresh ripgrep process uses fixed-string filename-only output against the JSON folder. The mapping of filenames to ticket IDs is prepared outside the timer. External programs cannot scan protected files as plaintext.
- **SQLite FTS5** here measures the original token-based prototypes. The desktop implementation above uses trigrams. The app already indexes guide text separately. The full variant stores a copy of searchable text. The compact variant uses a contentless index and fetches ticket bodies by ID. The separate ranked test orders by SQLite rank, limits to ten and loads and parses the matching JSON records.
- Index construction includes reading and parsing tickets, inserting text, optimizing and checkpointing. Size is incremental database allocation after checkpoint. The figures exclude the underlying ticket store.

### Interpretation

Five lowercase terms and phrases target the same tickets under all methods. Each full retrieval must return the identical set of ticket IDs. Ranking checks the expected count and verifies every returned ticket matches. Tokenized search differs from substring search for arbitrary punctuation, partial words and languages. The fixture has varied IDs, recurring language, and consistent record sizes. It cannot establish performance on every real inbox.

Three trials per query run on the same host without flushing the OS file cache. The renderer’s first search is measured once per backend. This is a local lexical retrieval benchmark. It excludes LLM inference, network access, embeddings, semantic ranking and end-to-end response quality.

### Local results, 27 December 2026

Apple M3 Max, 96 GB RAM, Node 24.18.0, ripgrep 16.0.0. The sample contained 100,000 tickets totaling 251.1 MB of JSON. All result-set checks passed.

| Backend | Median load | First filter after load | Median repeat filter |
| --- | ---: | ---: | ---: |
| SQLite | 480 ms | 262 ms | 120 ms |
| JSON files | 3,875 ms | 222 ms | 121 ms |
| Encrypted SQLite | 1,391 ms | 231 ms | 127 ms |
| Encrypted files | 5,583 ms | 238 ms | 121 ms |

Direct scans across all tickets took a median 302 ms with SQLite, 1,042 ms with ripgrep and 1,249 ms with encrypted SQLite. A compact FTS5 index took 2.79 seconds to build and added 59.9 MB on plain SQLite. The encrypted variant took 5.28 seconds and added 67.7 MB. The full FTS5 copy used 470.5 MB and 478.4 MB of extra database allocation respectively.

| Query | Matches | Compact FTS5, up to 10 ranked tickets | Same, encrypted |
| --- | ---: | ---: | ---: |
| account | 25,000 | 9.112 ms | 8.951 ms |
| refund policy | 2,000 | 1.036 ms | 0.974 ms |
| webhook timeout | 100 | 0.100 ms | 0.165 ms |
| case9281 | 1 | 0.016 ms | 0.016 ms |
| nonexistentphrase | 0 | 0.010 ms | 0.008 ms |

The ranked prototype returns only ten tickets. Its timings cannot establish how long the desktop takes to find every literal substring match.

Raw samples are in [full](search-benchmark-full.json) and [compact](search-benchmark-compact.json). Each search array follows the query order, with three timings per query.
