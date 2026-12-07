"""Exercise the firmware's recovery clock and BLE management replies on the host."""
import os
from pathlib import Path
import shlex
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]


class BleRecoveryTests(unittest.TestCase):
    def test_recovery_and_management_replies(self):
        source = (ROOT / "src/main.c").read_text()

        def block(start, end):
            begin = source.index(start)
            return source[begin:source.index(end, begin)]

        production = "\n".join((
            block("#define ADVERTISE_FAILURE_LIMIT", "static uint8_t linkr_identity"),
            block("static void advertise_retry(struct k_work *work)\n{", "static void advertise_schedule("),
            block("static int send_control_response(struct bt_conn *conn, const char *fmt, ...)\n{",
                  "static int uart_status_response("),
            block("static void diagnostic_counters(", "static bool handle_control_command_complete("),
        ))
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp)
            (path / "ble_recovery.inc").write_text(production)
            binary = path / "ble-recovery"
            subprocess.run([
                *shlex.split(os.environ.get("CC", "cc")), "-std=c11", "-Wall", "-Werror",
                "-I", str(path), "-I", str(ROOT / "src"),
                str(ROOT / "tests/ble_recovery_harness.c"), "-o", str(binary),
            ], check=True)
            subprocess.run([str(binary)], check=True, timeout=5)
