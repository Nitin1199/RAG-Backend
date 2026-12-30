# Evaluation

## 1. Overview and purpose

Checks the RAG chatbot against synthetic data: whether search returns the right
chunks, whether access control holds, and whether the evaluation harness itself
behaves. Offline and live evaluation are separate. Only offline evaluation, the
tests and the dry runs are safe to run without service access or cost.

No result here measures retrieval over production documents.

## 2. Status

| Phase | Scope | Status |
| --- | --- | --- |
| 2 | Offline evaluation runner and synthetic dataset | Completed, locally validated |
| 3 | Retrieval evaluation, `baseline` corpus | Completed, live-validated |
| 4 | `hard` corpus and robustness metrics | Implemented and locally validated, **not live-validated** |

Phase 4 local validation: 583 of 583 backend tests pass, the TypeScript check
and build succeed, and no live Azure calls were made.

**Pending approval or confirmation** before a Phase 4 live run is listed in
[section 10](#10-limitations-pending-confirmations-and-next-steps).

## 3. Architecture and components

| Path (from `src/`) | Role |
| --- | --- |
| `evaluation/offline/` | Offline runner, dataset, filter interpreter and report |
| `evaluation/retrieval/corpus.json`, `corpus-hard.json` | `baseline` and `hard` corpora with their cases |
| `evaluation/retrieval/corpus.ts` | Loads and validates a corpus, cuts it with the real chunker |
| `evaluation/retrieval/options.ts`, `target.ts` | Command-line options; refuses an unsafe index name |
| `evaluation/retrieval/azureBackend.ts` | Runs the real `searchDocuments` against the evaluation index |
| `evaluation/retrieval/context.ts` | Which returned chunks would fit the prompt |
| `evaluation/retrieval/report.ts` | Writes `results.json` and `report.md` |
| `evaluation/runRetrievalEvaluation.ts` | Index check, access checks, cases, summary, stability |
| `evaluation/retrievalEvaluator.ts` | Scores one case |
| `evaluation/refusalClassifier.ts`, `citationValidator.ts` | Refusal and citation checks |
| `evaluation/runAnswerEvaluation.ts` and related files | Live answer evaluation with manual scoring |
| `scripts/setupEvaluationIndex.ts` | Creates and fills an evaluation index |
| `tests/testRetrivalEvaluation.ts` | Entry point of `eval:retrieval` |

`refusalClassifier.ts` and `citationValidator.ts` are used offline and can be
used on live output. Refusals are recognised by their two exact sentences; a
refusal mixed with other text is `partial_refusal`.

## 4. Phase 3 baseline (live-validated)

Run `9ffeecea-6233-4b53-b99b-1adbbca97c42` against the `rag-eval` index, with
the `baseline` corpus: 27 synthetic documents, 32 chunks, 22 cases.

| Measure | Result |
| --- | --- |
| Document Recall@8 | 1.00 |
| Evidence-chunk Recall@8 | 1.00 |
| Recall after threshold | 1.00 |
| Access control, 30 user combinations | Passed |
| Unauthorized chunks returned | None |
| Unanswerable and no-access cases that returned nothing | 7 of 7 |

**This is a working baseline, not proof of production-quality retrieval.** The
corpus is small and relatively easy: in 4 of the answerable cases the user can
read 8 chunks or fewer, so recall there says little about ranking.

## 5. Phase 4 harder corpus (not yet live-validated)

`retrieval/corpus-hard.json` adds versions, near-duplicates, long documents and
tables: 71 synthetic documents, 187 chunks (153 readable by the main test user)
and 69 cases.

| Case category | Cases |
| --- | --- |
| Version (current, historical, proposed) | 15 |
| Access control | 15 |
| Near-duplicate | 12 |
| Unanswerable | 8 |
| Multi-section | 7 |
| Multi-document | 6 |
| Follow-up | 5 |
| Table | 1 |

Follow-up cases search with a `rewrittenQuery` written by hand, so query
rewriting itself is **not** evaluated.

### Evidence labels

Each question labels chunks for itself: **supporting** (meets a requirement),
**outdated** (answers from a version that is not current), **distractor** (looks
right, applies to something else) or neutral. The labels are specific to the
question: an archived document is supporting when the question asks about its
period, and outdated when it asks about current policy.

### Metrics

**Retrieved** is the service's top 8; **returned** is what is left after the
rerank threshold and deduplication.

| Metric | Meaning |
| --- | --- |
| Recall@8 | Expected documents, or evidence quotes, found in the retrieved chunks. A retrieved document does not count as finding its evidence. |
| Precision@8 | Relevant slots divided by 8, so empty slots count against it |
| Threshold loss | Retrieved chunks with evidence that were not returned |
| Context retention | Returned chunks with evidence that fit the prompt's document budget |

Added in Phase 4. These are implemented and tested locally; **there are no
measured values for the `hard` corpus yet**.

| Metric | Meaning |
| --- | --- |
| Complete | Every requirement of a case met, before and after the threshold |
| MRR, nDCG@8 | How high supporting chunks rank |
| Returned precision | Supporting share of the returned chunks |
| Wrong above supporting | Outdated or distractor chunks ranked higher |
| Outdated and distractor exposure | Such chunks retrieved or returned; outdated ones also in context |
| Outdated only | Outdated evidence returned with no supporting chunk |
| Non-current returned | Non-supporting chunks of old or draft documents returned |
| Threshold margin | Weakest supporting rerank score minus the threshold |
| Inseparable cases | No threshold would keep all supporting chunks and drop all others |
| Stability | With `--repeat`, how results move between passes. Other metrics come from the first pass. |

A run is **invalid** on a missing rerank score, no results at all for a user who
can read something, or no observed threshold. It is left out of the metrics and
fails the command.

## 6. Offline evaluation and local tests

None of these calls a service.

```bash
npm run eval:offline                       # reports in evaluation-results/offline/<runId>/
npm run eval:offline -- /some/directory    # or elsewhere
npm test                                   # all backend tests, in-memory fakes
npm run build                              # TypeScript check and build into dist/
```

Offline evaluation reads `offline/syntheticDataset.json` (synthetic examples,
not SGS golden questions), filters fixture documents with the real authorization
filter, and checks written fixture answers. It does not run `ragService`, search
or a model, so it measures the harness and the filter, **not RAG quality**. It
does not load `.env`, so settings such as `PII_MODE` have no effect. Keep
`offline/` free of configuration and service imports;
`offlineEvaluation.test.ts` enforces this.

A case with `expectedFailures` is a control: its fixture is deliberately wrong,
and it passes only if exactly those failures are detected.

## 7. Retrieval evaluation

Runs the real `searchDocuments` against `EVAL_SEARCH_INDEX`, never the
application's index. No LLM or Cosmos calls. Choose the corpus with `--corpus`:
`baseline` (default) or `hard`. Each corpus needs its own index, named in
`EVAL_SEARCH_INDEX`.

### Dry runs (no calls)

```bash
npm run eval:retrieval:setup -- --corpus hard          # what setup would create
npm run eval:retrieval -- --corpus hard --repeat 3     # what a run would call
```

Both need `EVAL_SEARCH_INDEX` and `AZURE_SEARCH_INDEX` (see
[section 8](#8-environment-and-configuration)). Leave out `--corpus hard` for
the baseline.

### Live commands (real Azure calls)

> Do not run these for Phase 4 until the items in
> [section 10](#10-limitations-pending-confirmations-and-next-steps) are
> confirmed.

```bash
npm run eval:retrieval:setup -- --corpus hard --apply        # creates an index, uploads the corpus
npm run eval:retrieval -- --corpus hard --repeat 3 --live    # evaluates it
```

- Setup makes one embedding call per chunk and only creates a new index; it
  never changes an existing one. After editing a corpus, delete its evaluation
  index and create it again.
- `--repeat` takes 1 to 5 (default 1). Each pass makes one embedding call and
  one semantic query per case.
- A run also lists the index without ranking, to check that it holds exactly the
  corpus (it stops if not) and to check access for each user combination.
- The command exits with an error on any unauthorized chunk, wrong filter
  result or failed case. Low recall is a measurement, not a failure.

| Corpus | Setup embeddings | Passes | Embeddings | Semantic queries | Unranked queries |
| --- | --- | --- | --- | --- | --- |
| `baseline` | 32 | 1 | 22 | 22 | 31 |
| `hard` (proposed) | 187 | 3 | 207 | 207 | 55 |

### Live answer evaluation

Separate from retrieval evaluation: it calls search, the LLM and Cosmos, and
creates real conversations.

```bash
npx tsx src/tests/testAnswerEvaluation.ts                              # saves evaluation-results/live/<runId>.json
npx tsx src/tests/testAnswerEvaluation.ts <run.json> <scores.json>     # reports manual scores, no live calls
```

Manual scores belong to one run: `scores.json` carries the same `runId`.

## 8. Environment and configuration

Settings come from `.env` (not committed). Variables already set in the shell
take precedence over it.

| Variable | Used for |
| --- | --- |
| `EVAL_SEARCH_INDEX` | The evaluation index. No default. Lowercase letters, digits and hyphens, with `eval` as a hyphen-separated part (such as `rag-eval`), and different from `AZURE_SEARCH_INDEX` |
| `AZURE_SEARCH_INDEX` | The application's index; required so that it can be refused |
| `AZURE_SEARCH_ENDPOINT`, `AZURE_SEARCH_ADMIN_KEY` | The search service |
| `AZURE_SEARCH_SEMANTIC` | Semantic configuration name, also created on the evaluation index |
| `FOUNDRY_ENDPOINT`, `FOUNDRY_API_KEY`, `FOUNDRY_EMBEDDING_DEPLOYMENT` | Embeddings (1536 dimensions) |

A dry run needs only the first two. A live run loads the whole application
configuration, so **every** variable required by `src/config/env.ts` must be
set, including those evaluation does not use.

To name the index for one command without editing `.env`:

```bash
EVAL_SEARCH_INDEX=<name-with-eval> npm run eval:retrieval -- --corpus hard
```

## 9. Baseline preservation and results

- `retrieval/corpus.json` is the Phase 3 corpus. **Do not edit it**: the first
  results rest on it, and `retrievalRobustness.test.ts` checks its hash.
- `evaluation-baselines/phase3/` holds a copy of the Phase 3 code, corpus and
  results, for reference. Verify its 17 files with:

  ```bash
  (cd evaluation-baselines/phase3 && sha256sum -c SHA256SUMS)
  ```

- Replaying the stored Phase 3 search results through the Phase 4 scorer
  reproduced all 24 summary fields and every stored case metric.

| Output | Location |
| --- | --- |
| Offline reports | `evaluation-results/offline/<runId>/` |
| Retrieval reports | `evaluation-results/retrieval/<runId>/results.json`, `report.md` |
| Answer runs | `evaluation-results/live/<runId>.json` |

`evaluation-results/` is ignored by Git, so copy anything that must be kept.
Each run has its own directory or file. Retrieval reports contain no chunk text.

## 10. Limitations, pending confirmations and next steps

### Limitations

- Phase 4 has no live retrieval results.
- The synthetic corpus and its labels need domain review.
- Some corpus text is templated and may not represent real enterprise documents.
- Table coverage is limited (one case).
- The corpus generator is not in the repository; `corpus-hard.json` is the
  source.
- There is no threshold sweep and no evaluation beyond the top 8.

### Pending confirmations

- **Business and security: access rule.** The filter lets a non-employee with a
  matching group read confidential and restricted documents, and the expected
  results assume it. Affected cases are marked `pendingConfirmation`
  (`hard-045`).
- **DevOps: Azure environment.** It must be confirmed before any further live
  evaluation.
- **Approval: resources and calls.** The proposed three-pass run needs a new
  index, which would take the last available index slot, and the calls listed in
  [section 7](#live-commands-real-azure-calls).

### Next steps

1. Review the corpus and labels, and get the confirmations above.
2. Create the `hard` index under a new `EVAL_SEARCH_INDEX` name, leaving the
   Phase 3 index as it is.
3. Run the three-pass evaluation and record the results.
