'use strict';
const {test,after}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const tmp=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'relay-test-'));
after(()=>fs.rmSync(tmp,{recursive:true,force:true}));
const {plan,profile,defaults}=require('../public/relay/hybrid');
const {prepare}=require('../scripts/relay');
const {swanIke,swanEsp}=require('../src/proposals');
const pilot={...defaults,host:'vpn.office.test',pilotHost:'10.20.1.50',isolation:true};
const final={...pilot,mode:'cutover',owner:'released',acl:true};

test('两端算法与 strong 预设一致',()=>{
  assert.equal(profile.ike,swanIke('strong'));
  assert.equal(profile.esp,swanEsp('strong'));
  const p=plan(pilot);
  assert.equal(p.steps[1].rows.find(([k])=>k==='PFS')[1],'DH group 14');
  assert.equal(p.steps[2].rows.find(([k])=>k==='PFS')[1],'Group_14');
  assert.match(p.draft,/version = 2/);
  assert.doesNotMatch(p.draft,/default|secret =|aggressive|sha1/);
});
test('隔离测试只声明单个地址，云端本地和远端方向与路由器相反',()=>{
  const p=plan(pilot);
  assert.deepEqual(p.blocks,[]);
  assert.ok(p.draft.includes('local_ts = 10.90.0.1/32'));
  assert.ok(p.draft.includes('remote_ts = 10.20.1.50/32'));
  for(const net of [pilot.office,pilot.studio,pilot.pool,pilot.home])assert.ok(!p.draft.includes(net));
  assert.equal(plan(defaults).draft,'');
});
test('正式模式排除直连扩展网，按远端 NAT 状态收窄网段',()=>{
  for (const mode of ['nat','routed']) {
    const p=plan({...final,homeMode:mode});
    assert.deepEqual(p.blocks,[]);
    assert.deepEqual(p.site.remote,mode==='nat'?[pilot.pool]:[pilot.pool,pilot.home]);
    assert.deepEqual(p.site.local,[pilot.office]);
    assert.ok(!p.draft.includes(pilot.studio));
    assert.ok(!JSON.stringify(p.steps).includes(pilot.studio));
    assert.ok(p.paths[0].includes(pilot.studio));
  }
});
for(const [title,v] of Object.entries({
  '主机位未清零':{office:'10.20.1.0/23'},'地址池与扩展网重叠':{pool:'192.168.30.128/25'},
  '覆盖主网的远端聚合路由':{home:'10.0.0.0/8'},'测试机在扩展网':{pilotHost:'192.168.30.3'},
  '测试地址为旧网关':{legacyHost:pilot.pilotHost},'测试地址为广播地址':{pilotHost:'10.20.1.255'},
  '探测地址落入现网':{probe:'10.48.0.2'},'非法 ID':{siteId:'a.test\n}'},
  '重复 ID':{siteId:pilot.hubId.toUpperCase()},'非法阶段':{mode:'prod'},'字符串布尔值':{acl:'yes'},
  '额外密钥字段':{psk:'not-accepted'},'全网选择器':{home:'0.0.0.0/0'}
})) test('拒绝 '+title,()=>assert.throws(()=>plan({...pilot,...v})));
test('未核实隔离、旧路由或权限时禁止生成含密钥的文件',()=>{
  const out=path.join(tmp,'denied');
  for(const v of [{...pilot,isolation:false},{...pilot,host:defaults.host},
    {...final,owner:'legacy'},{...final,acl:false}])assert.throws(()=>prepare(v,out));
  assert.equal(fs.existsSync(out),false);
});
test('离线生成，单独保管密钥且拒绝覆盖',{skip:process.platform==='win32'},()=>{
  const out=path.join(tmp,'export');
  prepare(pilot,out);
  const conf=path.join(out,'swanctl.conf');
  const secret=fs.readFileSync(conf,'utf8').match(/secret = "([a-f0-9]{64})"/)[1];
  for(const f of ['gateway.txt','routes.json'])assert.ok(!fs.readFileSync(path.join(out,f),'utf8').includes(secret));
  assert.equal(fs.statSync(conf).mode&0o077,0);
  assert.throws(()=>prepare(pilot,out),/EEXIST/);
});
test('原站点指南复用三个步骤，兼容旧设备',()=>{
  process.env.DATA_DIR=tmp;
  const gatewayProfile=require('../src/gateway-profile');
  const state={settings:{public_host:pilot.host,hub_id:pilot.hubId},tunnel:{cidr:pilot.pool,hubIp:'10.48.0.1'}};
  const s={device_type:'er',ike_version:2,crypto_preset:'strong',wan_interface:'WAN1',name:'Branch',
    local_id:pilot.siteId,subnets:[pilot.office],psk:'test-fixture-only'};
  const result=gatewayProfile.generate(state,s);
  assert.equal(result.sections.length,3);
  assert.match(result.text,/自协商/);
  assert.match(result.text,/AES-CBC-256/);
  assert.match(gatewayProfile.generate(state,{...s,ike_version:1}).text,/野蛮模式/);
});
