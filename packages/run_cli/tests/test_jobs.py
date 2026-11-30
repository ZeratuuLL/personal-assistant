"""Jobs: the wait limit, status, cancel and its escalation, the store and its retention."""
import json
import os
import stat
import time

from packages.run_cli import WAIT_LIMIT_SECONDS, jobs, results, store

from .fixtures.exec.support import ExecTestCase

REJ_JOB = results.invalid_parameter("job")
READY = "PA_READY sign in in the opened tab\n"


def slow(seconds, *flags):
    return {"command": " ".join(["npm run fixture-npm -- slow --seconds", str(seconds), *flags])}


class JobTest(ExecTestCase):
    wait_limit = 0.4

    def test_production_limits(self):
        self.assertEqual(jobs.Timings(), jobs.Timings(wait_limit=20, cancel_wait=5, terminate_after=15, kill_after=30))
        self.assertEqual(WAIT_LIMIT_SECONDS, 20)
        self.assertEqual(store.RETENTION_SECONDS, 24 * 60 * 60)

    def test_long_run_becomes_a_job_and_status_is_repeatable(self):
        started = time.monotonic()
        first = self.backend.handle(slow(1.5))
        self.assertLess(time.monotonic() - started, 1.4)
        self.assertEqual(set(first), {"status", "job", "output", "stderr"})
        self.assertEqual(first["status"], "running")
        self.assertRegex(first["job"], r"^j-[0-9a-f]{12}$")
        self.assertEqual(first["output"], READY)
        self.assertEqual(first["stderr"], "")
        self.assertTrue(results.dumps(first).startswith('{"status":"running","job":"j-'))

        self.assertEqual(self.backend.handle({"job": first["job"]}), first)

        self.assertTrue(self.wait_until(lambda: self.backend.handle({"job": first["job"]})["status"] == "completed"))
        done = self.backend.handle({"job": first["job"]})
        self.assertEqual(done, {"status": "completed", "exit_code": 0,
                                "output": READY + '{"probe":true}\n', "job": first["job"]})
        self.assertEqual(self.backend.handle({"job": first["job"]}), done)
        self.assertEqual(len(self.launches()), 1)
        self.assertEqual(len(self.npm_calls()), 1)

    def test_a_run_within_the_limit_is_completed_without_a_job_but_is_kept(self):
        result = self.backend.handle(slow(0.1))
        self.assertEqual(result["status"], "completed")
        self.assertNotIn("job", result)
        (job,) = store.list_jobs()
        self.assertEqual(self.backend.handle({"job": job}), {**result, "job": job})

    def test_cancel_interrupts_the_command(self):
        running = self.backend.handle(slow(30))
        self.assertEqual(running["status"], "running")
        started = time.monotonic()
        cancelled = self.backend.handle({"job": running["job"], "cancel": True})
        self.assertLess(time.monotonic() - started, 4)
        self.assertEqual(cancelled, {"status": "cancelled", "job": running["job"], "output": READY})
        self.assertTrue((self.out / "interrupted").exists())
        self.assertEqual(store.read_exit(running["job"])["exit_code"], 130)
        self.assertEqual(self.backend.handle({"job": running["job"]}), cancelled)
        self.assertEqual(self.backend.handle({"job": running["job"], "cancel": True}), cancelled)
        self.assertEqual(len(self.launches()), 1)

    def test_cancel_of_a_finished_job_returns_its_completed_result(self):
        self.backend.handle({"command": "bin/fixture-tool record"})
        (job,) = store.list_jobs()
        result = self.backend.handle({"job": job, "cancel": True})
        self.assertEqual(result, {"status": "completed", "exit_code": 0, "output": {"probe": True}, "job": job})
        self.assertFalse(store.cancel_requested(store.job_dir(job)))

    def test_cancel_returns_cancelled_after_its_wait_then_the_supervisor_terminates(self):
        backend = self.make_backend(cancel_wait=0.3, terminate_after=1.0, kill_after=20)
        running = backend.handle(slow(30, "--ignore-interrupt"))
        started = time.monotonic()
        cancelled = backend.handle({"job": running["job"], "cancel": True})
        self.assertLess(time.monotonic() - started, 0.9)
        self.assertEqual(cancelled["status"], "cancelled")
        self.assertIsNone(store.read_exit(running["job"]))
        self.assertEqual(backend.handle({"job": running["job"]})["status"], "cancelled")
        self.assertTrue(self.wait_until(lambda: store.read_exit(running["job"]) is not None))
        self.assertEqual(store.read_exit(running["job"])["exit_code"], 128 + 15)
        self.assertEqual(backend.handle({"job": running["job"]}), cancelled)
        self.assertFalse((self.out / "interrupted").exists())

    def test_supervisor_kills_a_command_that_ignores_interrupt_and_terminate(self):
        backend = self.make_backend(cancel_wait=0.1, terminate_after=0.3, kill_after=0.8)
        running = backend.handle(slow(30, "--ignore-interrupt", "--ignore-terminate"))
        backend.handle({"job": running["job"], "cancel": True})
        self.assertTrue(self.wait_until(lambda: store.read_exit(running["job"]) is not None))
        record = store.read_exit(running["job"])
        self.assertEqual((record["exit_code"], record["cancelled"]), (128 + 9, True))

    def test_escalation_reaches_group_members_that_outlive_the_command(self):
        # Regression: the command exits on the interrupt while a process it started, in the
        # same process group, ignores interrupt and terminate. The kill must still reach it.
        backend = self.make_backend(cancel_wait=2, terminate_after=0.3, kill_after=0.9)
        running = backend.handle(slow(30, "--stubborn-child"))
        self.assertEqual(running["status"], "running")
        stubborn = json.loads((self.out / "stubborn.json").read_text())
        self.addCleanup(self._kill_group_of, stubborn)
        self.assertEqual(stubborn["pgid"], self.launches()[0]["pid"])

        started = time.monotonic()
        cancelled = backend.handle({"job": running["job"], "cancel": True})
        self.assertLess(time.monotonic() - started, 0.7)
        self.assertEqual(cancelled, {"status": "cancelled", "job": running["job"], "output": READY})
        record = store.read_exit(running["job"])
        self.assertEqual((record["exit_code"], record["cancelled"]), (130, True))
        self.assertTrue(self._alive(stubborn["pid"]))
        self.assertFalse(store.supervisor_gone(running["job"]))

        self.assertTrue(self.wait_until(lambda: not self._alive(stubborn["pid"])))
        self.assertGreater(time.monotonic() - started, 0.8)
        self.assertTrue(self.wait_until(lambda: store.supervisor_gone(running["job"])))
        self.assertEqual(store.read_exit(running["job"]), record)
        self.assertEqual(backend.handle({"job": running["job"]}), cancelled)

    def test_supervisor_leaves_after_the_kill_even_if_the_group_remains(self):
        from packages.run_cli import supervisor
        sent = []
        original = supervisor.os.killpg
        supervisor.os.killpg = lambda group, number: sent.append((group, number))  # a group that never empties
        try:
            started = time.monotonic()
            supervisor._finish_group(987654, started, [(0.1, 15), (0.3, 9)])
        finally:
            supervisor.os.killpg = original
        self.assertLess(time.monotonic() - started, 2)
        self.assertEqual([number for _, number in sent if number], [15, 9])
        self.assertEqual({group for group, _ in sent}, {987654})

    @staticmethod
    def _alive(pid: int) -> bool:
        try:
            os.kill(pid, 0)
        except ProcessLookupError:
            return False
        return True

    @staticmethod
    def _kill_group_of(stubborn: dict) -> None:
        # Only this test's own group, and only while the recorded process is still in it.
        try:
            if os.getpgid(stubborn["pid"]) == stubborn["pgid"]:
                os.killpg(stubborn["pgid"], 9)
        except OSError:
            pass

    def test_unknown_job_is_rejected_for_status_and_cancel(self):
        for job in ("no-such-job", "j-000000000000", "", "../../etc", "j-00000000000/", 5, None, ["j"], {}):
            with self.subTest(job=job):
                self.assertEqual(self.backend.handle({"job": job}), REJ_JOB)
                self.assertEqual(self.backend.handle({"job": job, "cancel": True}), REJ_JOB)
        self.assertEqual(results.dumps(REJ_JOB),
                         '{"status":"rejected","error":"invalid_parameter","parameter":"job",'
                         '"message":"Invalid parameter: job."}')


class StoreTest(ExecTestCase):
    def test_store_is_under_the_override_with_owner_only_modes(self):
        self.backend.handle({"command": "bin/fixture-tool call t --arguments-file -", "payload": {"a": 1}})
        (job,) = store.list_jobs()
        self.assertEqual(store.home(), self.scratch / "home")
        for folder in (store.home(), store.jobs_dir(), store.job_dir(job)):
            self.assertEqual(stat.S_IMODE(folder.stat().st_mode), 0o700, folder)
        files = sorted(path.name for path in store.job_dir(job).iterdir())
        self.assertEqual(files, ["exit.json", "lock", "meta.json", "stderr", "stdout", "supervisor.log"])
        for path in store.job_dir(job).iterdir():
            self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o600, path)
        self.assertEqual((store.job_dir(job) / "supervisor.log").read_bytes(), b"")
        meta = store.read_meta(job)
        self.assertEqual((meta["entry_id"], meta["launcher"]), ("FT-2", {"kind": "bin", "name": "fixture-tool"}))
        self.assertNotIn("argv", meta)

    def test_default_location(self):
        del os.environ[store.HOME_ENV]
        self.assertEqual(store.home().parts[-4:], ("Library", "Application Support", "Personal Assistant", "run-cli"))

    def test_finished_jobs_are_pruned_after_24_hours_on_the_next_submission(self):
        for _ in range(2):
            self.backend.handle({"command": "bin/fixture-tool record"})
        old, recent = store.list_jobs()
        path = store.job_dir(old) / "exit.json"
        record = json.loads(path.read_text())
        record["finished_at"] = time.time() - store.RETENTION_SECONDS - 60
        store.write_json(path, record)

        self.assertEqual(self.backend.handle({"job": old})["status"], "completed")
        self.backend.handle({"command": "bin/fixture-tool nope"})  # a rejection is not a submission
        self.assertTrue(store.exists(old))
        self.backend.handle({"command": "bin/fixture-tool record"})
        self.assertFalse(store.job_dir(old).exists())
        self.assertTrue(store.exists(recent))
        self.assertEqual(len(store.list_jobs()), 2)
        self.assertEqual(self.backend.handle({"job": old}), REJ_JOB)

    def test_running_jobs_are_not_pruned(self):
        backend = self.make_backend(wait_limit=0.2)
        running = backend.handle(slow(30))
        store.prune(now=time.time() + 10 * store.RETENTION_SECONDS)
        self.assertEqual(backend.handle({"job": running["job"]})["status"], "running")

    def test_job_without_a_supervisor_or_exit_record_is_not_reported_as_running(self):
        job = store.create_job({"entry_id": "FT-1", "markers": []})
        self.assertEqual(self.backend.handle({"job": job}),
                         {"status": "completed", "exit_code": 1, "output": "",
                          "stderr": "run_cli: the job stopped without recording an exit status.", "job": job})
        store.prune(now=time.time() + store.RETENTION_SECONDS + 60)
        self.assertFalse(store.exists(job))

    def test_output_value(self):
        self.assertEqual(jobs.output_value(b'{"a":1}\n'), {"a": 1})
        self.assertEqual(jobs.output_value(b""), "")
        self.assertEqual(jobs.output_value(b"Infinity"), "Infinity")
        self.assertEqual(jobs.output_value(b"\xff{"), "�{")
