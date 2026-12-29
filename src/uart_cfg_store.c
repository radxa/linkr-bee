/* SPDX-License-Identifier: Apache-2.0 */
#include <errno.h>
#include <stddef.h>
#include <stdint.h>
#include <zephyr/drivers/uart.h>
#include <zephyr/settings/settings.h>

#include "uart_cfg_store.h"

/* The key sits under its own tree so a factory reset (which erases the whole
 * settings partition) removes it with everything else. '/' separates settings
 * levels, so the name is all lowercase with one level. */
#define UART_CFG_KEY "linkr/uart"
#define UART_CFG_VERSION 1u
#define UART_CFG_BAUD_MIN 300u
#define UART_CFG_BAUD_MAX 3000000u

size_t linkr_uart_cfg_encode(const struct uart_config *cfg, uint8_t *buf)
{
	uint32_t baudrate = cfg->baudrate;

	buf[0] = UART_CFG_VERSION;
	buf[1] = (uint8_t)cfg->data_bits;
	buf[2] = (uint8_t)cfg->parity;
	buf[3] = (uint8_t)cfg->stop_bits;
	buf[4] = (uint8_t)cfg->flow_ctrl;
	/* Spelled out instead of memcpy so the record reads the same on any
	 * host and in a test harness without <string.h>. */
	buf[5] = (uint8_t)(baudrate & 0xffu);
	buf[6] = (uint8_t)((baudrate >> 8) & 0xffu);
	buf[7] = (uint8_t)((baudrate >> 16) & 0xffu);
	buf[8] = (uint8_t)((baudrate >> 24) & 0xffu);

	return LINKR_UART_CFG_BLOB_LEN;
}

bool linkr_uart_cfg_decode(const uint8_t *buf, size_t len,
			   struct uart_config *cfg)
{
	uint32_t baudrate;

	if (!buf || !cfg || len != LINKR_UART_CFG_BLOB_LEN) {
		return false;
	}
	if (buf[0] != UART_CFG_VERSION) {
		return false;
	}
	/* Bounds mirror what parse_uart_line() accepts, plus the framing the
	 * hardware enum offers; a value outside them cannot come from this
	 * firmware and is treated as no record at all. */
	if (buf[1] > UART_CFG_DATA_BITS_8 ||
	    buf[2] > UART_CFG_PARITY_SPACE ||
	    buf[3] > UART_CFG_STOP_BITS_2 ||
	    buf[4] > UART_CFG_FLOW_CTRL_RTS_CTS) {
		return false;
	}

	baudrate = (uint32_t)buf[5] | ((uint32_t)buf[6] << 8) |
		   ((uint32_t)buf[7] << 16) | ((uint32_t)buf[8] << 24);
	if (baudrate < UART_CFG_BAUD_MIN || baudrate > UART_CFG_BAUD_MAX) {
		return false;
	}

	cfg->baudrate = baudrate;
	cfg->data_bits = (enum uart_config_data_bits)buf[1];
	cfg->parity = (enum uart_config_parity)buf[2];
	cfg->stop_bits = (enum uart_config_stop_bits)buf[3];
	cfg->flow_ctrl = (enum uart_config_flow_control)buf[4];

	return true;
}

int linkr_uart_cfg_store(const struct uart_config *cfg)
{
	uint8_t blob[LINKR_UART_CFG_BLOB_LEN];

	if (!cfg) {
		return -EINVAL;
	}
	(void)linkr_uart_cfg_encode(cfg, blob);

	return settings_save_one(UART_CFG_KEY, blob, sizeof(blob));
}

int linkr_uart_cfg_restore(struct uart_config *cfg)
{
	uint8_t blob[LINKR_UART_CFG_BLOB_LEN];
	ssize_t size;

	if (!cfg) {
		return -EINVAL;
	}

	size = settings_load_one(UART_CFG_KEY, blob, sizeof(blob));
	/* -ENOSPC means the stored record is longer than this firmware writes:
	 * a foreign or newer one. Treat it like no record instead of warning on
	 * every boot. */
	if (size == -ENOENT || size == -ENOSPC || size == 0) {
		return 1;
	}
	if (size < 0) {
		return (int)size;
	}
	/* A shorter or longer record is a torn or foreign write: ignore it
	 * rather than guess, and let the board default stand. */
	if (!linkr_uart_cfg_decode(blob, (size_t)size, cfg)) {
		return 1;
	}

	return 0;
}

int linkr_uart_cfg_clear(void)
{
	int err = settings_delete(UART_CFG_KEY);

	/* Nothing stored already satisfies "forget it". */
	return err == -ENOENT ? 0 : err;
}
