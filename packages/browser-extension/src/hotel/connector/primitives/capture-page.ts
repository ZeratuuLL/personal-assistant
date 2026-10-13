import {origins, providers} from '../policy-schema.js';
import {captureHotelCore, type CaptureProvider, type CaptureReply, type CaptureRequest} from './capture-core.js';
import {hiltonCapture} from './capture/hilton.js';
import {ihgCapture} from './capture/ihg.js';
import {marriottCapture} from './capture/marriott.js';

export type {CaptureRequest, CaptureReply, PricingCacheSelection} from './capture-core.js';

const captureProviders: Readonly<Record<typeof providers[number], CaptureProvider>> = {hilton: hiltonCapture, ihg: ihgCapture, marriott: marriottCapture};

/** Facade (C1b-4): the legacy module path and export. Same semantics as the
 * generated all-provider dispatcher the executor injects: exactly one
 * provider's hooks, selected by exact registered `request.origin`; an unknown
 * origin is refused. This in-realm function is NOT serializable alone (it
 * closes over its imports): page code only ever receives the generated
 * dispatcher (generate-hotel-primitives.mjs, capture kind). */
export function captureHotelRead(request: CaptureRequest): Promise<CaptureReply> {
    const provider = providers.find(p => origins[p] === request.origin);
    return captureHotelCore(request, provider ? captureProviders[provider] : null, captureHotelRead);
}
