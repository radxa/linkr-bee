"""Host tests of the saved bridge UART line settings."""
import pathlib
import re
import subprocess
import tempfile
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[1]


class UartCfgStoreTests(unittest.TestCase):
    def test_encode_decode_store_and_clear(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp)
            text = (ROOT / 'src/uart_cfg_store.c').read_text()
            (path / 'uart_cfg_production.inc').write_text(
                re.sub(r'^#include[^\n]*\n', '', text, flags=re.M)
            )
            binary = path / 'test'
            subprocess.run(
                ['cc', '-std=c11', '-Wall', '-Wextra', '-Werror', '-I', tmp,
                 str(ROOT / 'tests/uart_cfg_store_harness.c'), '-o', str(binary)],
                check=True,
            )
            subprocess.run([str(binary)], check=True)


if __name__ == '__main__':
    unittest.main()
