/* SPDX-License-Identifier: Apache-2.0 */
#include <assert.h>
#include <errno.h>
#include <stdarg.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

#define ARG_UNUSED(x) (void)(x)
#define IS_ENABLED(x) (x)
#define ARRAY_SIZE(x) (sizeof(x) / sizeof((x)[0]))
#define CONFIG_STACK_SENTINEL 1
#define CONFIG_THREAD_NAME 1
#define CONFIG_BT_MAX_CONN 2
#define LINKR_EXT_RAM_BSS
#define vsnprintk vsnprintf
#define snprintk snprintf

struct bt_conn { unsigned int index, id; };
#define bt_conn_index(c) ((c)->index)
#define linkr_session_id(c) ((c)->id)
static struct {
	bool active, overflow;
	struct bt_conn *conn;
	size_t len;
	char data[512];
} mgmt_capture;
struct k_thread {
	struct { size_t size; } stack_info;
	char name[32];
};
typedef const struct k_thread *k_tid_t;
static struct k_thread threads[65];
static int first, count = 51, failed = -1;
static const char *k_thread_name_get(k_tid_t t) { return t->name; }
static int k_thread_stack_space_get(k_tid_t t, size_t *unused)
{
	*unused = 1000;
	return t - threads == failed ? -ENOTSUP : 0;
}
static void k_thread_foreach(void (*fn)(k_tid_t, void *), void *ctx)
{
	for (int i = first; i < count; ++i) fn(&threads[i], ctx);
}

typedef int atomic_t;
#define atomic_clear(x) (*(x) = 0)
#define atomic_set(x, v) (*(x) = (v))
#define atomic_get(x) (*(x))
struct k_work { int delay; };
#define K_WORK_DELAYABLE_DEFINE(name, fn) struct k_work name = { -1 }
#define K_NO_WAIT 0
#define K_MSEC(ms) (ms)
#define k_work_reschedule(w, t) ((w)->delay = (t))
static void k_work_schedule(struct k_work *w, int t)
{
	if (w->delay < 0) w->delay = t;
}
static bool breathing, complete_during_read;
static void linkr_status_led_pairing(bool active) { breathing = active; }
static bool pairing_gpio_authorizes(void);

#include "board_diagnostics.inc"

static bool pairing_gpio_authorizes(void)
{
	if (complete_during_read) pairing_led_stop();
	return true;
}

static const char *query(struct bt_conn *conn, const char *arg)
{
	memset(&mgmt_capture, 0, sizeof(mgmt_capture));
	mgmt_capture.active = true;
	mgmt_capture.conn = conn;
	stack_diagnostics_response(conn, arg);
	assert(!mgmt_capture.overflow && mgmt_capture.len < sizeof(mgmt_capture.data));
	return mgmt_capture.data;
}

static void continuation(const char *page, char *cursor)
{
	const char *more = strstr(page, "@stack more=");
	assert(more && sscanf(more, "@stack more=%10[0-9]", cursor) == 1);
}

int main(int argc, char **argv)
{
	struct bt_conn a = {0, 1}, b = {1, 2};
	char cursor[11];

	assert(argc == 2);
	for (int i = 0; i < count; ++i) {
		threads[i].stack_info.size = 4096;
		snprintf(threads[i].name, sizeof(threads[i].name), "worker %02d=long name", i);
	}
	if (!strcmp(argv[1], "pages")) {
		const char *page = query(&a, "");
		int seen = 0;

		for (;;) {
			while (!strncmp(page, "@stack worker_", 14)) {
				char expected[64];
				int n = snprintf(expected, sizeof(expected),
						 "@stack worker_%02d_long_name 3092/4092\r\n", seen++);
				assert(!strncmp(page, expected, n));
				page += n;
			}
			if (!strcmp(page, "@stack done\r\n")) break;
			continuation(page, cursor);
			first = 1;
			threads[30].stack_info.size = 8192;
			assert(strstr(query(&b, ""), "@stack more="));
			page = query(&a, cursor);
		}
		assert(first == 1 && seen == 51);
		assert(strstr(query(&a, cursor), "ERR stacks cursor"));
	} else if (!strcmp(argv[1], "errors")) {
		continuation(query(&a, ""), cursor);
		assert(strstr(query(&a, "2x"), "ERR stacks cursor"));
		assert(strstr(query(&a, "4294967297"), "ERR stacks cursor"));
		assert(strstr(query(&b, cursor), "ERR stacks cursor"));
		a.id++;
		assert(strstr(query(&a, cursor), "ERR stacks cursor"));
		failed = 20;
		assert(strstr(query(&a, ""), "ERR stacks capture="));
		failed = -1;
		count = 65;
		assert(strstr(query(&a, ""), "ERR stacks capture="));
	} else if (!strcmp(argv[1], "heap")) {
		assert(check_heap_bounds(100, 100, 200, 100, 100) == 0);
		assert(check_heap_bounds(100, 120, 200, 0, 200) == 0);
		assert(check_heap_bounds(100, 99, 200, 0, 200) == -EFAULT);
		assert(check_heap_bounds(100, 100, 200, 110, 100) == -ENOSPC);
		assert(check_heap_bounds(100, 100, 201, 100, 100) == -ENOSPC);
		assert(check_heap_bounds(100, 200, 150, 100, 100) == -ENOSPC);
	} else if (!strcmp(argv[1], "pairing")) {
		pairing_led_notify();
		pairing_led_work.delay = -1;
		pairing_led_poll(NULL);
		assert(breathing && pairing_led_work.delay == PAIRING_LED_POLL_MS);
		complete_during_read = true;
		pairing_led_work.delay = -1;
		pairing_led_poll(NULL);
		assert(!breathing && !pairing_led_work.delay);
		complete_during_read = false;
		pairing_led_notify();
		pairing_led_poll(NULL);
		assert(breathing);
	} else {
		assert(false);
	}
	return 0;
}
