import http from 'http';import fs from 'fs';import c from 'crypto';
const {privateKey,publicKey}=c.generateKeyPairSync('ec',{namedCurve:'P-256'});const j=publicKey.export({format:'jwk'});const pub=Buffer.concat([Buffer.from([4]),Buffer.from(j.x,'base64url'),Buffer.from(j.y,'base64url')]).toString('base64url');let sub=null;
const b=o=>Buffer.from(JSON.stringify(o)).toString('base64url');
http.createServer(async(q,r)=>{if(q.url==='/key')return r.end(pub);
 if(q.url==='/sub'){let s='';for await(const x of q)s+=x;try{sub=JSON.parse(s)}catch{console.log('ERR',s)};console.log('sub',sub&&new URL(sub.endpoint).host);return r.end('ok')}
 if(q.url.startsWith('/send')){if(!sub)return r.end('no sub');const h=b({typ:'JWT',alg:'ES256'})+'.'+b({aud:new URL(sub.endpoint).origin,exp:Math.floor(Date.now()/1e3)+3600,sub:'mailto:test@example.com'});const t=h+'.'+c.sign('sha256',Buffer.from(h),{key:privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url');
  const x=await fetch(sub.endpoint,{method:'POST',headers:{TTL:'3600',Urgency:q.url.split('u=')[1]||'high',Authorization:`vapid t=${t}, k=${pub}`}});return r.end('fcm '+x.status)}
 const f=q.url==='/sw.js'?'sw.js':'index.html';r.writeHead(200,{'content-type':f==='sw.js'?'text/javascript':'text/html'});r.end(fs.readFileSync('site/'+f))}).listen(8124,'127.0.0.1');setTimeout(()=>process.exit(),25*6e4);
