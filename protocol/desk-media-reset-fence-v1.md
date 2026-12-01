# Desk media reset fence v1 (candidate)

This optional extension fixes retention of decoded-ACK ownership across repeated
SDK refreshes. It applies only to authenticated `raccess.media-ws.v2` streams.
The client additionally offers `raccess.media-reset-fence.v1` in the WebSocket
protocol list. The selected protocol remains `raccess.media-ws.v2`. An old host
ignores the extra offer and sends no fence; an old client does not offer it.
Offering the extension with v1 or without media v2 is rejected by a new host.
Connector forwards the extra offer and both text messages as opaque bytes; its
media envelope, channels, authentication and forwarding decisions do not change.

Before refreshing a stream with previously admitted video, or replacing its
reference chain with an unsolicited key picture, a negotiated host sends on the
same reliable WebSocket:

`{"type":"video_reset_fence","v":1,"fence":1,"media_epoch":2}`

All fields are required and no other/duplicate fields are accepted. `fence` and
`media_epoch` are integers in 1..4294967295. Fence numbers increase strictly per
WebSocket and do not wrap. The epoch is the next not-yet-sent media epoch.
There is at most one outstanding fence and no new video is admitted/sent until
it completes. Cursor/audio, incoming controls and authoritative closure continue.
The host consumes and drops unsent broadcast video during the wait. Its bounded
five-second fence deadline closes this video stream; it does not extend a lease,
change revocation, replay commands or silently accept a missing confirmation.

The client first raises the media receiver's minimum accepted epoch, releases
old reassembly buffers, and pauses old media delivery including late key frames.
It synchronously invalidates the old decoder generation before enqueueing:

`{"type":"video_reset_fence_ack","v":1,"fence":1}`

This ACK uses that exact WebSocket's ordered reliable send queue, after every
previous decoded ACK/drop receipt. No subsequent old-generation output may send
an ACK. Failure to reset or enqueue terminates the stream. Unsupported version,
duplicate/stale/unsolicited fence, wrong number, extra field and noninteger are
errors. A fence ACK is not a decoded ACK, SDK credit, QoS or latency sample.

Until the exact confirmation is processed the host keeps checking old ACKs by
their existing exact ownership. After it, a successful SDK refresh clears old
credits and the host may forget that completed boundary's pending/retired maps
without acknowledging any picture. A fresh real key picture starts the next
epoch. Refresh failure does not commit ledger cleanup. New-epoch disposable
eligibility still requires a real decoded ACK; unknown and replay ACKs fail.

No historical v1 schema or existing media2 binary layout is changed. Legacy
peers keep the previous behavior; this extension must never be inferred from
wire version alone. Shared recovery, QoS, input/file reliability and per-viewer
authentication remain authoritative on every platform.
