// The airline lanes a device installs, one configured local port each (flight-lanes.json).
// The extension takes lane ids as opaque source ids; this list is the local side's choice.
export const flightLaneSources = ['alaska', 'delta', 'united'] as const;
export type FlightLaneSource = typeof flightLaneSources[number];
