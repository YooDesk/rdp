# Shared protocol contracts

The canonical schemas, vectors, frozen snapshots and protocol implementation helpers live in the pinned [common submodule](../frontend/protocol/README.md).

Do not add independent contract copies here. Update the shared repository first, run its protocol checks, then advance every consumer to the same commit. Historical wire formats and snapshot hashes remain unchanged.
