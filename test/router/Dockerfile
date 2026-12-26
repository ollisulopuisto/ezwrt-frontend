# The real OpenWrt management stack (ubusd, rpcd, uhttpd) on plain Linux, so the
# client is tested against the software a router runs instead of our own mock.
# Build from the repository root:
#   docker build -f test/router/Dockerfile -t ezwrt-router .
FROM ubuntu:24.04 AS build
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates cmake gcc git libc6-dev libjson-c-dev libcrypt-dev make pkg-config
WORKDIR /src
# Pinned: an upstream change should arrive as a reviewed bump, not a red build.
RUN set -e; \
    fetch() { git init -q "$1"; git -C "$1" fetch -q --depth 1 "https://github.com/openwrt/$1.git" "$2"; git -C "$1" checkout -q FETCH_HEAD; }; \
    fetch libubox c21ce7944b896140582be55c58739e8febc50341; \
    fetch ubus    faa929a7e720815e972768ce1bb04c4e572a1332; \
    fetch uci     74f6277aabffc943d026f406df57c22595134c42; \
    fetch rpcd    469d7852316ef692805396d8af744ec43604b842; \
    fetch uhttpd  93b05e0b65d91c23c5aa8fdde378df1f174ec71d
RUN set -e; for p in libubox ubus uci rpcd uhttpd; do \
      cmake -S "$p" -B "build/$p" -DCMAKE_INSTALL_PREFIX=/usr -DCMAKE_INSTALL_LIBDIR=lib -DCMAKE_BUILD_TYPE=Release \
        -DBUILD_LUA=OFF -DBUILD_EXAMPLES=OFF -DLUA_SUPPORT=OFF -DTLS_SUPPORT=OFF -DUCODE_SUPPORT=OFF \
        -DIWINFO_SUPPORT=OFF -DRPCSYS_SUPPORT=OFF -DFILE_SUPPORT=OFF; \
      cmake --build "build/$p" -j"$(nproc)"; cmake --install "build/$p"; \
    done
COPY test/router/fake-services.c .
RUN gcc -Wall -Werror -o /usr/sbin/fake-services fake-services.c -lubus -lubox -lblobmsg_json

FROM ubuntu:24.04
RUN apt-get update && apt-get install -y --no-install-recommends libjson-c5 libcrypt1 && rm -rf /var/lib/apt/lists/*
COPY --from=build /usr/lib/libubox.so /usr/lib/libubus.so /usr/lib/libuci.so /usr/lib/libblobmsg_json.so /usr/lib/libjson_script.so /usr/lib/uhttpd_ubus.so /usr/lib/
COPY --from=build /usr/sbin/ubusd /usr/sbin/rpcd /usr/sbin/fake-services /usr/sbin/
COPY --from=build /usr/bin/uhttpd /usr/bin/ubus /usr/bin/uci /usr/bin/
# For plugins written in shell, such as the family router's.
COPY --from=build /usr/bin/jshn /usr/bin/
COPY --from=build /usr/share/libubox/jshn.sh /usr/share/libubox/
COPY --from=build /src/rpcd/unauthenticated.json /usr/share/rpcd/acl.d/
COPY test/router/config/ /etc/config/
# The ACL under test is the one the installer writes, not a copy of it.
COPY scripts/openwrt-install.sh /tmp/
RUN sed -n "/^cat > \"\$ACL_FILE\"/,/^EOF/p" /tmp/openwrt-install.sh | sed '1d;$d' > /usr/share/rpcd/acl.d/ezwrt.json \
    && grep -q '"ezwrt"' /usr/share/rpcd/acl.d/ezwrt.json
COPY test/router/start.sh /start.sh
EXPOSE 80
CMD ["sh", "/start.sh"]
