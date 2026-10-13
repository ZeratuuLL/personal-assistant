import {origins, providers} from '../policy-schema.js';
import {hotelDocumentCore, type DocumentProvider, type DocumentReply, type DocumentRequest} from './document-core.js';
import {hiltonDocument} from './document/hilton.js';
import {ihgDocument} from './document/ihg.js';
import {marriottDocument} from './document/marriott.js';

export type {DocumentRequest, DocumentReply} from './document-core.js';

const documentProviders: Readonly<Record<typeof providers[number], DocumentProvider>> = {hilton: hiltonDocument, ihg: ihgDocument, marriott: marriottDocument};

/** Facade (C1b-3): the legacy module path and export. Same semantics as the
 * generated all-provider dispatcher the executor injects: exactly one
 * provider's hooks, selected by exact registered `request.origin`; an unknown
 * origin keeps check()'s refusal. This in-realm function is NOT serializable
 * alone (it closes over its imports): page code only ever receives the
 * generated dispatcher (generate-hotel-primitives.mjs, document kind). */
export function hotelDocumentPrimitive(request: DocumentRequest, afterFocus = false): DocumentReply {
    const provider = providers.find(p => origins[p] === request.origin);
    return hotelDocumentCore(request, afterFocus, provider ? documentProviders[provider] : null, hotelDocumentPrimitive);
}
