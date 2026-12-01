# carrier-lanes.resume.v1 — experimental candidate

This is a new optional extension to carrier-lanes.v1, not a change to historical v1 assets. It remains disabled by default and does not freeze the transport protocol.

## Authorization and compatibility

Native advertises both carrier-lanes.v1 and carrier-lanes.resume.v1 only with its existing lab-capacity/role runtime gates, YOODESK_LAB_CARRIER_RESUME=1 and the original session's allow_wss=true. Gateway accepts features only from the currently bound Native and separately checks the original WSS permission. A feature string grants no path permission and never enables the legacy single-PC resume slot or candidate_path authorization.

An old Native advertising only the base feature keeps the ordinary three-PC behavior. An old SDK may ignore the optional recovery feature. SDKs require both features, an existing WSS grant and an authoritative relay admission callback. Explicit relay-only startup also requires TURN permission before relay admission. Unknown recovery versions alone do not enable this extension.

## Binding and lifetime

WSS bootstraps the original SID/negotiation's resumable logical stream and original bind leaseVersion. The interactive RTC must actually attach on the requested initial path before startup succeeds. An initial TURN failure preserves the original failure; it cannot count bootstrap WSS or an unapproved mixed attempt as successful TURN.

Every role first binds the exact raccess.carrier-lanes.v1:<role> bootstrap label with protocol raccess.carrier-lanes.v1. Only the negotiated interactive role accepts a subsequent channel whose label and protocol both equal raccess.resume.v1. Bulk and media reject that recovery entry.

Carrier replacement reuses byte offsets, acknowledgments, retained bytes and deduplication. It does not reissue an HTTP operation or create another business session. Closing the interactive Peer ends its carrier bridge; the original WSS/data-pipe owns logical-session lifetime and revocation. Bulk/media remain separate connections under the same signed authorization and shared budget.

The current interactive path is lanes.interactive.path. The outer initial path is insufficient evidence after recovery.

## Candidate verification

carrier-lanes-resume-v1-vectors.json covers SDK admission and preserves the distinction between capability and permission. All six SDKs run the same vectors. Existing Native/Gateway admission and byte-stream replay tests remain separate; these vectors do not prove interoperability, duplicate-operation prevention or resource cleanup.

A real cut test must observe within one five-second total window: same-business query HTTP 200, interactive websocket path, more than five newly decoded frames, dedicated media retained, zero fallback/decode/chunk errors. Browser predicates must resolve actual boolean observations; a returned Promise is not evidence.

Real random-loss tests record the binary/asset/fixture hashes, duration, every bounded business query, role paths and actual decoder progress. Fixed-STUN grants still forbid WSS; a TURN/WSS recovery result cannot be counted as fixed-STUN success. Aggregate physical-link pacing, physical input, pixel/FPS quality, file concurrency, revocation and product-entry compatibility require their own evidence.
