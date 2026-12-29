"""Host tests for the firmware's stack snapshots, PSRAM bounds and pairing LED."""

import os
from pathlib import Path
import shlex
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]


def block(file, first, after):
    source = (ROOT / "src" / file).read_text()
    start = source.index(first)
    return source[start:source.index(after, start)]


class BoardDiagnosticsTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        tmp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(tmp.cleanup)
        path = Path(tmp.name)
        (path / "board_diagnostics.inc").write_text("\n".join((
            block("main.c", "static int send_control_response(struct bt_conn *conn, "
                  "const char *fmt, ...)\n{", "static int uart_status_response("),
            block("main.c", "struct stack_sample {", "#else\nstatic void stack_diagnostics_response"),
            block("ext_ram.c", "static int check_heap_bounds(", "int linkr_ext_ram_verify_heap("),
            block("ble_security.c", "#define PAIRING_LED_POLL_MS", "#else"),
            block("ble_security.c", "static void pairing_led_poll(struct k_work *work)\n{",
                  "\n#endif"),
        )))
        cls.binary = path / "board-diagnostics"
        subprocess.run([
            *shlex.split(os.environ.get("CC", "cc")), "-std=c11", "-Wall", "-Wextra", "-Werror",
            "-I", str(path), str(ROOT / "tests/board_diagnostics_harness.c"),
            "-o", str(cls.binary),
        ], check=True)

    def test_stack_pages_survive_thread_exit_and_interleaved_queries(self):
        subprocess.run([self.binary, "pages"], check=True, timeout=5)

    def test_stack_cursor_and_capture_failures(self):
        subprocess.run([self.binary, "errors"], check=True, timeout=5)

    def test_heap_window_including_both_boundaries(self):
        subprocess.run([self.binary, "heap"], check=True, timeout=5)

    def test_pairing_completion_during_gpio_sample(self):
        subprocess.run([self.binary, "pairing"], check=True, timeout=5)
