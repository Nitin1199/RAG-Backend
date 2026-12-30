# Evaluation

Offline and live evaluation are separate. Only the offline one is safe to run
without service access or cost.

## Offline (mocked, no external calls)

```bash
npm run eval:offline                       # reports in evaluation-results/offline/<runId>/
npm run eval:offline -- /some/directory    # or elsewhere
```

It reads `offline/syntheticDataset.json` (synthetic examples, not SGS golden
questions), filters fixture documents with the real authorization filter, and
checks written fixture answers. It does not run `ragService`, search or a model,
so it measures the harness and the filter, **not RAG quality**. It does not load
`.env`, so settings such as `PII_MODE` have no effect. Keep `offline/` free of
configuration and service imports; `offlineEvaluation.test.ts` enforces this.

A case with `expectedFailures` is a control: its fixture is deliberately wrong,
and it passes only if exactly those failures are detected.

## Live (real Azure, LLM and Cosmos calls)

| Command | What it does |
| --- | --- |
| `npx tsx src/tests/testAnswerEvaluation.ts` | Answers `answerEvaluationDataset` through `askQuestion`; creates real conversations. |
| `npm run eval:retrieval -- --live` | Retrieval evaluation, see below. Embeddings and search only: no LLM or Cosmos. |

Manual answer scores belong to one run. Score the saved run
(`evaluation-results/live/<runId>.json`) in a JSON file with the same `runId`,
then pass both files to `testAnswerEvaluation.ts`; that step makes no live calls.

## Retrieval (dedicated index)

Measures whether search returns the right chunks for `retrieval/corpus.json`
(synthetic documents and questions). It runs the real `searchDocuments` against
`EVAL_SEARCH_INDEX`, never the application's index.

1. Set `EVAL_SEARCH_INDEX` (with `eval` as a hyphen-separated part, such as
   `rag-eval`). The search endpoint, key, semantic configuration name and
   embedding deployment are the application's.
2. `npm run eval:retrieval:setup` shows the plan; `-- --apply` creates the index
   and uploads the corpus. It never changes an existing index: after editing the
   corpus, delete the evaluation index and create it again.
3. `npm run eval:retrieval` shows the plan; `-- --live` runs it and writes
   `evaluation-results/retrieval/<runId>/results.json` and `report.md`.

The run stops if the index does not hold exactly the corpus. It exits with an
error on any unauthorized chunk, wrong filter result or failed case; low recall
is a measurement, not a failure.

- **Retrieved** is the service's top 8; **returned** is what is left after the
  rerank threshold and deduplication.
- **Recall@8**: expected documents, or evidence quotes, found in the retrieved
  chunks. A retrieved document does not count as finding its evidence.
- **Precision@8**: relevant slots divided by 8, so empty slots count against it.
- **Threshold loss**: retrieved chunks with evidence that were not returned.
- **Context retention**: returned chunks with evidence that fit the prompt's
  document budget.

Follow-up cases search with a `rewrittenQuery` written by hand, so query
rewriting itself is **not** evaluated.

## Shared

`refusalClassifier.ts` and `citationValidator.ts` are used offline and can be
used on live output. Refusals are recognised by their two exact sentences; a
refusal mixed with other text is `partial_refusal`.
