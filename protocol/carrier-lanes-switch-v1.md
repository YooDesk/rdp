# carrier-lanes.switch.v1

This additive capability requires `carrier-lanes.v1` and `carrier-lanes.resume.v1`.
It reuses YCR1 byte offsets/ACK/replay and yamux; it introduces no replacement
reliability, congestion-control or stream-multiplexing algorithm.

## Startup and authorization

The explicit transport-feature header `carrier-lanes.switch.v1` selects a
recoverable `resume` negotiation with the existing WSS permission and existing
approved STUN/TURN candidate preparation. The preference is persisted with the
candidate and exact RID receipt. Both Native feature confirmation and normal
authorization are required. A fixed-STUN grant never acquires WSS permission.
The old feature header and all historical v1 wire bytes retain their behavior.
Edge discovers `edge_carrier_switch=1` before sending the separate versioned
`remote_negotiate_lanes_switch_v1` RPC; old nodes receive no unknown operation.

An authenticated WSS/resume stream is bound and returned to business immediately.
RTC is prepared in the background. The browser must not await that probe, bulk
RTC or media RTC before releasing the first reliable video/control requests.
Only a confirmed replacement may become the active byte carrier. Failure leaves
the existing logical stream usable. Revocation and lease expiry still end it.

## Independent reliable bulk stream

Inside the original, already grant-bound canonical yamux session, one stream
may begin with the independently versioned RAX2-framed header:

```json
{"kind":"carrier_lane_v1","session_id":"example-session","negotiation_generation":"1","role":"bulk"}
```

The exact schema and positive/negative vectors are separate assets. This header
is valid only inside that bound session, for the exact SID/auth generation and
bulk role. It grants no new backend, target, path or scope. It carries YCR1 bytes
for a second persistent, grant-bound yamux session. That fallback stream follows
the canonical reliable carrier; when the group is on WSS, it is WSS traffic.
Registry lifetime belongs to the original logical authorization/data-pipe, not
to an RTC peer. At most one logical bulk session per authorization is allowed. If an initial bulk
carrier attempt fails, the viewer retries with a higher YCR1 generation on
the same logical stream. The first accepted nested bulk carrier may therefore
carry a generation greater than one. The canonical carrier retains its
generation-one requirement. A retired bulk mux cannot be recreated under
that authorization.

After its role bootstrap, a bulk RTC peer may attach `raccess.resume.v1` only
when this capability was advertised. Its acceptor is the bulk registry entry,
never the canonical interactive entry. Original role/SID/target/budget/lease
checks remain mandatory. Legacy peers continue to reject bulk resume channels.
Each role keeps independent route classification while sharing signed direction
buckets and payload budgets. One direct role cannot exempt another relayed role.
The switchable `lanes + resume` profile reserves twelve TURN allocation slots
per credential pair: two endpoints times three roles times two overlapping
generations, six per endpoint. Fixed three-role TURN retains its six-slot pair
and legacy resume retains four. The reservation, endpoint installation and
node health/admission checks must agree; configured pool capacity is never
raised implicitly, and unconfirmed revocation cannot return reserved capacity.

## Replacement and API

Each role has strictly increasing generations, one current peer and at most
one prepared/retiring peer. Gateway accepts a new role offer only with this
confirmed capability and a newer generation; exact retransmission remains
idempotent, stale/mixed/duplicate candidates fail. The role bootstrap acknowledgement confirms the candidate's identity.
Native retires the previous reliable role after accepting the replacement's
YCR1 carrier, and the previous media role after the replacement's media
capability channel opens. A preparation failure leaves the previous role live. Late old cleanup cannot erase the replacement.
All real peers/tasks must be closed/joined at final authorization close.

The viewer exposes `switchTransport('stun'|'turn'|'websocket')` in new mode.
Calls are serialized/bounded; concurrent calls report busy, never create an
unbounded request queue. The API changes byte carriers without replaying HTTP
operations or rebuilding the Desk business session. `getTransportState()` must
report actual per-role paths during preparation, mixed states and failure.
Returning from a switch is transport confirmation, not proof of decoder output.
Media keeps v2 dependency/reset semantics and uses the existing reliable video
path while no dedicated media carrier is available; no fake decode ACK is sent.

Media publication carries a local monotonic generation. The shim notifies the
application when a prepared media peer is available so promotion does not wait
for the heartbeat. A retired peer cannot disable its replacement. Stream
recovery must preserve the business identity and existing file operations.
Server-side delayed idle cleanup is fenced by the subscription generation:
an older stream's grace timer must not close a later handover gap. Explicit
authorization close and revocation remain immediate.
The application keeps the current picture while preparing an upgrade ticket,
and requires decoded progress before retiring a newly opened reliable fallback.
In switchable mode one short-lived, single-use recovery ticket may be prepared
per active media stream. It remains scoped to the same business/connection
generation, is never persisted or logged, and never bypasses ticket consumption
or current authorization. A rejected authorization closes the connection.

## Acceptance

Require real WSS output before delayed/failed RTC probing, background direct
then authorized TURN selection, repeated switches during bilateral large/small
file traffic with exact bytes and unchanged business identity, stale/cross-role
rejection, candidate failure, concurrent API bounds, revocation/lease closure,
route metering and real process cleanup. Routine sustained regression runs
for five minutes. Every requested path must also produce a decoded frame
before a test counts its media transition. Unit/schema checks alone do not
establish runtime acceptance.
