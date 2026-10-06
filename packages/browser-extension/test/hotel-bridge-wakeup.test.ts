import test from 'node:test';
import assert from 'node:assert/strict';
import {hotelBridgeConfigureType,hotelBridgeWakeType,shouldWakeHotelBridge,validHotelBridgeConfigure,validHotelBridgeWake} from '../src/hotel/bridge-wakeup-protocol.js';

test('hotel bridge wake messages and fixed localhost configuration are exact',()=>{
 assert.equal(validHotelBridgeWake({type:hotelBridgeWakeType}),true);
 assert.equal(validHotelBridgeWake({type:hotelBridgeWakeType,extra:true}),false);
 assert.equal(validHotelBridgeConfigure({type:hotelBridgeConfigureType,address:'ws://127.0.0.1:3119/browser'}),true);
 for(const address of ['wss://127.0.0.1:3119/browser','ws://localhost:3119/browser','ws://127.0.0.1:3119/other','ws://127.0.0.1:3119/browser?secret=x'])assert.equal(validHotelBridgeConfigure({type:hotelBridgeConfigureType,address}),false);
});

test('the hidden watcher wakes once per unavailable-to-available transition',()=>{
 assert.equal(shouldWakeHotelBridge(false,false),false);
 assert.equal(shouldWakeHotelBridge(false,true),true);
 assert.equal(shouldWakeHotelBridge(true,true),false);
 assert.equal(shouldWakeHotelBridge(true,false),false);
});
