/*
 * Zephyr 4.5 registers the linker heap window before main(). Check its
 * placement against external BSS and the usable PSRAM range reported by
 * the HAL. This is a diagnostic, not a guard around heap initialization.
 *
 * SPDX-License-Identifier: Apache-2.0
 */

#include <zephyr/kernel.h>
#include <zephyr/logging/log.h>

#include "ext_ram.h"

LOG_MODULE_REGISTER(linkr_ext_ram, LOG_LEVEL_INF);

#if defined(CONFIG_ESP_SPIRAM) && \
	(defined(CONFIG_SOC_SERIES_ESP32C5) || defined(CONFIG_SOC_SERIES_ESP32S3))

#include <esp_psram.h>

extern uint8_t _ext_ram_heap_start;
extern uint8_t _ext_ram_bss_end;
extern uint8_t _ext_ram_heap_end;

/* Result of the one boot-time check, exposed for @i? diagnostics. The
 * default says "not run yet" so a firmware that skips the call reports it
 * instead of claiming success. */
static int ext_ram_state = -EAGAIN;

static int record_state(int state)
{
	ext_ram_state = state;
	return state;
}

const char *linkr_ext_ram_state_name(void)
{
	switch (ext_ram_state) {
	case 0:
		return "ok";
	case -EFAULT:
		return "overlap";
	case -ENOSPC:
		return "overflow";
	case -EIO:
		return "unavailable";
	case -EAGAIN:
		return "unchecked";
	default:
		return "error";
	}
}

static int check_heap_bounds(uintptr_t bss_end, uintptr_t start, uintptr_t end,
			     uintptr_t base, size_t size)
{
	if (start < bss_end) {
		return -EFAULT;
	}
	/* Subtract only after checking ordering so base + size cannot wrap. */
	if (start < base || end <= start || end - base > size) {
		return -ENOSPC;
	}
	return 0;
}

int linkr_ext_ram_verify_heap(void)
{
	const uintptr_t start = (uintptr_t)&_ext_ram_heap_start;
	const uintptr_t end = (uintptr_t)&_ext_ram_heap_end;
	const uintptr_t bss_end = (uintptr_t)&_ext_ram_bss_end;
	intptr_t vaddr = 0;
	size_t size = 0;
	esp_err_t err = esp_psram_get_mapped_region(&vaddr, &size);

	if (err != ESP_OK) {
		LOG_ERR("PSRAM mapped region unavailable (%d)", err);
		return record_state(-EIO);
	}

	int result = check_heap_bounds(bss_end, start, end, (uintptr_t)vaddr, size);

	if (result) {
		LOG_ERR("PSRAM heap [0x%08lx,0x%08lx), BSS end 0x%08lx, usable 0x%08lx+0x%lx",
			(unsigned long)start, (unsigned long)end, (unsigned long)bss_end,
			(unsigned long)(uintptr_t)vaddr, (unsigned long)size);
	} else {
		LOG_INF("PSRAM shared heap 0x%08lx+0x%lx clears .ext_ram.bss",
			(unsigned long)start, (unsigned long)(end - start));
	}
	return record_state(result);
}

#else

/*
 * Other targets have no PSRAM (or do not move data there), so .ext_ram.bss
 * expands to nothing and there is no pool to check. Keep the symbol so main()
 * has one call site.
 */
int linkr_ext_ram_verify_heap(void)
{
	return 0;
}

const char *linkr_ext_ram_state_name(void)
{
	return "na";
}

#endif
