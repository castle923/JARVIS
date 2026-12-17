import contextlib
import datetime
import importlib.util
import io
import os
from pathlib import Path
import sys
import unittest
from unittest.mock import Mock, patch

path = Path(__file__).resolve().parents[1] / "desktop/session.py"
spec = importlib.util.spec_from_file_location("tester2_session", path)
session = importlib.util.module_from_spec(spec)
spec.loader.exec_module(session)
live = {18743: {"41"}, 18744: {"52"}}
empty = {18743: set(), 18744: set()}


class SessionTests(unittest.TestCase):
    def test_collision_rejected_before_opening_health_channel(self):
        with contextlib.ExitStack() as stack:
            stack.enter_context(patch.object(session, "holder", return_value=999))
            stack.enter_context(patch.object(session, "identity", return_value=(123, 456)))
            stack.enter_context(patch.object(session, "trusted_launcher", return_value=True))
            stack.enter_context(patch.object(session, "listeners", return_value=live))
            stack.enter_context(patch.object(session, "service_sockets", return_value=empty))
            with self.assertRaises(RuntimeError):
                session.inspect_session()

    def test_observed_identity_change_causes_rescan(self):
        with contextlib.ExitStack() as stack:
            stack.enter_context(patch.object(session, "holder", return_value=999))
            stack.enter_context(patch.object(session, "identity", side_effect=[(123, 456), (123, 457)]))
            stack.enter_context(patch.object(session, "trusted_launcher", return_value=True))
            stack.enter_context(patch.object(session, "listeners", return_value=live))
            stack.enter_context(patch.object(session, "service_sockets", return_value=live))
            self.assertIsNone(session.inspect_session())

    def exercise_loop(self, steps, stops, probes=None):
        child = Mock(pid=999)
        child.poll.return_value = None
        child.wait.return_value = 0
        with contextlib.ExitStack() as stack:
            spawn = stack.enter_context(patch.object(session.subprocess, "Popen", return_value=child))
            stack.enter_context(patch.object(session, "inspect_session", side_effect=steps))
            stack.enter_context(patch.object(session, "stopping", side_effect=stops))
            stack.enter_context(patch.object(session, "available", return_value=True, side_effect=probes))
            stack.enter_context(patch.object(session.time, "sleep", return_value=None))
            stack.enter_context(patch.object(session.launcher, "record"))
            stack.enter_context(patch("pathlib.Path.open", return_value=io.StringIO()))
            emitted = stack.enter_context(patch.object(session, "emit"))
            session.run()
        return spawn, child, emitted

    def test_attached_shutdown_does_not_start_or_terminate_any_service(self):
        ready = (988, (300, 200), live)
        spawn, child, emitted = self.exercise_loop([ready, ready], [False, True])
        emitted.assert_any_call("ready", owned=False)
        spawn.assert_not_called()
        child.terminate.assert_not_called()

    def test_listening_engine_waits_for_api_before_advancing(self):
        running = (999, (300, 201), live)
        _, _, emitted = self.exercise_loop([(None, None, empty), running, running, running],
                                            [False, False, False, True], [False, True, True])
        self.assertEqual([c.kwargs["stage"] for c in emitted.call_args_list if c.args[0] == "stage"],
                         ["ollama", "jarvis"])
        emitted.assert_any_call("ready", owned=True)

    def test_owned_cancel_only_terminates_local_child_and_reaps_it(self):
        ready = (999, (300, 201), live)
        spawn, child, emitted = self.exercise_loop([(None, None, empty), ready, ready], [False, False, True])
        emitted.assert_any_call("ready", owned=True)
        spawn.assert_called_once()
        child.terminate.assert_called_once_with()
        child.wait.assert_called_once_with()

    def test_lock_race_marks_other_winner_attached_and_reaps_only_contender(self):
        ready = (988, (300, 202), live)
        spawn, child, emitted = self.exercise_loop([(None, None, empty), ready, ready], [False, False, True])
        emitted.assert_any_call("ready", owned=False)
        spawn.assert_called_once()
        child.terminate.assert_called_once_with()
        child.wait.assert_called_once_with()


if __name__ == "__main__":
    print("tester2 foreground", os.getpid(), os.getppid(), sys.executable, datetime.datetime.now(datetime.timezone.utc).isoformat(), flush=True)
    unittest.main(verbosity=2)
