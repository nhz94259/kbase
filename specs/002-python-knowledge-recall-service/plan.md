# Implementation Plan: K 知识平台

**Branch**: `main` | **Date**: 2026-12-18 | **Spec**: [spec.md](spec.md)

## Summary

Implement a standalone FastAPI backend that owns all five confirmed workspace flows and
authentication, with no dependency on the Go runtime. Preserve the existing approved React
screens through the established API response contract. Provide a product-specific login and
landing route. Keep the old Go source/data without using it as the product backend.

## Technical Context

- Language: Python 3.10+, TypeScript/React/Vite.
- Backend dependencies: FastAPI, SQLite, NumPy, PyMuPDF, python-docx, openpyxl, python-pptx,
  Pillow, RapidOCR, Transformers/PyTorch and optional HTTP-compatible model provider.
- Storage: isolated SQLite database, immutable uploaded file blobs and extracted image files;
  persisted chunks and normalized embedding vectors.
- Search: authorized library-scoped candidate selection, CJK/word keyword scoring, dense
  similarity, reciprocal rank fusion and cross-encoder reranking (50 candidates, default five results). Independent embedding and reranking provider contracts support configurable external inference endpoints. The library-token-scoped external Query API and member-authorized evaluation share the retrieval algorithms.
- Ingestion: server-managed bounded workers, persisted state transitions and restart recovery;
  atomic chunk/index replacement. File and resource identifiers generated server-side.
- Auth: password hashes, expiring opaque sessions scoped to users; checked role on every access. Team administrators provision member accounts; initialize the first account using the local bootstrap CLI. Library administrators issue separately scoped, hash-only expiring and revocable external tokens for Query and image retrieval.
- Collaboration: Yjs in the browser and pycrdt in FastAPI share a text CRDT for title and Markdown. An authenticated per-document WebSocket synchronizes updates and presence; SQLite persists acknowledged drafts. Publishing uses the existing immutable Markdown revision and indexing path. The initial deployment uses a single Python process for room coordination.
- Development: loopback Python API on 9380, workspace dev frontend on 9222. The Python API also serves the built workspace UI on 9380 as a single-process product.
- Validation: Python API tests and real model ingestion/query; frontend type check and browser
  interaction; capture new screenshots without overwriting either previous round.

## Constitution Check

PASS: confirmed workspace UI is retained. The Python-only product runtime now owns the complete
workflow, with isolated metadata and file storage, real model execution, and explicit authorization.
Preserve prior source/data. Validate end-to-end and disclose unavailable formats and scale limits.

## Project Structure

```
backend/
  pyproject.toml
  knowledge_workspace/
    app.py
    bootstrap.py
    core/
    access/
    documents/
    ingestion/
    collaboration/
    evaluation/
    algorithms/
      embedding.py
      retrieval.py
      ranking.py
      reranking.py
      pipeline.py
      model_service.py
      providers/
    search/
  tests/
web/src/pages/knowledge-workspace/
  auth/
  teams/
  libraries/
  documents/
  ingestion/
  evaluation/
  shared/
web/src/routes.workspace.tsx
specs/002-python-knowledge-recall-service/
```

A new Python product package replaces Go at runtime. Existing native Go application and previous
feature artifacts remain available for reference.

## Complexity Tracking

No exceptions to amended constitution. Python service owns the product interfaces and data;
embedding/reranking use actual local or configured model inference.
