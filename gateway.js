import {randomBytes,scrypt,timingSafeEqual,X509Certificate} from 'node:crypto'
import {promisify} from 'node:util'
import {execFile} from 'node:child_process'
import https from 'node:https'
import http from 'node:http'
import os from 'node:os'
import net from 'node:net'
const derive=promisify(scrypt),run=promisify(execFile)
const secret=()=>randomBytes(32).toString('hex')
export const path='/_lan_simple_control'
export function interfaces(){return Object.entries(os.networkInterfaces()).flatMap(([name,list])=>list.filter(a=>a.family==='IPv4'&&!a.internal&&/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.address)).map(a=>({ip:a.address,mask:a.netmask,name}))).sort((a,b)=>Number(/vmware|virtual|vethernet/i.test(a.name))-Number(/vmware|virtual|vethernet/i.test(b.name)))}
async function certificate(ip){
  const {stdout}=await run('C:\\Program Files\\Git\\usr\\bin\\openssl.exe',['req','-x509','-newkey','ec','-pkeyopt','ec_paramgen_curve:prime256v1','-nodes','-days','7','-subj','/CN='+ip,'-addext','subjectAltName=IP:'+ip,'-addext','basicConstraints=critical,CA:FALSE','-keyout','-','-out','-'],{windowsHide:true,timeout:8000})
  const key=stdout.match(/-----BEGIN PRIVATE KEY-----[\s\S]*?-----END PRIVATE KEY-----/)?.[0],cert=stdout.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/)?.[0]
  if(!key||!cert)throw Error('certificate');return {key,cert}
}
const form=msg=>`<!DOCTYPE html><html lang="zh"><meta name="viewport" content="width=device-width,initial-scale=1"><meta charset="utf-8"><title>局域网登录</title><style>body{font:16px system-ui;background:#eef3fa;color:#14213e;margin:0}form{max-width:340px;margin:14vh auto;padding:28px;background:white;border-radius:20px}input,button{width:100%;font:inherit;padding:14px;box-sizing:border-box;border-radius:10px;border:1px solid #adbacf}button{background:#2357c7;color:white;border:0;margin-top:18px}p{color:#536179;font-size:14px}</style><form method="post" action="/_lan_login"><h2>连接电脑上的 DSH</h2><p>${msg}</p><input type="password" aria-label="访问密码" name="password" placeholder="访问密码" required maxlength="128" autocomplete="current-password"><button>登录</button></form></html>`
export async function body(req){let bytes=0,chunks=[];for await(const c of req){bytes+=c.length;if(bytes>2048)throw Error('body');chunks.push(c)}return Buffer.concat(chunks).toString()}
export async function gateway(target,{ip,port,password},createPeer,saved){
  const nic=interfaces().find(a=>a.ip===ip),local=new URL(target)
  const reuse=password===''&&saved&&/^[\da-f]{32}$/.test(saved.salt)&&/^[\da-f]{64}$/.test(saved.hash)
  if(!nic||local.hostname!=='127.0.0.1'||local.protocol!=='http:'||!Number.isInteger(port)||port<1024||port>65535||typeof password!=='string'||(!reuse&&password.trim().length<10)||password.length>128)throw Error('input')
  const origin=`https://${ip}:${port}`,tls=await certificate(ip),salt=reuse?Buffer.from(saved.salt,'hex'):randomBytes(16),hash=reuse?Buffer.from(saved.hash,'hex'):await derive(password,salt,32);password=null
  const subnet=a=>a.split('.').map((v,i)=>v&nic.mask.split('.')[i]).join('.')
  const sockets=new Set(),sessions=new Map(),proof=secret();let attempts=[],closed=false,peer
  function allowed(req,ws){const h=req.headers,a=req.socket.remoteAddress
    if(closed||!net.isIPv4(a)||subnet(a)!==subnet(ip)||h.host!==`${ip}:${port}`||!/^\/(?![\/\\])/.test(req.url)||req.url.includes('\\'))return false
    if(h.origin!==undefined&&h.origin!==origin||h['sec-fetch-site']==='cross-site')return false
    if((ws||!['GET','HEAD'].includes(req.method))&&h.origin!==origin)return false
    if(ws&&(req.method!=='GET'||h.upgrade?.toLowerCase()!=='websocket'))return false
    try{const u=new URL(req.url,origin);return u.origin===origin&&!decodeURIComponent(u.pathname).startsWith(path)&&!u.searchParams.has('token')}catch{return false}
  }
  function authorized(req){const id=req.headers.cookie?.match(/(?:^|;\s*)__Host-lanid=([a-f0-9]{64})(?:;|$)/)?.[1];const entry=sessions.get(id);return !!entry&&entry.ip===req.socket.remoteAddress&&entry.until>Date.now()}
  function proxy(req,ws){const headers={host:local.host,connection:ws?'Upgrade':'close','x-local-lan-proof':proof};for(const [k,v] of Object.entries(req.headers))if(/^(accept.*|content-type|content-length|range|if-.*|user-agent|sec-websocket-.*|sec-fetch-.*|cache-control|x-requested-with)$/i.test(k))headers[k]=v
    if(req.headers.origin)headers.origin=local.origin;if(ws)headers.upgrade='websocket'
    return http.request({hostname:'127.0.0.1',port:local.port,path:req.url,method:req.method,headers,agent:false})}
  const server=https.createServer({...tls,minVersion:'TLSv1.2'},(req,res)=>{handle(req,res).catch(()=>{if(!res.headersSent)res.writeHead(400);res.end()})})
  async function handle(req,res){
    if(!allowed(req,false)){res.writeHead(403).end();return}
    function page(status,msg){res.writeHead(status,{'content-type':'text/html; charset=utf-8','cache-control':'no-store','content-security-policy':"default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'"});res.end(form(msg))}
    if(req.url==='/_lan_login'&&req.method==='POST'){
      attempts=attempts.filter(t=>Date.now()-t<60000);if(attempts.length>=6)return page(429,'尝试次数过多，请一分钟后重试。');attempts.push(Date.now())
      const input=new URLSearchParams(await body(req)).get('password')||''
      if(!timingSafeEqual(hash,await derive(input,salt,32))||closed)return page(401,'密码不正确，请重新输入。')
      peer??=createPeer();const id=secret();sessions.set(id,{ip:req.socket.remoteAddress,until:Date.now()+8*3600000});if(sessions.size>16)sessions.delete(sessions.keys().next().value)
      res.writeHead(303,{'Set-Cookie':`__Host-lanid=${id}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=28800`,Location:'/','Cache-Control':'no-store'});res.end();return
    }
    if(!authorized(req))return page(401,'输入电脑上设置的局域网访问密码。')
    const up=proxy(req,false);up.on('response',r=>{const h={...r.headers};delete h['set-cookie'];delete h.connection;delete h['x-local-lan-proof'];if(h.location?.startsWith(target+'/'))h.location=origin+h.location.slice(target.length);res.writeHead(r.statusCode,h);r.on('error',()=>res.destroy());r.pipe(res)});up.on('error',()=>{if(!res.headersSent)res.writeHead(502);res.end()});res.on('close',()=>up.destroy());req.pipe(up)
  }
  server.on('upgrade',(req,sock,head)=>{
    if(!allowed(req,true)||!authorized(req)){sock.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');return}
    const up=proxy(req,true);up.on('error',()=>sock.destroy());up.on('response',r=>{r.destroy();sock.destroy()});sock.on('close',()=>up.destroy())
    up.on('upgrade',(r,remote,extra)=>{if(sock.destroyed){remote.destroy();return}remote.on('error',()=>sock.destroy());remote.on('close',()=>sock.destroy());sock.on('close',()=>remote.destroy());sock.write('HTTP/1.1 101 Switching Protocols\r\n'+Object.entries(r.headers).filter(([k])=>/^(upgrade|connection|sec-websocket-.*)$/i.test(k)).map(([k,v])=>k+': '+v+'\r\n').join('')+'\r\n');if(extra.length)sock.write(extra);if(head.length)remote.write(head);remote.pipe(sock);sock.pipe(remote)});up.end()
  })
  server.on('connection',s=>{sockets.add(s);s.on('error',()=>s.destroy());s.on('close',()=>sockets.delete(s))})
  await new Promise((ok,no)=>{server.once('error',no);server.listen({host:ip,port,exclusive:true},ok)})
  return {origin,verifier:{salt:salt.toString('hex'),hash:hash.toString('hex')},fingerprint:new X509Certificate(tls.cert).fingerprint256,authenticate(r){const h=r.headers;if(!closed&&peer&&(h.get?.('x-local-lan-proof')??h['x-local-lan-proof'])===proof)return peer},stop(){closed=true;server.close();for(const s of sockets)s.destroy();sessions.clear();hash.fill(0);return peer?.dispose()}}
}
