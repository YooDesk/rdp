# Carrier lanes v1 browser admission extension

Status: explicit experimental mode; default clients remain on raccess.signal.v2.
Native enables its role driver only with lab-capacity and YOODESK_LAB_CARRIER_LANES=1.
This is not weak-network acceptance or a production capability claim.

## Selection and authoritative confirmation

Before selecting the versioned browser signaling protocol, negotiate the same
mode using X-Raccess-Transport-Features: carrier-lanes.v1 on the authenticated
RTC negotiation request. The server durably binds this preference to exact RID
replay and resource admission; the WebSocket selection must match that record.
See carrier-lanes-turn-admission-v1.md for four/six-slot accounting and cleanup.

The browser offers exactly three ordered WebSocket subprotocol tokens:
raccess.signal.carrier-lanes.v1, raccess.signal.v2, raccess.negotiation.<generation>.
The generation is the original authenticated negotiation generation, not a lane generation.
Existing v2 and relay token rules are unchanged. Global authenticated endpoints select
raccess.signal.carrier-lanes.v1 only when explicitly offered. Cookie, Origin, generation,
revocation and session authorization checks still apply.

Only on this selected protocol may Gateway send the original Native session_accept
envelope to the browser. Its existing features array must include carrier-lanes.v1.
Gateway cannot invent that feature. Native acceptance retains connection/session binding.
Prepared sessions retain the original confirmation and forward it after authenticated
attachment, with live ownership and expiry checks. The attachment capability flag is
not authorization identity; all original identity fields must still match.

Browser SignalControl must explicitly select this protocol, validate connection/session,
reject missing capability or duplicate confirmation, and wait before creating role PCs.
A URL option requests this version; it does not assert Native capability. Unsupported peers
fail explicitly. Normal v2 sender-direction checks and JSON schemas remain unchanged.
Node/Edge admission and complete SDK synchronization still require validation before release.

## Positive and negative admission vectors

| Input or state | Expected |
| --- | --- |
| v2 alone | legacy generation 1; no lane confirmation |
| v2, negotiation.2 | legacy generation 2; no lane confirmation |
| lane v1, v2, negotiation.2 | lane protocol, original generation 2 |
| lane v1 alone | reject |
| lane v1, v2 without generation | reject |
| lane v2, v2, negotiation.2 | reject unknown version |
| lane v1, v2, negotiation.01 | reject noncanonical generation |
| valid lane tuple plus extra token | reject |
| duplicate lane token replacing v2 | reject |
| lane tuple used as relay handshake | reject |
| selected lane protocol, Native feature present, exact session | accept immutable feature snapshot |
| selected lane protocol, Native feature absent | reject; no role PCs |
| selected lane protocol, foreign session | reject |
| duplicate Native acceptance | reject |
| prepared acceptance after expiry or supersession | reject |
| legacy browser attachment to prepared session | no lane confirmation |

## Business path

All three PCs share the original grant/context and signaling request/candidate bounds.
Interactive and bulk PCs bind the original signed grant on their business yamux channel.
The media PC accepts only its role bootstrap and media profile; it does not serve HTTP.
Reliable media control uses interactive HTTP; media payload uses the separate MediaPeer.
Desk file requests select bulk via a local fetch init hint, never a new permission/header.
Failure must not replay a request on another lane. Full original P1-P6 and runtime gates remain.
