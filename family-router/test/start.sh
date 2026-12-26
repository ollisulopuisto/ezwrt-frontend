#!/bin/sh
# First boot, in the order of a router: settings, then services.
sh -c '. /etc/uci-defaults/90-family' || exit 1
mkdir -p /var/run/ubus /var/run/rpcd /tmp/.uci
ldconfig
ubusd &
until [ -S /var/run/ubus/ubus.sock ]; do sleep 0.1; done
rpcd &
until ubus list family >/dev/null 2>&1; do sleep 0.1; done
# As /etc/init.d/uhttpd turns the settings into options.
exec uhttpd -f -h "$(uci get uhttpd.main.home)" -E "$(uci get uhttpd.main.error_page)" -u "$(uci get uhttpd.main.ubus_prefix)" -p 0.0.0.0:80
