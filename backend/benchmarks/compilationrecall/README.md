# Knowledge-compilation recall benchmark

This integration benchmark compares the live raw Query API with two experimental retrieval strategies on the same published JD document library. The production retrieval path remains independent. The fixed `historical.json` contains the original labelled 20 queries, and `multihop.json` contains eight queries requiring two sources. The benchmark loads real compiled claim/evidence rows, graph entity and relationship rows, and their existing vectors. It uses `algorithms.Rank` and the current model client for retrieval and reranking.

The procedure and fixed candidate budgets are recorded in [the evaluation plan](../../../specs/008-library-compilation-overview/retrieval-evaluation-plan.md). Use a private output directory and authorized library. Provide the application account and model settings through private environment configuration.

```sh
# KBASE_BENCH_PASSWORD, WORKSPACE_* and KBASE_BENCH_TOKEN are supplied privately.
python3 backend/benchmarks/compilationrecall/prepare_fixture.py \
  --base "$KBASE_BASE_URL" --team "$KBASE_TEAM_ID" --library "$KBASE_LIBRARY_ID" \
  --output "$KBASE_BENCH_FIXTURE"

# KBASE_BENCH_OUTPUT points to a new JSONL file in the private output directory.
bash build.sh --test-integration-go ./backend/benchmarks/compilationrecall \
  -run TestCompilationRecallBenchmark -v -timeout 30m

python3 backend/benchmarks/compilationrecall/measure_answers.py \
  --retrieval "$KBASE_BENCH_OUTPUT" --output "$KBASE_BENCH_QA_OUTPUT" \
  --questions 28 --workers 4

python3 backend/benchmarks/compilationrecall/summarize.py \
  --retrieval "$KBASE_BENCH_OUTPUT" --qa "$KBASE_BENCH_QA_OUTPUT" \
  --output-dir "$KBASE_BENCH_REPORT_DIR"
```

The answer runner can begin while the retrieval integration test is appending results. Each answer records the language model's actual reported prompt, completion and total Token usage plus the elapsed generation time. The source-level retrieval accuracy and required-source recall use the fixed labels. The estimated standalone graph-enhanced retrieval duration includes the fact search stage measured once for the two compiled variants. Preparation loads the current published corpus and graph once; the measured live baseline includes its HTTP request. All experiments keep index construction outside per-query latency.
