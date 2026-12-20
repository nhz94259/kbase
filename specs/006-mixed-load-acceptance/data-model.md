# Data

No production schema changes. Existing documents, chunks, parsed_documents, embedding_checkpoints, model_waiters and model_permits are sampled from the isolated PostgreSQL. Each scenario uses a new library, with a single pre-indexed anchor document and deterministic synthetic text documents grouped by file path. Frozen JD document and chunk identifiers are preserved in the isolated copy. Request rows, queue resource samples and summary JSON are emitted to the specified evidence directory; no credentials are recorded.
