/* SPDX-License-Identifier: Apache-2.0 */
/*
 * Persistence for the bridge UART line settings.
 *
 * All boards remember the last line settings applied with @u= by default.
 * @u default removes the record and restores the build-time settings.
 */
#ifndef LINKR_UART_CFG_STORE_H
#define LINKR_UART_CFG_STORE_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <zephyr/drivers/uart.h>

/* version(1) data(1) parity(1) stop(1) flow(1) baud(4, little endian) */
#define LINKR_UART_CFG_BLOB_LEN 9u

/* Encode into a fresh blob; returns the number of bytes written. */
size_t linkr_uart_cfg_encode(const struct uart_config *cfg, uint8_t *buf);

/* Decode a stored blob; false when the length, version or a field is not
 * something this firmware could have written. */
bool linkr_uart_cfg_decode(const uint8_t *buf, size_t len,
			   struct uart_config *cfg);

/* Save the configuration a host just applied. 0 or a negative errno. */
int linkr_uart_cfg_store(const struct uart_config *cfg);

/* Read the saved configuration back: 0 restored, 1 nothing saved or the
 * record is unusable, negative on a storage error. */
int linkr_uart_cfg_restore(struct uart_config *cfg);

/* Drop the saved configuration so the next boot uses the board default. */
int linkr_uart_cfg_clear(void);

#endif /* LINKR_UART_CFG_STORE_H */
