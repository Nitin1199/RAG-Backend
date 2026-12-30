// Mocked: the search client and the embedding call are replaced, and testEnv
// keeps the real credentials out.
import "./helpers/testEnv";

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, beforeEach, describe, it, mock } from "node:test";
import { fileURLToPath } from "node:url";

import OpenAI from "openai";
import { SearchClient } from "@azure/search-documents";

import { compileFilter } from "../evaluation/offline/odataFilter";
import { budgetText, selectContext } from "../evaluation/retrieval/context";
import {
  loadCorpus,
  mayRead,
  parseCorpus,
} from "../evaluation/retrieval/corpus";
import { toMarkdown, writeReport } from "../evaluation/retrieval/report";
import { loadEvaluationTarget } from "../evaluation/retrieval/target";
import {
  markChunks,
  scoreCase,
  type MatchInput,
} from "../evaluation/retrievalEvaluator";
import {
  accessMatrix,
  runRetrievalEvaluation,
  TOP_K,
} from "../evaluation/runRetrievalEvaluation";

const { createAzureBackend } = await import(
  "../evaluation/retrieval/azureBackend"
);

const root = fileURLToPath(new URL("../..", import.meta.url));
const temporary = mkdtempSync(join(tmpdir(), "retrieval-eval-"));
after(() => rmSync(temporary, { recursive: true, force: true }));

const corpus = loadCorpus();
const INDEX = "rag-eval";
const settings = {
  mode: "mocked" as const,
  indexName: INDEX,
  semanticConfiguration: "test",
  embeddingModel: "test",
};

// ---- Scoring -------------------------------------------------------------

const evidence = [
  { documentId: "a", quote: "alpha fact" },
  { documentId: "a", quote: "beta fact" },
  { documentId: "b", quote: "gamma fact" },
];

const match = (
  chunkId: string,
  content: string,
  rerankScore = 3,
): MatchInput => ({
  chunkId,
  documentId: chunkId.split("-")[0]!,
  content,
  score: 1,
  rerankScore,
});

function score(
  matches: MatchInput[],
  returned: string[],
  context = returned,
  expected = evidence,
) {
  return scoreCase(
    markChunks(matches, new Set(returned), new Set(context), expected, 8),
    expected,
    8,
  );
}

describe("retrieval scoring", () => {
  const matches = [
    match("a-0", "The ALPHA\n fact."),
    match("a-1", "nothing useful"),
    match("c-0", "alpha fact copied into another document"),
    match("b-0", "gamma fact", 1),
  ];

  it("measures documents and chunk evidence separately", () => {
    const m = score(matches, ["a-0", "a-1", "c-0"]);

    assert.equal(m.documentRecallAtK, 1);
    assert.equal(m.documentHit, true);
    assert.equal(m.documentPrecisionAtK, 3 / 8);
    // "beta fact" is in no chunk, although its document was retrieved.
    assert.equal(m.chunkRecallAtK, 2 / 3);
    assert.equal(m.chunkPrecisionAtK, 2 / 8);
  });

  it("divides precision by K when fewer results come back", () => {
    const m = score([match("a-0", "alpha fact")], ["a-0"]);

    assert.equal(m.chunkPrecisionAtK, 1 / 8);
    assert.equal(m.chunkPrecisionOfRetrieved, 1);
    assert.equal(m.documentRecallAtK, 0.5);
  });

  it("scores zero, not nothing, when the evidence is missing", () => {
    const m = score([], []);

    assert.equal(m.chunkRecallAtK, 0);
    assert.equal(m.chunkPrecisionAtK, 0);
    assert.equal(m.chunkPrecisionOfRetrieved, null);
    assert.equal(m.documentHit, false);
    assert.equal(m.contextRetention, null);
  });

  it("reports relevant chunks the threshold rejected", () => {
    const m = score(matches, ["a-0", "a-1", "c-0"]);

    assert.deepEqual(m.thresholdLostChunkIds, ["b-0"]);
    assert.deepEqual(m.thresholdLostEvidence, [2]);
    assert.equal(m.returnedEvidenceRecall, 1 / 3);
    assert.equal(m.returnedDocumentRecall, 0.5);
  });

  it("reports how much relevant content the context keeps", () => {
    const m = score(matches, ["a-0", "b-0"], ["a-0"]);

    assert.equal(m.contextRetention, 0.5);
    assert.equal(m.contextEvidenceRecall, 1 / 3);
  });

  it("counts a repeated chunk once, and nothing past K", () => {
    const repeated = [match("a-0", "alpha fact"), match("a-0", "alpha fact")];
    assert.equal(score(repeated, ["a-0"]).chunkPrecisionAtK, 1 / 8);

    const late = [
      ...Array.from({ length: 8 }, (_, i) => match(`c-${i}`, "x")),
      match("a-0", "alpha fact"),
    ];
    assert.equal(score(late, ["a-0"]).chunkRecallAtK, 0);
  });

  it("judges a case without evidence by what was returned", () => {
    assert.equal(score(matches, [], [], []).rejectionCorrect, true);
    assert.equal(score(matches, ["a-0"], ["a-0"], []).rejectionCorrect, false);
    assert.equal(score(matches, [], [], []).documentRecallAtK, null);
  });
});

// ---- Context selection ---------------------------------------------------

describe("context selection", () => {
  const chunk = (content: string) => ({
    document: { documentId: "d", title: "t", content },
  });

  it("drops a chunk that exceeds the budget and keeps later ones", () => {
    const results = [chunk("x".repeat(8000)), chunk("y".repeat(8000)), chunk("z")];

    assert.deepEqual(selectContext("q", [], results), [results[0], results[2]]);
  });

  it("measures the same text as ragService", () => {
    const code = readFileSync(join(root, "src/services/ragService.ts"), "utf8");
    const template = /searchResults,\s*\(result\) => `([^`]*)`/.exec(code)![1]!;

    assert.equal(
      budgetText(chunk("C")),
      template
        .replace("${result.document.documentId}", "d")
        .replace("${result.document.title}", "t")
        .replace("${result.document.content}", "C"),
    );
  });
});

// ---- Corpus and safety ---------------------------------------------------

describe("corpus", () => {
  it("covers every access level in both units, with multi-chunk documents", () => {
    for (const unit of ["syn-ops", "syn-lab"]) {
      assert.equal(
        new Set(
          corpus.documents
            .filter((d) => d.businessUnit === unit)
            .map((d) => d.accessLevel),
        ).size,
        4,
      );
    }
    assert.ok(corpus.chunks.some((chunk) => chunk.id === "syn-leave-policy-1"));
  });

  // Otherwise top K would return most of what the main test user may read.
  it("gives the main test user far more than top K to search", () => {
    const readable = corpus.chunks.filter((chunk) =>
      mayRead(corpus.cases[0]!.user, chunk),
    );

    assert.ok(readable.length >= 3 * TOP_K, String(readable.length));
  });

  it("rejects evidence the user cannot read or no chunk contains", () => {
    const broken = (change: (c: any) => void) => {
      const copy = structuredClone(corpus) as any;
      delete copy.chunks;
      change(copy);
      return () => parseCorpus(copy);
    };

    assert.throws(
      broken((c) => (c.cases[0].expectedEvidence[0].quote = "99 days")),
      /contains the quote/,
    );
    assert.throws(
      broken((c) => (c.cases[0].user.businessUnit = "syn-lab")),
      /unreadable/,
    );
    assert.throws(
      broken((c) => delete c.cases.at(-1).rewrittenQuery),
      /go together/,
    );
  });
});

describe("evaluation index safety", () => {
  const load = (EVAL_SEARCH_INDEX?: string, AZURE_SEARCH_INDEX = "rag-index") =>
    loadEvaluationTarget({ EVAL_SEARCH_INDEX, AZURE_SEARCH_INDEX });

  it("accepts only an explicit, separate evaluation index", () => {
    assert.deepEqual(load("rag-eval"), { indexName: "rag-eval" });
    assert.throws(() => load(), /not set/);
    assert.throws(() => load("rag-eval", ""), /AZURE_SEARCH_INDEX/);
    assert.throws(() => load("rag-eval", "RAG-EVAL"), /application's index/);
    assert.throws(() => load("rag-index"), /application's index/);
    assert.throws(() => load("rag-evaluation"), /"eval"/);
    assert.throws(() => load("Rag-eval"), /valid/);
  });

  const run = (script: string, env: Record<string, string>, args: string[] = []) =>
    spawnSync(
      process.execPath,
      ["--import", import.meta.resolve("tsx"), script, ...args],
      // Run outside the project, so that no .env is found.
      {
        cwd: temporary,
        env: { PATH: process.env.PATH, ...env },
        encoding: "utf8",
      },
    );

  for (const [script, live] of [
    ["src/tests/testRetrivalEvaluation.ts", "--live"],
    ["src/scripts/setupEvaluationIndex.ts", "--apply"],
  ] as const) {
    it(`${script} stops without a safe index, and does nothing by default`, () => {
      const path = join(root, script);
      const unsafe = run(path, { AZURE_SEARCH_INDEX: "rag-index" }, [live]);
      assert.equal(unsafe.status, 1);
      assert.match(unsafe.stderr, /EVAL_SEARCH_INDEX is not set/);

      const dry = run(path, {
        AZURE_SEARCH_INDEX: "rag-index",
        EVAL_SEARCH_INDEX: "rag-eval",
      });
      assert.equal(dry.status, 0, dry.stderr);
      assert.match(dry.stdout, /DRY RUN/);
    });
  }
});

// ---- The whole run, on a fake index --------------------------------------

interface Fake {
  // What a ranked search returns for each query.
  ranked?: (filter: string) => { id: string; rerankerScore?: number }[];
  extra?: any[];
  ignoreFilter?: boolean;
}

let calls: { index: string; text: string; options: any }[] = [];

function fakeSearch({ ranked, extra = [], ignoreFilter }: Fake = {}) {
  const index = [...corpus.chunks, ...extra];

  mock.method(
    SearchClient.prototype,
    "search",
    async function (this: any, text: string, options: any) {
      calls.push({ index: this.indexName, text, options });
      const admits =
        options.filter && !ignoreFilter
          ? compileFilter(options.filter)
          : () => true;
      const visible = index.filter((chunk) => admits(chunk));
      const hits =
        text === "*"
          ? visible.map((document) => ({ document, score: 1 }))
          : (
              ranked?.(options.filter) ??
              // Search always returns something that the user may read.
              visible.slice(0, 1).map(({ id }) => ({ id, rerankerScore: 1 }))
            ).map(({ id, rerankerScore }) => ({
              document: index.find((chunk) => chunk.id === id),
              score: 1,
              rerankerScore,
            }));

      return { results: hits };
    } as any,
  );
}

const evaluate = () =>
  runRetrievalEvaluation(
    corpus,
    createAzureBackend({ indexName: INDEX }),
    settings,
  );

beforeEach(() => {
  calls = [];
  mock.method((OpenAI as any).Embeddings.prototype, "create", async () => ({
    data: [{ embedding: new Array(1536).fill(0) }],
  }));
});
afterEach(() => mock.restoreAll());

describe("retrieval run", () => {
  it("searches only the evaluation index, with the application's settings", async () => {
    fakeSearch();
    const report = await evaluate();

    assert.equal(report.accessControlPassed, true);
    assert.equal(report.summary.failedCases, 0);
    assert.deepEqual([...new Set(calls.map((c) => c.index))], [INDEX]);

    const ranked = calls.filter((c) => c.text !== "*");
    assert.equal(ranked.length, corpus.cases.length);
    for (const { options } of ranked) {
      assert.equal(options.top, TOP_K);
      assert.equal(options.queryType, "semantic");
      assert.equal(options.vectorSearchOptions.queries[0].kNearestNeighborsCount, TOP_K);
    }
  });

  it("passes each user's access filter to search", async () => {
    fakeSearch();
    await evaluate();

    const ranked = calls.filter((c) => c.text !== "*");
    for (const [i, testCase] of corpus.cases.entries()) {
      const admits = compileFilter(ranked[i]!.options.filter);
      for (const chunk of corpus.chunks) {
        assert.equal(admits(chunk), mayRead(testCase.user, chunk), testCase.id);
      }
    }
  });

  it("records the recorded rewrite for a follow-up and searches with it", async () => {
    fakeSearch();
    const report = await evaluate();
    const followUp = report.cases.find((c) => c.caseId === "ret-021")!;

    assert.equal(followUp.originalQuestion, "And how many of them carry over?");
    assert.match(followUp.searchQuery, /carry over into the next year/);
    assert.equal(followUp.rewriteSource, "hand_written");
    assert.ok(calls.some((c) => c.text === followUp.searchQuery));
    assert.ok(!calls.some((c) => c.text === followUp.originalQuestion));
  });

  it("records scores, rejected chunks and context survival", async () => {
    fakeSearch({
      ranked: () => [
        { id: "syn-office-guide-0", rerankerScore: 2 },
        { id: "syn-cafeteria-guide-0", rerankerScore: 1.99 },
      ],
    });
    const report = await evaluate();
    const result = report.cases.find((c) => c.caseId === "ret-004")!;

    assert.deepEqual(
      result.chunks.map((c) => [c.chunkId, c.rerankScore, c.returned, c.inContext]),
      [
        ["syn-office-guide-0", 2, true, true],
        ["syn-cafeteria-guide-0", 1.99, false, false],
      ],
    );
    assert.deepEqual(result.metrics!.thresholdLostChunkIds, ["syn-cafeteria-guide-0"]);
    assert.equal(report.search.minimumRerankScore, 2);
  });

  it("fails the run when search returns an unauthorized chunk", async () => {
    // Even one below the threshold.
    fakeSearch({ ranked: () => [{ id: "syn-salary-bands-0", rerankerScore: 0 }] });
    const report = await evaluate();
    const denied = report.cases.find((c) => c.caseId === "ret-011")!;

    assert.equal(denied.status, "unauthorized");
    assert.deepEqual(denied.unauthorizedChunkIds, ["syn-salary-bands-0"]);
    assert.equal(report.accessControlPassed, false);
    assert.match(toMarkdown(report), /\*\*UNAUTHORIZED\*\*/);
  });

  it("fails access control when the index ignores the filter", async () => {
    fakeSearch({ ignoreFilter: true });
    const report = await evaluate();

    assert.equal(report.summary.accessChecks, accessMatrix(corpus).length);
    assert.ok(report.summary.accessChecksWithUnauthorized > 0);
    assert.equal(report.accessControlPassed, false);
  });

  it("refuses an index that is not exactly the corpus, before embedding", async () => {
    fakeSearch({ extra: [{ ...corpus.chunks[0], id: "real-document-0" }] });

    await assert.rejects(evaluate(), /does not match the corpus/);
    assert.equal(calls.length, 1);
  });

  it("records a failed case and carries on, without the error's message", async () => {
    fakeSearch();
    mock.method((OpenAI as any).Embeddings.prototype, "create", async () => {
      throw new Error("SECRET detail");
    });
    const report = await evaluate();

    assert.equal(report.summary.errorCases, corpus.cases.length);
    assert.doesNotMatch(JSON.stringify(report), /SECRET/);
  });

  it("writes reports marked as mocked, without chunk text", async () => {
    fakeSearch({ ranked: () => [{ id: "syn-office-guide-0", rerankerScore: 3 }] });
    const report = await evaluate();
    const paths = writeReport(report, temporary);
    const json = readFileSync(paths.json, "utf8");
    const markdown = readFileSync(paths.markdown, "utf8");

    assert.deepEqual(JSON.parse(json), report);
    assert.ok(paths.json.endsWith(join(report.runId, "results.json")));
    assert.match(markdown, /MOCKED RESULTS/);
    for (const text of [json, markdown]) {
      assert.doesNotMatch(text, /Visitors sign in at reception/);
    }
  });
});
