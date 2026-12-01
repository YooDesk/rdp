# Independent carrier lanes v1 candidate

Status: unadvertised boundary contract; no runtime negotiation or isolation claim.

Capability name: `carrier-lanes.v1`. Bootstrap DataChannel protocol:
`raccess.carrier-lanes.v1`; label: `raccess.carrier-lanes.v1:<role>`.
Roles are exactly `interactive`, `bulk`, `media`. A peer has one immutable role
and owns its own PeerConnection/SCTP congestion state. Separate channels on one
PeerConnection do not satisfy this capability. Existing yamux remains the only
byte-stream mux; this contract does not introduce another stream mux.

Before use both endpoints must explicitly negotiate support through a versioned
signaling extension. Existing control-v2 messages/schemas, grant audiences and
legacy DCEP requests remain unchanged. No capability is advertised by this patch;
unknown/old peers continue the existing path. New signaling/role dispatch is still
required before runtime enablement.

## Bootstrap

Each role's bootstrap channel is ordered and fully reliable: maxPacketLifeTime
and maxRetransmits are null. Before application traffic, browser sends `bind`
and Native replies `bound`, both with exactly protocol, kind, role, generation.
Wire size is at most512 UTF-8 bytes. Unknown/duplicate keys (including escaped
duplicates), malformed/trailing JSON and comments are rejected. All values are
strings; generation is canonical positive decimal u64, independently monotonic
per role within the authenticated authorization generation. The schema checks
decoded structure; raw duplicate/wire-size constraints are additional codec rules.

Native sends bound only after matching the authenticated signaling role and lane
generation, original session/auth generation/target/backend/path/capability,
budget object identity and active lease. The JSON binding is not an authorization
grant. Cross-role, replay, obsolete-owner and unsupported-role bindings fail
without publishing a new lane or cancelling an unrelated active role.

## Lifecycle, quotas and routing

At most one accepted current peer per role; one bounded replacement may be
prepared, with no early authority publication. Accepting a media replacement
cannot retire interactive or bulk, or change their route classification.
Accepted replacement retires only that role's old peer; late old cleanup cannot
remove the replacement. Overall session close, revocation or expiry cancels all
roles and joins real tasks. No additional Desk session or encoder is created.

All roles share existing directional relay buckets, payload/SID/session budgets,
shared encoding and gradual QoS. Actual accepted ICE/WSS route determines each
role's direct exemption separately; a direct interactive peer must not exempt
relayed media/bulk. Role names are scheduling metadata and grant no extra access.
Native now has staged route-bound reservations and bounded byte-copy support.
Explicit relay routes share the original buckets even when another role is direct;
mixed mode never resets shared credit or repeatedly grants a handoff burst.
Prepared RTC route/ownership checks happen before role publication; an existing
PeerConnection cannot be reused across roles or replacement generations. Current
and retiring role tokens are bounded, but callers must retain tokens until real
peer cleanup/join finishes. Bulk/input classification and runtime integration
still require verification before capability advertisement.

## Pending integration and acceptance

Native has staged role-token ownership/lease and metering APIs; they do not create
or join real peer tasks. Signaling capability/role routing, actual scoped peers,
runtime wiring of per-route metering, SDK bootstrap/lifecycle, full browser/Native interoperability and old
peer fallback are not implemented by this codec contract. Original600s/10% loss,
5s control/reset fences, actual input with bidirectional64MiB/5%, TURN/WSS,
revocation, resource and complete P1–P6 gates remain required.
