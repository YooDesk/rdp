# Desk video stream re-subscription capability (v2 candidate)

`CapabilitiesResponse.data.supported_features` is the existing extensible v2
feature list. `desk.video.stream.reopen` advertises bounded video replacement
inside the same authenticated business session. No fields, routes, grant formats,
native ABI or historical v1 assets change.

The Desk producer advertises this feature only for the native video backend when
v2 media negotiation is enabled. In that mode the final reliable video subscriber,
as well as media subscribers, has the existing five-second no-video reclamation
grace. A replacement subscriber prevents reclamation. Explicit session deletion,
authorization expiry and revocation remain immediate; neither authorization nor
lease lifetime is extended.

The consumer requires this exact feature and an available media peer before a
one-time late-media upgrade. It also requires the transport socket's optional
`abort()` method, which cancels only the old upgraded yamux stream using standard
RST. It does not replay requests or replace the business, input or file session.
Normal WebSocket `close()` retains its close exchange. Failed upgrades return to
reliable video without bypassing authorization.

Older producers omit the feature; consumers retain reliable first-picture video.
Older consumers ignore the unknown feature. Generic Gateway, Connector and Host
forwarders preserve the existing feature list without interpreting this item.
Malformed lists and near-match feature names do not enable replacement.

The existing list schema is unchanged: at most 128 strings, each length 1..128.
Positive, negative and bound cases are synchronized in
`vectors-v2/desk-video-reopen.json`. Schema checks do not establish runtime
interoperability or freeze this candidate; real same-business upgrade,
revocation/expiry and recovery tests remain required.
