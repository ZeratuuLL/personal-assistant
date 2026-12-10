"""Raw catalog publication and exact launch binding, using synthetic processes only."""
import sys
import threading
import time
import unittest
from types import SimpleNamespace
from unittest.mock import Mock, patch

from packages.agent import model_catalog as catalogs
from packages.agent.context import NativeHistoryUnavailable
from packages.agent.runtimes.base import CatalogFailed, CatalogModel
from packages.agent.runtimes.claude_code_local import ClaudeCodeLocal
from kit import REPO

MODELS = (CatalogModel('alias', resolved_id='wire-20990101', efforts=('high',)),)


class Probe:
    def __init__(self, models=MODELS, mode='ok'):
        self.models, self.mode, self.ready = models, mode, False

    def argv(self):
        code = "import sys,time;print('ready',flush=True);time.sleep(30)"
        if self.mode == 'timeout':
            code = 'import time;time.sleep(30)'
        elif self.mode == 'empty':
            code = 'pass'
        elif self.mode == 'overflow':
            code = "print('x'*4096,flush=True)"
        return ['-u', '-c', code]

    def open(self):
        return []

    def read(self, line):
        if self.mode == 'rejected':
            raise CatalogFailed('runtime_not_logged_in')
        if self.mode == 'read_error':
            raise ValueError('synthetic read failure')
        self.ready = line == 'ready'
        return []

    def result(self):
        return self.models if self.ready else None

    def failure(self, code, stderr):
        return 'catalog_failed'


class DriverBindingTests(unittest.TestCase):
    def setup_driver(self, probe=None, *, begin=None, end=None):
        self.events = []
        self.raw = None
        def started():
            self.events.append('begin')
            return 7
        def finished(generation, raw):
            self.events.append('end')
            self.assertEqual(generation, 7)
            self.raw = raw
        runtime = SimpleNamespace(name='synthetic', executable=sys.executable,
            catalog_probe=Mock(return_value=probe or Probe()),
            catalog_refresh_begin=Mock(side_effect=begin or started),
            catalog_refresh_end=Mock(side_effect=end or finished))
        driver = catalogs.Catalogs(lambda name: runtime, str(REPO), deadline=.3)
        self.addCleanup(driver.shutdown)
        return runtime, driver

    def test_exact_validated_tuple_after_cleanup_before_waiters_and_cache(self):
        original = list(MODELS)
        runtime, driver = self.setup_driver(Probe(original))
        in_cleanup, release = threading.Event(), threading.Event()
        self.addCleanup(release.set)
        real_end, real_clean = driver._end, catalogs._clean
        validated = []
        def clean(raw):
            validated.append(raw)
            return real_clean(raw)
        def finish(proc, threads):
            in_cleanup.set()
            release.wait(2)
            result = real_end(proc, threads)
            original.append(CatalogModel('too-late', efforts=('-invalid',)))
            self.events.append('cleaned-up')
            return result
        results = []
        def ask():
            answer = driver.get(runtime.name)
            results.append((answer, tuple(self.events), self.raw))
        with patch.object(driver, '_end', side_effect=finish), patch.object(catalogs, '_clean', side_effect=clean):
            leader = threading.Thread(target=ask); leader.start()
            self.assertTrue(in_cleanup.wait(2))
            waiter = threading.Thread(target=ask); waiter.start()
            self.assertFalse(runtime.catalog_refresh_end.called)
            release.set(); leader.join(3); waiter.join(3)
        self.assertFalse(leader.is_alive() or waiter.is_alive())
        self.assertEqual(len(results), 2)
        for answer, events, raw in results:
            self.assertEqual(answer['status'], 'ok')
            self.assertEqual(events, ('begin', 'cleaned-up', 'end'))
            self.assertIs(raw, validated[0])
            self.assertEqual(raw, MODELS)
        self.assertEqual(driver.get(runtime.name), results[0][0])
        runtime.catalog_refresh_begin.assert_called_once_with()
        runtime.catalog_refresh_end.assert_called_once_with(7, MODELS)

    def test_all_failure_exits_complete_once_with_none(self):
        cases = ('missing', 'factory', 'argv', 'spawn', 'timeout', 'overflow', 'rejected',
                 'read_error', 'invalid', 'empty', 'closed', 'close_during_cleanup')
        for mode in cases:
            with self.subTest(mode=mode):
                probe = Probe((CatalogModel('alias', resolved_id='raw-wire', efforts=('-invalid',)),)
                              if mode == 'invalid' else MODELS, mode)
                runtime, driver = self.setup_driver(probe)
                from contextlib import ExitStack
                with ExitStack() as stack:
                    if mode == 'missing':
                        stack.enter_context(patch.object(catalogs.shutil, 'which', return_value=None))
                    if mode == 'factory':
                        runtime.catalog_probe.side_effect = ValueError('factory')
                    if mode == 'argv':
                        probe.argv = Mock(side_effect=ValueError('argv'))
                    if mode == 'spawn':
                        stack.enter_context(patch.object(catalogs.procs, 'spawn', side_effect=OSError('spawn')))
                    if mode == 'overflow':
                        stack.enter_context(patch.object(catalogs, 'MAX_OUTPUT_CHARS', 1024))
                    if mode == 'closed':
                        driver.shutdown()
                    if mode == 'close_during_cleanup':
                        original = driver._end
                        def close_after_end(proc, threads):
                            result = original(proc, threads)
                            driver.shutdown()
                            return result
                        stack.enter_context(patch.object(driver, '_end', side_effect=close_after_end))
                    answer = driver.get(runtime.name)
                self.assertEqual(answer['status'], 'unavailable')
                runtime.catalog_refresh_begin.assert_called_once_with()
                runtime.catalog_refresh_end.assert_called_once_with(7, None)

    def test_begin_precedes_lookup_and_callback_errors_keep_public_answer(self):
        runtime, driver = self.setup_driver()
        real_which = catalogs.shutil.which
        with patch.object(catalogs.shutil, 'which', side_effect=lambda value:
                          real_which(value) if self.events == ['begin'] else self.fail('lookup before begin')):
            expected = driver.get(runtime.name)
        for phase in ('begin', 'end'):
            with self.subTest(phase=phase):
                runtime, driver = self.setup_driver()
                getattr(runtime, 'catalog_refresh_'+phase).side_effect = ValueError('callback')
                self.assertEqual(driver.get(runtime.name), expected)
                self.assertEqual(runtime.catalog_refresh_end.call_count, 0 if phase == 'begin' else 1)

    def test_expired_shared_deadline_invalidates_without_spawning(self):
        runtime, driver = self.setup_driver()
        with patch.object(catalogs.procs, 'spawn') as spawn:
            answer = driver.get(runtime.name, _ends_at=time.monotonic()-1)
        self.assertEqual(answer['reason'], 'catalog_timeout')
        spawn.assert_not_called()
        runtime.catalog_refresh_end.assert_called_once_with(7, None)

    def test_fixed_and_missing_callback_pair_do_not_call_members(self):
        runtime, driver = self.setup_driver()
        runtime.catalog = MODELS
        self.assertEqual(driver.get(runtime.name)['status'], 'ok')
        runtime.catalog_refresh_begin.assert_not_called()
        runtime.catalog_refresh_end.assert_not_called()
        del runtime.catalog
        end = runtime.catalog_refresh_end
        del runtime.catalog_refresh_end
        self.assertEqual(driver.get(runtime.name, refresh=True)['status'], 'ok')
        runtime.catalog_refresh_begin.assert_not_called()
        end.assert_not_called()


class RuntimeBindingTests(unittest.TestCase):
    def setUp(self):
        self.runtime = ClaudeCodeLocal()

    def publish(self, models=MODELS):
        self.runtime.catalog_refresh_end(self.runtime.catalog_refresh_begin(), models)

    def resolve(self, model='alias'):
        return self.runtime._expected_model(model, REPO)

    def test_exact_raw_resolution_and_missing_resolution_fallback(self):
        self.publish((*MODELS, CatalogModel('literal'), *MODELS))
        with patch.object(catalogs, 'Catalogs') as fallback:
            self.assertEqual(self.resolve(), 'wire-20990101')
            self.assertEqual(self.resolve('literal'), 'literal')
            for model in ('wire-20990101', 'Alias', 'ali'):
                with self.assertRaises(NativeHistoryUnavailable):
                    self.resolve(model)
            fallback.assert_not_called()

    def test_malformed_whole_generation_invalidates_old_binding(self):
        invalid = ('-invalid', ' spaced ', '\nsecret', 'x'*(catalogs.MAX_ID_CHARS+1), 3, '')
        variants = [(CatalogModel('alias', resolved_id=value),) for value in invalid]
        variants += [(CatalogModel('alias', resolved_id='new', efforts=('-invalid',)),),
                     (*MODELS, CatalogModel('alias', resolved_id='conflict'))]
        for models in variants:
            with self.subTest(models=models):
                self.publish()
                self.publish(models)
                self.assertIsNone(self.runtime._catalog_binding)
                self.assertFalse(self.runtime._catalog_attempt.succeeded)
                self.assertTrue(self.runtime._catalog_attempt.done.is_set())

    def test_generation_order_new_failure_blocks_old_success_and_reverse(self):
        first = self.runtime.catalog_refresh_begin()
        second = self.runtime.catalog_refresh_begin()
        self.runtime.catalog_refresh_end(second, None)
        self.runtime.catalog_refresh_end(first, MODELS)
        self.assertIsNone(self.runtime._catalog_binding)
        first = self.runtime.catalog_refresh_begin()
        second = self.runtime.catalog_refresh_begin()
        self.runtime.catalog_refresh_end(second, MODELS)
        self.runtime.catalog_refresh_end(first, None)
        self.assertEqual(self.resolve(), 'wire-20990101')

    def test_begin_invalidates_even_when_preparation_raises(self):
        self.publish()
        with patch('packages.agent.runtimes.claude_code_local._CatalogAttempt', side_effect=ValueError):
            with self.assertRaises(ValueError):
                self.runtime.catalog_refresh_begin()
        self.assertIsNone(self.runtime._catalog_binding)

    def test_failed_new_begin_fences_late_older_success_without_completion_or_launch(self):
        older = self.runtime.catalog_refresh_begin()
        driver = catalogs.Catalogs(lambda name: self.runtime, str(REPO))
        self.addCleanup(driver.shutdown)
        self.runtime._fallback_catalogs = driver
        with (patch.object(catalogs.shutil, 'which', return_value=None),
              patch.object(catalogs.procs, 'spawn') as spawn):
            with (patch('packages.agent.runtimes.claude_code_local._CatalogAttempt', side_effect=ValueError),
                  patch.object(self.runtime, 'catalog_refresh_end', wraps=self.runtime.catalog_refresh_end) as end):
                answer = driver.get(self.runtime.name)
                self.assertEqual(answer['reason'], 'runtime_not_installed')
                end.assert_not_called()  # begin raised: there is no returned generation to complete
            self.runtime.catalog_refresh_end(older, MODELS)
            self.assertIsNone(self.runtime._catalog_binding)
            with self.assertRaises(NativeHistoryUnavailable):
                self.resolve()
            self.assertIsNone(self.runtime._catalog_binding)
            spawn.assert_not_called()

    def concurrent(self, success, late):
        began, release, entered = threading.Event(), threading.Event(), threading.Event()
        self.addCleanup(release.set)
        calls, results = [], []
        def get(name, refresh, **limits):
            calls.append(name)
            entered.set()
            if not late:
                release.wait(2)
            generation = self.runtime.catalog_refresh_begin()
            began.set()
            if late:
                release.wait(2)
            self.runtime.catalog_refresh_end(generation, MODELS if success else None)
            return {'status': 'ok' if success else 'unavailable'}
        fake = SimpleNamespace(get=get)
        def ask():
            try:
                results.append(self.resolve())
            except NativeHistoryUnavailable:
                results.append('refused')
        with patch.object(catalogs, 'Catalogs', return_value=fake) as factory:
            first = threading.Thread(target=ask); first.start()
            self.assertTrue((began if late else entered).wait(2))
            # Observe the actual join rather than relying on an arbitrary scheduling sleep.
            target = self.runtime._catalog_attempt if late else self.runtime._launch_refresh
            real_wait = target.done.wait
            joined = threading.Event()
            def wait(timeout):
                joined.set()
                return real_wait(timeout)
            with patch.object(target.done, 'wait', side_effect=wait):
                second = threading.Thread(target=ask); second.start()
                self.assertTrue(joined.wait(2))
                release.set(); first.join(3); second.join(3)
            self.assertFalse(first.is_alive() or second.is_alive())
            self.assertEqual(results, [MODELS[0].resolved_id if success else 'refused']*2)
            self.assertEqual(len(calls), 1)
            factory.assert_called_once()

    def test_simultaneous_launches_before_and_after_begin_share_success_or_failure(self):
        for success in (False, True):
            for late in (False, True):
                with self.subTest(success=success, after_begin=late):
                    self.runtime = ClaudeCodeLocal()
                    self.concurrent(success, late)

    def test_external_pending_failure_is_joined_with_one_finite_budget(self):
        generation = self.runtime.catalog_refresh_begin()
        with patch.object(catalogs, 'DEADLINE_SECONDS', .03), patch.object(catalogs, 'REAP_SECONDS', 0), \
                patch.object(catalogs.procs, 'TERM_WAIT_SECONDS', 0), patch.object(catalogs, 'Catalogs') as fallback:
            start = time.monotonic()
            with self.assertRaises(NativeHistoryUnavailable):
                self.resolve()
            self.assertLess(time.monotonic()-start, .3)
            fallback.assert_not_called()
        self.runtime.catalog_refresh_end(generation, None)

    def test_joined_success_cannot_substitute_a_later_generation(self):
        generation = self.runtime.catalog_refresh_begin()
        attempt = self.runtime._catalog_attempt
        def completed_then_superseded(timeout):
            self.runtime.catalog_refresh_end(generation, MODELS)
            self.publish((CatalogModel('alias', resolved_id='new-wire'),))
            return True
        with patch.object(attempt.done, 'wait', side_effect=completed_then_superseded):
            with self.assertRaises(NativeHistoryUnavailable):
                self.resolve()
        self.assertEqual(self.resolve(), 'new-wire')

    def test_old_fallback_success_cannot_authorize_after_newer_attempt(self):
        for newer in (None, (CatalogModel('alias', resolved_id='new-wire'),)):
            with self.subTest(newer_succeeded=newer is not None):
                self.runtime = ClaudeCodeLocal()
                def get(*args, **kwargs):
                    old = self.runtime.catalog_refresh_begin()
                    def refresh():
                        self.runtime.catalog_refresh_end(self.runtime.catalog_refresh_begin(), newer)
                    later = threading.Thread(target=refresh); later.start(); later.join(1)
                    self.runtime.catalog_refresh_end(old, MODELS)
                    return {'status':'ok'}
                with patch.object(catalogs, 'Catalogs', return_value=SimpleNamespace(get=get)):
                    with self.assertRaises(NativeHistoryUnavailable):
                        self.resolve()
                if newer:
                    self.assertEqual(self.resolve(), 'new-wire')
                else:
                    self.assertIsNone(self.runtime._catalog_binding)

    def test_actual_driver_whole_validation_and_missing_executable_clear_runtime_binding(self):
        self.runtime.executable = sys.executable
        self.runtime.catalog_probe = Mock(return_value=Probe())
        driver = catalogs.Catalogs(lambda name:self.runtime, str(REPO), deadline=.3)
        self.addCleanup(driver.shutdown)
        self.assertEqual(driver.get(self.runtime.name)['status'], 'ok')
        self.assertEqual(self.resolve(), 'wire-20990101')
        # An invalid effort refuses the entire catalog, including an otherwise valid raw resolution.
        self.runtime.catalog_probe.return_value = Probe((CatalogModel('alias', resolved_id='new-wire',
                                                                     efforts=('-invalid',)),))
        self.assertEqual(driver.get(self.runtime.name, refresh=True)['status'], 'unavailable')
        self.assertIsNone(self.runtime._catalog_binding)
        self.publish()
        with patch.object(catalogs.shutil, 'which', return_value=None):
            self.assertEqual(driver.get(self.runtime.name, refresh=True)['reason'], 'runtime_not_installed')
        self.assertIsNone(self.runtime._catalog_binding)

    def test_display_cleaning_is_not_a_launch_resolution_and_public_ok_is_not_authority(self):
        self.runtime.executable = sys.executable
        self.runtime.catalog_probe = Mock(return_value=Probe((CatalogModel('alias', resolved_id=' spaced '),)))
        driver = catalogs.Catalogs(lambda name:self.runtime, str(REPO), deadline=.3)
        self.addCleanup(driver.shutdown)
        answer = driver.get(self.runtime.name)
        self.assertEqual((answer['status'],answer['models'][0]['resolved_id']), ('ok','spaced'))
        self.assertIsNone(self.runtime._catalog_binding)
        # The public cache can remain ok while a failed current generation leaves no binding.
        self.publish()
        self.runtime.catalog_refresh_end(self.runtime.catalog_refresh_begin(), None)
        self.assertEqual(driver.get(self.runtime.name), answer)
        self.assertIsNone(self.runtime._catalog_binding)

    def test_stale_failure_or_ok_without_publication_cannot_use_old_binding(self):
        for status in ('unavailable', 'ok'):
            with self.subTest(status=status):
                self.runtime = ClaudeCodeLocal()
                self.publish()
                def get(*args, **kwargs):
                    self.runtime.catalog_refresh_end(self.runtime.catalog_refresh_begin(), None)
                    return {'status':status}
                with patch.object(catalogs, 'FRESH_SECONDS', 0), \
                        patch.object(catalogs, 'Catalogs', return_value=SimpleNamespace(get=get)):
                    with self.assertRaises(NativeHistoryUnavailable):
                        self.resolve()
                self.assertIsNone(self.runtime._catalog_binding)


if __name__ == '__main__':
    unittest.main()
