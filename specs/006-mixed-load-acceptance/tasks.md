# Tasks: multi-replica mixed load acceptance

## Setup
- [x] T001 Specify test requirements, fixed workloads, isolation, quality and measurement criteria.
- [x] T002 Create plan, research, data model, and result contracts.

## US1
- [x] T003 [US1] Implement load runner and integrity/quality metric functions in backend/benchmarks/mixed_load.py.
- [x] T004 [US1] Provision isolated database, model services, independent app replica processes and Nginx ingress.
- [x] T005 [US1] Execute warm query-only reference and 1/2/4 replica comparison; record request, queue, and resource evidence.

## US2
- [x] T006 [US2] Execute 4-replica burst with 256 files, 32 upload clients and 8 query clients.
- [x] T007 [US2] Validate queue drain, model limits, integrity, overlap and error rates.

## US3
- [x] T008 [US3] Verify all fixed JD hit order, snippet and score comparisons during mixed workload.
- [x] T009 [US3] Test load metric helpers and run Python regression suite.

## Supplemental model-capacity comparison
- [x] T012 Repeat the matching 4-app scenario with two real reranker replicas and a global rerank capacity of 2.

## Final
- [x] T010 Publish actual comparative results, resource and bottleneck analysis, and reproducibility in docs/kbase/load-testing.md and acceptance.md.
- [x] T011 Clean up isolated test processes and confirm formal application and original data still available.

Dependencies: setup and runner precede environment and reference; compare 1/2/4 under matched workload sequentially; burst follows comparison. Quality results and integrity are collected within each real scene. Metric tests may run independently of measurement.
