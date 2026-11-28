# Media lane v2 dependency candidate

This is a new, opt-in major version. It is not frozen or advertised by the
runtime yet. Historical v1, including its ordinary-frame gap/reset behavior,
stays unchanged. This contract does not prove encoder or network acceptance.

## Negotiation and authority

The reliable main channel retains its label and requests `+media2`. Native
creates reliable ordered `raccess.media-cap.v2` only after accepting the
authenticated carrier. Media protocols are `raccess.media-critical.v2` (reliable
unordered) and `raccess.media-normal.v2` (unordered, lifetime 200 ms); labels add
`:<flow>`. Backend must explicitly accept `raccess.media-ws.v2` after the normal
HTTP resource permission and business authentication checks. No format guessing
or same-peer downgrade is allowed. Existing reliable transport recovery remains.

Grant, peer, SID, target/resource, generation, one-use nonce, lease and carrier
bindings remain authoritative. Revocation/cutover cancels the whole flow and its
receipt ledger. Native-selected direct exemption and original per-SID direction
buckets remain shared by all traffic. Connector never parses a codec/protobuf.

## Picture descriptions

`flags=3` is a reliable independently decodable epoch start, `flags=1` a reliable
required message, `flags=0` a proved disposable picture. Configuration or unknown
dependencies must be required. Only Backend may classify a picture; an encoder
option or a client assertion is insufficient evidence. Before the first genuine
decode ACK, protect all startup pictures as required. LTR is not implied.

Per WS flow, message IDs are contiguous u64 starting at 1, never reset/reused.
The first epoch is 1, subsequent epoch starts increment it. Start has required=0;
every other message depends on the latest required message in the same epoch.
Required messages update that parent; disposable messages do not. The chain is
conservative: all earlier required messages remain prerequisites, even when the
codec used fewer. Failed validation must not advance sender state.

Backend envelope, 36 bytes, big endian:
`YMW2 | flags:u8 | reserved:3=0 | epoch:u32 | message:u64 |
required:u64 | createdAtMs:u64 | opaque payload`.
For picture flags 0/1/3, epoch/message/createdAtMs are positive. `flags=4` retains
control/audio/cursor on the original reliable byte carrier, with all four numbers
zero. It cannot enter media reassembly. Envelope plus longest WS header must fit
32 MiB. Text/ping/pong/close retain existing reliable WS semantics and bounds.
Creation time is a hint, never a lease renewal or a cross-device clock guarantee.

Data fragments, 40 bytes, big endian:
`YDM2 | flow:u32 | epoch:u32 | message:u64 | required:u64 |
total:u32 | offset:u32 | flags:u8 | reserved:3=0 | data`.
flow/epoch/message positive; total 1..33554432, data 1..4096 bytes,
offset+data.length<=total. Total covers the original complete Backend WS frame.
Flags match the channel reliability. Every fragment agrees on the whole message
description; overlap disagreement, unknown flags, overflow and scope mismatch
fail closed. Reassembly memory/message/range bounds remain mandatory.

## Delivery and safe skipping

An authenticated, complete later message can advance only after its required
parent was delivered. IDs between that parent and the later message that were
not delivered can be skipped only where this authenticated chain proves them
disposable; never skip a missing required parent. This works without waiting for
a reliable announcement that itself may be delayed. Late skipped data cannot
be decoded or resurrect its epoch. Deliver retained pictures in increasing ID.
New complete starts retire older epochs. Required no-progress failure requests a
fresh start, not fabricated decoder success. Limits cannot be widened to pass.

Capability controls are flat JSON <=1024 bytes, exact fields, duplicate keys
(including escaped aliases) rejected. v=2, peer/nonce retain nonzero 32-lower-hex
syntax. hello keeps v1 field names/bounds and ttlMs=200; ready/bind keep their
fields. frame adds required (u64 decimal string, zero only for a start). message
is a positive canonical u64 string. JSON u32 values use integer number semantics.

## Discard receipts

On the same authenticated Backend WS, after skipping and BEFORE handing a later
retained message to the decoder, send a bounded control:
`{"type":"media_drop","v":2,"media_epoch":1,"messages":["2","3"]}`.
IDs are positive canonical u64 strings, strictly increasing, 1..16 per batch.
Do not defer this behind the later decoder ACK. No client-supplied PTS, codec or
reference bit is accepted. v1 sockets reject this new control type.

Host must map each receipt through a bounded, stream-instance/epoch-owned ledger
to an actually fetched picture it classified disposable. Pending reference or
unfetched/unknown/future pictures cannot release credit. Old epochs and settled
duplicates never affect newer credit; explicit stale/no-op is not acceptance of
a new picture. A forged current pending reference receipt is rejected. Keep
receipt bookkeeping bounded by the SDK outstanding window and a finite settled
cache. On reset/close/lease loss, retire the ledger atomically.

SDK discard removes ONLY the matching owned pending picture. It does not end
bootstrap, produce a decoded ACK, update delivery latency/capacity estimates, or
increase decoded-frame counters. It may resume a blocked SDK once after space
is returned. Decode ACKs and QoS samples still require real decoder output.

Before runtime enablement, synchronize all peers/codecs/vectors; exercise missing
disposable vs required chains, late/duplicate/overlap/budget cases, receipt forgery,
startup, old-peer refusal, cutover/lease/revocation and actual shared-rate traffic.
Then run real encode/decode and weak-network comparisons. Schemas alone do not
complete P3/P4, and this candidate does not complete P5/P6.
