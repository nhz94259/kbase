# Data model

There is no schema change. Existing schema v12 remains authoritative. PostgreSQL metadata, session and library token records, documents and published revisions, parsed_documents, embedding checkpoints, model permits/waiters and collaboration state remain shared across replicas. Original content and images stay on the same shared writable store. Ownership and retry transitions from feature 004 are unchanged.
