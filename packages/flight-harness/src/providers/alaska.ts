import {routedSession} from './routed-session.js';
// Alaska runs in the everyday Chrome through the flight extension, on the same
// routed session and search path as Delta and United.
export const alaskaSession=routedSession('alaska');
export {searchAlaska} from './alaska-search.js';
