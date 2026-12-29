#include <assert.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <errno.h>
#include <sys/types.h>

/* ---- the Zephyr shapes the production file needs ---- */
enum uart_config_parity {
	UART_CFG_PARITY_NONE,
	UART_CFG_PARITY_ODD,
	UART_CFG_PARITY_EVEN,
	UART_CFG_PARITY_MARK,
	UART_CFG_PARITY_SPACE,
};
enum uart_config_stop_bits {
	UART_CFG_STOP_BITS_0_5,
	UART_CFG_STOP_BITS_1,
	UART_CFG_STOP_BITS_1_5,
	UART_CFG_STOP_BITS_2,
};
enum uart_config_data_bits {
	UART_CFG_DATA_BITS_5,
	UART_CFG_DATA_BITS_6,
	UART_CFG_DATA_BITS_7,
	UART_CFG_DATA_BITS_8,
	UART_CFG_DATA_BITS_9,
};
enum uart_config_flow_control {
	UART_CFG_FLOW_CTRL_NONE,
	UART_CFG_FLOW_CTRL_RTS_CTS,
	UART_CFG_FLOW_CTRL_DTR_DSR,
	UART_CFG_FLOW_CTRL_RS485,
};
struct uart_config {
	uint32_t baudrate;
	uint8_t parity;
	uint8_t stop_bits;
	uint8_t data_bits;
	uint8_t flow_ctrl;
};

#define LINKR_UART_CFG_BLOB_LEN 9u
#define IS_ENABLED(x) ((x) != 0)

/* ---- settings/NVS, one key ---- */
#define KEY "linkr/uart"
static uint8_t stored[64];
static size_t stored_len;
static bool present;
static int save_error;
static int load_error;
static int delete_error;

int settings_save_one(const char *name, const void *value, size_t len)
{
	if (strcmp(name, KEY) != 0) return -EINVAL;
	if (save_error) return save_error;
	if (len > sizeof(stored)) return -ENOSPC;
	memcpy(stored, value, len);
	stored_len = len;
	present = true;
	return 0;
}

ssize_t settings_load_one(const char *name, void *buf, size_t buf_len)
{
	if (strcmp(name, KEY) != 0 || !present) return -ENOENT;
	if (load_error) return load_error;
	if (stored_len > buf_len) return -ENOSPC;
	memcpy(buf, stored, stored_len);
	return (ssize_t)stored_len;
}

int settings_delete(const char *name)
{
	if (strcmp(name, KEY) != 0) return -EINVAL;
	if (delete_error) return delete_error;
	if (!present) return -ENOENT;
	present = false;
	stored_len = 0;
	return 0;
}

/* ---- the real implementation ---- */
#include "uart_cfg_production.inc"

/* settings_load() dispatches the key to the shared linkr handler before
 * restore_uart_config() reads it directly. */
#define SSID_MAX 32
#define PSK_MAX 64
#define URL_MAX 128
#define CRED_MAX 64
#define SETTINGS_MAGIC 0x4c4e4b52u
#define SETTINGS_VERSION 1u
#define CONFIG_LINKR_BLE_BRIDGE_PERSIST_CREDENTIALS 1
#define LINKR_EXT_RAM_BSS
#define __packed __attribute__((packed))
typedef ssize_t (*settings_read_cb)(void *, void *, size_t);

static bool settings_name_steq(const char *name, const char *key, const char **next)
{
	size_t len = strlen(key);
	if (strncmp(name, key, len) || (name[len] && name[len] != '/')) {
		return false;
	}
	if (next) {
		*next = name[len] ? name + len + 1 : NULL;
	}
	return true;
}

#include "linkr_settings.inc"

/* Run the firmware's command and boot paths with a simulated UART. */
#define CONFIG_LINKR_BLE_BRIDGE_PERSIST_UART_CONFIG 1
#define LOG_WRN(...) ((void)0)
#define LOG_ERR(...) ((void)0)
#define k_mutex_lock(...) ((void)0)
#define k_mutex_unlock(...) ((void)0)
static const struct uart_config default_uart_config = {
	.baudrate = 115200, .data_bits = UART_CFG_DATA_BITS_8,
	.stop_bits = UART_CFG_STOP_BITS_1, .parity = UART_CFG_PARITY_NONE,
	.flow_ctrl = UART_CFG_FLOW_CTRL_NONE,
};
static struct uart_config active_uart_config;
static unsigned int apply_count;
static bool reject_next;

static int apply_uart_config(const struct uart_config *cfg)
{
	apply_count++;
	if (reject_next) {
		reject_next = false;
		return -ENOTSUP;
	}
	active_uart_config = *cfg;
	return 0;
}

#include "uart_boot.inc"
#include "uart_parser.inc"

static char reply[80];
#define uart_status_response(conn, status) snprintf(reply, sizeof(reply), "%s", status)
#define send_control_response(conn, ...) snprintf(reply, sizeof(reply), __VA_ARGS__)

static bool uart_command(char *body)
{
	struct uart_config cfg;
	int err;

#include "uart_commands.inc"
	return false;
}

static void command(const char *input, const char *expected)
{
	char body[80];

	assert(strlen(input) < sizeof(body));
	memcpy(body, input, strlen(input) + 1);
	reply[0] = '\0';
	assert(uart_command(body));
	assert(strncmp(reply, expected, strlen(expected)) == 0);
}

static void reset_storage(void)
{
	memset(stored, 0, sizeof(stored));
	stored_len = 0;
	present = false;
	save_error = 0;
	load_error = 0;
	delete_error = 0;
}

static bool same(const struct uart_config *a, const struct uart_config *b)
{
	return a->baudrate == b->baudrate && a->parity == b->parity &&
	       a->stop_bits == b->stop_bits && a->data_bits == b->data_bits &&
	       a->flow_ctrl == b->flow_ctrl;
}

static void test_reboot(void)
{
	reset_storage();
	active_uart_config = default_uart_config;
	command("u=1500000,7,e,2,rtscts", "OK");
	struct uart_config saved = active_uart_config;
	assert(saved.baudrate == 1500000 && saved.data_bits == UART_CFG_DATA_BITS_7 &&
	       saved.parity == UART_CFG_PARITY_EVEN && saved.stop_bits == UART_CFG_STOP_BITS_2 &&
	       saved.flow_ctrl == UART_CFG_FLOW_CTRL_RTS_CTS);
	reject_next = true;
	command("u=9600,8,n,1,n", "ERR uart_configure=");
	active_uart_config = default_uart_config;
	const char *key;
	assert(settings_name_steq(UART_CFG_KEY, "linkr", &key) && key);
	assert(linkr_settings_set(key, stored_len, NULL, NULL) == 0);
	assert(linkr_settings_set("uart/unknown", stored_len, NULL, NULL) == -ENOENT);
	assert(linkr_settings_set("bond/peer", 1, NULL, NULL) == 0);
	restore_uart_config();
	assert(same(&active_uart_config, &saved));

	delete_error = -EIO;
	command("u default", "ERR uart_store=");
	assert(same(&active_uart_config, &saved));
	delete_error = 0;
	command("uart default", "OK");
	assert(!present && same(&active_uart_config, &default_uart_config));

	/* Avoid clearing early RX data on a second, identical configuration. */
	command("u=115200,8,n,1,n", "OK");
	apply_count = 0;
	restore_uart_config();
	assert(apply_count == 0);
	command("uart=115200,8,o,1,n", "OK");
	active_uart_config = default_uart_config;
	restore_uart_config();
	assert(active_uart_config.parity == UART_CFG_PARITY_ODD);
	reject_next = true;
	apply_count = 0;
	restore_uart_config();
	assert(apply_count == 2 && same(&active_uart_config, &default_uart_config));

	save_error = -EIO;
	command("u=9600,8,n,1,n", "OK");
	assert(active_uart_config.baudrate == 9600);
	active_uart_config = default_uart_config;
	restore_uart_config();
	assert(active_uart_config.baudrate == 115200 &&
	       active_uart_config.parity == UART_CFG_PARITY_ODD);
}

int main(void)
{
	test_reboot();
	const struct uart_config swan = {
		.baudrate = 1500000,
		.parity = UART_CFG_PARITY_NONE,
		.stop_bits = UART_CFG_STOP_BITS_1,
		.data_bits = UART_CFG_DATA_BITS_8,
		.flow_ctrl = UART_CFG_FLOW_CTRL_NONE,
	};
	const struct uart_config odd = {
		.baudrate = 921600,
		.parity = UART_CFG_PARITY_EVEN,
		.stop_bits = UART_CFG_STOP_BITS_2,
		.data_bits = UART_CFG_DATA_BITS_7,
		.flow_ctrl = UART_CFG_FLOW_CTRL_RTS_CTS,
	};
	uint8_t blob[LINKR_UART_CFG_BLOB_LEN + 4];
	struct uart_config out;

	/* ---- encode/decode round trips ---- */
	assert(linkr_uart_cfg_encode(&swan, blob) == LINKR_UART_CFG_BLOB_LEN);
	assert(blob[0] == 1u);
	memset(&out, 0, sizeof(out));
	assert(linkr_uart_cfg_decode(blob, LINKR_UART_CFG_BLOB_LEN, &out));
	assert(same(&out, &swan));

	linkr_uart_cfg_encode(&odd, blob);
	memset(&out, 0, sizeof(out));
	assert(linkr_uart_cfg_decode(blob, LINKR_UART_CFG_BLOB_LEN, &out));
	assert(same(&out, &odd));

	/* ---- anything this firmware could not have written is refused ---- */
	linkr_uart_cfg_encode(&swan, blob);
	assert(!linkr_uart_cfg_decode(blob, LINKR_UART_CFG_BLOB_LEN - 1, &out));
	assert(!linkr_uart_cfg_decode(blob, LINKR_UART_CFG_BLOB_LEN + 1, &out));
	assert(!linkr_uart_cfg_decode(NULL, LINKR_UART_CFG_BLOB_LEN, &out));

	blob[0] = 2u; /* future version */
	assert(!linkr_uart_cfg_decode(blob, LINKR_UART_CFG_BLOB_LEN, &out));
	blob[0] = 1u;

	blob[1] = UART_CFG_DATA_BITS_9; /* the parser never writes 9 data bits */
	assert(!linkr_uart_cfg_decode(blob, LINKR_UART_CFG_BLOB_LEN, &out));
	blob[1] = UART_CFG_DATA_BITS_8;

	blob[2] = UART_CFG_PARITY_MARK;
	assert(!linkr_uart_cfg_decode(blob, LINKR_UART_CFG_BLOB_LEN, &out));
	blob[2] = UART_CFG_PARITY_SPACE;
	assert(!linkr_uart_cfg_decode(blob, LINKR_UART_CFG_BLOB_LEN, &out));
	blob[2] = UART_CFG_PARITY_NONE;

	blob[3] = UART_CFG_STOP_BITS_0_5;
	assert(!linkr_uart_cfg_decode(blob, LINKR_UART_CFG_BLOB_LEN, &out));
	blob[3] = UART_CFG_STOP_BITS_1_5;
	assert(!linkr_uart_cfg_decode(blob, LINKR_UART_CFG_BLOB_LEN, &out));
	blob[3] = UART_CFG_STOP_BITS_1;

	blob[4] = UART_CFG_FLOW_CTRL_RS485; /* @u= only offers none or RTS/CTS */
	assert(!linkr_uart_cfg_decode(blob, LINKR_UART_CFG_BLOB_LEN, &out));
	blob[4] = UART_CFG_FLOW_CTRL_NONE;

	/* baud below 300 / above 3 Mbit */
	blob[5] = 0x2b; blob[6] = 0x01; blob[7] = 0; blob[8] = 0;
	assert(!linkr_uart_cfg_decode(blob, LINKR_UART_CFG_BLOB_LEN, &out));
	blob[5] = 0xc1; blob[6] = 0xc7; blob[7] = 0x2d; blob[8] = 0;
	assert(!linkr_uart_cfg_decode(blob, LINKR_UART_CFG_BLOB_LEN, &out));

	/* ---- store / restore / clear ---- */
	reset_storage();
	assert(linkr_uart_cfg_restore(&out) == 1); /* nothing saved */

	assert(linkr_uart_cfg_store(&swan) == 0);
	memset(&out, 0, sizeof(out));
	assert(linkr_uart_cfg_restore(&out) == 0);
	assert(same(&out, &swan));

	/* A torn write (short record) reads as "no record", not garbage. */
	stored_len = 4;
	assert(linkr_uart_cfg_restore(&out) == 1);

	/* So does a record longer than this firmware writes (-ENOSPC): a
	 * foreign or newer record must not warn on every boot. */
	stored_len = LINKR_UART_CFG_BLOB_LEN + 1;
	assert(linkr_uart_cfg_restore(&out) == 1);

	/* Replacing the record keeps only the newest value. */
	stored_len = 0;
	assert(linkr_uart_cfg_store(&odd) == 0);
	assert(linkr_uart_cfg_restore(&out) == 0);
	assert(same(&out, &odd));

	/* @u default forgets it; a key that is already absent is not an
	 * error for the caller. */
	assert(linkr_uart_cfg_clear() == 0);
	assert(linkr_uart_cfg_restore(&out) == 1);
	assert(linkr_uart_cfg_clear() == 0);
	delete_error = -EIO;
	assert(linkr_uart_cfg_clear() == -EIO);

	/* Storage errors are reported, not swallowed. */
	save_error = -EIO;
	assert(linkr_uart_cfg_store(&swan) == -EIO);
	save_error = 0;
	assert(linkr_uart_cfg_store(&swan) == 0);
	load_error = -EIO;
	assert(linkr_uart_cfg_restore(&out) == -EIO);
	load_error = 0;

	/* Encoding a NULL record is a programming error, not a crash. */
	assert(linkr_uart_cfg_store(NULL) == -EINVAL);
	assert(linkr_uart_cfg_restore(NULL) == -EINVAL);

	printf("uart cfg store: all assertions passed\n");
	return 0;
}
