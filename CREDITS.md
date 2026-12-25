# Credits

EZ-WRT learns from other OpenWrt projects. The code here is our own; these are
the ideas and interfaces it builds on.

| Source | Licence | What EZ-WRT took from it |
|---|---|---|
| [Router Home](https://github.com/jgm509/Router-Home) by jgm509 | MIT | People: devices grouped under a name, with one pause and one bedtime. Bedtimes on chosen weekdays, with a night past midnight stored as two firewall rules. |
| [LuCI](https://github.com/openwrt/luci) by the OpenWrt project | Apache-2.0 | The device list comes from LuCI's `rpcd-mod-luci`, which knows the leases of both dnsmasq and odhcpd. |
| [firewall4](https://github.com/openwrt/firewall4) by the OpenWrt project | ISC | Its `NOTRACK` rules are how a pause also stops connections that are already running. |
