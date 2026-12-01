# Media expiry profile v1

This is an explicitly selected transport extension for dependency2 pictures. Existing media1, recovery400 and media2 requests, labels, reliable critical channels and historical assets retain their contracts.

The product requests `dependency2-expiry2000` with the exact root data-channel protocol suffix `+media2.expiry2000`. Its capability channel label and protocol are `raccess.media-cap.v2.expiry2000`; its critical and normal labels are respectively `raccess.media-critical.v2.expiry2000:<flow>` and `raccess.media-normal.v2.expiry2000:<flow>`, with matching protocol strings excluding the flow suffix. The inherited v2 hello/bind and frame layouts stay unchanged. A peer must select this profile before accepting its channels; old-profile labels or mismatched reliability are rejected.

Capability/control channels remain ordered and fully reliable. Critical channels are unordered, maxPacketLifeTime=2000ms, maxRetransmits=null. Normal channels are unordered, maxPacketLifeTime=200ms, maxRetransmits=null. The critical deadline applies to each SCTP user message (one media fragment), including its queue time; it is not an end-to-end frame deadline. Standard partial reliability may retire a missing message and its unsent tail, allowing later traffic to advance. SCTP RTO and congestion control do not change.

A required picture remains required. Expiry is never a discard receipt, decoded ACK, QoS sample or permission to skip a reference predecessor. The receiver must recover through the existing authenticated reset fence/key sequence; the Host retires SDK ownership only through that existing consent path. Completed frames still require original scope, dependency and envelope validation before decoding.

HTTP, input, file and session control remain on their existing reliable transports and share the original signed quotas/memory bounds. This profile adds no authorization, replay, route or platform exception. Unsupported peers keep their previously selected profile; an expiring channel must never masquerade under an ordinary media2 label.

Acceptance requires cross-profile rejection vectors, actual channel-property tests, original five-second business/recovery gates, sustained real loss, full file readback, resource and rendering/input checks. Selecting the profile or passing unit tests does not complete weak-network acceptance. Product default selection requires supported-peer discovery and compatibility verification; the initial acceptance runner selects the extension explicitly.
