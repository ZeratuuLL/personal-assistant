export async function hotelAccountProof(salt:string,identity:string){
 const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(salt+'\0'+identity));
 return {salt,identityDigest:[...new Uint8Array(digest)].map(value=>value.toString(16).padStart(2,'0')).join('')};
}
