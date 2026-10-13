/** Facade (C1b-4): the legacy module path and export. It re-exports the
 * generated all-provider capture dispatcher itself (generate-hotel-primitives.mjs,
 * capture kind): capture-core.ts composed with capture/{hilton,ihg,marriott}.ts,
 * selecting exactly one provider by exact registered `request.origin`. The export
 * is therefore the same self-contained function text the executor injects, and
 * serializes alone (map 3.5/6.4). Types come from the core. */
export {captureHotelRead} from './generated/injections.mjs';
export type {CaptureRequest, CaptureReply, PricingCacheSelection} from './capture-core.js';
