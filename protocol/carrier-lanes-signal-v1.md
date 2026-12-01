# Carrier lanes v1 signaling extension candidate

Status: unadvertised; runtime role dispatch/data plane still pending.

This extends the explicitly negotiated `carrier-lanes.v1` capability. Existing
control-v2 JSON shapes, grant audiences and historical schemas are unchanged.
An endpoint must not send role-tagged signaling unless both sides selected this
capability. Decoders are called explicitly for this mode, never inferred from
an ordinary incoming candidate. Binding bootstrap generation/role must match
the signaled generation/role and the authoritative session scope.

## SDP

Offer and answer wire SDP contain exactly one session-level line:
`a=x-raccess-lane:1 <role> <generation>\r\n`.
Roles and canonical positive u64 generation are the binding contract's values.
The line must precede the sole `m=application ...` section. At most256 lines and
49152 UTF-8 bytes, CRLF-terminated; NUL, bare CR/LF, folded lines, duplicates,
case aliases, unknown version/role, extra media sections and ambiguous placement
are rejected. This wrapper is not a full SDP validator; the RTC implementation
still validates the restored SDP. Add the line only to the wire description,
remove it before setRemoteDescription; preserve all other lines exactly.

## ICE candidate routing

For this mode, candidate.usernameFragment on the wire is:
`raccess-lane-v1:<role>:<generation>:<original-username-fragment>`.
Only this existing string field is wrapped; candidate text, sdpMid and m-line
index remain untouched. An unspecified/null/empty original fragment encodes as
an empty suffix and restores null. A nonempty original fragment has at most256
ASCII letters/digits/+ or /; the complete tagged field is at most320 UTF-8 bytes.
Restore the original fragment before addIceCandidate. Do not forward the routing
tag into the ICE engine. End-of-candidates null carries no route and is omitted.
No ICE credentials, SDP, addresses or candidate strings may be logged.

Candidate routing requires the exact role AND lane generation of the pending or
accepted peer inside the same authenticated control/session/authorization
generation. Wrong-role or stale-generation candidates never fall through to an
arbitrary active peer. Route metadata is not an access grant. This avoids relying
on globally unique/reused ICE fragments or retaining unbounded credential maps.

## Ownership and compatibility

A role-scoped adapter buffers at most64 local candidates until its offer is sent.
Closing/replacing a role unsubscribes its listeners, drops its queue and cancels
its own pending offer; it must not close the shared signaling connection.
The shared transport's existing message/candidate limits still apply.

Old mode never emits these tags and retains its existing signaling behavior.
New capability advertisement, Native peer/job dispatcher, real SDK multi-peer
startup and HTTP/media propagation are still required. Passing wrapper vectors
or a local RTC pair test is not product interoperability or weak-network acceptance.
