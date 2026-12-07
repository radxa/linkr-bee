/* SPDX-License-Identifier: Apache-2.0 */
#include <assert.h>
#include <errno.h>
#include <stdarg.h>
#include <stdio.h>
#include <string.h>
#define CONFIG_LINKR_BLE_BRIDGE_WATCHDOG 1
#include "watchdog.h"

#define IS_ENABLED(x) (x)
#define ARG_UNUSED(x) (void)(x)
#define MIN(a,b) ((a) < (b) ? (a) : (b))
#define K_MSEC(x) (x)
#define LOG_ERR(...) ((void)0)
#define LOG_WRN(...) ((void)0)
#define LOG_PANIC() ((void)0)
#define SYS_REBOOT_COLD 0
#define CONFIG_LINKR_BLE_BRIDGE_FIRMWARE_VERSION "0.1.9"
#define KERNEL_VERSION_STRING "4.5.0"
#define UART_RX_BUFFER_SIZE 16384
#define vsnprintk vsnprintf

struct bt_conn { int unused; };
struct k_work { int unused; };
struct linkr_diag_conns { unsigned total, established; int ghost_state; };
typedef unsigned bt_security_t;
static struct {
	bool active, overflow;
	struct bt_conn *conn;
	size_t len;
	char data[512];
} mgmt_capture;
static struct linkr_reset_note snapshot;
static int64_t now, advertise_failed_since;
static unsigned advertise_failures, reboots, conn_events;
static int adv_result, advertise_refresh_req, advertise_work, uart_rx_ring;
static unsigned uart_rx_dropped, uart_reliable_drop_no_conn, uart_queue_dropped;
#define atomic_get(p) (*(p))
#define atomic_set(p,v) (*(p) = (v))
#define atomic_cas(p,old,newval) ((*(p) == (old)) && (*(p) = (newval), true))
#define bt_le_adv_stop() 0
#define advertise_start() adv_result
#define k_uptime_get() now
#define linkr_diag_report(s) ((void)0)
#define k_work_reschedule(p,t) ((void)(p), (void)(t))
#define sys_reboot(mode) (++reboots)
#define ble_link_count() 1
#define bt_conn_get_security(conn) 2
#define ring_buf_size_get(p) ((void)(p), UART_RX_BUFFER_SIZE)
#define linkr_ble_peer_dropped() uart_queue_dropped
/* The PSRAM verdict is only compiled in on targets with external RAM; the
 * host harness reports the "not applicable" answer. */
#define linkr_ext_ram_state_name() "na"

static void linkr_conn_counts(struct linkr_diag_conns *out)
{
	*out = (struct linkr_diag_conns){2, 1, 1};
}

void linkr_reset_note_set(uint8_t code, uint8_t aux, uint8_t conns,
			  uint8_t up, uint32_t detail)
{
	snapshot = (struct linkr_reset_note){code, aux, conns, up, (uint32_t)now, detail};
}
bool linkr_reset_note_last(struct linkr_reset_note *out)
{
	*out = snapshot;
	return snapshot.code != 0;
}
const char *linkr_reset_note_name(uint8_t code)
{
	assert(code == LINKR_RESET_ADVERTISE);
	return "advertising";
}

static void linkr_uart_reliable_diag(uint32_t *a, uint32_t *b, uint32_t *c,
				     uint32_t *d, uint32_t *e, uint32_t *f, uint32_t *g)
{
	*a = *b = *c = *d = *e = *f = *g = uart_queue_dropped;
}
static int linkr_wifi_diagnostics(char *buf, size_t n)
{
	return snprintf(buf, n, "state=connected ip=192.168.100.120 error=-12");
}
static int linkr_upload_diagnostics(char *buf, size_t n)
{
	unsigned v = uart_queue_dropped;
	return snprintf(buf, n, "state=on queue=%u dropped=%u http=200 failures=%u successes=%u", v, v, v, v);
}
static int linkr_ws_diagnostics(char *buf, size_t n)
{
	unsigned v = uart_queue_dropped;
	return snprintf(buf, n, "state=up port=65535 clients=2 tx=%u rx=%u dropped=%u", v, v, v);
}

#include "ble_recovery.inc"

static const char *query(const char *body)
{
	static struct bt_conn conn;
	mgmt_capture.active = true;
	mgmt_capture.conn = &conn;
	mgmt_capture.len = 0;
	mgmt_capture.overflow = false;
	assert(diagnostics_command(&conn, body));
	assert(!mgmt_capture.overflow);
	const char *end = strstr(mgmt_capture.data, "@info done\r\n");
	assert(end && end[strlen("@info done\r\n")] == '\0');
	return mgmt_capture.data;
}

int main(void)
{
	assert(strstr(query("i? ble"), "last_reset=none\r\n"));
	assert(strstr(query("i?"), "@info rel "));
	uart_rx_dropped = uart_reliable_drop_no_conn = uart_queue_dropped = UINT32_MAX;
	now = INT64_MAX;
	const char *summary = query("i?");
	assert(strstr(summary, "dropped_no_conn=4294967295"));
	assert(strstr(summary, "@info ws "));
	assert(!strstr(summary, "@info rel "));
	assert(strstr(query("i? counters"), "wait_max_ms=4294967295"));

	adv_result = -ENOMEM;
	for (now = 100; now < 200; now += 2) advertise_retry(NULL);
	assert(!reboots);
	adv_result = 0;
	advertise_retry(NULL);
	assert(!advertise_failures);
	adv_result = -ENOMEM;
	for (now = 400; now < 15400; now += 500) advertise_retry(NULL);
	assert(!reboots);
	now = 15400;
	advertise_retry(NULL);
	assert(reboots == 1);
	assert(snapshot.conns == 2 && snapshot.up == 1 && snapshot.aux == 31);
	/* Reconnect after boot with different occupancy and uptime. */
	now = 99;
	snapshot.conns = 3;
	snapshot.up = 2;
	const char *ble = query("i? ble");
	assert(strstr(ble, "@info ble links=1 conns=2 up=1 "));
	assert(strstr(ble, "last_reset=advertising aux=31 conns=3 up=2 uptime_ms=15400 detail=-12"));
	return 0;
}
