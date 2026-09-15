"""Invitation contracts through the real generated SDK and bounded executor.

HTTP payloads here are synthetic regression fixtures, not live acceptance.
"""
from contextlib import redirect_stderr, redirect_stdout
from copy import deepcopy
import io
import json
import unittest
from unittest.mock import patch

import httpx

from packages.google_workspace import calendar_events as calendar, cli, invitations
from packages.google_workspace.errors import GoogleError
from packages.google_workspace.session import Session
from packages.google_workspace.transport import ApiClient


ACCOUNT = 'guest@example.com'
INFO = {'id': ACCOUNT, 'primary': True, 'accessRole': 'owner', 'timeZone': 'America/Los_Angeles'}


def event():
    return {'id': 'invitation', 'etag': '"v1"', 'summary': 'Design review', 'status': 'confirmed',
            'start': {'dateTime': '2026-10-01T09:00:00-07:00', 'timeZone': 'America/Los_Angeles'},
            'end': {'dateTime': '2026-10-01T09:30:00-07:00', 'timeZone': 'America/Los_Angeles'},
            'organizer': {'email': 'organizer@example.com'},
            'attendees': [{'email': 'organizer@example.com', 'organizer': True, 'responseStatus': 'accepted'},
                          {'email': ACCOUNT, 'self': True, 'responseStatus': 'needsAction', 'optional': True, 'comment': 'Prior note'},
                          {'email': 'other@example.com', 'responseStatus': 'tentative', 'additionalGuests': 2}],
            'htmlLink': 'https://calendar.google.com/calendar/event?eid=fixture',
            'conferenceData': {'conferenceId': 'unchanged'}, 'reminders': {'useDefault': True}}


def options(**kwargs):
    return {'calendar': 'primary', 'event': 'invitation', 'etag': '"v1"', 'scope': 'event',
            'send_updates': 'all', 'response': 'accepted', **kwargs}


def answered(raw=None, **kwargs):
    result = deepcopy(raw or event())
    result['etag'] = '"v2"'
    for a in result['attendees']:
        if a.get('self'):
            a.update(responseStatus='accepted', **kwargs)
    return result


class InvitationTests(unittest.TestCase):
    def session(self, *responses):
        self.calls = []
        queue = list(responses)
        def handler(request):
            self.calls.append(request)
            value = queue.pop(0)
            if isinstance(value, tuple):
                status, value = value
            else:
                status = 200
            return httpx.Response(status, json=value)
        api = ApiClient('synthetic-token', transport=httpx.MockTransport(handler))
        self.addCleanup(api.close)
        return Session('google', 'synthetic', ACCOUNT, api)

    def assert_error(self, code, action, *args):
        with self.assertRaises(GoogleError) as caught:
            action(*args)
        self.assertEqual(caught.exception.code, code)
        return caught.exception

    def test_response_wire_only_self_and_preserves_existing_note(self):
        raw = event()
        result = invitations.respond(self.session(INFO, raw, answered()), options())
        request = self.calls[-1]
        self.assertEqual(request.method, 'PATCH')
        self.assertEqual(request.headers['If-Match'], '"v1"')
        self.assertEqual(request.url.params['sendUpdates'], 'all')
        self.assertEqual(json.loads(request.content), {'attendeesOmitted': True, 'attendees': [
            {'email': ACCOUNT, 'responseStatus': 'accepted', 'comment': 'Prior note'}]})
        self.assertEqual(result['event']['attendees'][2]['responseStatus'], 'tentative')
        self.assertEqual(raw, event())
        self.assertIn('response is confirmed', cli.render(result))

    def test_all_rsvp_states_and_notification_values(self):
        for status, updates in zip(('accepted', 'tentative', 'declined'), ('all', 'externalOnly', 'none')):
            result = answered()
            result['attendees'][1]['responseStatus'] = status
            s = self.session(INFO, event(), result)
            invitations.respond(s, options(response=status, send_updates=updates))
            self.assertEqual(json.loads(self.calls[-1].content)['attendees'][0]['responseStatus'], status)
            self.assertEqual(self.calls[-1].url.params['sendUpdates'], updates)

    def test_reply_note_update_and_clear(self):
        for flags, note in [({'comment': 'New note'}, 'New note'), ({'clear_comment': True}, '')]:
            result = invitations.respond(self.session(INFO, event(), answered(comment=note)), options(**flags))
            self.assertEqual(json.loads(self.calls[-1].content)['attendees'][0]['comment'], note)
            self.assertIn('attendees.comment', result['changedFields'])
            self.assertIn('visible to other invitees', result['warnings'][0])

    def test_dry_run_preserves_other_guests_and_unrelated_fields(self):
        raw = event()
        result = invitations.respond(self.session(INFO, raw), options(dry_run=True, response='declined', comment='Cannot attend'))
        self.assertEqual([c.method for c in self.calls], ['GET', 'GET'])
        self.assertEqual(result['after']['attendees'][2], result['before']['attendees'][2])
        self.assertEqual(result['after']['start'], result['before']['start'])
        self.assertEqual(result['after']['attendees'][1]['responseStatus'], 'declined')
        self.assertIn('Preview only', cli.render(result))

    def test_hidden_roster_allows_only_self_reply_and_marks_read_partial(self):
        raw = event(); raw['attendees'] = [raw['attendees'][1]]
        raw.update(attendeesOmitted=True, guestsCanSeeOtherGuests=False)
        invitations.respond(self.session(INFO, raw, answered(raw)), options())
        self.assertTrue(json.loads(self.calls[-1].content)['attendeesOmitted'])
        report = invitations.attendees(self.session(raw, INFO), options())
        self.assertFalse(report['coverage']['complete'])
        self.assertEqual(report['responseCounts']['needsAction'], 1)
        self.assertIn('partial', cli.render(report))

    def test_primary_copy_proof_before_self_alias(self):
        raw = event(); raw['attendees'][1]['email'] = 'alias@example.com'
        invitations.respond(self.session(INFO, raw, answered(raw)), options())
        self.assertEqual(json.loads(self.calls[-1].content)['attendees'][0]['email'], 'alias@example.com')
        for info in ({**INFO, 'primary': False}, {**INFO, 'id': 'someoneelse@example.com'}, {k:v for k,v in INFO.items() if k != 'primary'}):
            self.assert_error('PRIMARY_CALENDAR_REQUIRED', invitations.respond, self.session(info, raw), options())
            self.assertEqual(len(self.calls), 2)

    def test_organizer_nonparticipant_resource_and_duplicate_self_fail(self):
        cases = []
        raw = event(); raw['organizer']['self'] = True; cases.append(('ORGANIZER_ACTION_REQUIRED', raw))
        raw = event(); raw['attendees'][1]['organizer'] = True; cases.append(('ORGANIZER_ACTION_REQUIRED', raw))
        raw = event(); del raw['attendees'][1]['self']; cases.append(('NOT_PARTICIPANT', raw))
        raw = event(); raw['attendees'][1]['resource'] = True; cases.append(('AMBIGUOUS_PARTICIPANT', raw))
        raw = event(); raw['attendees'][2]['self'] = True; cases.append(('AMBIGUOUS_PARTICIPANT', raw))
        raw = event(); raw['attendees'][2]['email'] = ACCOUNT.upper(); cases.append(('AMBIGUOUS_PARTICIPANT', raw))
        for code, raw in cases:
            self.assert_error(code, invitations.respond, self.session(INFO, raw), options())
            self.assertTrue(all(c.method == 'GET' for c in self.calls))

    def test_exact_recurrence_scope_for_reply_and_cancel(self):
        for scope in ('instance', 'series'):
            raw = event()
            if scope == 'instance':
                raw.update(recurringEventId='parent', originalStartTime=deepcopy(raw['start']))
            else:
                raw['recurrence'] = ['RRULE:FREQ=WEEKLY']
            invitations.respond(self.session(INFO, raw, answered(raw)), options(scope=scope))
            self.assertTrue(str(self.calls[-1].url).split('?')[0].endswith('/events/invitation'))
            self.assert_error('RECURRENCE_SCOPE', invitations.respond, self.session(INFO, raw), options())
            raw['organizer']['self'] = True
            invitations.cancel(self.session(INFO, raw, {'id': 'invitation', 'status': 'cancelled'}), options(scope=scope))

    def test_stale_etag_and_provider_412_never_replayed(self):
        raw = event(); raw['etag'] = '"new"'
        self.assert_error('CONFLICT', invitations.respond, self.session(INFO, raw), options())
        self.assertEqual(len(self.calls), 2)
        self.assert_error('CONFLICT', invitations.respond, self.session(INFO, event(), (412, {})), options())
        self.assertEqual([x.method for x in self.calls], ['GET', 'GET', 'PATCH'])

    def test_failed_reply_confirmation_checks_status_note_and_self(self):
        cases = [event(), answered(comment='Wrong note')]
        raw = answered(); raw['attendees'][1]['self'] = False; cases.append(raw)
        raw = answered(); del raw['etag']; cases.append(raw)
        raw = answered(); raw['id'] = 'wrong'; cases.append(raw)
        raw = answered(); raw['status'] = 'cancelled'; cases.append(raw)
        for response in cases:
            error = self.assert_error('WRITE_OUTCOME_UNKNOWN', invitations.respond,
                                      self.session(INFO, event(), response, answered()), options())
            self.assertEqual(error.details['reconciliation']['status'], 'intended_values_observed')
            self.assertEqual([x.method for x in self.calls], ['GET', 'GET', 'PATCH', 'GET'])

    def test_transport_failure_remains_uncertain_after_reconciliation(self):
        for observed, status in [(answered(), 'intended_values_observed'), (event(), 'unchanged'), ((404, {}), 'unavailable')]:
            error = self.assert_error('WRITE_OUTCOME_UNKNOWN', invitations.respond,
                                      self.session(INFO, event(), (503, {}), observed), options())
            self.assertEqual(error.details['reconciliation']['status'], status)
            self.assertEqual(len(self.calls), 4)

    def test_cancel_wire_and_sparse_success(self):
        raw = event(); raw['organizer']['self'] = True
        result = invitations.cancel(self.session(INFO, raw, {'id': 'invitation', 'status': 'cancelled'}), options())
        self.assertEqual(json.loads(self.calls[-1].content), {'status': 'cancelled'})
        self.assertEqual(self.calls[-1].headers['if-match'], '"v1"')
        self.assertIsNone(result['event']['start'])
        self.assertEqual(result['event']['status'], 'cancelled')
        self.assertIn('cancellation confirmed', cli.render(result))

    def test_cancel_sparse_reconciliation_and_preview(self):
        raw = event(); raw['organizer']['self'] = True
        result = invitations.cancel(self.session(INFO, raw), options(dry_run=True))
        self.assertEqual(result['after']['status'], 'cancelled')
        self.assertEqual(len(self.calls), 2)
        error = self.assert_error('WRITE_OUTCOME_UNKNOWN', invitations.cancel,
                                  self.session(INFO, raw, (503, {}), {'id': 'invitation', 'status': 'cancelled'}), options())
        self.assertEqual(error.details['reconciliation']['status'], 'intended_values_observed')
        self.assertIsNone(error.details['reconciliation']['event']['end'])

    def test_cancel_rejects_invitee_and_all_mutations_reject_unsupported(self):
        self.assert_error('ORGANIZER_REQUIRED', invitations.cancel, self.session(INFO, event()), options())
        for action in (invitations.respond, invitations.cancel):
            for fields in ({'status': 'cancelled'}, {'eventType': 'fromGmail'}, {'privateCopy': True}):
                self.assert_error('UNSUPPORTED_EVENT', action, self.session(INFO, {**event(), **fields}), options())
            self.assert_error('ACCESS_DENIED', action, self.session({**INFO, 'accessRole': 'reader'}, event()), options())

    def test_proposal_read_only_explicitly_unsent_and_unchecked(self):
        result = invitations.propose_time(self.session(INFO, event()), options(start='2026-10-02T10:00:00-07:00',
            end='2026-10-02T10:30:00-07:00', timezone='America/Los_Angeles', comment='Scheduling conflict'))
        self.assertEqual([c.method for c in self.calls], ['GET', 'GET'])
        self.assertFalse(result['sent']); self.assertFalse(result['nativeProposalSupported'])
        self.assertFalse(result['availabilityChecked'])
        self.assertEqual(result['event']['start'], event()['start'])
        self.assertIn('NOT SENT', cli.render(result)); self.assertIn('Scheduling conflict', result['draft'])

    def test_proposal_hidden_eligibility_and_unsupported_event(self):
        opts = options(start='2026-10-02T10:00:00-07:00', end='2026-10-02T10:30:00-07:00', timezone='America/Los_Angeles')
        raw = event(); raw['guestsCanSeeOtherGuests'] = False
        report = invitations.propose_time(self.session(INFO, raw), opts)
        self.assertEqual(report['nativeEligibility'], 'unknown_guest_count')
        for field in ({'start': {'date': '2026-10-01'}, 'end': {'date': '2026-10-02'}},
                      {'attendees': event()['attendees'] + [{'email': f'x{i}@example.com'} for i in range(200)]}):
            self.assert_error('UNSUPPORTED_EVENT', invitations.propose_time, self.session(INFO, {**event(), **field}), opts)

    def test_attendee_read_counts_notes_metadata_and_unknown(self):
        raw = event(); raw['attendees'][2].update(responseStatus='newStatus', resource=True, asyncOperation='opaque')
        result = invitations.attendees(self.session(raw, INFO), options())
        self.assertEqual(result['responseCounts']['unknown'], 1)
        self.assertEqual(result['ownResponse']['email'], ACCOUNT)
        self.assertTrue(result['coverage']['complete'])
        rendered = cli.render(result)
        for text in ('Prior note', 'resource', 'additional guests: 2', 'provider operation: opaque', 'not headcount'):
            self.assertIn(text, rendered)
        result = invitations.attendees(self.session(raw, {**INFO, 'primary': False}), options())
        self.assertIsNone(result['ownResponse'])

    def test_malformed_permissions_and_attendee_fields_rejected(self):
        for key, value in [('attendeesOmitted', 'false'), ('guestsCanModify', 1), ('guestsCanSeeOtherGuests', None)]:
            self.assert_error('INVALID_RESPONSE', calendar.normalize_event, {**event(), key: value})
        for key, value in [('comment', {}), ('resource', 'false'), ('additionalGuests', -1), ('additionalGuests', True), ('asyncOperation', [])]:
            raw = event(); raw['attendees'][0][key] = value
            self.assert_error('INVALID_RESPONSE', calendar.normalize_event, raw)

    def test_guest_edit_permissions_and_hidden_roster(self):
        for opts in (options(title='Change'), options(remove_attendee=['other@example.com'])):
            self.assert_error('ACCESS_DENIED', calendar.edit, self.session(INFO, event()), opts)
        raw = event(); raw['guestsCanModify'] = True
        result = calendar.edit(self.session(INFO, raw), options(title='Change', dry_run=True))
        self.assertEqual(result['after']['summary'], 'Change')
        calendar.edit(self.session(INFO, event()), options(add_attendee=['new@example.com'], dry_run=True))
        raw = event(); raw['guestsCanInviteOthers'] = False
        self.assert_error('ACCESS_DENIED', calendar.edit, self.session(INFO, raw), options(add_attendee=['new@example.com']))
        raw.update(guestsCanModify=True, guestsCanSeeOtherGuests=False)
        self.assert_error('INCOMPLETE_ATTENDEES', calendar.edit, self.session(INFO, raw), options(add_attendee=['new@example.com']))

    def test_invalid_cli_inputs_do_not_open_credentials(self):
        base = ['--source', 'google', '--profile', 'synthetic', '--calendar', 'primary', '--event', 'invitation']
        targets = ['--etag', '"v1"', '--scope', 'event', '--send-updates', 'none']
        cases = [
            ['respond', *base, *targets, '--response', 'needsAction'],
            ['respond', *base, *targets, '--response', 'accepted', '--comment', 'x', '--clear-comment'],
            ['respond', *base, *targets, '--response', 'declined', '--comment', '\x1b'],
            ['cancel', *base, '--scope', 'event', '--send-updates', 'all'],
            ['propose-time', *base, '--scope', 'series', '--start', '2026-10-02', '--end', '2026-10-03', '--timezone', 'UTC'],
            ['propose-time', *base, '--scope', 'event', '--start', '2026-10-02T10:00:00-08:00', '--end', '2026-10-02T11:00:00-08:00', '--timezone', 'America/Los_Angeles'],
        ]
        with patch('packages.google_workspace.session.with_session') as auth:
            for args in cases:
                with redirect_stderr(io.StringIO()), redirect_stdout(io.StringIO()):
                    try:
                        code = cli.main(['calendar', *args])
                    except SystemExit as error:
                        code = error.code
                self.assertNotEqual(code, 0)
            auth.assert_not_called()


if __name__ == '__main__':
    unittest.main()
