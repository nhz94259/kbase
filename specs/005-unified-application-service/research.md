# Design decisions

- Application replica is the unit of deployment and horizontal scaling. Business modules remain source-code packages.
- One parse thread pool and one embed thread pool per production replica prevent a blocked model request from occupying parser capacity. Global model concurrency and interactive priority remain enforced in model services with shared PostgreSQL state.
- Shared PostgreSQL leases and CRDT persistence coordinate app replicas. The existing source and image paths require one shared durable volume across replicas.
- Gateway resolves all user-facing traffic against the app service, with WebSocket upgrade handling and failover on safe connection failures. Model RPC remains on the private network.
- The frozen existing JD corpus and identical actual model services give a strict quality comparison for this topology-only refactor.
