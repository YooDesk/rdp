# Default Desk weak-network transport (2026-12-01)

Desk remote viewers now prefer carrier-lanes.v1 for approved STUN/TURN paths, with the dependency2-expiry2000 media profile. Selection still requires the authenticated Native session_accept capability and normal session, generation, lease and TURN admission checks. Direct failure follows the existing policy to TURN and then reliable WSS; no authorization failure grants a fallback route.

Native advertises support without a lab-capacity build or environment flag. The first explicitly tagged offer selects the role driver; untagged offers retain the historical driver. A running RTC session cannot change modes. Role resume is enabled unless explicitly disabled by YOODESK_LAB_CARRIER_RESUME=0 and still requires allow_wss.

Desk hosts built with desk-engine enable media V2 negotiation by default; YOODESK_MEDIA_V2=0 disables it. The browser shim exposes the negotiated media version so business pages do not require diagnostic URL parameters. Historical clients retain their existing wire formats. Operators can explicitly select carrier_lanes=0; Global and Edge entry forwarding preserve that choice. Other product viewers retain their historical default.

This is a default-selection change, not a new public wire format or authentication grant. The optional controlled-reference encoder policy remains separately configured. No new 144 FPS requirement is imposed.

Validation: six browser SDK suites and builds passed (1429 passing, six existing skips); Native library 135 passing, including actual tagged RTC bootstrap/business traffic through the default dispatcher and historical offer tests; strict Native library Clippy passed. Desk native library with desk-engine: 214 passing, 10 existing ignored; Gateway full Go tests and vet passed. Previous fixed-candidate desktop evidence includes two recoveries below five seconds, 600 seconds at 10% loss, and full bidirectional 64 MiB readbacks at 5% loss within 480 seconds. Those binary hashes do not include this subsequent source default change. No claim of a full platform release matrix or completely stall-free video is made.
