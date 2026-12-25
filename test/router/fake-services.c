/*
 * Stand-ins for the hardware-facing ubus services (procd, netifd, odhcpd) that
 * cannot run off a router. Reply shapes are copied from their sources; login,
 * sessions, ACLs and all UCI behaviour come from the real rpcd and uhttpd.
 */
#include <stdbool.h>
#include <string.h>
#include <libubus.h>
#include <libubox/blobmsg_json.h>
#include <libubox/uloop.h>

static struct blob_buf b;
static bool wg_up;

enum { A_INTERFACE, A_NAME, A_TYPE, A_DATA, __A_MAX };
static const struct blobmsg_policy args[__A_MAX] = {
	[A_INTERFACE] = { "interface", BLOBMSG_TYPE_STRING },
	[A_NAME] = { "name", BLOBMSG_TYPE_STRING },
	[A_TYPE] = { "type", BLOBMSG_TYPE_STRING },
	[A_DATA] = { "data", BLOBMSG_TYPE_TABLE },
};

static int reply(struct ubus_context *ctx, struct ubus_request_data *req, const char *json)
{
	blob_buf_init(&b, 0);
	if (!blobmsg_add_json_from_string(&b, json))
		return UBUS_STATUS_UNKNOWN_ERROR;
	return ubus_send_reply(ctx, req, b.head);
}

static int handle(struct ubus_context *ctx, struct ubus_object *obj,
		  struct ubus_request_data *req, const char *method, struct blob_attr *msg)
{
	struct blob_attr *tb[__A_MAX];
	const char *iface, *name;

	blobmsg_parse(args, __A_MAX, tb, blob_data(msg), blob_len(msg));
	iface = tb[A_INTERFACE] ? blobmsg_get_string(tb[A_INTERFACE]) : "";
	name = tb[A_NAME] ? blobmsg_get_string(tb[A_NAME]) : "";

	if (!strcmp(obj->name, "network.interface")) {
		bool wg = !strcmp(iface, "wg0");

		if (!wg && strcmp(iface, "wan"))
			return UBUS_STATUS_NOT_FOUND;
		if (strcmp(method, "status")) {
			if (wg)
				wg_up = !strcmp(method, "up");
			return 0;
		}
		if (!wg)
			return reply(ctx, req, "{\"up\":true,\"device\":\"eth1\",\"l3_device\":\"eth1\",\"uptime\":60}");
		return reply(ctx, req, wg_up
			? "{\"up\":true,\"l3_device\":\"wg0\",\"uptime\":3600,\"ipv4-address\":[{\"address\":\"10.0.0.2\",\"mask\":32}]}"
			: "{\"up\":false,\"pending\":false,\"available\":true}");
	}
	if (!strcmp(obj->name, "network.device")) {
		if (strcmp(name, "eth1"))
			return UBUS_STATUS_NOT_FOUND;
		return reply(ctx, req, "{\"up\":true,\"statistics\":{\"rx_bytes\":52428800,\"tx_bytes\":10485760}}");
	}
	/* rpcd-mod-luci: MACs in capitals, no hostname when there is none. */
	if (!strcmp(obj->name, "luci-rpc"))
		return reply(ctx, req, "{\"dhcp_leases\":["
			"{\"expires\":3600,\"hostname\":\"Dads-iPhone\",\"macaddr\":\"00:11:22:33:44:55\",\"ipaddr\":\"192.168.1.121\"},"
			"{\"expires\":3600,\"macaddr\":\"AA:BB:CC:DD:EE:FF\",\"ipaddr\":\"192.168.1.142\"}]}");
	/* odhcpd: bare hex MAC, and the IP is called "address". */
	if (!strcmp(obj->name, "dhcp"))
		return reply(ctx, req, "{\"interface\":{\"br-lan\":{\"leases\":["
			"{\"mac\":\"001122334455\",\"hostname\":\"Dads-iPhone\",\"flags\":[\"bound\"],\"address\":\"192.168.1.121\",\"valid\":3600},"
			"{\"mac\":\"aabbccddeeff\",\"hostname\":\"\",\"flags\":[\"bound\"],\"address\":\"192.168.1.142\",\"valid\":3600}]}}}");
	if (!strcmp(obj->name, "system") && !strcmp(method, "info"))
		return reply(ctx, req, "{\"uptime\":120,\"load\":[1,2,3]}");
	/* service event, system reboot */
	return 0;
}

#define M(n) { .name = n, .handler = handle, .policy = args, .n_policy = __A_MAX }
#define OBJ(id, oname, ...) \
	static const struct ubus_method id##_m[] = { __VA_ARGS__ }; \
	static struct ubus_object_type id##_t = UBUS_OBJECT_TYPE(oname, id##_m); \
	static struct ubus_object id = { .name = oname, .type = &id##_t, .methods = id##_m, .n_methods = ARRAY_SIZE(id##_m) }

OBJ(iface, "network.interface", M("status"), M("up"), M("down"));
OBJ(netdev, "network.device", M("status"));
OBJ(dhcp, "dhcp", M("ipv4leases"));
OBJ(luci, "luci-rpc", M("getDHCPLeases"));
OBJ(sys, "system", M("info"), M("reboot"));
OBJ(svc, "service", M("event"));

int main(void)
{
	struct ubus_object *all[] = { &iface, &netdev, &dhcp, &luci, &sys, &svc };
	struct ubus_context *ctx;
	size_t i;

	uloop_init();
	ctx = ubus_connect(NULL);
	if (!ctx)
		return 1;
	ubus_add_uloop(ctx);
	for (i = 0; i < ARRAY_SIZE(all); i++)
		if (ubus_add_object(ctx, all[i]))
			return 1;
	uloop_run();
	return 0;
}
