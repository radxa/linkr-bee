"""Host tests of the saved bridge UART line settings."""
import os
import pathlib
import re
import subprocess
import tempfile
import unittest
from unittest.mock import patch

try:
    import kconfiglib
except ImportError:
    kconfiglib = None

ROOT = pathlib.Path(__file__).resolve().parents[1]


class UartCfgStoreTests(unittest.TestCase):
    @unittest.skipUnless(kconfiglib, "kconfiglib is required (installed in host CI)")
    def test_default_without_board_overrides(self):
        with tempfile.TemporaryDirectory() as tmp, patch.dict(os.environ, {"srctree": tmp}):
            (pathlib.Path(tmp) / 'Kconfig.zephyr').write_text(
                'config SETTINGS\n    bool "settings"\n'
            )
            kconf = kconfiglib.Kconfig(str(ROOT / 'Kconfig'), warn=False)
            enabled = kconf.syms['LINKR_BLE_BRIDGE_PERSIST_UART_CONFIG']
            self.assertEqual(enabled.str_value, 'n')
            kconf.syms['SETTINGS'].set_value('y')
            self.assertEqual(enabled.str_value, 'y')
            enabled.set_value('n')
            self.assertEqual(enabled.str_value, 'n')

    def test_codec_commands_and_boot_recovery(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp)
            text = (ROOT / 'src/uart_cfg_store.c').read_text()
            (path / 'uart_cfg_production.inc').write_text(
                re.sub(r'^#include[^\n]*\n', '', text, flags=re.M)
            )
            main = (ROOT / 'src/main.c').read_text()

            def block(first, after, source=main):
                start = source.index(first)
                return source[start:source.index(after, start)]

            wifi = (ROOT / 'src/wifi.c').read_text()
            (path / 'linkr_settings.inc').write_text(
                block('struct linkr_wifi_settings {', 'static uint64_t log_boot_id;', wifi)
                + block('static bool string_is_terminated(', 'SETTINGS_STATIC_HANDLER_DEFINE(linkr,', wifi)
            )
            (path / 'uart_boot.inc').write_text(
                block('static void restore_uart_config(void)', '\n#endif')
            )
            (path / 'uart_parser.inc').write_text(
                block('static char *trim_spaces(', 'static int apply_uart_config(')
            )
            (path / 'uart_commands.inc').write_text(
                block('if (!strcmp(body, "uart?")', '#if IS_ENABLED(CONFIG_LINKR_BLE_BRIDGE_WIFI)')
            )
            binary = path / 'test'
            subprocess.run(
                ['cc', '-std=c11', '-D_POSIX_C_SOURCE=200809L', '-Wall', '-Wextra',
                 '-Werror', '-I', tmp,
                 str(ROOT / 'tests/uart_cfg_store_harness.c'), '-o', str(binary)],
                check=True,
            )
            subprocess.run([str(binary)], check=True)


if __name__ == '__main__':
    unittest.main()
