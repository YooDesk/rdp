# Edge carrier lanes v1 candidate

This optional Gateway Edge-to-Global extension carries the existing
carrier-lanes.v1 browser/Native mode. Existing control-v2, grant-v3, media,
Native wire and historical node/auth/RBS1/RBR1 schemas remain intact.

## Discovery and negotiation

Authenticated node info advertises edge_carrier_lanes=1 only when both the
RPC preference and RBS2 signaling path are implemented. Edge checks issuer,
actual mTLS-derived node/origin scope and current connection generation.
Missing/wrong capability fails without sending a new operation, retiring
the shared control link, or replaying a business request in another mode.
The capability is support discovery, never access authorization.

X-Raccess-Transport-Features: carrier-lanes.v1 is accepted only once and
only for RTC negotiate paths stun/turn. After discovery Edge selects the
explicit auth_request operation remote_negotiate_lanes_v1. Arguments retain
cookie_token, csrf_token, session_id, request_id and the ordinary request
object containing expected_negotiation_generation and path. Unknown or
duplicate fields, supplied node/origin, malformed generation and non-RTC
paths fail. Legacy remote_negotiate remains unchanged. The new operation
uses the same RPC framing, slots, queue, cancellation and preparation budget.

Global derives source scope from the authenticated Edge link and performs
the original browser/guest, CSRF, route, user, device, policy, lease and
replay checks. Only the preference context differs. Existing preparation
requires genuine Native carrier-lanes.v1 acceptance, persists the mode,
and checks mode parity on exact RID retry and renewal. No access or quota
is added. An optional typed codec composes the unchanged legacy schema
with the explicitly named operation; unknown legacy fields are not hints.

## Signaling

RBS2 is separate magic/version: four ASCII magic bytes, a big-endian u32
JSON length (1..4096), and a strict JSON open with exactly v=2, session_id,
cookie_token, csrf_token, negotiation_generation and carrier_lanes=true.
RBS1 keeps its exact v=1 fields/framing. Magic/version/mode mismatches fail;
no decoder infers a mode from SDP or unknown fields. The status-only reply
uses the existing bounded v=1 BrowserSignalReply.

Edge selects raccess.signal.carrier-lanes.v1 for the browser only after
authenticated Global approval of RBS2. Global requires the open mode to
match the durable session mode and the generation to match, with original
cookie/CSRF and current source checks. Both browser bindings carry the
approved mode. Only that binding may forward genuine Native session_accept;
browser-origin acceptance and wrong-scope envelopes remain forbidden.
Existing role-tagged SDP/candidate validation and bounded queues apply.
RBR1 remains opaque relay/resource forwarding, without a signaling flag.

## Compatibility and acceptance

Old peers retain their operations and RBS1 bytes. Old Global without the
capability receives no new RPC/magic. New peers reject malformed/mixed-mode,
stale-generation and cross-node/session substitutions. Public SDK and
Native formats and their checks are unchanged.

Schemas/vectors prove syntax only. Real Edge entry, three scoped RTC peers,
Native confirmation, login/denial/logout, renewal/expiry/revocation,
replacement, shared budgets, WSS and original 5-second/480-second/600-second/
FPS/input/resource gates are still required; full P1-P6 is not completed.
