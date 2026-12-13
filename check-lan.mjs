import {interfaces,gateway,path} from './gateway.js'
import http from 'node:http';import https from 'node:https';import {randomBytes} from 'node:crypto';import assert from 'node:assert/strict';import {once} from 'node:events'
const peer={dispose(){}};let g;const mock=http.createServer((q,r)=>{r.writeHead(g.authenticate(q)===peer?200:401).end('test')});mock.listen(0,'127.0.0.1');await once(mock,'listening');const ip=interfaces()[0].ip,port=15473,password=randomBytes(32).toString('hex');
try{await assert.rejects(gateway('http://127.0.0.1:'+mock.address().port,{ip,port,password:'12345'},()=>peer),{message:'input'})
g=await gateway('http://127.0.0.1:'+mock.address().port,{ip,port,password:'123456'},()=>peer);await g.stop();g=null
g=await gateway('http://127.0.0.1:'+mock.address().port,{ip,port,password},()=>peer)
const req=(p,pass,cookie='',origin=g.origin)=>new Promise((ok,no)=>{const r=https.request(g.origin+p,{method:pass?'POST':'GET',agent:false,rejectUnauthorized:false,headers:{cookie,origin}},s=>{s.resume();ok([s.statusCode,s.headers['set-cookie']?.[0]?.split(';')[0]])});r.on('error',no);r.end(pass?'password='+pass:'')})
assert.equal((await req('/'))[0],401);assert.equal((await req('/_lan_login','wrong'))[0],401);assert.equal((await req('/_lan_login',password,'','https://other.invalid'))[0],403);const [status,cookie]=await req('/_lan_login',password);assert.equal(status,303);assert.ok(cookie);assert.equal((await req('/',null,cookie))[0],200);assert.equal((await req(path,null,cookie))[0],403);await g.stop();await assert.rejects(req('/'),{code:'ECONNREFUSED'});g=null;console.log('HTTPS, password, cookie, owner routing, origin, stop PASS')
}finally{await g?.stop();mock.close()}
