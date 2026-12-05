
## 2026-11-12 final Android/device migration acceptance

Migrated upstream `c0975f27b05dc33dd303742cea519f390552fb4c` with the standalone repository boundaries preserved.
- build-android.yml: success; release `android-v0.1.0-ci.1`; run https://github.com/YooDesk/rdp/actions/runs/43201349881; tested commit `f07bd73d32beb1ef745f387869972c21a9d83b6b`.
- build.yml: success; release `v0.1.0-ci.45`; run https://github.com/YooDesk/rdp/actions/runs/43201988069; tested commit `f07bd73d32beb1ef745f387869972c21a9d83b6b`.
Android builds use ARM64, API 24 and NDK 26.1.10909125 with 16 KiB ELF load alignment. Actual Android-device acceptance remains pending.
Original repository visibility and workflow activation were restored after the build. Documentation-only acceptance commits do not change the tested executable source.


## 2026-11-21 MIPS plugin startup correction

WebService dynamic-plugin acceptance exposed startup failure in released MIPS plugins. Vendor the exact libc 0.2.191 archive with Connector's reviewed five MIPS64 architecture-selector corrections (socket options/types, signals, sigaction and pthread mutex ABI). Keep upstream licenses and PATCHES provenance. Remove the old MIPS socket-test exclusions. Add an exported-C-ABI startup regression that binds the actual plugin loopback listener, verifies missing transport token returns HTTP 403, stops the runtime and checks the listener is released. Full platform builds and WebService dynamic integration remain required before replacing released dependencies.

2026-11-25 shared transport sync: bounded browser receive windows and current API descriptions synchronized; bundled shared SFTP source aligned. RDP already has independent direction pumps, so its business relay is unchanged. Host dynamic-plugin regression passed with the existing RDP DLL. No release.

QEMU release acceptance (2026-11-25, explicit user decision): cross-compile, inspect target ABI/static or shared-library dependencies, and perform bounded startup/config/plugin-load smoke checks. Do not run full Rust/Go test suites or throughput gates under emulation. Existing native-runner regression policy is unchanged. Full-suite results and physical throughput must be established on native hardware.


## 2026-12-02: branded Desk defaults and bounded startup selection

Fixed shared SDK selection to distinguish the deployment brand from the Desk business path; keep explicit legacy/WSS choices. Lane startup delegates fresh TURN/WSS selection to the outer selector instead of masking its original connectivity failure with an unapproved inner mixed probe. Current SDK build and complete suite passed: 175 passing, 1 existing skipped. Other business viewers retain their defaults.

Actual Gateway/Native/Host verification: four default role routes each exceeded the user-requested 300 seconds with bilateral 500MiB/small-file rounds, three independent role peers and actual expiry2000 media; zero decode/data errors. Default RTC-unavailable startup selected WSS with real video; authorized TURN interactive UDP blackhole recovered to WSS in 3225.976ms and made no new interactive RTC for ten seconds. Five minutes of 10% loss passed its historical business/media gates; bounded output samples still observed ~1078ms gaps. These are local controlled-network results, not WAN or all-platform acceptance.

IMPORTANT: whole-group frequent same-session STUN/TURN/WSS switching is unsupported, not accepted. The live new-mode viewer has no switchTransport and repeated role replacement is rejected. Do not count legacy switching or one-way interactive recovery as that feature. See Gateway/Desk docs/default-carrier-lanes-validation-20261202.md for exact evidence, the interrupted locked-desktop attempt and DPAPI fixture limitation. No new release/deployment.

## 2026-12-02: switchable carrier handover accepted

Synchronized the canonical shared transport SDK, matching existing flow/resume/upload contract fixtures and additive switch protocol assets. Desk uses the switchable default; other business viewer defaults remain unchanged. The repository frontend suite and SDK build passed.

Actual Windows x64 new-protocol acceptance: four routes each exceeded 1800 seconds while switching STUN/TURN/WSS during bilateral exact-byte large/small files; 6310 switches, 122.0703125 GiB large-file traffic and 12500 small round trips, unchanged business sessions, zero decode/chunk errors, max decoded-frame gap 827ms (unchanged 1000ms gate), zero owned survivors. This is controlled local real-desktop evidence using isolated DPAPI lab-capacity Native, not a new release or all-platform/WAN acceptance. Standard WinCred error 8 is not fixed. Gateway/Desk docs/switchable-carrier-validation-20261202.md records failed attempts, exact scope, hashes and numeric evidence.


## 2026-12-02: deterministic stalled WebSocket CI fixture

The macOS x64 runner reached the outer fixture deadline while filling OS-tuned TCP buffers. Bound the test sender and receiver buffers before the handshake, retaining the production 10-second write timeout and the 15-second test limit. Production source before cfg(test) is byte-identical after newline normalization. The targeted Windows fixture passed; the macOS release job will verify the same test.

## 2026-12-05: shared implementation and neutral branding configuration

Shared source now lives in the independent `YooDesk/common` repository, pinned at `frontend/` as the `common` Git submodule. Product names and icons come from `frontend/product.json`; consumers no longer maintain separate default JSON/SVG, browser implementations or protocol snapshots. Identical backend leaves and the plugin ABI are referenced from shared source while static versus plugin host composition and authoritative authentication remain distinct.

Shared browser tests, lint, pinned-checkout regressions and protocol/document checks passed. See the monorepo's `docs/verification/business-parity-20261205.md` for per-suite evidence and known limits; this is not an all-platform release or deployment claim. Public consumers cannot use a private shared Action without an approved visibility or narrowly scoped authentication solution. Existing user credentials and local caches are preserved.
