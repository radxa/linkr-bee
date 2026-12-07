/* SPDX-License-Identifier: Apache-2.0 */
#include "watchdog.h"

#include <zephyr/device.h>
#include <zephyr/devicetree.h>
#include <zephyr/drivers/hwinfo.h>
#include <zephyr/fatal.h>
#include <zephyr/init.h>
#include <zephyr/kernel.h>
#include <zephyr/logging/log.h>
#include <zephyr/logging/log_ctrl.h>
#include <zephyr/sys/reboot.h>
#include <zephyr/task_wdt/task_wdt.h>

LOG_MODULE_REGISTER(linkr_watchdog, LOG_LEVEL_INF);

BUILD_ASSERT(DT_NODE_HAS_STATUS(DT_ALIAS(watchdog0), okay),
	     "Linkr watchdog requires the board's watchdog0 device");
BUILD_ASSERT(CONFIG_TASK_WDT_CHANNELS >= LINKR_WDT_CHANNEL_COUNT);
BUILD_ASSERT(!IS_ENABLED(CONFIG_TASK_WDT_DUMMY),
	     "Production watchdog must not use the dummy implementation");

#define FEED_INTERVAL_MS 1000

/* The host harness compiles this file without the Zephyr headers, so keep the
 * few conveniences it needs local rather than assuming they are included. */
#ifndef ARRAY_SIZE
#define ARRAY_SIZE(array) (sizeof(array) / sizeof((array)[0]))
#endif

#if defined(__ZEPHYR__)
/* The RTC-retained segment survives a reset; a host build has no such thing. */
#define LINKR_RTC_RETAINED \
	__attribute__((section(".rtc_timer_data_in_rtc_mem"), used))
#else
#define LINKR_RTC_RETAINED
#endif

/* One owner per channel: the name goes in the log line, the index goes in the
 * RTC-retained note so the next boot can name the channel that stopped. */
struct watchdog_owner {
	const char *name;
	uint8_t index;
};

static const struct watchdog_owner owners[] = {
	{ "startup", LINKR_WDT_STARTUP },
	{ "system workqueue", LINKR_WDT_SYSWORK },
	{ "UART RX", LINKR_WDT_UART_RX },
	{ "UART TX", LINKR_WDT_UART_TX },
	{ "management request", LINKR_WDT_MGMT_REQUEST },
	{ "management TX", LINKR_WDT_MGMT_TX },
};

BUILD_ASSERT(ARRAY_SIZE(owners) == LINKR_WDT_CHANNEL_COUNT);

/* Survives a reset. The USB console re-enumerates on reset, so the printk that
 * names the channel is usually lost; this note is not. The segment is NOLOAD
 * and not initialized at power-on, hence the magic. */
#define LINKR_RESET_NOTE_MAGIC 0x4c525354U /* "LRST" */

struct linkr_reset_note_raw {
	uint32_t magic;
	struct linkr_reset_note note;
};

static struct linkr_reset_note_raw reset_note LINKR_RTC_RETAINED;

void linkr_reset_note_set(uint8_t code, uint8_t aux, uint8_t conns,
			  uint8_t up, uint32_t detail)
{
	reset_note.note.code = code;
	reset_note.note.aux = aux;
	reset_note.note.conns = conns;
	reset_note.note.up = up;
	reset_note.note.uptime_ms = (uint32_t)k_uptime_get();
	reset_note.note.detail = detail;
	/* Publish last: a reset in the middle of the write must not leave a
	 * note that looks complete. */
	reset_note.magic = LINKR_RESET_NOTE_MAGIC;
}

/* Kept for the running session so a site can ask the board (through @info)
 * what the last reset was, without needing to have been watching the console
 * at the moment it booted. */
static struct linkr_reset_note last_note;
static bool have_last_note;

bool linkr_reset_note_take(struct linkr_reset_note *out)
{
	if (reset_note.magic != LINKR_RESET_NOTE_MAGIC) {
		return false;
	}
	*out = reset_note.note;
	last_note = reset_note.note;
	have_last_note = true;
	reset_note.magic = 0;
	return true;
}

bool linkr_reset_note_last(struct linkr_reset_note *out)
{
	if (!have_last_note) {
		return false;
	}
	*out = last_note;
	return true;
}

const char *linkr_reset_note_name(uint8_t code)
{
	switch (code) {
	case LINKR_RESET_WATCHDOG:
		return "watchdog";
	case LINKR_RESET_ADVERTISE:
		return "advertising";
	default:
		return "unknown";
	}
}

static int channels[LINKR_WDT_CHANNEL_COUNT];
/* Written only by the owning thread/work item, after initialization. */
static int64_t last_feed[LINKR_WDT_CHANNEL_COUNT];
static struct k_work_delayable health_work;

static void watchdog_expired(int channel_id, void *user_data)
{
	const struct watchdog_owner *owner = user_data;

	ARG_UNUSED(channel_id);
	/* ISR context: do not acquire application locks or flush deferred logs.
	 * The note is a plain store into RTC memory and is what survives the
	 * reset; the printk below usually does not, because the USB console
	 * re-enumerates. */
	linkr_reset_note_set(LINKR_RESET_WATCHDOG, owner->index, 0, 0, 0);
	printk("Linkr watchdog timeout: %s; rebooting\n", owner->name);
	sys_reboot(SYS_REBOOT_COLD);
}

void linkr_watchdog_feed(enum linkr_watchdog_channel channel)
{
	int64_t now = k_uptime_get();

	/* UART RX can visit here on every packet. Avoid a kernel-timer restart
	 * for every byte/chunk while still requiring progress from each owner. */
	if (now - last_feed[channel] >= FEED_INTERVAL_MS) {
		(void)task_wdt_feed(channels[channel]);
		last_feed[channel] = now;
	}
}

static void health_check(struct k_work *work)
{
	ARG_UNUSED(work);
	linkr_watchdog_feed(LINKR_WDT_SYSWORK);
	k_work_reschedule(&health_work, K_MSEC(FEED_INTERVAL_MS));
}

void linkr_watchdog_boot_complete(void)
{
	/* main returns after startup; the other channels remain supervised. */
	(void)task_wdt_delete(channels[LINKR_WDT_STARTUP]);
}

static int watchdog_init(void)
{
	const struct device *hardware = DEVICE_DT_GET(DT_ALIAS(watchdog0));
	uint32_t reset_cause;
	int err;

	if (!device_is_ready(hardware)) {
		LOG_ERR("Hardware watchdog unavailable");
		k_panic();
	}
	err = task_wdt_init(hardware);
	if (err) {
		LOG_ERR("Watchdog initialization failed: %d", err);
		k_panic();
	}
	for (int i = 0; i < LINKR_WDT_CHANNEL_COUNT; i++) {
		channels[i] = task_wdt_add(CONFIG_LINKR_BLE_BRIDGE_WATCHDOG_TIMEOUT_MS,
					 watchdog_expired, (void *)&owners[i]);
		if (channels[i] < 0) {
			LOG_ERR("Watchdog channel %s failed: %d",
				owners[i].name, channels[i]);
			k_panic();
		}
		last_feed[i] = k_uptime_get();
	}
	if (hwinfo_get_reset_cause(&reset_cause) == 0) {
		LOG_INF("Reset cause: 0x%08x", reset_cause);
		(void)hwinfo_clear_reset_cause();
	}
	{
		struct linkr_reset_note note;

		if (linkr_reset_note_take(&note)) {
			/* printk, not LOG_WRN: the logging subsystem may not be up
			 * this early, and this is the one line that explains a
			 * self-inflicted reboot. */
			printk("Linkr previous boot ended in %s: aux=%u conns=%u "
			       "up=%u uptime=%u ms detail=%u\n",
			       linkr_reset_note_name(note.code), note.aux,
			       note.conns, note.up, note.uptime_ms, note.detail);
		}
	}
	k_work_init_delayable(&health_work, health_check);
	k_work_reschedule(&health_work, K_MSEC(FEED_INTERVAL_MS));
	LOG_INF("Watchdog active: task timeout %u ms, hardware fallback enabled",
		CONFIG_LINKR_BLE_BRIDGE_WATCHDOG_TIMEOUT_MS);
	return 0;
}

/* Run before static application threads start, including management workers.
 * The startup channel also detects a main() error return or initialization hang. */
SYS_INIT(watchdog_init, APPLICATION, CONFIG_APPLICATION_INIT_PRIORITY);

void k_sys_fatal_error_handler(unsigned int reason, const struct arch_esf *esf)
{
	ARG_UNUSED(esf);
	LOG_ERR("Fatal error %u; rebooting", reason);
	LOG_PANIC();
	/* If logging itself is wedged, the already-armed hardware WDT still resets. */
	sys_reboot(SYS_REBOOT_COLD);
}
