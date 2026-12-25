'use strict';
// Shared model for the offline planner, the export CLI and the panel's ER Web guide.
// No DOM, database, environment or network access in the planning layer.
(function (root, make) {
  const api = make();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.HybridVPN = api;
})(globalThis, function () {
  const defaults = Object.freeze({
    mode:'pilot', host:'vpn.example.com', siteId:'office.vpn.example.com',
    hubId:'hub.vpn.example.com', office:'10.20.0.0/23', studio:'192.168.30.0/24',
    pool:'10.8.0.0/24', home:'192.168.50.0/24', homeMode:'routed',
    pilotHost:'', legacyHost:'', probe:'10.99.0.1', owner:'legacy', isolation:false, acl:false
  });
  const profile = Object.freeze({
    ike:'aes256-sha256-modp2048', esp:'aes256-sha256-modp2048',
    hash:'SHA256', cipher:'AES-CBC-256', ikeGroup:'DH group 14', espGroup:'Group_14'
  });

  function ip(s) {
    const xs = s.split('.');
    if (xs.length !== 4 || xs.some(x => !/^(0|[1-9]\d{0,2})$/.test(x) || Number(x)>255))
      throw new Error('IPv4 地址格式错误，请逐段核对。');
    return xs.reduce((a,x)=>a*256+Number(x),0);
  }
  function network(value, label, host=false) {
    try {
      const parts = value.split('/');
      if (host ? parts.length!==1 : parts.length!==2 || !/^(?:[89]|[12]\d|30)$/.test(parts[1]))
        throw new Error(host?'请填一个主机 IP，不带掩码。':'请填带 /8 至 /30 掩码的 IPv4 网段。');
      const low = ip(parts[0]), block=2**(32-(host?32:Number(parts[1]))), high=low+block-1;
      if (low % block) throw new Error('请填写网络地址，不能带主机位。');
      if (![['10.0.0.0','10.255.255.255'],['172.16.0.0','172.31.255.255'],['192.168.0.0','192.168.255.255']]
        .some(([a,b])=>low>=ip(a)&&high<=ip(b))) throw new Error('仅允许私有 IPv4 范围。');
      return {label,low,high};
    } catch (e) { throw new Error(label+' · '+e.message); }
  }
  function fqdn(s) {
    return s.length<=253 && s.includes('.') && /[A-Za-z]/.test(s.split('.').pop()) &&
      s.split('.').every(a=>/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(a));
  }
  function guide(p) {
    return [
      {title:'基础信息', rows:[
        ['联网方式','IPv4'],['策略名称',p.name],['接口',p.wan],['组网方式','分支节点'],
        ['对端地址',p.host],['预共享密钥',p.psk || '与云端一致，单独保管'],['受保护协议','IP'],
        ...p.local.flatMap(l=>p.remote.map(r=>['本端 → 对端',l+' → '+r]))]},
      {title:'IKE 配置',rows:[
        ['IKE 版本','V2'],['本端身份类型','FQDN'],['本端身份',p.siteId],
        ['对端身份类型','FQDN'],['对端身份',p.hubId],['对等体存活检测（DPD）','开启，探测 10 秒，超时 30 秒'],
        ['算法组合','自定义'],['认证算法',profile.hash],['加密算法',profile.cipher],
        ['PFS',profile.ikeGroup],['SA 生存时间','86400 秒']]},
      {title:'IPSec 配置',rows:[
        ['算法组合','自定义'],['安全协议','ESP'],['ESP 认证算法',profile.hash],
        ['ESP 加密算法',profile.cipher],['封装模式','隧道模式'],['PFS',profile.espGroup],
        ['SA 生存时间','3600 秒'],['触发模式','自协商']]}
    ];
  }

  // A draft has no usable PSK. Only the local CLI can write credentials.
  function connection(p) {
    return [
      'connections {','  site-'+p.name+' {','    version = 2','    local_addrs = %any',
      '    remote_addrs = %any','    encap = yes','    mobike = no','    rekey_time = 23h','    over_time = 1h','    proposals = '+profile.ike,'    dpd_delay = 30s',
      '    local {','      auth = psk','      id = @'+p.hubId,'    }',
      '    remote {','      auth = psk','      id = @'+p.siteId,'    }',
      '    children {','      '+p.name+' {','        mode = tunnel',
      '        local_ts = '+p.remote.join(', '),'        remote_ts = '+p.local.join(', '),
      '        esp_proposals = '+profile.esp,'        start_action = none','        dpd_action = clear',
      '        life_time = 1h','        rekey_time = 50m','      }','    }','  }','}',''
    ].join('\n');
  }
  function plan(raw) {
    if (!raw || typeof raw!=='object' || Array.isArray(raw)) throw new Error('缺少规划参数。');
    for (const k of Object.keys(raw)) if (!Object.hasOwn(defaults,k)) throw new Error('发现未知参数，请使用导出的规划文件。');
    const v = {...defaults,...raw};
    for (const key of Object.keys(defaults)) {
      if (typeof v[key]!==typeof defaults[key]) throw new Error('字段类型错误 · '+key);
      if (typeof v[key]==='string') v[key]=v[key].trim();
    }
    if (!['pilot','cutover','parallel'].includes(v.mode) || !['routed','nat'].includes(v.homeMode) ||
        !['legacy','released'].includes(v.owner)) throw new Error('阶段或路由选项错误。');
    if (!fqdn(v.host)) { try {ip(v.host);} catch {throw new Error('云端地址应为 IPv4 或完整域名，不带端口。');} }
    if (![v.hubId,v.siteId].every(fqdn) || v.hubId.toLowerCase()===v.siteId.toLowerCase())
      throw new Error('两端身份须为不同的完整域名。');
    const nets = [network(v.office,'办公网'),network(v.studio,'演播室'),
      network(v.pool,'OpenVPN 地址池'),network(v.home,'家庭网络'),network(v.probe,'云端测试 IP',true)];
    for (let i=0;i<nets.length;i++) for (const b of nets.slice(i+1)) {
      const a=nets[i];
      if (a.low<=b.high && b.low<=a.high) throw new Error(a.label+' 与 '+b.label+' 重叠，请分开规划。');
    }
    if (!fqdn(v.host) && (ip(v.host)<2**24 || ip(v.host)>=224*2**24 ||
        /^(127\.|169\.254\.|10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(v.host)))
      throw new Error('请填写云端公网地址。');
    if (!fqdn(v.host) && nets.some(n=>ip(v.host)>=n.low && ip(v.host)<=n.high))
      throw new Error('云端对端地址不能落在规划网段中。');
    if (v.legacyHost) {
      const old=network(v.legacyHost,'旧旁路由',true).low;
      if (old<=nets[0].low || old>=nets[0].high) throw new Error('旧旁路由必须位于办公网内。');
    }
    const pilot=v.mode==='pilot', blocks=[];
    if (/(^|\.)example\.(com|net|org)$/i.test(v.host) || /^(192\.0\.2|198\.51\.100|203\.0\.113)\./.test(v.host))
      blocks.push('请将示例云端地址换成实际 VPN 服务器地址。');
    if (pilot && !v.pilotHost) blocks.push('请指定独立测试主机，避开旁路由、网关及直播设备。');
    if (pilot && v.pilotHost) {
      const addr=network(v.pilotHost,'测试主机',true).low;
      if (addr<=nets[0].low || addr>=nets[0].high || addr===nets[0].low+1 || v.pilotHost===v.legacyHost)
        throw new Error('测试主机须在办公网内，不能用网络地址、广播地址、首个网关或旧旁路由。');
    }
    if(v.mode==='parallel'){
      if(v.homeMode!=='nat')blocks.push('并行期间仅保护新地址池，家庭端请选择使用隧道地址。');
      if(!v.legacyHost)blocks.push('请填写旧旁路由地址，以排除对其访问。');
      if(v.owner!=='released')blocks.push('请核实旧服务器独立运行，旧池回程不变，新池经 H3C。');
    }
    if (v.mode==='cutover' && v.owner!=='released') blocks.push('旧 OpenVPN 仍承载办公网。先核对云端 route / iroute、推送路由及 H3C 回程，避免双重接管。');
    if (pilot && !v.isolation) blocks.push('确认测试环境与生产路由隔离，测试主机没有被现网使用。');
    if (!pilot && !v.acl) blocks.push(v.mode==='parallel'?'核对新池回程、转发、NAT 豁免和授权清单。':'核对双向路由、转发、NAT 豁免和访问控制，验证未授权访问确实被拒绝。');
    const site={name:pilot?'Office-Test':'Office', wan:'WAN1',host:v.host,
      siteId:v.siteId,hubId:v.hubId,local:pilot?[v.pilotHost?v.pilotHost+'/32':'待指定 /32']:[v.office],
      remote:pilot?[v.probe+'/32']:[v.pool,...(v.homeMode==='routed'?[v.home]:[])]};
    // Never infer the studio LAN as a remote selector, even in cutover.
    const paths = [
      ['导播机 → LinkPi',v.studio,'WAN2 直连 · 保持本地 SRT'],
      ['家庭与成员 → 办公网',v.office,pilot?'原爱快 OpenVPN 保持不变':'OpenVPN → 云端转发 → WAN1 IPsec'],
      ['家庭与成员 → 演播室',v.studio,'默认关闭 · 并行部署后可在网关管理单独授权'],
      ['家庭源地址',v.homeMode==='routed'?v.home:v.pool,v.homeMode==='routed'?'保留家庭网段':'由家庭网关转换为隧道地址']
    ];
    if (pilot) paths.push(['独立探测',site.remote[0],site.local[0]+' ↔ 云端 · WAN1']);
    return {input:v, site, paths, blocks, steps:guide(site), draft:pilot&&!v.pilotHost?'':connection(site)};
  }
  return {plan,defaults,guide,profile};
});
