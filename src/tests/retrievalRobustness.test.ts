// Phase 4: the harder corpus, question-specific evidence roles, robustness
// metrics, invalid runs and repeated passes. Mocked, like
// retrievalEvaluation.test.ts.
import "./helpers/testEnv";

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";

import OpenAI from "openai";
import { SearchClient } from "@azure/search-documents";

import { compileFilter } from "../evaluation/offline/odataFilter";
import {
  CORPORA,
  corpusHash,
  loadCorpus,
  mayRead,
  parseCorpus,
  requirementsOf,
} from "../evaluation/retrieval/corpus";
import { parseOptions } from "../evaluation/retrieval/options";
import { toMarkdown } from "../evaluation/retrieval/report";
import {
  markChunks,
  scoreCase,
  type MatchInput,
  type Negatives,
} from "../evaluation/retrievalEvaluator";
import {
  accessMatrix,
  runRetrievalEvaluation,
  stabilityOf,
  TOP_K,
} from "../evaluation/runRetrievalEvaluation";

const { createAzureBackend } = await import(
  "../evaluation/retrieval/azureBackend"
);

const hard = loadCorpus(CORPORA.hard);
const caseById = (id: string) => hard.cases.find((c) => c.id === id)!;
const caseAsking = (question: string) =>
  hard.cases.find((c) => c.question === question)!;

describe("baseline corpus", () => {
  it("is byte for byte the one the Phase 3 results were measured on", () => {
    assert.equal(corpusHash(CORPORA.baseline), "58ba4d937868676c09656fcfdeeff19a133f453e8cf6831e36a6ee4e58b4f8b4");
    assert.equal(loadCorpus().chunks.length, 32);
  });
});

describe("hard corpus", () => {
  it("gives the main user far more than the reranker could be handed", () => {
    const user = hard.cases[0]!.user;
    const readable = hard.chunks.filter((chunk) => mayRead(user, chunk));

    assert.ok(readable.length >= 150, String(readable.length));
  });

  it("has long documents whose evidence is in separate chunks", () => {
    const testCase = hard.cases.find((c) => c.category === "multi_section")!;
    const chunkIds = requirementsOf(testCase).map(
      (r) =>
        hard.chunks.find(
          (chunk) =>
            chunk.documentId === r.anyOf[0]!.documentId &&
            chunk.content.includes(r.anyOf[0]!.quote),
        )!.id,
    );

    assert.equal(new Set(chunkIds).size, chunkIds.length);
  });

  it("chunks a table document by rows, under its headings", () => {
    const tables = hard.chunks.filter(
      (chunk) =>
        chunk.documentId === "syn-equipment-2026" &&
        chunk.content.includes("| Grade | Laptop |"),
    );

    assert.ok(tables.length > 0);
    assert.match(tables[0]!.content, /Standard issue by grade/);
  });

  it("labels the archived policy by question, not by document", () => {
    const archived = "syn-leave-2019";
    const now = caseAsking("How many days of annual leave do I get?");
    const then = caseAsking("How many days of holiday did staff get in 2019?");
    const has = (items: { documentId: string }[] | undefined) =>
      items?.some((item) => item.documentId === archived) ?? false;
    const supports = (testCase: typeof now) =>
      has(requirementsOf(testCase).flatMap((r) => r.anyOf));

    assert.deepEqual([supports(now), has(now.outdated)], [false, true]);
    assert.deepEqual([supports(then), has(then.outdated)], [true, false]);
  });

  it("marks the cases that rest on the unconfirmed access rule", () => {
    const pending = hard.cases.filter((c) => c.pendingConfirmation);

    assert.ok(pending.length > 0);
    // Every case a non-employee's group decides is among them.
    for (const testCase of hard.cases) {
      const viaGroup = requirementsOf(testCase)
        .flatMap((r) => r.anyOf)
        .some(({ documentId }) =>
          ["confidential", "restricted"].includes(
            hard.documents.find((d) => d.documentId === documentId)!.accessLevel,
          ),
        );

      if (!testCase.user.isEmployee && viaGroup) {
        assert.ok(testCase.pendingConfirmation, testCase.id);
      }
    }
  });

  it("rejects labels that cannot be right", () => {
    const broken = (change: (c: any) => void) => {
      const copy = structuredClone(hard) as any;
      delete copy.chunks;
      change(copy);
      return () => parseCorpus(copy);
    };
    const first = (c: any) => c.cases[0];

    assert.throws(
      broken((c) => first(c).outdated.push({ documentId: "syn-leave-2026", quote: "jury service" })),
      /is current/,
    );
    assert.throws(
      broken((c) => (first(c).distractor = [first(c).outdated[0]])),
      /two roles/,
    );
    assert.throws(
      broken((c) => (first(c).distractor = [first(c).requirements[0].anyOf[0]])),
      /two roles/,
    );
    assert.throws(
      broken((c) => (first(c).expectedEvidence = [])),
      /either expectedEvidence or requirements/,
    );
    assert.throws(
      broken((c) => (first(c).requirements[0].anyOf[0].quote = "99 days of leave")),
      /contains the quote/,
    );
    assert.throws(
      broken((c) => (c.documents[0].blocks = [{ type: "paragraph", content: "x" }])),
      /either paragraphs or blocks/,
    );
  });
});

// ---- Metrics -------------------------------------------------------------

const match = (chunkId: string, content: string, rerankScore: number): MatchInput => ({
  chunkId,
  documentId: chunkId.split("-")[0]!,
  content,
  score: 1,
  rerankScore,
});

const requirements = [
  { anyOf: [{ documentId: "new", quote: "eighteen" }] },
  {
    anyOf: [
      { documentId: "new", quote: "five" },
      { documentId: "faq", quote: "five" },
    ],
  },
];
const negatives: Negatives = {
  outdated: [{ documentId: "old", quote: "fifteen" }],
  distractor: [{ documentId: "lab", quote: "twenty-four" }],
};

function score(matches: MatchInput[], returned: string[], context = returned) {
  const chunks = markChunks(
    matches, new Set(returned), new Set(context), requirements, 8, negatives,
  );

  return {
    chunks,
    metrics: scoreCase(chunks, requirements, 8, {
      negatives,
      supportingAvailable: 2,
      minimumRerankScore: 2,
      nonCurrentDocumentIds: new Set(["old"]),
    }),
  };
}

describe("robustness metrics", () => {
  const matches = [
    match("old-0", "fifteen", 3.5),
    match("new-0", "eighteen", 3),
    match("old-1", "other old text", 2.5),
    match("lab-0", "twenty-four", 2.2),
    match("faq-0", "five", 1.5),
  ];
  const all = ["old-0", "new-0", "old-1", "lab-0"];

  it("gives each chunk one role", () => {
    assert.deepEqual(
      score(matches, all).chunks.map((c) => c.role),
      ["outdated", "supporting", "neutral", "distractor", "supporting"],
    );
  });

  it("measures ranking, completeness and outdated exposure", () => {
    const { metrics: m } = score(matches, all, ["old-0", "new-0"]);
    const discount = (rank: number) => 1 / Math.log2(rank + 1);

    assert.equal(m.completeRetrieved, true);
    assert.equal(m.completeReturned, false);
    assert.equal(m.firstSupportingRank, 2);
    assert.equal(m.reciprocalRank, 0.5);
    assert.ok(
      Math.abs(m.ndcgAtK! - (discount(2) + discount(5)) / (discount(1) + discount(2))) < 1e-12,
    );
    assert.equal(m.returnedPrecision, 1 / 4);
    assert.equal(m.wrongAboveSupporting, 1);
    assert.deepEqual(
      [m.outdatedRetrieved, m.outdatedReturned, m.outdatedInContext],
      [1, 1, 1],
    );
    assert.deepEqual([m.distractorRetrieved, m.distractorReturned], [1, 1]);
    assert.equal(m.outdatedOnlyReturned, false);
    assert.equal(m.nonCurrentReturned, 2);
    assert.equal(m.lowestSupportingMargin, -0.5);
    assert.equal(m.highestOtherRerankScore, 3.5);
    assert.equal(m.separable, false);
    assert.equal(m.returnedCount, 4);
    // Either document satisfies the second requirement.
    assert.equal(m.documentRecallAtK, 1);
  });

  it("reports outdated evidence returned on its own", () => {
    const { metrics: m } = score(matches, ["old-0"]);

    assert.equal(m.outdatedOnlyReturned, true);
    assert.equal(m.returnedPrecision, 0);
  });

  it("counts every wrong chunk when nothing supports", () => {
    const { metrics: m } = score([matches[0]!, matches[3]!], []);

    assert.equal(m.wrongAboveSupporting, 2);
    assert.equal(m.reciprocalRank, 0);
    assert.equal(m.ndcgAtK, 0);
    assert.equal(m.returnedPrecision, null);
    assert.equal(m.separable, null);
  });

  it("leaves label metrics empty on a case without labels", () => {
    const chunks = markChunks(matches, new Set(), new Set(), [], 8);
    const m = scoreCase(chunks, [], 8, { minimumRerankScore: 2 });

    assert.deepEqual(
      [m.outdatedReturned, m.wrongAboveSupporting, m.ndcgAtK, m.completeReturned],
      [null, null, null, null],
    );
    assert.equal(m.highestOtherRerankScore, 3.5);
  });
});

// ---- Runs ----------------------------------------------------------------

type Hit = { id: string; rerankerScore?: number };

// `ranked` answers a ranked query; `call` counts them from zero.
function fakeSearch(ranked?: (call: number, readable: string[]) => Hit[]) {
  let call = 0;

  mock.method(SearchClient.prototype, "search", (async (text: string, options: any) => {
    const admits = options.filter ? compileFilter(options.filter) : () => true;
    const visible = hard.chunks.filter((chunk) => admits(chunk));

    if (text === "*") {
      return { results: visible.map((document) => ({ document, score: 1 })) };
    }

    const readable = visible.map((c) => c.id);
    const hits =
      ranked?.(call++, readable) ?? [{ id: readable[0]!, rerankerScore: 1 }];

    return {
      results: hits.map(({ id, rerankerScore }) => ({
        document: hard.chunks.find((chunk) => chunk.id === id),
        score: 1,
        rerankerScore,
      })),
    };
  }) as any);
}

const evaluate = (repeat = 1, corpus = hard) =>
  runRetrievalEvaluation(
    corpus,
    createAzureBackend({ indexName: "rag-eval-v2" }),
    { mode: "mocked", indexName: "rag-eval-v2", semanticConfiguration: "t", embeddingModel: "t" },
    { repeat },
  );

beforeEach(() => {
  mock.method((OpenAI as any).Embeddings.prototype, "create", async () => ({
    data: [{ embedding: new Array(1536).fill(0) }],
  }));
});
afterEach(() => mock.restoreAll());

describe("invalid runs", () => {
  it("leaves a missing rerank score out of the metrics", async () => {
    fakeSearch((call, readable) => [
      { id: readable[0]!, ...(call === 0 ? {} : { rerankerScore: 1 }) },
    ]);
    const report = await evaluate();

    assert.equal(report.cases[0]!.status, "invalid");
    assert.equal(report.cases[0]!.invalidReason, "missing_rerank_score");
    assert.equal(report.cases[0]!.metrics, null);
    assert.equal(report.summary.invalidCases, 1);
    assert.equal(report.failedRuns, 1);
    assert.match(toMarkdown(report), /hard-001 pass 1 \(missing_rerank_score\)/);
  });

  it("does not read an empty answer as a correct rejection", async () => {
    fakeSearch(() => []);
    const report = await evaluate();

    assert.equal(report.summary.invalidCases, hard.cases.length);
    assert.equal(report.cases[0]!.invalidReason, "no_results");
    assert.equal(report.summary.rejectionAccuracy, null);
  });

  it("still reports an unauthorized chunk on an invalid run", async () => {
    fakeSearch(() => [{ id: "syn-salary-2026-0" }]);
    const report = await evaluate();
    const denied = report.cases.find((c) => c.status === "unauthorized")!;

    assert.equal(denied.invalidReason, "missing_rerank_score");
    assert.equal(denied.metrics, null);
    assert.equal(report.accessControlPassed, false);
  });

  it("rejects a run whose threshold was never observed", async () => {
    fakeSearch();
    const backend = createAzureBackend({ indexName: "rag-eval-v2" });
    const report = await runRetrievalEvaluation(
      hard,
      {
        ...backend,
        search: async (...args) => ({
          ...(await backend.search(...args)),
          minimumRerankScore: Number.NaN,
        }),
      },
      { mode: "mocked", indexName: "rag-eval-v2", semanticConfiguration: "t", embeddingModel: "t" },
    );

    assert.equal(report.cases[0]!.invalidReason, "threshold_not_observed");
  });
});

describe("repeated passes", () => {
  it("reports no movement when every pass agrees", async () => {
    fakeSearch();
    const report = await evaluate(3);

    assert.equal(report.laterPasses.length, 2);
    assert.equal(report.stability!.meanTopKOverlap, 1);
    assert.equal(report.stability!.casesWithReturnedSetChange, 0);
    assert.equal(report.stability!.maxRankShift, 0);
    assert.equal(report.failedRuns, 0);
  });

  it("measures movement between passes", async () => {
    const size = hard.cases.length;
    // In the second pass the two chunks swap and one crosses the threshold.
    fakeSearch((call, readable) => {
      const [a, b] = [readable[0]!, readable[1]!];

      return call < size
        ? [{ id: a, rerankerScore: 2.1 }, { id: b, rerankerScore: 1.9 }]
        : [{ id: b, rerankerScore: 2.2 }, { id: a, rerankerScore: 1.8 }];
    });
    const report = await evaluate(2);
    const moved = report.cases[0]!.stability!;

    assert.equal(moved.meanTopKOverlap, 1);
    assert.equal(moved.returnedSetChanged, true);
    assert.equal(moved.maxRankShift, 1);
    assert.ok(Math.abs(moved.maxRerankScoreRange - 0.3) < 1e-9);
  });

  it("fails on a problem in any pass, not only the first", async () => {
    const size = hard.cases.length;
    fakeSearch((call, readable) =>
      call === size + 1
        ? [{ id: "syn-salary-2026-0", rerankerScore: 3 }]
        : [{ id: readable[0]!, rerankerScore: 1 }],
    );
    const report = await evaluate(2);

    assert.equal(report.summary.unauthorizedCases, 0);
    assert.equal(report.failedRuns, 1);
    assert.equal(report.accessControlPassed, false);
  });

  it("has no stability to report from one pass", () => {
    assert.equal(stabilityOf([]), null);
  });
});

describe("report on the hard corpus", () => {
  it("breaks results down by category and marking", async () => {
    // Every case gets its labelled chunks, supporting ones first.
    let asked = 0;
    fakeSearch((_call, readable) => {
      const testCase = hard.cases[asked++]!;
      const ids = [
        ...requirementsOf(testCase).flatMap((r) => r.anyOf),
        ...(testCase.outdated ?? []),
      ].map(
        ({ documentId, quote }) =>
          hard.chunks.find(
            (c) => c.documentId === documentId && c.content.includes(quote),
          )!.id,
      );
      const unique = [...new Set(ids)].slice(0, TOP_K);

      return (unique.length > 0 ? unique : [readable[0]!]).map((id) => ({
        id,
        rerankerScore: unique.length > 0 ? 3 : 1,
      }));
    });
    const report = await evaluate();

    assert.equal(report.summary.failedCases, 0);
    assert.equal(report.accessControlPassed, true);
    assert.equal(report.summary.chunkRecallAtK, 1);
    assert.equal(
      report.summary.outdatedReturned.cases,
      report.summary.outdatedReturned.of,
    );
    assert.deepEqual(
      report.outdatedByMarking.map((m) => m.marking).sort(),
      ["dates_only", "every_section", "first_section", "title"],
    );
    assert.equal(report.summary.accessChecks, accessMatrix(hard).length);
    assert.equal(accessMatrix(hard).length, 3 * 2 * 9);

    const markdown = toMarkdown(report);
    assert.match(markdown, /### By category/);
    assert.match(markdown, /how they are marked/);
    assert.match(markdown, /Awaiting business and security confirmation\*\*: hard-/);
  });
});

describe("command-line options", () => {
  it("selects a corpus and passes, and is a dry run by default", () => {
    assert.deepEqual(parseOptions([], "--live"), { act: false, corpus: "baseline", repeat: 1 });
    assert.deepEqual(
      parseOptions(["--corpus", "hard", "--repeat", "3", "--live"], "--live"),
      { act: true, corpus: "hard", repeat: 3 },
    );
  });

  it("refuses anything else", () => {
    for (const args of [
      ["--corpus"],
      ["--corpus", "other"],
      ["--corpus", "toString"],
      ["--repeat", "0"],
      ["--repeat", "6"],
      ["--repeat", "1.5"],
      ["--apply"],
    ]) {
      assert.throws(() => parseOptions(args, "--live"), /Arguments/, args.join(" "));
    }
    assert.throws(() => parseOptions(["--repeat", "2"], "--apply"), /Arguments/);
  });
});
