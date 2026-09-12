import {deltaDomProducts} from '../../browser-extension/src/delta-dom-search-protocol.js';
import type {SourceName} from './sources.js';
import {unitedProducts} from '../../browser-extension/src/united-search-protocol.js';
export {unitedProducts};
export function validOutboundFare(source:SourceName,value:unknown):value is string {
 if(typeof value!=='string')return false;
 return source==='delta'?Object.hasOwn(deltaDomProducts,value):source==='united'?Object.hasOwn(unitedProducts,value):source==='alaska'&&['Saver','Main','Premium','First'].includes(value);
}
