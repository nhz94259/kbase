# Quickstart

Follow backend/benchmarks/README.md and docs/kbase/load-testing.md for isolation and run arguments. Use the frozen JD fixture under .cache/python-knowledge-workspace/jd-aftersales-benchmark and a clone of workspace-before-distributed-v12.sqlite3. Run the same workload at 1, 2 and 4 application replicas, then the burst scenario. Keep embedding and rerank service identity and capacity fixed. Supply the test database DSN and admin password in environment variables. Preserve per-scenario evidence and validate all measured criteria.
