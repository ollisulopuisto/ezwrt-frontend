# EZ-WRT Status, TODO and Decisions

The living record of what has been built, how strongly it is verified, what is
still open, and what was deliberately not done. Update it in the same commit as
the change it describes.

`ROADMAP.md` says what we intend to build and why. This file says where each of
those things actually stands.

## Hardening, speed and cleanup - 2026-12-25

The client, the store and every module were rewritten around the same features.
Checked with the unit tests, the contract tests on the mock and the real daemons,
and a click-through in Chromium with the app served by the real uhttpd.

Fixed:

- **The app was a blank page when the router served it.** The build asked for
  `/assets/`, but it lives under `/ezwrt/`. Paths are now relative.
- A dropped connection could show adblock as "off" or the device list as empty.
- When applying a change cut the connection, no countdown appeared, so the change
  could not be confirmed and was always lost. The app now asks once it is back.
- A read that began before a change, or before switching routers, could overwrite
  the newer state on screen.
- QR codes garbled accented letters and gave open networks a password.
- **Android closed the app when Google Play Services restarted.** AppCompat loads
  an emoji font from them at startup, which the web page never uses. That loader
  is gone. Android's own browser component does the same: version 113 can still
  take the app down, version 145 does not. Phones normally update it by
  themselves, and the app cannot change it. CI restarts Play Services in the
  login test, with the old browser's fonts turned off on Android 14.
- The app only used `/ubus` of its own page by host name, ignoring the port.

Security:

- A browser forgets the password when the tab closes, unless the user ticks
  "Remember". The phone apps remember it by default. There is a "Sign out".
- A refused password is not tried again on every poll.
- The page's security policy allows no inline scripts or styles. It is only added
  to builds, because the dev server needs inline scripts.
- Router addresses that a browser would read as some other address are refused.

Speed:

- One request per poll instead of one per item: uhttpd takes several calls in
  one request. First load: 3 requests instead of 10.
- The QR library loads only when a code is shown.

New: port forwards can be switched off, removed and set to UDP; the chart shows
Mbit/s; there is a favicon; messages stay in view while scrolling.

Decided:

- QR codes sit behind a button, because they show the WiFi password to anyone
  who sees the screen.
- A module for something that is not installed or not readable is not shown.
- No automatic confirmation for a pause. If nobody confirms, it ends after 90
  seconds. That may surprise parents, so it is still an open question.

Not checked: real phones, a real router, and the space around the status bar in
the phone apps (`viewport-fit=cover`), which CI does not look at.

## Security audit - 2026-12-24

Fixed, each checked against the real daemons where they are involved:

- **The installer opened the router to every website when root had no password.**
  rpcd then accepts any password, and `ubus_cors` lets any page log in. The
  installer now refuses, and `verify-on-router.sh` fails on such a router.
  `EZWRT_CORS=0` leaves cross-origin access off altogether.
- `README.md` and `USAGE.md` still told people to grant read access to `network`.
  A test now keeps every copy of the ACL equal to the installer's.
- `https://` router addresses were rejected, although the app suggested them.
- iOS backups included the router password. CI launches the app in a simulator
  and checks the exclusion.
- The ACL no longer grants `service list` or reading `dhcp`; nothing used them.
- The mock server refuses section names that reach `Object.prototype`.
- `npm audit` is clean. The four findings were in development packages.

Not fixable here: OpenWrt does not limit login attempts, and on a router with
LuCI a root session can read the WireGuard keys whatever our ACL says.

## Tested against real rpcd and uhttpd - 2026-12-23

**The app could not have logged in to any router before this.** uhttpd accepts
one JSON-RPC method, `call`; the client sent `session.login`, `uci.set` and so
on, and got "Method not found". The mock had been written to accept the same
wrong format, so every test passed. This probably explains the "Login failed
(Code: Unknown)" recorded in `PROGRESS.md`.

`npm run test:router` now runs the client against the real daemons, in CI too.
Found that way or by reading their source, and fixed:

- The request format, in the client, the mock and `verify-on-router.sh`.
- After an undo or a timeout, rpcd stages the rejected edit again in the same
  session. The app showed it as still active, and the next change would have
  silently applied it. EZ-WRT now drops the session after every rollback.
- A change that failed half-way left its edits staged for the next one.
- "Undo now" reported success even when the undo had failed.
- Saving unchanged settings was reported as an error (rpcd: "no data").
- The device list read `ip` and colon-separated MACs; odhcpd sends `address` and
  bare hex. Pausing a device could not have worked.
- adblock was shown as off whenever its loader had finished. The app now reads
  `adb_enabled`.
- Restoring a snapshot failed on routers without adblock.
- An expired session is an error (-32002), not status 6. Status 6 is a config the
  ACL withholds, and no longer causes a fresh login on every poll.

Lint is clean and enforced in CI. App polling, the WiFi, port forwarding and
adblock modules, and the VPN, pause, schedule and reboot actions had no tests of
their own; they do now.

OPEN: no physical router yet. Bedtime may be read as UTC. See `README_OPENWRT.md`.

## People, weekdays and the device list - 2026-12-24

Ideas from other projects, credited in `CREDITS.md`:

- **People** (Router Home): devices grouped under a name, with one pause and one bedtime. A person is stored as the firewall rule that pauses them, switched off while not paused, so there is no extra config and every phone sees the same people.
- **Bedtime weekdays** (Router Home). A night past midnight on some days only becomes two rules, because the firewall checks the day at the moment of the packet. The form now opens with the device's own saved times.
- **Device list** from LuCI's `rpcd-mod-luci`. Stock OpenWrt serves IPv4 with dnsmasq, whose leases odhcpd does not know, so the list could stay empty. **Existing routers need the installer run again** for the package and the permission; until then the old source is used.
- Tested: the stored rules against real rpcd, and by hand that a person's bedtime for today cuts live streams on real fw4 while one for another day does not. OPEN: the new device list has only met a stand-in written from LuCI's source, not a router.

## Pause and bedtime - 2026-12-24

- Pausing a device only stopped new connections. A running video or game went on at full speed, also after a bedtime began, because fw4 accepts established connections before it reaches our REJECT rule.
- A second rule (`cut_…`, target `NOTRACK`) now makes the firewall treat the device's packets as unknown, so they are rejected too. It needs nothing installed on the router.
- Tested by hand with the ruleset real fw4 generates, on a Linux router with two phones and live TCP and UDP streams: both streams stop at once, also when a bedtime starts mid-stream. The other phone and the router's own page are unaffected, and resuming works. Not in CI; there only the rules we write are checked.
- A device paused by an older version keeps the old behaviour until it is paused again.
- OPEN: with Fast Forwarding on, a bedtime may not stop a running stream, because nothing reloads the firewall at that moment. The kernel used for the test has no flow offloading. A manual pause reloads the firewall, which clears the offloaded connections.
- OPEN: pause covers the `lan` zone only, not a device on a guest network.

## iOS connection - 2026-12-24

- CI logs in to the mock router from the iOS app in a simulator, by IP address and as `openwrt.lan`.
- The address worked. The name did not: iOS allows plain http to IP addresses, single-word names and `.local`, but not `.lan`, OpenWrt's default domain. `Info.plist` now allows `.lan` too.
- A router under any other domain needs its IP address or `https://`.
- OPEN: a simulator never asks for local network access, so that prompt is untested.

## Android connection - 2026-12-24

- The Android app could not reach an `http://` router: its page came from `https://localhost`, and the WebView blocks http requests from there. It now uses `http://localhost`.
- On Android 17 the app also asks for access to the local network, which that version blocks by default.
- CI logs in to the mock router from the minified release build in an emulator, on Android 14 and 17. The test drives the app from outside (`android/uitest`), so the build is tested as it is, apart from a throwaway signature.
- OPEN: not tried on a phone.

## Capacitor 9 migration - 2026-12-22

- Moved `@capacitor/*` to 9.2 and migrated both native projects with `cap migrate`. This drops Android 7 (minimum API 24 to 26) and iOS 15 (minimum 15 to 16).
- iOS now starts from a SwiftUI `App` struct instead of `Main.storyboard`. Android draws edge to edge, and release builds are minified with R8.
- Development and CI need Node 24, because the Capacitor CLI refuses older versions.
- `@typescript/native` moved from 7.0 to 7.1, which typescript-eslint requires. The mismatch made Dependabot write lockfiles that `npm ci` rejects (PRs #79 and #81).
- New `native.yml` workflow compiles Android (debug and release) and iOS (simulator). Compiling is all it proves.
- OPEN: neither app has been launched on a phone or simulator since the migration. Check that nothing sits under the status or navigation bar.

## Dependency updates - 2026-12-22

- Took the routine npm bumps from PR #79 without its Capacitor 8 to 9 upgrade. Dependabot now groups `@capacitor/*` separately.
- Capacitor 9 followed separately; see below.

## PR #56 review follow-up - 2026-11-09

- Added a mounted React Profiler test with the real Zustand store, rather than
  treating server-rendered selector checks as proof of fewer renders.
- Unrelated uptime and traffic-history updates must not rerender PerformanceModule;
  SQM, offloading and pending-apply changes must still update the controls.
- RED: reverting to the whole-store subscription fails on the uptime update.
  GREEN: granular selectors pass; all 116 tests, targeted ESLint and the
  TypeScript/production build pass. No router/hardware claims added.
- happy-dom is a development-only test environment; no shipped UI changes.

## Automation repair - 2026-11-02

- Pin TypeScript to 6.0.3, supported by the installed TypeScript ESLint parser, so npm ci resolves without bypassing peer checks.
- Local verification: clean install, all 76 frontend tests, installer verification script, and production build pass. Hardware status is unchanged.

## Confidence levels

The important distinction in this project is **what the mock proves versus what
a router proves**. A mock written alongside the client only shows that the two
agree. The contract tests therefore run against both the mock and the real
daemons.

| Level | Meaning |
| --- | --- |
| **HW** | Verified against a real OpenWrt router |
| **RPCD** | Verified against the real rpcd and uhttpd in a container (`npm run test:router`); hardware services are stand-ins |
| **MOCK** | Verified by tests against `mock-server/`, which models UCI semantics |
| **UI** | Driven in a real browser against the mock |
| **REASONED** | Follows from documented rpcd/OpenWrt behaviour, never executed |
| **OPEN** | Not verified, and we know it matters |

**Nothing is HW yet.** The plan is to clone this repo on the always-on Mac
Studio and point the dev server at a spare OpenWrt box once one is free, then
run `scripts/verify-on-router.sh`. See "Verifying on real hardware" in
`README_OPENWRT.md`.

---

## Implemented

### Router communication

| Item | Level | Notes |
| --- | --- | --- |
| Create sections with `uci.add` when `uci.set` returns not-found | RPCD | `uci set` only edits existing sections; device pause, bedtime and port forwarding all depend on this |
| Apply/reload after changes so they take effect | MOCK | Committing alone changes nothing on a running system |
| Re-assert `enabled='1'` when re-blocking a device | MOCK, UI | pause → unpause → pause used to silently do nothing |
| Port forwards as `redirect` sections with `target DNAT` | RPCD | Were written as `rule` + `ACCEPT`, overriding what the UI passed |
| Session reuse, re-login once when the session has expired | RPCD | Was logging in on every 5s poll |
| WAN device resolved from the `wan` interface | MOCK | Was hardcoded to `eth1` |
| adblock switch at `adblock.global.adb_enabled` | REASONED | Matches the adblock package source; package not run |
| `service.event` config.change fallback for old rpcd | MOCK | Used only when `uci.apply` is missing |

### Safe Apply (rollback timer)

| Item | Level | Notes |
| --- | --- | --- |
| Stage → `uci apply` with `rollback:true` + 90s timer | RPCD | Never commit first; rpcd applies what is staged |
| Confirm / Undo buttons (`uci confirm` / `uci rollback`) | RPCD, UI | |
| Router reverts when nobody confirms | RPCD, UI | Integration tests let a real timer fire; browser test watches the banner clear |
| Countdown persisted across a reload | RPCD, UI | So a user disconnected by their own change can reconnect and still confirm |
| Only one pending change; other controls disabled | MOCK, UI | Stacking changes would make the rollback point meaningless |
| Falls back to plain commit when `uci.apply` is absent, and says so | MOCK | No safety net on that path, by design |
| **Confirm accepted after reconnecting** | RPCD, UI | While an apply is pending, a new login gets the applying session back |
| Session dropped after every rollback | RPCD, UI | Otherwise rpcd's re-staged edit goes out with the next change |

### Dashboard

| Item | Level | Notes |
| --- | --- | --- |
| Error cleared on a successful poll | MOCK, UI | One failed poll used to hide every module until a page reload |
| Dashboard stays mounted through a transient failure | UI | |
| adblock / VPN / DHCP / system / traffic treated as optional | MOCK | A router without WireGuard still gets a working dashboard |
| Guest network found by name, not by assuming a `guest` section | MOCK, UI | Real configs use `default_radio0`, `wifinet1`, … |
| Wireless sections labelled by their radio | UI | |
| Snapshot restore staged and applied as one rollback-protected change | MOCK | |
| Polling pauses while the tab is hidden, 15s interval, refreshes on return | UI | Salvaged from `copilot/refactor-openwrt-installation`; each poll is one request |

### Performance

| Item | Level | Notes |
| --- | --- | --- |
| Fast Forwarding card: detect `flow_offloading`, offer it, apply with rollback | MOCK, UI | Off by default on OpenWrt; the resulting cap is easily mistaken for the ISP's |
| `defaults` section located by type, not by name | MOCK, UI | It is an unnamed section, so UCI generates a per-router name like `cfg01e63b` |
| Refuses to enable it while SQM is shaping | MOCK, UI | Offload bypasses the shaper, trading bufferbloat control for throughput |
| Missing `sqm` config read as "not installed"; a denial read as "unknown" | MOCK | An install predating the `sqm` ACL grant must not be told there is no shaping |
| Turning it **off** stays allowed even with SQM on | MOCK | The conflict only argues against enabling it |
| `flow_offloading_hw` never written | By construction | Hardware offload on mt7621 has a history of wedging the datapath |
| The measured gain on *our* users' hardware | OPEN | The +27%/−31% figures come from one R6850; the UI is worded as "on a comparable router", not as a promise |

### Setup and platform

| Item | Level | Notes |
| --- | --- | --- |
| ACL grants reading `sqm`, for the offload/shaping conflict check | REASONED | Existing installs predate this; the app degrades to "cannot tell" rather than assuming |
| ACL grants ubus `uci` methods (`get`/`changes`, `add`/`set`/`delete`/`commit`/`apply`/`confirm`/`rollback`) | RPCD | uhttpd authorises per object *and* method; per-config grants alone were never enough |
| Installer sets `ubus_cors` / `ubus_prefix` | REASONED | Without CORS every off-router client is blocked |
| Installer no longer claims the app is installed; optional `EZWRT_DIST_URL` | REASONED | |
| Tarball install verified by SHA-256, rejects path traversal, stages before swapping | Verified | `scripts/test-openwrt-install.sh`, run in CI — the archive is unpacked as root |
| Android app reaches an http router | Verified in CI | Emulator, against the mock server |
| iOS app reaches an http router | Verified in CI | Simulator, against the mock server, by IP address and `.lan` name |
| CI on Node 22, `npm ci`, `npm test` | Verified in CI | Vite 7 needs ^20.19 \|\| >=22.12 |
| Calendar versioning tracks the real date | Verified | Was pinned to `26.2.x`; produced `26.8.0` on the next commit |
| Tests typechecked in their own tsconfig project | Verified | |

### Security (pass of 2026-08-23)

Reviewed: frontend sinks (no `dangerouslySetInnerHTML`/`eval`; QR is a data
URI), committed secrets (none — all hits are mock fixtures), `npm audit`
(0 prod vulnerabilities), installer (already hardened, PR #9), CI, scripts.

| Item | Level | Notes |
| --- | --- | --- |
| CI token scoped to `contents: read` | Verified in CI | Build-and-test needs nothing more |
| Mock server binds loopback by default | MOCK | It takes config writes with fixed fake creds and open CORS; `HOST=0.0.0.0` opts into LAN exposure for phone testing |
| Mock never logs credentials | MOCK | Dev terminals end up in screenshots |
| `verify-on-router.sh` sends request bodies via stdin | RPCD | `curl -d "<json>"` put the password and session tokens in `ps` for the duration of every request |
| ACL: `network` is write-only — WireGuard keys unreadable without LuCI | RPCD | The app writes that config (VPN toggle) but never reads it. LuCI's own ACL lets a root session read it |
| No default password; polling gated on credentials | MOCK, UI | Browser-verified: zero ubus requests before a password is entered. IP and `root` stay prefilled — neither is a secret |
| Snapshot stores SSIDs only; legacy snapshots scrubbed on load | MOCK, UI | `crypto.subtle` does not exist on an `http://` origin, so encrypting was never an option; the fix is not storing keys. Safe Apply covers the "broke my key" case |
| Router address validated | MOCK | Fuzzed: whatever passes leads to exactly the host that was typed |
| Connection inputs trimmed on save | MOCK | A trailing space from a phone keyboard was a miserable login loop |

### Test infrastructure

| Item | Level | Notes |
| --- | --- | --- |
| Mock server models UCI semantics, real ubus error codes, staged vs committed, apply snapshot + timer, `delete`, `changes` | — | It previously returned fake success for everything, which is what hid every bug above |
| Unit, component and contract tests | RPCD | The contract tests run against the mock and the real daemons, and wait out real rollback timers |
| Emulator jobs keep their own Gradle cache | Works | They shared one without the test libraries, so every run downloaded those until Maven Central refused. Later runs restored the new one |
| `scripts/verify-on-router.sh` | RPCD | 23/23 against the real daemons and the mock |

---

## Open questions (blocked on hardware)

Confirming after a reconnect, applying staged changes, ACL completeness and
write-without-read were questions 1, 2, 3 and 6 here. The container tests answer
all four with yes. Left:

1. **Do services actually reload and behave?** The container has no netifd,
   procd, odhcpd, fw4 or radio.
2. **Bedtime times.** fw4 supports `start_time`/`stop_time`, possibly in UTC.
3. **Device list on stock OpenWrt**, now read through `luci-rpc getDHCPLeases`.
4. **adblock** with the package installed.

Also unverified: either app on a **physical phone**. CI proves the Android
release build and the iOS debug build can connect, in an emulator and a simulator.

---

## Field evidence from a real router (external, 2026-08-23)

Measurements from a **different** project — a long debugging session on a used
Netgear R6850 (ramips/mt7621, mipsel_24kc, 4 threads @ 880 MHz, 128 MB RAM,
16 MB ubifs overlay, OpenWrt 25.12.5, CGNAT mobile uplink). Relayed by Olli.

This is real hardware, but **it is not EZ-WRT verification**: none of it exercised
this app, and it closes none of the open questions above. What it does give us is
a concrete profile of the machine EZ-WRT is meant to run on, and several findings
that change what the UI should do.

### Directly relevant to code we already have

- **Our device-side script surface is busybox-safe.** `openwrt-install.sh` uses
  only `apk awk cat cp echo grep id mkdir mktemp printf rm sh tar tr trap uci
  wget` plus the sha256 fallbacks. Checked against the report's list of gaps on a
  real image — no `nohup`, `diff`, `paste`, `getconf`, `nc -z`, `ip -s`. The
  `nohup` one is the dangerous gap: `nohup … &` fails with "not found" and the
  backgrounded command **silently never runs**, so a fix appears to succeed.
  `setsid sh -c "…" &` works where `nohup` does not. Keep new device-side code
  inside this set.
- **We have no ping-based connectivity check, which is the correct accident.**
  On a CGNAT link ICMP is dropped *and* `1.1.1.1` is unreachable on every port,
  so `ping` fails on a perfectly healthy connection; meanwhile `nslookup`
  succeeded from dnsmasq's cache while the WAN was genuinely down. Neither
  proves anything. If we ever add an internet-status indicator it must be a real
  TCP/HTTPS fetch (`wget -O/dev/null -T8 -t1 https://www.google.com/`), and
  `ping: sendto: Network unreachable` (no default route) must be distinguished
  from a timeout (filtered). Never show ping results to a non-expert as
  "internet status".
- **CPU saturation looks exactly like ISP latency.** A pegged router added
  ~150 ms of queueing delay to traffic it merely *forwarded*: 174–274 ms under
  load versus 32 ms idle on the same path. Anyone reading a latency graph without
  CPU next to it will blame their ISP for a CPU problem — worth remembering for
  TODO 3 below.

### The tuning win worth a feature

`firewall.@defaults[0].flow_offloading` was **unset**, which is the default. A/B
measured with a 100 MB pull while sampling `/proc/stat`:

| | CPU | softirq | throughput | CPU per 100 Mbit |
| --- | --- | --- | --- | --- |
| offload on | 32.8% | 3.2% | 258 Mbit/s | 11.31% |
| offload off | 45.4% | 7.3% | 202 Mbit/s | 16.31% |

−31% CPU per unit of traffic and +27% throughput from one setting. The box capped
at exactly 202 Mbit/s, which is what speedtest had reported for months — the user
believed that was their ISP's ceiling. **It was the router.**

Two caveats that belong in the UI rather than hidden, if we build this:

- Offloaded flows bypass netfilter, so per-device accounting (nlbwmon) silently
  undercounts afterwards. That interacts with "per-device traffic" in Ideas.
- `flow_offloading_hw` on MT7621 has a bad history. Do **not** offer the hardware
  variant as casually as the software one.

### Bearing on the WireGuard roadmap item

- **Userspace WireGuard is expensive on this class of hardware.** tailscaled
  carried 0.8% of the router's bytes while taking ~72% of CPU in a bad period.
  The cost was not crypto but NAT churn: in 35 minutes, 21 endpoint changes, 4
  DERP home changes, 4 netmap updates, and symmetric NAT (`varies=true`) from a
  rotating CGNAT address. That work is **traffic-independent**, so reducing
  traffic does not reduce it. Kernel WireGuard to a fixed endpoint has none of
  it — which supports ROADMAP item 4 as specified.
- **A VPN footgun a UI could refuse outright.** A node that *advertises* a subnet
  while also *accepting* routes will accept its own LAN back over the tunnel and
  install it ahead of the real interface. Inbound packets arrive; replies go into
  the tunnel. If the peer holding that route is offline it is a silent black
  hole — the router looks dead while being perfectly healthy, and LAN clients
  lose internet through misrouted return traffic. The nuance: accept-routes is
  not itself the bug, and the *sole* advertiser of a subnet can safely accept
  routes. **Mutual advertisement is the bug**, and it is detectable in one check.

### Memory and logging on a 128 MB box

- **Go daemons must be measured, never preset.** With `GODEBUG=gctrace=1`,
  tailscaled's live heap was ~45 MB and default GOGC targeted a 99 MB heap on a
  118 MB box. The advice circulating for small routers — `GOGC=20`,
  `GOMEMLIMIT=32MiB` — is actively harmful, because 32 MiB sits *below* the live
  heap: the limit is never reached, GC runs forever, and each mark cycle faults
  swapped pages back off USB, causing the very swap storm it was meant to
  prevent. `GOMEMLIMIT` is a soft limit and must sit comfortably **above** live
  heap. Settled on `GOGC=50` + `GOMEMLIMIT=64MiB`.
- **zram beats a USB swapfile.** kmod-zram + zram-swap (57 MiB, lzo-rle) at
  priority 100 compressed 3:1 and left the demoted USB swapfile at 0 bytes used
  indefinitely — the hard-to-recover USB stall risk is retired without losing the
  fallback. With `vm.swappiness=100`, `vm.page-cluster=0` (zram is random-access,
  so reading 8 pages per fault is waste), `vm.watermark_scale_factor=125`.
- **`logread` is a RAM ring buffer, and the first crash left zero evidence.** Two
  traps: `log_size` doubles as the ring buffer size unless `log_buffer_size` is
  set separately, so naively raising it to get file history grows logd's RAM by
  the same amount — backwards on 128 MB. And `logread --help` documents `-S` as
  bytes when it is **KiB**, verified empirically; setting 32768 on the printed
  meaning gives a 32 KB log that rotates hourly and looks fine until you need it.
  Working config: `log_buffer_size=64`, `log_size=32768`,
  `log_file=/mnt/usb/log/messages`. ~50 KB/h, so a few MB covers weeks.

---

## Known limitations (accepted, not bugs)

- **Rollback does not survive a reboot.** rpcd holds the timer in memory, so a
  change that crashes or reboots the router commits with nothing left to undo
  it. LuCI has the same hole.
- **Rollback covers UCI config only.** The `network.interface up`/`down` after a
  VPN change is runtime state; a network reload is what realigns it.
- **The pre-`uci.apply` fallback has no rollback at all.** The UI says so.
- **A remembered router password is stored in plaintext in `localStorage`.**
  That is the default in the phone apps and a choice in browsers. Without it the
  password lives in `sessionStorage` until the tab closes.
- **`ubus_cors='1'` lets any website in a LAN browser POST to `/ubus`.** The
  session token never leaves the app (it is not a cookie), so classic CSRF does
  not apply — but a drive-by page can hammer `session.login` with guessed
  credentials. Required for any off-router client, so it stays; the mitigation
  is a strong router password. The installer refuses to run without one, and
  `EZWRT_CORS=0` turns the access off for people who do not need it. The app no longer ships a guessed default
  password, so it at least never hands the attacker a first try.
- **EZ-WRT toggles a guest network, it does not create one.** If the wireless
  config has no guest interface, the module does not appear.

---

## TODO

Roughly in the order I would do them.

1. **Run `verify-on-router.sh` against real hardware** and fix whatever it finds.
   Everything else is guesswork until this happens.
2. **Decide whether a pause should need confirming**, see the hardening pass above.
3. **CPU load next to the traffic chart.** A saturated router adds ~150 ms of
   queueing delay to traffic it only forwards, and users read that as an ISP fault.

---

## Ideas (not decided)

- **A router for families, built on EZ-WRT.** The plan and a clickable prototype
  are in [family-router/](family-router/README.md). A first
  version of the router's software is there too: three Wi-Fi networks, setup with
  a card and the button, pause, bedtime, guests, ad blocking and signed automatic
  updates. CI builds the firmware and runs it on real OpenWrt in a virtual
  machine. It has never run on a router. **Learned there:** `sysupgrade` returns
  while the system still needs the image, and a new firmware runs the first-boot
  script again, so that script must keep what the family set up. Radios can appear
  after that script, which must lock the router down anyway. None of it is part of the app.

### Salvaged from `copilot/refactor-openwrt-installation`

That branch was never merged and had no PR. Its polling improvement is now on
`main` (above); these are the rest, recorded here before the branch was deleted.

**The branch was deleted on 2026-08-10. Its tip was `9acc8e3`** ("chore:
finalize CI follow-up improvements from review"). GitHub keeps unreferenced
commits fetchable by SHA until garbage collection, so the actual files can be
recovered for a while:

```bash
git fetch origin 9acc8e31e0a239b74a37476c800ddf3f6510e4f1
git checkout -b salvage FETCH_HEAD
```

That window is not indefinite. If the packaging is wanted later and the SHA no
longer resolves, it has to be rebuilt from the description below.

- **Ship EZ-WRT as an installable package.** The branch builds a package
  containing the app at `/www/ezwrt`, with `/etc/uci-defaults/99-ezwrt-uhttpd`
  setting `ubus_prefix`/`ubus_cors` at install time — declarative and
  idempotent, better than the installer's imperative `uci set`. CI uploads it as
  an artifact. **It builds an `.ipk` (opkg), but this project targets OpenWrt 25,
  which uses `apk`** — the layout and install hooks carry over, the archive
  format does not. Its bundled ACL is the pre-Safe-Apply version and must not be
  reused: without the `ubus.uci` method grants, apply/confirm/rollback are
  denied. Also `Package: luci-app-ezwrt` is misleading — this is not a LuCI app.
### Other

- **Refuse mutual subnet advertisement** if VPN routing is ever managed here:
  advertising a subnet while also accepting routes installs your own LAN back
  over the tunnel and silently black-holes replies. One check catches it.
- **Honest internet-status indicator** — TCP/HTTPS, never ping, and it must tell
  "no default route" apart from "filtered". See field evidence above.
- **Boot-time rollback guard**: an init script that checks for an unconfirmed
  apply on boot and restores. The only fix for the reboot hole. Deliberately
  deferred until hardware tells us where rpcd keeps its snapshot.
- Per-device traffic, not just WAN totals.
- Create a guest network rather than only toggling one.
- WireGuard peer configuration (`ROADMAP.md` item 4 mentions it; only the
  interface toggle exists).

---

## Discarded

- **A shell-script rollback daemon on the router.** rpcd already implements
  apply/confirm/rollback; reimplementing it in sh would duplicate a working
  mechanism and add a stateful component that can fail on its own — a stuck
  timer reverting good config is worse than no timer. Keeps the installer
  declarative (packages, ACL, uhttpd settings, nothing running in the
  background). Revisit only for the reboot case, above.
- **Backporting rollback to the pre-`uci.apply` fallback path.** Would mean
  building backup + detached timer + confirm in sh, for routers whose rpcd
  predates 2018. Such a device would struggle to run this app anyway.
- **Auto-confirming "low risk" changes** to skip the banner. Every control here
  can strand the user — pausing a device can pause the phone you are holding —
  so there is no safe subset worth the inconsistency.

---

## History

`PROGRESS.md` is the log of an earlier session (CORS diagnosis, calendar
versioning, desktop layout). It is kept as history and is **not** current
state — several of its conclusions have since been superseded.
