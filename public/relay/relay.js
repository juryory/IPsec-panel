'use strict';
const $=id=>document.getElementById(id), h=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const menu={overview:'网络概览',sites:'站点管理',users:'远程成员',access:'访问控制',plan:'接入配置',logs:'活动日志'};
const demo=window.relayDemo||{officeName:'办公中心',studioName:'制作中心',office:'10.20.0.0/23',studio:'192.168.30.0/24',pool:'10.8.0.0/24',home:'192.168.50.0/24'};
const {office,studio,home,pool}=demo;
const sites=[
 {id:'office',name:demo.officeName,net:office,device:'H3C ER3208G3-X',protocol:'IPsec',port:'WAN1',ms:12},
 {id:'studio',name:demo.studioName,net:studio,device:'iKuai',protocol:'OpenVPN',port:'独立宽带',ms:18},
 {id:'home',name:'家庭网络',net:home,device:'iKuai',protocol:'OpenVPN',port:'家庭宽带',ms:23}
];
const people=['管理员','导播工作站','技术支持','移动办公','内容编辑','剪辑工作站','临时协作','运维笔记本'].map((name,i)=>({
 name,online:i<5,enabled:i!==6,grants:[i!==6,i<3,false],ip:pool.split('.').slice(0,3).join('.')+'.'+(10+i)
}));
let events=[['link',demo.officeName+' 隧道已建立',2],['users','技术支持 已连接',8],['access','访问策略已更新',19],['link',demo.studioName+' 重连成功',34],['activity','家庭网络 完成连通性检查',48]].map(([kind,label,ago])=>({kind,label,time:Date.now()-ago*60000}));
let view='overview',range=0,revision=0,tab=0,unread=true,timer,values={...HybridVPN.defaults,office,studio,pool,home,legacyHost:demo.legacyHost||'',siteId:demo.siteId||HybridVPN.defaults.siteId};
const drawers=$('drawer'), main=$('content');
function button(act,label,ic='',cls='btn'){return `<button class="${cls}" data-do="${act}">${ic?icon(ic,17):''}${label}</button>`;}
function ib(act,label,ic){return `<button class="icon" title="${label}" aria-label="${label}" data-do="${act}">${icon(ic)}</button>`;}
const box=(title,body,extra='')=>`<section class="panel"><div class="panelhead"><h2>${title}</h2>${extra}</div>${body}</section>`;
const badge=(on,t='在线',f='未连接')=>`<span class="tag ${on?'':'muted'}"><i class="dot ${on?'':'off'}"></i>${on?t:f}</span>`;
const field=(name,label,value='',type='text')=>`<label>${label}<input type="${type}" name="${name}" value="${h(value)}" maxlength="253" autocomplete="off"></label>`;
const table=(head,rows)=>`<div class="tablebox"><table><thead><tr>${head.map(x=>'<th>'+x+'</th>').join('')}</tr></thead><tbody>${rows.map(row=>'<tr>'+row.map(x=>'<td>'+x+'</td>').join('')+'</tr>').join('')}</tbody></table></div>`;
const kv=rows=>rows.map(([x,y])=>`<div class="kv"><span>${h(x)}</span><b>${h(y)}</b></div>`).join('');
const stamp=t=>new Date(t).toLocaleTimeString('zh-CN',{hour12:false,timeZone:'Asia/Shanghai'});
function toast(t){$('toast').textContent=t;$('toast').className='show';clearTimeout(timer);timer=setTimeout(()=>$('toast').className='',3000);}
function record(kind,label){events.unshift({kind,label,time:Date.now()});unread=true;}
function draw(title,body,big=false){
 drawers.className=big?'big':'';
 drawers.innerHTML=`<div class="spread drawhead"><h2>${h(title)}</h2>${ib('close','关闭','close')}</div><div class="${big?'':'drawbody'}">${body}</div>`;
 if(!drawers.open)drawers.showModal();
}
function rows(list=events){return '<div class="events">'+list.map(e=>`<div class="event"><span class="token ${e.kind==='users'?'blue':e.kind==='access'?'violet':''}">${icon(e.kind,16)}</span><span>${h(e.label)}</span><time>${stamp(e.time)}</time></div>`).join('')+'</div>';}
function nav(){
 $('rail').innerHTML='<div class="brand">'+logo+'Relay</div>'+Object.entries(menu).map(([k,v],i)=>(i===0?'<div class="navgroup">工作空间</div>':i===4?'<div class="navgroup">配置与审计</div>':'')+`<a class="${view===k?'active':''}" href="#${k}">${icon(k)}${v}</a>`).join('')+`<div class="grow"></div><div class="user"><div class="avatar">A</div><div>Admin<small>系统管理员</small></div>${ib('help','关于预览','info')}</div>`;
 $('bar').innerHTML=`<div class="row crumb"><button class="mobile" data-do="menu" aria-label="菜单">${icon('menu')}</button>${icon('panel',18)}<span>专网控制台</span>${icon('chev',15)}<b>${menu[view]}</b></div><div class="row"><button class="demo" data-do="help">${icon('info',15)}模拟数据</button><span class="sep"></span><button aria-label="通知" class="icon bell ${unread?'unread':''}" data-do="notifications">${icon('bell',20)}</button></div>`;
}
function mapview(){
 const mob=matchMedia('(max-width:740px)').matches, x=mob?23:16, y=mob?16:24;
 const node=(id,name,net,a,b)=>`<button class="node ${id}" style="left:${a}%;top:${b}%" data-do="node:${id}">${art(id)}<span><b>${h(name)}<i class="dot"></i></b><small>${h(net)}</small></span></button>`;
 const list=[['home','家庭网络',home,x,y],['users','远程成员',pool,x,100-y],['office',demo.officeName,office,100-x,y],['studio',demo.studioName,studio,100-x,100-y]];
 const lines=list.map(([id,,,a,b])=>{
   const dir=a<50?1:-1, c=id==='office'?'#04aa91':'#5383eb';
   const d=mob?`M${a} ${b}C${a} 50 50 ${b} 50 47`:`M${a} ${b} H${a+dir*13} C${a+dir*19} ${b} ${50-dir*19} 46 50 46`;
   return `<path d="${d}" vector-effect="non-scaling-stroke" stroke="${c}" stroke-width="1.8"/><path class="packet" d="${d}" vector-effect="non-scaling-stroke" stroke="white" stroke-width="2" stroke-dasharray="5 55"/>`;
 }).join('');
 return `<div class="map"><div class="canvas"><svg aria-hidden="true" class="wires" viewBox="0 0 100 100" preserveAspectRatio="none" fill="none">${lines}<path d="M${100-x} ${y}V${100-y}" vector-effect="non-scaling-stroke" stroke="#d69633" stroke-width="2" stroke-dasharray="6 5"/></svg>
 ${list.map(v=>node(...v)).join('')}${node('hub','云端 VPN 网关','strongSwan + OpenVPN',50,48)}
 ${[[31,24,'OpenVPN',''],[31,76,'OpenVPN',''],[69,24,'IPsec','teal'],[69,76,'OpenVPN',''],[100-x,50,'SRT 直连','srt']].map(([a,b,t,c])=>`<span class="wirelabel ${c}" style="left:${a}%;top:${b}%">${t}</span>`).join('')}</div></div>`;
}
function overview(){
 const metrics=[['sites','','在线站点',3,'/ '+sites.length],['users','blue','在线成员',people.filter(p=>p.online).length,'/ '+people.length],['arrows','violet','实时吞吐',(86.4+Math.sin(revision)*5).toFixed(1),'Mbps'],['speed','orange','平均延迟',Math.round(sites.slice(0,3).reduce((s,v)=>s+v.ms,0)/3),'ms']];
 return `<div class="metrics">${metrics.map(([i,c,k,v,u])=>`<div class="metric"><span class="token ${c}">${icon(i,23)}</span><div><small>${k}</small><strong>${v}<span class="unit">${u}</span></strong></div></div>`).join('')}</div>
 <section class="panel hero"><div class="panelhead"><h2>网络拓扑</h2><div class="grow"></div><div class="legend"><span><i class="key ip"></i>IPsec</span><span><i class="key"></i>OpenVPN</span><span><i class="key local"></i>SRT 本地直连</span></div>${ib('expand','放大拓扑','expand')}</div>${mapview()}</section>
 <div class="bottom"><section class="panel" id="graph"></section>${box('最近活动',rows(events.slice(0,4)),'<a class="plain" style="font-size:.86rem" href="#logs">查看全部</a>')}</div>`;
}
function chart(){
 const vals=[[],[]];let seed=2677+range*330+revision;
 const rand=()=>((seed=seed*16807%2147483647)/2147483647);
 const labels=[['00:00','04:00','08:00','12:00','16:00','20:00','24:00'],['6 天前','5 天前','4 天前','3 天前','前天','昨天','今天'],['30 天前','25 天前','20 天前','15 天前','10 天前','5 天前','今天']][range];
 const points=[26,22,28,18,22,32,58,48,64,42,53,73,64,87,49,60,46,66,57];
 for(let i=0;i<=72;i++){
   let t=Math.min(17,i>>2),a=i/4-t,v=range?42+Math.sin(i/4)*14+rand()*20:points[t]*(1-a)+points[t+1]*a;
   vals[0].push(v+rand()*13-6);vals[1].push(v*.45+rand()*10-6);
 }
 const curves=vals.map((vs,j)=>{
   const c=j?'#4b7be7':'#00a88b',d=vs.map((v,k)=>(k?'L':'M')+k*10+' '+(100-v)).join(' ');
   return `<defs><linearGradient id="fade${j}" x2="0" y2="1"><stop stop-color="${c}" stop-opacity=".21"/><stop offset="1" stop-color="${c}" stop-opacity="0"/></linearGradient></defs><path d="${d}V100H0Z" fill="url(#fade${j})"/><path d="${d}" stroke="${c}" stroke-width="2" vector-effect="non-scaling-stroke" fill="none" stroke-linejoin="round"/>`;
 }).join('');
 $('graph').innerHTML=`<div class="panelhead"><h2>流量趋势</h2><div class="switch">${['24 小时','7 天','30 天'].map((x,i)=>button('range:'+i,x,'',i===range?'on':'')).join('')}</div></div><div class="chart"><div class="legend"><span><i class="key ip"></i>下行</span><span><i class="key"></i>上行</span><div class="grow"></div>Mbps</div><div class="chartarea" id="plot"><svg viewBox="0 0 720 100" preserveAspectRatio="none">${[0,25,50,75,100].map(y=>`<path d="M0 ${y}H720" stroke="#dbe4ea" stroke-dasharray="4 4" vector-effect="non-scaling-stroke"/>`).join('')}${curves}</svg>${[0,25,50,75,100].map(y=>`<span class="axis" style="top:${y}%">${100-y}</span>`).join('')}<div class="tip" hidden></div></div><div class="times">${labels.map(x=>'<span>'+x+'</span>').join('')}</div></div>`;
 const el=$('plot'),tip=el.querySelector('.tip');
 el.onpointermove=e=>{const r=el.getBoundingClientRect(),x=e.clientX-r.left,k=Math.max(0,Math.min(72,Math.round(x/r.width*72)));
 tip.hidden=false;tip.style.left=Math.max(0,Math.min(x,r.width-142))+'px';tip.innerHTML='下行 '+vals[0][k].toFixed(1)+' Mbps<br>上行 '+vals[1][k].toFixed(1)+' Mbps';};
 el.onpointerleave=()=>tip.hidden=true;
}
function render(){
 const key=location.hash.slice(1);view=Object.hasOwn(menu,key)?key:'overview';
 drawers.close();document.body.classList.remove('menu');nav();
 const add=button('add','添加站点','plus','btn primary');
 const controls={overview:button('refresh','<span class="refreshtext">刷新</span>','refresh')+add,sites:add,users:button('addUser','添加成员','plus','btn primary'),
   logs:button('csv','导出日志','down'),plan:button('json','导出规划','down')};
 let content='';
 if(view==='overview')content=overview();
 if(view==='sites')content=box('全部站点 · '+sites.length,table(['站点名称','接入设备','协议','内网网段','隧道状态','延迟',''],sites.map(s=>[h(s.name),h(s.device),s.protocol,h(s.net),badge(!!s.ms,'在线','待配置'),s.ms?s.ms+' ms':'—',button('node:'+s.id,'详情','','plain')])),'<small>预览环境</small>');
 if(view==='users')content=box('成员列表',table(['名称','接入方式','隧道地址','状态',''],people.map((p,i)=>[h(p.name),'OpenVPN',p.ip||'待分配',badge(p.online,'在线',p.enabled?'离线':'已禁用'),button('user:'+i,'管理','','plain')])));
 if(view==='access')content='<div class="notice">仅模拟成员访问范围。修改保存在当前页面内，未对云端防火墙下发规则。演播室的 SRT 直连不经过云端。</div>'+box('访问矩阵',table(['成员',...sites.map(s=>h(s.name))],people.map((p,i)=>[h(p.name),...sites.map((s,j)=>`<button aria-label="${h(p.name+' · '+s.name)}" class="toggle" data-do="grant:${i}:${j}" role="switch" aria-checked="${!!p.grants[j]}" ${p.enabled?'':'disabled'}></button>`)])));
 if(view==='logs')content=box('操作记录','<div id="loglist">'+rows()+'</div>','<input id="search" class="search" placeholder="搜索活动" aria-label="搜索活动">');
 if(view==='plan')content=planner();
 main.innerHTML=`<div class="spread title"><h1>${menu[view]}</h1><div class="actions">${controls[view]||''}</div></div>${content}`;
 if(view==='overview')chart();
 if(view==='plan')bindPlan();
 if(view==='logs')$('search').oninput=e=>{const list=events.filter(v=>v.label.includes(e.target.value));$('loglist').innerHTML=list.length?rows(list):'<div class="pad">没有匹配的记录</div>';};
}
function planner(){
 const f=(n,l)=>field(n,l,values[n]),pilot=values.mode==='pilot';
 const check=(n,l)=>`<label class="tick full"><input type="checkbox" name="${n}" ${(n==='owner'?values.owner==='released':values[n])?'checked':''}>${l}</label>`;
 return `<div class="notice">ER3208G3-X · 配置预览只生成填写指南和无密钥草案。页面不会连接路由器，也不会修改线上路由。</div>
 <div class="config"><section class="panel pad"><div class="spread"><h2>接入参数</h2><div class="switch">${button('mode:pilot','隔离测试','',pilot?'on':'')}${button('mode:cutover','正式切换','',!pilot?'on':'')}</div></div>
 <form class="fields grid" id="params" style="margin-top:18px">
 <div class="full">${f('host','云端公网 IP 或域名')}</div>
 ${f('siteId','本端 FQDN')}${f('hubId','云端 FQDN')}
 ${f('office','办公网 · WAN1 隧道')}${f('studio','演播室 · WAN2 直连')}
 ${f('pool','OpenVPN 地址池')}${f('home','家庭网络')}
 <div class="full">${f('legacyHost','旧旁路由 IP（可选，用于排除测试地址）')}</div>
 <label class="full">家庭接入模式<select name="homeMode"><option value="routed">路由模式 · 保留家庭源地址</option><option value="nat" ${values.homeMode==='nat'?'selected':''}>NAT 模式 · 使用隧道地址</option></select></label>
 ${pilot?f('pilotHost','独立测试主机 IP')+f('probe','云端测试 IP')+check('isolation','已核实测试主机专用，云端路由与生产隔离'):
   check('owner','已解除旧 OpenVPN 对办公网的接管并核对回程')+check('acl','已验证转发、NAT 豁免及未授权访问拦截')}
 </form></section>
 <section class="panel pad"><h2>配置预览</h2><div class="planout"><div class="switch">${['H3C 指南','云端草案','路由路径'].map((t,i)=>button('tab:'+i,t,'',i===tab?'on':'')).join('')}</div></div><div id="result"></div></section></div>`;
}
function bindPlan(){
 const form=$('params');form.onsubmit=e=>e.preventDefault();
 form.oninput=e=>{
   const a=e.target;
   values[a.name]=a.name==='owner'?(a.checked?'released':'legacy'):a.type==='checkbox'?a.checked:a.value;
   if(a.type!=='checkbox'){
     values.owner='legacy';values.acl=false;values.isolation=false;
     form.querySelectorAll('[type=checkbox]').forEach(x=>x.checked=false);
   }
   preview();
 };
 preview();
}
function preview(){
 const out=$('result');
 try{
  const p=HybridVPN.plan(values);
  out.innerHTML=`<div style="margin-top:14px" class="notice ${p.blocks.length?'warn':''}">${p.blocks.length?p.blocks.map(h).join('<br>'):'参数格式检查通过，设备连通性尚未验证。'}</div>`+
    (tab===0?p.steps.map(s=>'<h3>'+s.title+'</h3>'+kv(s.rows)).join(''):tab===1?(p.draft?'<small>不含 PSK、路由和防火墙。仅供审核。</small><pre>'+h(p.draft)+'</pre>'+button('copy','复制草案','copy'):'先填写独立测试主机 IP。'):p.paths.map(([n,net,path])=>'<h3>'+h(n)+'</h3>'+kv([['网段',net],['路径',path]])).join(''));
 }catch(e){out.innerHTML='<div class="notice warn" style="margin-top:13px">'+h(e.message)+'</div>';}
}
function save(name,content){
 const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([content],{type:'text/plain;charset=utf-8'}));a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1500);
}
function details(id){
 if(id==='users'){location.hash='users';return;}
 const s=sites.find(q=>q.id===id);
 if(!s)return draw('云端 VPN 网关','<div class="notice">模拟网关 · 实际服务器未连接</div>'+kv([['IPsec','strongSwan · IKEv2'],['OpenVPN',pool],['办公接入','WAN1'],['演播室接入','独立 OpenVPN'],['SRT','本地直达，不经云端']])+'<div class="actions">'+button('goto','查看接入配置','plan','btn primary')+'</div>');
 draw(s.name,`<div class="row">${art(id)}<div><h2>${h(s.device)}</h2>${badge(!!s.ms,'模拟在线','待配置')}</div></div>${kv([['内网网段',s.net],['接入方式',s.protocol],['链路',s.port],['模拟延迟',s.ms?s.ms+' ms':'—']])}<h3>转发路径</h3><div class="notice">${id==='office'?'隧道使用 WAN1，LinkPi 收流走 WAN2。切换前保留原旁路由。':id==='studio'?'爱快独立连接云端，LinkPi 与导播机通过本地线路传输 SRT。':id==='home'?'保留源地址时需配置家庭网段回程。使用源地址转换时按 VPN 地址池规划。':'待配置站点仅供模拟，不会自动加入现有隧道。'}</div>${id==='office'?button('goto','配置 H3C','plan','btn primary'):button('matrix','查看访问控制','access')}`);
}
function addForm(site){
 draw(site?'添加站点':'添加成员',`<div class="notice">本次添加只在当前预览中生效。刷新浏览器后恢复示例数据。</div><form id="create" class="fields grid"><div class="full">${field('name',site?'站点名称':'成员名称')}</div>${site?field('net','内网网段')+'<label>协议<select name="protocol"><option>IPsec</option><option>OpenVPN</option></select></label>':'<small class="full">新成员默认没有任何访问权限。</small>'}<div id="formerr" class="full"></div><div class="actions full"><button class="btn primary" type="submit">保存到预览</button></div></form>`);
 $('create').onsubmit=e=>{
   e.preventDefault();const f=Object.fromEntries(new FormData(e.target)),name=f.name.trim(),err=$('formerr');
   if(!name||name.length>20||(site?sites:people).some(x=>x.name===name))return err.textContent='请填 1 至 20 个字符，不可重名。';
   if(site){
     try{
       const net=f.net.trim();HybridVPN.plan({...HybridVPN.defaults,office:net,studio,pool,home});
       for(const x of sites.filter(s=>s.id!=='home'&&s.id!=='studio')) HybridVPN.plan({...HybridVPN.defaults,office:net,studio:x.net,pool,home});
       sites.push({id:'site'+sites.length,name,net,protocol:f.protocol,device:'待配置',port:'待配置'});
     }catch(ex){return err.textContent='请检查私有网段格式和地址冲突。';}
   }else people.push({name,online:false,enabled:true,grants:[]});
   record(site?'sites':'users','已添加 '+name);location.hash=site?'sites':'users';render();
 };
}
function action(act){
 const [k,id,j]=act.split(':'),p=people[id];
 switch(k){
 case 'close':drawers.close();break;
 case 'menu':document.body.classList.toggle('menu');break;
 case 'help':draw('关于 Relay','<div class="notice">当前显示目标拓扑与模拟流量，未接入真实网络。</div><p>点击拓扑节点检查接入方式。在接入配置中可预览 ER3208G3-X 的填写指南。预览不采集密码，刷新页面会丢弃本次更改。</p>');break;
 case 'notifications':unread=false;nav();draw('最新通知',rows(events.slice(0,6)));break;
 case 'refresh':revision++;render();toast('已刷新模拟数据 · '+stamp(Date.now()));break;
 case 'range':range=Number(id);chart();break;
 case 'expand':draw('网络拓扑 · 模拟数据',mapview(),true);break;
 case 'node':details(id);break;
 case 'goto':location.hash='plan';break;
 case 'matrix':location.hash='access';break;
 case 'add':addForm(true);break;
 case 'addUser':addForm(false);break;
 case 'user':draw(p.name,kv([['成员状态',p.enabled?'已启用':'停用'],['隧道地址',p.ip||'待分配'],['已授权站点',p.enabled?sites.filter((_,i)=>p.grants[i]).map(s=>s.name).join('、')||'无':'无']])+'<div class="actions">'+button('matrix','访问控制','access')+button('enable:'+id,p.enabled?'模拟禁用':'模拟启用')+'</div>');break;
 case 'enable':p.enabled=!p.enabled;p.online=false;record('users',p.name+(p.enabled?' 已启用':' 已禁用'));render();break;
 case 'grant':if(p.enabled){p.grants[j]=!p.grants[j];record('access',p.name+(p.grants[j]?' 允许访问 ':' 取消访问 ')+sites[j].name);render();toast('已更新模拟权限');}break;
 case 'mode':if(id!==values.mode){values.mode=id;values.owner='legacy';values.isolation=false;values.acl=false;render();}break;
 case 'tab':tab=Number(id);render();break;
 case 'json':try{const v=HybridVPN.plan(values).input;save('relay-plan.json',JSON.stringify(v,null,2));toast('已导出无密钥规划，未下发');}catch(e){toast(e.message);}break;
 case 'copy':if(!navigator.clipboard){toast('请手动选择草案复制');break;}navigator.clipboard.writeText(HybridVPN.plan(values).draft).then(()=>toast('已复制无密钥草案'),()=>toast('浏览器限制复制，请手动选择草案'));break;
 case 'csv':save('relay-events.csv','\ufeff模拟时间,事件\n'+events.filter(e=>e.label.includes($('search').value)).map(e=>stamp(e.time)+',"\''+e.label.replaceAll('"','""')+'"').join('\n'));break;
 }
}
document.addEventListener('click',e=>{
 const a=e.target.closest('[data-do]');
 if(a)action(a.dataset.do);
 if(e.target===$('veil')||e.target.closest('#rail a'))document.body.classList.remove('menu');
 if(e.target===drawers && (e.clientX<drawers.getBoundingClientRect().left || e.clientY<drawers.getBoundingClientRect().top))drawers.close();
});
window.addEventListener('hashchange',render);
matchMedia('(max-width:740px)').addEventListener('change',()=>{if(view==='overview')render();});
render();
