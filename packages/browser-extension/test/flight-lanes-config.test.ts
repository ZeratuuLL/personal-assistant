import test from 'node:test';
import assert from 'node:assert/strict';
import {encodeFlightLanes, parseFlightLanes} from '../src/flight/lanes-config.js';
import {flightLaneSources} from '../../flight-transport/src/lane-sources.js';

// Lane ports are configured, never derived from the base port: a base of 65535 is valid.
test('flight lanes are three distinct configured ports, none the base port', () => {
  const text = encodeFlightLanes({alaska: 40001, delta: 40002, united: 40003}, 65535);
  assert.deepEqual(parseFlightLanes(text, 65535, flightLaneSources), {version: 1, lanes: {alaska: 40001, delta: 40002, united: 40003}});
  assert.equal(parseFlightLanes(text, 40002), undefined, 'a lane on the base port');
  assert.equal(parseFlightLanes(JSON.stringify({version: 1, lanes: {alaska: 40001, delta: 40001, united: 40003}})), undefined, 'two lanes on one port');
  assert.equal(parseFlightLanes(JSON.stringify({version: 1, lanes: {alaska: 40001, delta: 40002}}), undefined, flightLaneSources), undefined, 'a missing lane');
  assert.equal(parseFlightLanes(JSON.stringify({version: 1, lanes: {alaska: 40001, delta: 40002, united: 65536}})), undefined, 'a port out of range');
  assert.throws(() => encodeFlightLanes({alaska: 65535, delta: 40002, united: 40003}, 65535));
});

// The extension takes lane ids as opaque source ids of its permission data.
test('the extension accepts any non-empty set of known source ids as lanes', () => {
  assert.deepEqual(parseFlightLanes(JSON.stringify({version: 1, lanes: {delta: 40002}})), {version: 1, lanes: {delta: 40002}});
  assert.equal(parseFlightLanes(JSON.stringify({version: 1, lanes: {}})), undefined, 'no lanes');
  assert.equal(parseFlightLanes(JSON.stringify({version: 1, lanes: {unknown: 40001}})), undefined, 'an unknown source id');
});
