import {gateway,interfaces,path,body} from './gateway.js'
import qr from './qrcode.mjs'
import {randomBytes} from 'node:crypto'
import {mkdirSync,readFileSync,writeFileSync,renameSync} from 'node:fs'
import {join} from 'node:path'
import {homedir} from 'node:os'

export const inject=['webServer','connection','connection.authentication']

function writeAtomic(dir,file,obj){
  mkdirSync(dir,{recursive:true,mode:0o700})
  const tmp=file+'.'+randomBytes(8).toString('hex')
  writeFileSync(tmp,JSON.stringify(obj),{mode:0o600,flag:'wx'})
  renameSync(tmp,file)
}

export function apply(ctx){
  const panelKey=randomBytes(32).toString('hex')
  const base=process.platform==='darwin'?join(homedir(),'Library','Application Support'):process.env.LOCALAPPDATA||join(homedir(),'AppData','Local')
  const dir=join(base,'DSH-LanSimple')
  const file=join(dir,'verifier.json')
  const configFile=join(dir,'config.json')

  let saved
  try{
    const v=JSON.parse(readFileSync(file,'utf8'))
    if(/^[\da-f]{32}$/.test(v.salt)&&/^[\da-f]{64}$/.test(v.hash))saved=v
  }catch{}

  let cfg={autoStart:false,ip:'',port:14040}
  try{
    const c=JSON.parse(readFileSync(configFile,'utf8'))
    cfg={
      autoStart:c?.autoStart===true,
      ip:typeof c?.ip==='string'?c.ip:'',
      port:Number.isInteger(c?.port)&&c.port>=1024&&c.port<=65535?c.port:14040,
    }
  }catch{}

  const saveConfig=(next)=>{
    cfg={
      autoStart:next.autoStart===true,
      ip:typeof next.ip==='string'?next.ip:cfg.ip,
      port:Number.isInteger(next.port)&&next.port>=1024&&next.port<=65535?next.port:cfg.port,
    }
    try{writeAtomic(dir,configFile,cfg);return true}catch{return false}
  }

  let active,busy=false,disposed=false,timer,code='',autoStartTimer
  const stop=()=>{clearTimeout(timer);const old=active;active=undefined;code='';return old?.stop()}

  async function startGateway(c){
    const origin=ctx.webServer.getOrigin()
    const server=await gateway(origin,c,()=>ctx.connection.createPeer({principal:{kind:'owner'}}),saved)
    if(disposed){await server.stop();return 'closed'}
    if(c.password){
      try{writeAtomic(dir,file,server.verifier);saved=server.verifier}
      catch{await server.stop();return 'storage'}
    }
    saveConfig({autoStart:cfg.autoStart,ip:c.ip,port:c.port})
    active=server
    timer=setTimeout(()=>stop(),8*3600000)
    timer.unref?.()
    const q=qr(0,'M')
    q.addData(active.origin+'/')
    q.make()
    code=q.createDataURL(5,20)
    return ''
  }

  async function tryAutoStart(attempt=0){
    if(disposed||active||!cfg.autoStart||!saved)return
    let origin
    try{origin=ctx.webServer.getOrigin()}catch{
      if(attempt<10&&!disposed){
        autoStartTimer=setTimeout(()=>{tryAutoStart(attempt+1)},500)
        autoStartTimer.unref?.()
      }
      return
    }
    if(!origin||busy)return
    const list=interfaces()
    const ip=list.some(a=>a.ip===cfg.ip)?cfg.ip:list[0]?.ip
    if(!ip)return
    busy=true
    try{
      await startGateway({ip,port:cfg.port,password:''})
    }catch(e){
      await stop()
      ctx.logger?.('dsh-web-connect')?.warn?.(`autoStart failed: ${String(e?.message||e)}`)
    }finally{
      busy=false
    }
  }

  ctx.connection.authentication.register({authenticate:r=>active?.authenticate(r)})
  ctx.effect(()=>{
    const off=ctx.webServer.register({kind:'exact',path,auth:'required',async handler(req,res,peer){
      const origin=ctx.webServer.getOrigin(),h=req.headers
      res.setHeader('Content-Type','application/json');res.setHeader('Cache-Control','no-store')
      const send=(error='')=>res.end(JSON.stringify({
        panelKey,
        hasPassword:!!saved,
        autoStart:!!cfg.autoStart,
        savedIp:cfg.ip,
        savedPort:cfg.port,
        list:interfaces(),
        url:active?.origin,
        fingerprint:active?.fingerprint,
        code,
        error,
      }))
      const deny=reason=>{res.writeHead(403);res.end(JSON.stringify({reason}))}
      if(peer?.principal?.kind!=='owner')return deny('owner')
      if(!['127.0.0.1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress)||h['x-local-lan-proof'])return deny('local')
      if(h.host!==new URL(origin).host)return deny('host')
      if(h['x-lan-panel']!=='1')return deny('panel')
      if((h.origin!==undefined&&h.origin!==origin)||(h['sec-fetch-site']!==undefined&&h['sec-fetch-site']!=='same-origin'))return deny('origin')
      if(req.method==='GET')return send()
      // Desktop's forwardWebRequest strips Origin and Sec-Fetch-Site. Bind mutations
      // to an authenticated panel read, never to the mere absence of Origin.
      if(req.method!=='POST'||h['x-lan-panel-key']!==panelKey||h['content-type']!=='application/json')return deny('session')
      if(busy)return send('busy');busy=true
      try{
        const c=JSON.parse(await body(req))
        if(c.action==='config'){
          const ok=saveConfig({autoStart:c.autoStart===true,ip:typeof c.ip==='string'&&c.ip?c.ip:cfg.ip,port:Number(c.port)})
          return send(ok?'':'storage')
        }
        if(c.action==='stop'){await stop();return send()}
        if(c.action!=='start'||active||disposed)return send('busy')
        const err=await startGateway(c)
        send(err)
      }catch(e){
        await stop()
        send(e.code==='EADDRINUSE'?'port':e.message==='input'?'input':/^E[A-Z0-9_]+$/.test(e.code||'')?e.code:'failed')
      }finally{busy=false}
    }})

    if(cfg.autoStart&&saved){
      autoStartTimer=setTimeout(()=>{tryAutoStart(0)},200)
      autoStartTimer.unref?.()
    }

    return ()=>{
      disposed=true
      clearTimeout(autoStartTimer)
      off()
      return stop()
    }
  })
}
