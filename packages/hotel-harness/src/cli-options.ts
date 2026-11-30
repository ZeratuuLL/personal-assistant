/** The `npm run hotel` option table for `node:util` parseArgs, without side effects so other tools can import it (importing `cli.ts` runs the command). */
export const cliOptions = {
  currency:{type:'string'},payments:{type:'string'},'max-distance':{type:'string'},'distance-unit':{type:'string'},'arrival-from':{type:'string'},'arrival-through':{type:'string'},nights:{type:'string'},'weekdays-only':{type:'boolean'},
  destination: {type:'string'}, 'check-in':{type:'string'}, 'check-out':{type:'string'}, adults:{type:'string'}, name:{type:'string'}, brand:{type:'string'}, refresh:{type:'boolean'}, json:{type:'boolean'},
  source: {type: 'string',multiple:true}, profile: {type: 'string',multiple:true}, help: {type: 'boolean'}, 'verify-access':{type:'boolean'}, debug:{type:'boolean'}, 'debug-dir':{type:'string'},
  query:{type:'string'},hotels:{type:'string'},rooms:{type:'string'},'page-timeout':{type:'string'},
} as const;
