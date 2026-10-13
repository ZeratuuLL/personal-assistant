/** Facade (C1b-3/C1b-4): the legacy module path and export. It re-exports the
 * generated all-provider document dispatcher itself (generate-hotel-primitives.mjs,
 * document kind): document-core.ts composed with document/{hilton,ihg,marriott}.ts,
 * selecting exactly one provider by exact registered `request.origin`. The export
 * is therefore the same self-contained function text the executor injects, and
 * serializes alone (map 3.5/6.4). Types come from the core. Nothing may import this
 * facade at runtime in the worker: the generated module defines the packaged global. */
export {hotelDocumentPrimitive} from './generated/injections.mjs';
export type {DocumentRequest, DocumentReply} from './document-core.js';
