#!/bin/sh
# Boots the stack in the same order as a router. Password for root: "admin".
mkdir -p /var/run/ubus /var/run/rpcd /tmp/.uci /www
rm -f /var/run/ubus/ubus.sock
ldconfig
ubusd &
until [ -S /var/run/ubus/ubus.sock ]; do sleep 0.1; done
fake-services &
rpcd &
until ubus list session >/dev/null 2>&1 && ubus list network.interface >/dev/null 2>&1; do sleep 0.1; done
# -X is ubus_cors, which the installer turns on.
exec uhttpd -f -h /www -p 0.0.0.0:80 -u /ubus -X
