# Implementation plan: KBase concurrent mixed workload

## Summary

Implement a reproducible load runner using real PostgreSQL, file storage, independently running actual model services, Nginx and existing app processes. Keep the retrieval and indexing algorithms unchanged. Use interleaved queries against the fixed JD corpus and a live ingest library.

## Technical context

Existing Python 3.10 runtime, HTTPX, PostgreSQL 16, Nginx, FastAPI/Uvicorn. CPU cached BGE embedding and reranker at the existing model thread and concurrency configuration. Process resource samples use OS ps; PostgreSQL samples read queue and model admission tables. Run isolated database and app/model processes; no use of production DB or application services.

## Constitution check

PASS: authorized real API requests, no changes to UI, no new production persistence, actual ranked quality baseline, no credentials in evidence. Model weights and algorithm computation do not change.

## Source structure

- backend/benchmarks/mixed_load.py: real HTTP workload, metrics, integrity and quality checks.
- backend/benchmarks/README.md: reproducibility, arguments, reporting semantics.
- backend/tests/test_load_metrics.py: deterministic tests of metric and quality aggregation.
- specs/006-mixed-load-acceptance/: spec, plan, tasks and measured acceptance.
- docs/kbase/load-testing.md: operational capacity and limitations.

## Experiment

1. Clone frozen 83-document workspace into a separate PostgreSQL instance. Start distinct embedding and rerank processes; warm models, verify identity. Start one application replica behind isolated Nginx; collect query-only reference.
2. Run 1/2/4 replica test with 128 generated documents per scene, identical workload and 16 concurrent uploads / 4 concurrent queries (20 fixed baseline + 4 live ingest queries). Create a distinct library in each scenario. Monitor queue and model gate over time.
3. Run 4 replica burst 256 documents, 32 upload concurrency, 8 query concurrency; same fixed query set.
4. Check queue drain, versions, stored vector integrity, IDs and quality. Record query-only and mixed performance, model bottlenecks and any errors. Run regression tests and emit acceptance artifacts.

## Dependencies

The load runner consumes the existing fixture and API. All writes target the isolated database and shared test file directory. No schema migration or production feature change.
