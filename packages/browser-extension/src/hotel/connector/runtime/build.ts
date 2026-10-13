/** The embedded self-digest (artifact-digest S4). Source keeps the zero
 * placeholder; build-hotel.mjs computes the artifact digest D over the
 * placeholder form and substitutes D for this one literal in worker.js. The
 * installer refuses the placeholder itself. Imported only by the worker entry. */
export const connectorBuild = '0000000000000000000000000000000000000000000000000000000000000000';
