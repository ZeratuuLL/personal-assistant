// Stand-in for the Keychain accessor process in chain B (A1 node LC).
// The real accessor client starts this in the accessor's place. It reads no
// Keychain item, starts no worker and no browser. It speaks only the accessor's
// output protocol (`verification-ready`, then one result line and an exit status)
// and, like the signed worker, can leave a recovery record in the profile folder.
//
// It has no clock of its own: the test tells it what to do, and when, over a
// loopback control connection, so the simulated time of the test decides it.
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

const config=JSON.parse(fs.readFileSync(path.join(process.env.HOME,'accessor-stand-in.json'),'utf8'));
const control=net.connect(config.port,'127.0.0.1');
const say=message=>{if(!control.destroyed)control.write(JSON.stringify(message)+'\n');};
const leave=code=>process.stdout.write('',()=>control.end(()=>process.exit(code)));
function act(command){
 if(command.record){
  // Atomic, private, as the worker writes it.
  const temporary=command.record.file+'.stand-in';
  fs.writeFileSync(temporary,command.record.content,{mode:0o600});fs.renameSync(temporary,command.record.file);
 }
 if(command.stdout)process.stdout.write(command.stdout);
 // A note on standard error: the only other thing the accessor may write while it
 // waits. The client does not read it.
 if(command.note)process.stderr.write(command.note,()=>say({noted:true}));
 if(Number.isInteger(command.exit))leave(command.exit);
}
let buffer='';
control.on('connect',()=>say({hello:{pid:process.pid,argv:process.argv.slice(2)}}));
control.on('data',chunk=>{
 buffer+=chunk;
 for(let end=buffer.indexOf('\n');end>=0;end=buffer.indexOf('\n')){const line=buffer.slice(0,end);buffer=buffer.slice(end+1);act(JSON.parse(line));}
});
// Never outlive the test that started it.
control.on('error',()=>process.exit(70));
control.on('close',()=>process.exit(70));
setTimeout(()=>process.exit(71),30000);
// The accessor answers a termination with `cancelled` once its worker is gone.
// `ignore` models an accessor that is still busy when the client's patience ends.
for(const signal of ['SIGTERM','SIGINT'])process.on(signal,()=>{
 say({signal});
 if(config.onTerminate==='ignore')return;
 process.stdout.write('cancelled\n',()=>control.end(()=>process.exit(13)));
});
