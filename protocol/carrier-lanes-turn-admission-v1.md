# Carrier lanes v1 TURN admission

Status: explicit experimental mode. Old clients retain the original profile.
No frozen control-v2, negotiation JSON or signed grant shape is changed.

## Request and durable ownership

For an authenticated POST to the original session negotiate endpoint, the browser
may send exactly one X-Raccess-Transport-Features header with value carrier-lanes.v1.
It is a transport preference, not access authorization or an allocation grant.
It is valid only for stun or turn. Duplicate fields, comma lists, unknown versions
and resume/websocket requests are rejected. Normal cookie, Origin, CSRF, original
session, policy, generation and request-ID checks still apply.

After those checks, the preference is persisted in the encrypted pending candidate,
committed receipt and current internal record. Exact RID replay includes this bit.
A changed preference cannot reuse the old RID, candidate, committed receipt or
RelayAuthorization. Ordinary renewal preserves the committed mode. It is not added
to the public session response or grant. Selected browser signaling must match it.
Native must confirm carrier-lanes.v1 before candidate publication.

## Resource accounting

Legacy TURN uses two allocations per endpoint, four reserved node slots in total.
The carrier profile uses three allocations per endpoint, six reserved node slots
for browser and connector together. Both endpoints retain separate credentials.
The existing node/pool/owner limits are unchanged. Admission, health selection and
replacement selection must require the whole profile; available capacity of four
or five cannot admit six. Endpoint maxima must exactly match half of the reserved
pair capacity. Direct STUN does not acquire TURN capacity.

All installed credentials stay under the original session/generation/policy and
installation journal. Partial installation failures retain both original cleanup
scopes. Capacity is returned once only after both original credential revocations
are confirmed. Cancellation or a negative revoke result is not a capacity refund.
A retained replacement pair consumes another complete reservation until retirement
is confirmed. Existing session/encoder/media/byte quotas remain shared.

## Admission vectors

| Input/state | Result |
| --- | --- |
| No feature header, legacy turn/resume | legacy four-slot profile |
| Exact v1 header, stun | durable carrier mode, no TURN reservation |
| Exact v1 header, turn | durable carrier mode, reserve six slots |
| Unknown version, empty value, comma list, duplicate header | reject |
| Carrier header with resume/websocket | reject |
| Same RID and JSON, changed feature bit | reject pending or committed replay |
| Copied RelayAuthorization against changed durable mode | reject |
| Carrier candidate with Native feature absent | reject before publication and retire installation |
| New signaling protocol against legacy durable candidate | reject |
| Six slots available, endpoint maxima three each | admit against existing limits |
| Four/five slots available for carrier profile | reject, no limit increase |
| Four reserved slots with endpoint maximum three | reject inconsistent installation |
| Six reserved slots with endpoint maximum two | reject inconsistent installation |
| One revoke ACK and one failure | retain full original reservation |
| Both revoke ACKs | return exact reservation once |
| Duplicate release | no additional credit |

Node/Edge browser-entry forwarding of this preference still needs independent
validation. Global browser admission with an Edge target is a separate route.
A passing allocation or unit test is not desktop, file, input or weak-network proof.
