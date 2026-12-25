# EZ-WRT OpenWrt Integration

To use the EZ-WRT frontend with your OpenWrt 25 device, you need to configure `rpcd` and `uhttpd`.

## First: set a strong root password

On the router, run `passwd`. This is not optional:

- A fresh OpenWrt has no root password, and then accepts any. The phone app and
  local development need `ubus_cors`, which also lets every website you visit
  send login requests to the router. Together, that hands them root.
- OpenWrt does not limit login attempts, so a weak password can be guessed.
  Use a long one that you use nowhere else.

The installer refuses to run while root has no password.

## Quick Install (Recommended)

Connect to your router via SSH and run this single command:

```bash
wget -qO- https://raw.githubusercontent.com/ollisulopuisto/ezwrt-frontend/main/scripts/openwrt-install.sh | sh
```

This will automatically install the required packages, configure RPCD permissions, and restart services.

If you will only open EZ-WRT from the router itself, not from the phone app or
another computer, keep websites out altogether by ending the command with
`| EZWRT_CORS=0 sh`.

---

## Manual Setup

### 1. Install Dependencies
Ensure you have the ubus HTTP bridge installed:
```bash
apk update
apk add uhttpd uhttpd-mod-ubus rpcd rpcd-mod-luci
```

### 2. Configure ACL (Access Control List)
Create a new ACL file at `/usr/share/rpcd/acl.d/ezwrt.json` to grant the frontend permission to manage the router:

```json
{
  "ezwrt": {
    "description": "EZ-WRT Access",
    "read": {
      "uci": [ "wireless", "adblock", "firewall", "sqm" ],
      "ubus": {
        "session": [ "access" ],
        "uci": [ "get", "changes" ],
        "network.interface": [ "status" ],
        "network.device": [ "status" ],
        "system": [ "info" ],
        "dhcp": [ "ipv4leases" ],
        "luci-rpc": [ "getDHCPLeases" ]
      }
    },
    "write": {
      "uci": [ "wireless", "adblock", "network", "firewall" ],
      "ubus": {
        "uci": [ "add", "set", "delete", "commit", "apply", "confirm", "rollback" ],
        "service": [ "event" ],
        "network.interface": [ "up", "down" ],
        "system": [ "reboot" ]
      }
    }
  }
}
```

### 3. Enable the ubus HTTP bridge
`ubus_cors` is required when the app is not served by the router itself (phone
app or dev machine); browsers block cross-origin ubus calls otherwise. Leave it
out if you only open the app from the router, and never set it on a router
without a root password.
```bash
uci set uhttpd.main.ubus_prefix='/ubus'
uci set uhttpd.main.ubus_cors='1'
uci commit uhttpd
```

### 4. Restart Services
```bash
/etc/init.d/rpcd restart
/etc/init.d/uhttpd restart
```

### 5. Install the frontend (optional)
The steps above prepare the router; they do not install the app. To serve it
from the router, build it on your workstation and copy it over:
```bash
npm run build
ssh root@<YOUR_ROUTER_IP> 'mkdir -p /www/ezwrt'
scp -r dist/* root@<YOUR_ROUTER_IP>:/www/ezwrt/
```
The quick installer does this for you if you point it at a tarball of `dist/`.
The archive is unpacked as root, so it must be verified first:
```bash
tar -czf ezwrt-dist.tar.gz -C dist .
sha256sum ezwrt-dist.tar.gz          # shasum -a 256 on macOS

EZWRT_DIST_URL=https://example.com/ezwrt-dist.tar.gz \
EZWRT_DIST_SHA256=<hash> sh openwrt-install.sh
```
The installer refuses to run without the hash, rejects archives containing
absolute or `..` paths, and unpacks to a staging directory so a bad archive
cannot leave `/www/ezwrt` half-written. `EZWRT_DIST_INSECURE=1` skips
verification, and says loudly that it is doing so.

### 6. Connection
Open `http://<YOUR_ROUTER_IP>/ezwrt/` (or run the app from your workstation),
then enter your router's IP and `root` credentials in the "Router Connection"
module.

Plain `http` sends the password unencrypted over your network. If the router has
HTTPS, enter `https://<YOUR_ROUTER_IP>` instead. The device must trust the
router's certificate. OpenWrt's own is self-signed: in a browser, open the
router's page once and accept it. The phone app cannot accept one that way, so
there the certificate has to be trusted by the phone.

## Why `network` is write-only
`/etc/config/network` holds WireGuard private keys. EZ-WRT writes that config
(the VPN toggle) but never reads it — interface state comes from
`network.interface status` — so the ACL grants `network` under `write` only.

This protects the keys only on a router without LuCI. rpcd gives a `root` login
the permissions of every installed app, and LuCI's include reading all of
`/etc/config`. There, treat a stolen session as able to read the keys.
`verify-on-router.sh`
checks that rpcd honours a write-without-read grant; if your rpcd denies the
VPN toggle, re-add `"network"` to the `read.uci` list and please open an issue.

## Why `sqm` is in the read list
EZ-WRT can turn on software flow offloading, which is off by default and is
often the real reason a router caps a connection below its plan. Offloaded
traffic skips the kernel's queueing, so on a router running SQM it would trade
bufferbloat control for throughput. EZ-WRT reads the `sqm` config to detect that
and refuses to enable offloading there. Read access is all it needs — it never
writes `sqm`.

If you installed EZ-WRT before this was added, re-run the installer (or add
`"sqm"` to the `read.uci` list yourself and restart rpcd). Without it the app
cannot tell whether shaping is configured, so it still offers the setting but
says it could not check.

EZ-WRT never writes `flow_offloading_hw`. Hardware offload on mt7621 and
friends has a history of wedging the datapath, and it is not something to switch
on for someone without them asking.

## Why `service: [ "event" ]` is in the ACL
`uci commit` writes `/etc/config` but changes nothing on a running system. The
owning service reloads when it receives a `config.change` event, which is what
EZ-WRT sends after every commit. Without that permission, settings appear to
save and then have no effect.


## Verifying against OpenWrt

`npm run test:router` (needs Docker) builds the real `ubusd`, `rpcd` and
`uhttpd` from pinned OpenWrt sources, installs the ACL from
`scripts/openwrt-install.sh`, and runs two things against them: the client's
contract tests and `scripts/verify-on-router.sh`. CI does the same on every pull
request. The contract tests also run against `mock-server/` in `npm test`, so the
mock cannot drift from the daemons it imitates.

What that settles, and what it does not:

| Question | Answer |
| --- | --- |
| Can a user cut off by their own change log in again and confirm? | Yes. While an apply is pending, rpcd gives the applying session back to whoever logs in as the same user (since 2018) |
| Does `uci apply` see staged changes? | Yes, those of the same session |
| Is the ACL sufficient, and does write-without-read work for `network`? | Yes to both |
| Does an undone change stay undone? | Only if the session is dropped afterwards. rpcd stages the rejected edit again, so EZ-WRT logs in anew after every rollback |
| Do services reload, do rules match, does WiFi come back? | **Not tested.** `network.interface`, `network.device`, `luci-rpc`, `dhcp`, `system` and `service` are stand-ins in the container |

**Still needs a router:** the last row, plus

1. **Bedtime.** fw4's source supports `start_time`/`stop_time`, but the times may
   be read as UTC. Check with `fw4 print | grep -i -A2 'meta hour'`.
2. **The device list.** It comes from LuCI's `rpcd-mod-luci`, which knows the
   leases of dnsmasq (stock OpenWrt) and odhcpd. The container has a stand-in.
3. **adblock.** The option name comes from the package source; not run.

**Planned setup:** clone this repo onto the always-on Mac Studio and run the dev
server against a spare OpenWrt box on the LAN, once one is free.

### Running the checks

`scripts/verify-on-router.sh` repeats the checks on a real router. Run it from
your workstation, not on the router: it goes through HTTP -> uhttpd -> rpcd, so
it exercises the session and ACL layers that a local `ubus call` bypasses.

```bash
./scripts/verify-on-router.sh 192.168.1.1 root
```

It prints PASS/FAIL per check and exits non-zero if anything failed. It takes
about a minute, because two checks wait out a real rollback timer. It creates a
disabled firewall rule named `ezwrt_verify`, applies it, and deletes it again;
the rule has no src/dest and `enabled='0'`, so it never matches traffic.

Useful commands to run on the box while checking these:

```bash
logread -f -e rpcd            # ACL denials show up here
ubus call uci apply '{"rollback":true,"timeout":90}'
ubus call uci confirm
uci show firewall | grep ezwrt   # sections EZ-WRT created
```

### Known limits of the rollback

- **It does not survive a reboot.** rpcd holds the pending-apply timer in memory,
  so a change that crashes or reboots the router is committed with nothing left
  to undo it. LuCI has the same limitation.
- **It covers UCI config only.** The `network.interface up`/`down` call made after
  a VPN change is runtime state, not config; a network reload is what brings it
  back in line.
- **Routers without `uci.apply`** fall back to a plain commit and reload. That
  path has no rollback at all, and the UI says so.
