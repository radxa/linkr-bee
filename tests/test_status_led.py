"""Verify RGB priorities, leases and bounded blinking under UART load."""

import os
from pathlib import Path
import shlex
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]


class StatusLedTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory(prefix="linkr-status-led-")
        cls.addClassCleanup(cls.tmp.cleanup)
        directory = Path(cls.tmp.name)
        source = (ROOT / "src/linkr_status_led.c").read_text()
        start = source.index("static struct linkr_rgb led_base;")
        end = source.index("#elif DT_HAS_ALIAS(led0)", start)
        (directory / "status_led_functions.inc").write_text(source[start:end])
        cls.binary = directory / "status-led-tests"
        compile_command = [
            *shlex.split(os.environ.get("CC", "cc")), "-std=c11",
            "-Wall", "-Wextra", "-Werror", "-I", str(directory),
            str(ROOT / "tests/status_led_harness.c"), "-o", str(cls.binary),
        ]
        subprocess.run(compile_command + ["-DCONFIG_LINKR_BLE_BRIDGE_RGB_LAN_STATUS"],
                       check=True)
        cls.x1_binary = directory / "status-led-x1-tests"
        subprocess.run(compile_command[:-1] + [str(cls.x1_binary)], check=True)
        cls.manual_binary = directory / "status-led-manual-tests"
        subprocess.run(
            compile_command[:-1] + [str(cls.manual_binary),
                                    "-DCONFIG_LINKR_BLE_BRIDGE_RGB_MANUAL_ONLY"],
            check=True)

    def check_scenario(self, scenario):
        subprocess.run([str(self.binary), str(scenario)], check=True, timeout=5)

    def test_activity_before_initialization_is_ignored(self):
        self.check_scenario(0)

    def test_continuous_traffic_blinks_with_bounded_rgb_frames(self):
        self.check_scenario(1)

    def test_activity_extends_the_flash_past_the_old_expiry(self):
        self.check_scenario(2)

    def test_connection_color_changed_during_activity_is_restored_afterward(self):
        self.check_scenario(3)

    def test_new_activity_before_expiry_work_keeps_blinking(self):
        self.check_scenario(4)

    def test_ai_lan_ble_wifi_priority_and_disconnect(self):
        self.check_scenario(5)
        self.check_scenario(14)

    def test_lan_client_count_only_tracks_authenticated_clients(self):
        self.check_scenario(15)

    def test_pairing_invitation_breathes_below_lan_above_ble(self):
        self.check_scenario(16)

    def test_x1_wifi_white_over_ble_and_ai_over_wifi(self):
        subprocess.run([str(self.x1_binary), "17"], check=True, timeout=5)

    def test_lost_ai_heartbeat_expires(self):
        self.check_scenario(6)

    def test_ai_heartbeat_renews_lease(self):
        self.check_scenario(7)

    def test_manual_preview_returns_to_automatic_status(self):
        self.check_scenario(8)

    def test_ai_overrides_manual_preview(self):
        self.check_scenario(9)

    def test_all_rgb_updates_are_rate_limited(self):
        self.check_scenario(10)

    def test_disconnected_uart_activity_is_visible(self):
        self.check_scenario(11)

    def test_idle_led_is_solid_white(self):
        self.check_scenario(12)

    def test_manual_only_board_stays_dark_until_set(self):
        subprocess.run([str(self.manual_binary), "13"], check=True, timeout=5)
