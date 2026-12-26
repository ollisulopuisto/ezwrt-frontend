# A freshly flashed family router: real ubusd, rpcd, uhttpd and uci from
# ../../test/router, OpenWrt's default settings, and busybox as the shell.
# Build ezwrt-router first, then this from family-router/.
FROM ezwrt-router
RUN apt-get update && apt-get install -y --no-install-recommends busybox-static && rm -rf /var/lib/apt/lists/*
COPY files/etc/ /etc/
COPY files/usr/ /usr/
COPY files/www/ /www/
COPY test/config/ /etc/config/
COPY test/stubs/ /usr/local/bin/
COPY test/stubs/udhcpc /sbin/udhcpc
COPY test/stubs/adblock /etc/init.d/adblock
COPY test/card /etc/family/card
COPY test/start.sh /start.sh
RUN rm -f /usr/share/rpcd/acl.d/ezwrt.json /etc/config/sqm \
    && chmod 600 /etc/family/card && chmod +x /usr/local/bin/* /sbin/udhcpc /etc/init.d/adblock && ln -sf /bin/busybox /bin/sh
