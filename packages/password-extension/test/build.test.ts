import assert from 'node:assert/strict';
import test from 'node:test';
import {signInPolicy} from '../../credential-worker/src/prepared-recovery/policy.js';
import {buildExtension} from '../build.mjs';

test('the built extension may do nothing beyond the eight sign-in addresses and four permissions', async () => {
    const {build, files} = await buildExtension(), {name, version, description, content_security_policy: _, ...manifest} = JSON.parse(files['manifest.json']!);
    assert.deepEqual(manifest, {
        manifest_version: 3, minimum_chrome_version: '137', background: {service_worker: 'worker.js'}, permissions: ['alarms', 'offscreen', 'scripting', 'storage'],
        host_permissions: Object.values(signInPolicy).flatMap(policy => policy.origins.map(origin => origin + '/*')),
    });
    assert.ok(files['worker.js']!.includes(JSON.stringify(build)));
    assert.deepEqual(await buildExtension(), {build, files});
});
