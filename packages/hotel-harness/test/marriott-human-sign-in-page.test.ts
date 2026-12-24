import test from 'node:test';
import assert from 'node:assert/strict';
import type {PageKind} from '../src/connector/page-budget.js';
import {signInNavigation} from '../src/providers/marriott/connector-account.js';

// Live 2026-12-22 (toolu_01Cng9Y8): after a saved submission that did not sign in, the owned sign-in
// tab stood on another registered Marriott page and was shown to the person as it stood, with no
// sign-in form.

type TabState = {route: string | null; document?: {kind: 'document'; id: string}; ready?: string; pageDisposition?: string};
const ready = (route: string | null, id = 'd1'): TabState => ({route, document: {kind: 'document', id}, ready: 'complete', pageDisposition: 'registered'});

test('the human phase navigates to the sign-in page only from another registered route', () => {
    const cases: [PageKind, TabState | 'unregistered', boolean][] = [
        ['human-preparation', ready('marriott.home'), true],
        ['human-preparation', ready('marriott.rooms'), true],
        ['human-preparation', ready('marriott.login'), false],
        ['human-preparation', ready(null), false],
        ['human-preparation', 'unregistered', false],
        // Credential preparation reuses humanTab: it is never navigated there.
        ['credential-preparation', ready('marriott.home'), false],
        ['initial-proof', ready('marriott.home'), false],
    ];
    for (const [kind, state, expected] of cases) assert.equal(signInNavigation(kind, state as never), expected, `${kind} ${typeof state === 'string' ? state : state.route}`);
});
