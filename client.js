window.__ModuleLoader__.load({id:'dsh-lan-bridge',factory:require=>{
  const {createElement:h,useState,useEffect,useRef}=require('react')
  const border='1px solid var(--dsw-alias-border-l2)',box={border,borderRadius:9,color:'inherit',background:'transparent',padding:'9px 12px',font:'inherit',minWidth:0},row={display:'flex',gap:10,alignItems:'center',flexWrap:'wrap'}
  function Panel(){
    const [info,set]=useState(null),[ip,choose]=useState(''),[port,number]=useState('14040'),[msg,note]=useState(''),[busy,wait]=useState(false),pwd=useRef(null)
    const cn=!document.documentElement.lang||document.documentElement.lang.startsWith('zh'),t=(a,b)=>cn?a:b
    async function request(action){
      if(busy)return
      const data={action,ip,port:Number(port)}
      if(action==='start'){data.password=pwd.current.value;if((!info.hasPassword||data.password!=='')&&data.password.trim().length<10)return note(t('请设置至少 10 个字符的独立密码。','Use at least 10 characters.'));pwd.current.value=''}
      note('');wait(true)
      try{const r=await fetch('/_lan_simple_control',{method:action?'POST':'GET',credentials:'same-origin',mode:'same-origin',cache:'no-store',redirect:'error',headers:{'X-Lan-Panel':'1',...(action?{'Content-Type':'application/json','X-Lan-Panel-Key':info.panelKey}:{})},body:action?JSON.stringify(data):undefined,signal:AbortSignal.timeout(12000)})
        if(!r.ok){const detail=await r.json().catch(()=>({}));throw Error(`${action||'status'} ${r.status} / ${detail.reason||'DSH'}`)}const v=await r.json();set(v);if(!v.list.some(a=>a.ip===ip))choose(v.list[0]?.ip||'')
        if(v.error)note(({storage:t('密码保存失败，未开启访问。','Could not save password. Access is off.'),port:t('端口已占用，请更换。','Port in use.'),input:t('检查网卡、端口和密码。','Check your inputs.'),busy:t('操作中，请刷新。','Refresh to check.'),EADDRNOTAVAIL:t('网卡地址已改变，请刷新后重新选择。','Refresh and select the adapter again.')})[v.error]||t('启动失败，错误代码：','Start failed: ')+v.error)
      }catch(e){set(null);note(t('状态未知，访问可能仍在运行，请刷新确认。','Unknown status. Refresh. ')+e.message)}finally{wait(false)}
    }
    useEffect(()=>{request()},[])
    function button(label,fn){return h('button',{type:'button',disabled:busy,onClick:fn,style:{...box,cursor:'pointer',fontWeight:550}},label)}
    return h('section',{style:{display:'grid',gap:16,fontSize:14,lineHeight:1.6,maxWidth:620}},
      h('h2',{style:{margin:0,fontSize:20}},t('局域网访问','LAN access')),
      h('div',null,t('仅在可信网络使用。登录后可完整操作此电脑上的 DSH。关闭、退出 DSH 或满 8 小时后断开。','Trusted networks only. Login grants full DSH access. Stops on exit or after 8 hours.')),
      info&&h('div',{style:{display:'grid',gap:14,padding:18,border,borderRadius:14}},info.url?h('div',{style:{display:'grid',gap:12}},h('strong',null,t('已开启 · 手机连接同一 Wi-Fi，扫码或打开地址后核对证书，再输入访问密码','Ready · Scan on your phone')),h('img',{src:info.code,alt:t('局域网地址二维码','LAN QR code'),width:170,height:170}),h('div',{style:row},h('code',{style:{userSelect:'all'}},info.url+'/'),button(t('复制地址','Copy URL'),async()=>{try{await navigator.clipboard.writeText(info.url+'/');note(t('已复制，不含密码。','Copied without password.'))}catch{note(t('请手动复制地址。','Copy manually.'))}})),h('div',null,t('自签名 HTTPS 证书。手机首次访问请核对 SHA-256 指纹，不一致时不要输入密码。','Self-signed certificate. Verify the SHA-256 fingerprint before entering the password.')),h('code',{style:{fontSize:12,overflowWrap:'anywhere',userSelect:'all'}},info.fingerprint),button(t('关闭并断开所有设备','Stop and disconnect'),()=>request('stop'))):h('form',{style:{display:'grid',gap:12},onSubmit:e=>{e.preventDefault();request('start')}},h('strong',null,t('已关闭','Off')),h('label',{style:row},t('网卡','Adapter'),h('select',{style:box,value:ip,onChange:e=>choose(e.target.value)},info.list.map(a=>h('option',{key:a.ip,value:a.ip},a.name+' · '+a.ip)))),!info.list.length&&t('未找到可用的局域网 IPv4 地址。','No LAN IPv4 address.'),h('label',{style:row},t('端口','Port'),h('input',{style:{...box,width:105},type:'number',min:1024,max:65535,value:port,required:true,onChange:e=>number(e.target.value)})),h('label',{style:{display:'grid',gap:6}},info.hasPassword?t('密码已保存 · 留空沿用，输入新密码可更换','Saved · Leave blank to reuse or enter a new password'):t('设置访问密码 · 开启成功后自动保存','Set password · Saved after starting'),h('input',{type:'password',autoComplete:'new-password',ref:pwd,required:!info.hasPassword,minLength:10,maxLength:128,style:box,placeholder:info.hasPassword?t('留空即可直接开启','Leave blank to reuse'):t('至少 10 个字符','10+ characters')})),h('button',{style:{...box,fontWeight:600,cursor:'pointer'},disabled:busy||!ip},t('开启局域网访问','Start LAN access')))),
      h('div',{style:row},button(t('刷新状态','Refresh'),()=>request()),h('span',{role:'status'},busy?t('处理中…','Working…'):msg)))
  }
  return {inject:['slots','locale'],apply(ctx){if(!('dshDesktop' in globalThis))return;ctx.effect(()=>ctx.locale.register('lanSimple',{zh:{title:'局域网访问'},en:{title:'LAN access'}}));const t=ctx.locale.bind('lanSimple');ctx.slots.inject('settings.section',()=>ctx.slots.register({name:'settings.section',id:'lan-simple',order:26,label:()=>t('title')},Panel))}}
}})
