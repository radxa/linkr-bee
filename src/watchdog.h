/* SPDX-License-Identifier: Apache-2.0 */
#ifndef LINKR_WATCHDOG_H_
#define LINKR_WATCHDOG_H_

#include <stdbool.h>
#include <stdint.h>

/* Each channel has one owner. An idle owner must still visit its bounded wait. */
enum linkr_watchdog_channel {
	LINKR_WDT_STARTUP,
	LINKR_WDT_SYSWORK,
	LINKR_WDT_UART_RX,
	LINKR_WDT_UART_TX,
	LINKR_WDT_MGMT_REQUEST,
	LINKR_WDT_MGMT_TX,
	LINKR_WDT_CHANNEL_COUNT,
};

/* Why the previous boot ended. Watchdog and recovery resets record it in the
 * RTC-retained segment before rebooting, so a board that restarts itself on a
 * site says what happened instead of only that it happened: the USB console is
 * re-enumerated by the reset, which is exactly when a printk is lost. */
enum linkr_reset_code {
	LINKR_RESET_NONE = 0,
	LINKR_RESET_WATCHDOG = 1,   /* a supervised owner stopped visiting its wait */
	LINKR_RESET_ADVERTISE = 2,  /* advertising could not start, gave up waiting */
};

struct linkr_reset_note {
	uint8_t code;      /* enum linkr_reset_code */
	uint8_t aux;       /* watchdog channel index, or adv failure count */
	uint8_t conns;     /* bt_conn objects alive when the decision was made */
	uint8_t up;        /* how many of them were established links */
	uint32_t uptime_ms;
	uint32_t detail;   /* error code, or the failure count */
};

#ifdef CONFIG_LINKR_BLE_BRIDGE_WATCHDOG
/** Record why this boot is about to end. Safe from interrupt context. */
void linkr_reset_note_set(uint8_t code, uint8_t aux, uint8_t conns,
			  uint8_t up, uint32_t detail);

/** Read and clear the record. Returns false when nothing was recorded. */
bool linkr_reset_note_take(struct linkr_reset_note *out);

/** The note this boot found, kept for the running session (diagnostics). */
bool linkr_reset_note_last(struct linkr_reset_note *out);

/** Name of a reset code, for logs. */
const char *linkr_reset_note_name(uint8_t code);

void linkr_watchdog_feed(enum linkr_watchdog_channel channel);
void linkr_watchdog_boot_complete(void);
#else
static inline void linkr_reset_note_set(uint8_t code, uint8_t aux,
					uint8_t conns, uint8_t up,
					uint32_t detail)
{
	(void)code; (void)aux; (void)conns; (void)up; (void)detail;
}
static inline bool linkr_reset_note_take(struct linkr_reset_note *out)
{
	(void)out;
	return false;
}
static inline bool linkr_reset_note_last(struct linkr_reset_note *out)
{
	(void)out;
	return false;
}
static inline const char *linkr_reset_note_name(uint8_t code)
{
	return code == LINKR_RESET_WATCHDOG ? "watchdog" : "unknown";
}
static inline void linkr_watchdog_feed(enum linkr_watchdog_channel channel)
{
	(void)channel;
}
static inline void linkr_watchdog_boot_complete(void) {}
#endif

#endif
