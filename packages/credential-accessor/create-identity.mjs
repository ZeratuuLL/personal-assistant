// Agent-run one-time local signing setup. No system trust-root changes.
// The private signing key exists briefly in owner-only scratch space, is imported
// into the user's login Keychain, and is never printed or kept in the repository.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {fileURLToPath} from 'node:url';
const root=path.join(os.homedir(),'Library','Application Support','Personal Assistant');
const signingRoot=path.join(root,'signing');
const record=path.join(signingRoot,'signing-identity.json');
const legacyRecord=path.join(root,'signing-identity.json');
const name='Personal Assistant Local Code Signing';
let stage='validation';
const fail=category=>{const error=new Error();error.category=category;throw error;};
const run=(file,args,input)=>{stage=path.basename(file)+'-'+(args[0]??'import');return execFileSync(file,args,{input,stdio:[input===undefined?'ignore':'pipe','pipe','pipe'],encoding:'utf8',env:{PATH:'/usr/bin:/bin',HOME:os.homedir(),LANG:'en_US.UTF-8'}});};
function fingerprint(pem){
  const value=execFileSync('/usr/bin/openssl',['x509','-noout','-fingerprint','-sha1'],{input:pem,encoding:'utf8',stdio:['pipe','pipe','pipe']}).trim().split('=').at(-1)?.replaceAll(':','');
  if(!value||!/^[A-F0-9]{40}$/.test(value))throw Error();
  return value;
}
function readMetadata(file){
  const stat=fs.lstatSync(file,{throwIfNoEntry:false});
  if(!stat)return undefined;
  if(!stat.isFile()||stat.isSymbolicLink()||stat.uid!==process.getuid())throw Error();
  const metadata=JSON.parse(fs.readFileSync(file,'utf8'));
  if(metadata.version!==1||metadata.name!==name||!/^[A-F0-9]{40}$/.test(metadata.fingerprint))throw Error();
  return metadata;
}
let scratch;
try {
  if(process.platform!=='darwin'||process.argv.length!==2)throw Error();
  const stat=fs.lstatSync(root,{throwIfNoEntry:false});
  if(stat&&(!stat.isDirectory()||stat.isSymbolicLink()||stat.uid!==process.getuid()))throw Error();
  fs.mkdirSync(root,{recursive:true,mode:0o700});fs.chmodSync(root,0o700);
  const signingStat=fs.lstatSync(signingRoot,{throwIfNoEntry:false});
  if(signingStat&&(!signingStat.isDirectory()||signingStat.isSymbolicLink()||signingStat.uid!==process.getuid()))throw Error();
  fs.mkdirSync(signingRoot,{recursive:true,mode:0o700});fs.chmodSync(signingRoot,0o700);
  let metadata=readMetadata(record);
  const legacyMetadata=readMetadata(legacyRecord);
  if(metadata&&legacyMetadata&&(metadata.version!==legacyMetadata.version||metadata.name!==legacyMetadata.name||metadata.fingerprint!==legacyMetadata.fingerprint))fail('signing-metadata-conflict');
  let copyLegacyMetadata=false;
  if(!metadata&&legacyMetadata){
    metadata=legacyMetadata;
    copyLegacyMetadata=true;
  }
  if(metadata){
    let pem;
    try{pem=run('/usr/bin/security',['find-certificate','-c',name,'-p']);}catch(error){if(error.status===44)fail('certificate-missing');throw error;}
    if(fingerprint(pem)!==metadata.fingerprint)fail('certificate-mismatch');
    if(copyLegacyMetadata)fs.writeFileSync(record,JSON.stringify(legacyMetadata,null,2)+'\n',{mode:0o600,flag:'wx'});
    console.log('Local signing identity already configured.');
  }else {
    let pem='';
    try{pem=run('/usr/bin/security',['find-certificate','-c',name,'-p']);}catch(error){if(error.status!==44)throw Error();}
    if(!pem){
      scratch=fs.mkdtempSync(path.join(os.tmpdir(),'pa-signing-'));
      fs.chmodSync(scratch,0o700);
      const key=path.join(scratch,'key.pem'),cert=path.join(scratch,'certificate.pem'),p12=path.join(scratch,'identity.p12');
      const config=path.join(scratch,'openssl.cnf');
      fs.writeFileSync(config,'[req]\nprompt=no\ndistinguished_name=dn\nx509_extensions=code_signing\n[dn]\nCN='+name+'\n[code_signing]\nbasicConstraints=critical,CA:false\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=critical,codeSigning\n',{mode:0o600});
      run('/usr/bin/openssl',['req','-new','-newkey','rsa:3072','-nodes','-x509','-days','3650','-config',config,'-keyout',key,'-out',cert]);
      fs.chmodSync(key,0o600);
      const password=randomBytes(24).toString('base64url');
      run('/usr/bin/openssl',['pkcs12','-export','-inkey',key,'-in',cert,'-name',name,'-out',p12,'-passout','stdin'],password+'\n');
      fs.chmodSync(p12,0o600);
      // The native importer scopes the signing key to codesign. Its temporary
      // passphrase never appears in argv, environment, logs or repo files.
      const importer=path.join(scratch,'import-signing');
      run('/usr/bin/xcrun',['swiftc','-O','-suppress-warnings','-swift-version','5','-framework','Security',fileURLToPath(new URL('ImportSigningIdentity.swift',import.meta.url)),'-o',importer]);
      if(run(importer,[],JSON.stringify({file:p12,password}))!=='imported\n')throw Error();
      pem=fs.readFileSync(cert,'utf8');
    }
    fs.writeFileSync(record,JSON.stringify({version:1,name,fingerprint:fingerprint(pem)},null,2)+'\n',{mode:0o600,flag:'wx'});
    console.log('Local signing identity configured. No system trust settings were changed.');
  }
}catch(error){
  const details=String(error.stderr??'');
  const reasons=[['pkcs12-password-verification-failed',/MAC verification failed|wrong password/i],['no-default-keychain',/default keychain|keychain could not be found/i],['interaction-required',/interaction is not allowed|interaction not allowed/i],['duplicate-item',/already exists/i],['unrecognized-format',/unknown format|unable to decode|Unknown import format/i],['authorization-denied',/authorization|denied/i]];
  const reason=error.category??reasons.find(([,pattern])=>pattern.test(details))?.[0]??'unclassified';
  console.error('Signing setup category: '+reason+'.');
  console.error("Signing setup stage: "+stage+"; status: "+(Number.isInteger(error.status)?error.status:"local-validation")+".");
  console.error('Local signing setup could not complete. Existing identities were preserved; no raw Keychain output was printed.');
  process.exitCode=1;
}finally{if(scratch)fs.rmSync(scratch,{recursive:true,force:true});}
