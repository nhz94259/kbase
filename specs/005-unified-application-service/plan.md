# Implementation Plan: Unified application service

## Summary

Consolidate the five business deployments from feature 004 into one FastAPI application service. Run parsing and embedding worker pools in this process. Preserve distributed PostgreSQL coordination, remote model services, public API and unchanged retrieval algorithms. Scale app and model replicas independently.

## Technical Context

Python 3.10, FastAPI, Uvicorn, PostgreSQL 16, HTTPX, pycrdt, shared file storage, existing embedding and reranking providers, Docker Compose and Nginx. Tests use pytest, real PostgreSQL and real model services for score parity.

## Constitution Check

PASS — approved UI unchanged; team/library authorization reused; real persistence, models and indexing retained; representative recall quality measured; no schema changes or unrelated Go edits.

## Project Structure

- `backend/knowledge_workspace/app.py` — complete application entry
- `backend/knowledge_workspace/ingestion/worker.py` — in-process independent stage pools
- `backend/knowledge_workspace/services/model_client.py` — existing authenticated model RPC
- `backend/deploy/{compose.yaml,nginx.conf}` — app replicas, two model deployments, infrastructure
- `backend/tests/test_distributed.py` — PostgreSQL, process and replica acceptance
- `docs/kbase/` — current operational instructions

## Implementation & validation

1. Consolidate lifespan and routes, retain local single-process development mode.
2. Scale parse/embed pools using per-stage settings. Retain queue leases, atomic publication, retry/checkpoint, collaboration and global model capacity.
3. Remove obsolete business role CLI and ingress route split.
4. Validate real shared PostgreSQL on two app replicas, capacity and lease recovery. Run complete Python tests.
5. Compare 20 frozen JD questions against saved ranked hits, snippets and model scores via alternating app replicas using actual model services.
6. Build image, verify deployed app replicas, failover and browser/API access on existing service.

## Complexity Tracking

Reuse current schema, SQL transactions, storage, retrieval algorithms and model RPC contracts. Deployment topology changes without a new data or algorithm implementation.
