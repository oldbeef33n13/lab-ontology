import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, unlinkSync, rmdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openCapabilities } from '../capabilities/runtime.mjs';
import { loadModel, plan } from '../capabilities/ic.mjs';
import { readBuildInformation } from '../../../dari/packages/dari-model/src/service-metadata.ts';
import { createIntegration } from '../../../dari/packages/dari-model/src/dari-integration.ts';
import { discoverObservations, planObservation } from '../../../dari/packages/dari-model/src/observations.ts';

const model = process.env.IC_MODEL || 'dist/ic-model.wasm';
const request = { tenant: 'T1', zone: 'Asia/Shanghai', metric: 'cpu_usage',
  attribution: 'recorded-project', weight: 'sample' };

test('真实 IC 模型与 SQLite 的贡献者一致', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'ic-capability-'));
  const database = join(dir, 'test.db');
  const db = new DatabaseSync(database);
  let api;
  t.after(async () => { await api?.close(); db.close(); unlinkSync(database); rmdirSync(dir); });
  db.exec(`CREATE TABLE NetworkDeviceKPI(resId TEXT, tenantId TEXT, ts TEXT, cpuUsage REAL,
    memUsage REAL, projectId TEXT, PRIMARY KEY(resId,tenantId,ts));
    INSERT INTO NetworkDeviceKPI VALUES
    ('A','T1','2026-12-07T16:00:00.000Z',10,30,'S1'),
    ('A','T1','2026-12-07T17:00:00.000Z',20,30,'S1'),
    ('A','T1','2026-12-07T18:00:00.000Z',30,30,'S1'),
    ('B','T1','2026-12-07T19:00:00.000Z',80,30,'S1'),
    ('C','T1','2026-12-07T19:00:00.000Z',NULL,30,'S1'),
    ('D','T1','2026-12-07T19:00:00.000Z',0,30,'S2'),
    ('E','T2','2026-12-07T19:00:00.000Z',100,30,'S1'),
    ('F','T1','2026-12-07T15:59:59.999Z',100,30,'S1'),
    ('G','T1','2026-12-14T16:00:00.000Z',100,30,'S1');`);
  let detail = true, version = 1;
  api = await openCapabilities({ model, database, authorize: (action, tenant) => tenant === 'T1' && (action === 'aggregate' || detail),
    snapshot: () => version });
  const now = Date.parse('2026-12-15T05:00:00Z');
  const daily={goal:'cpu_mean',tenant:'T1',days:7,zone:request.zone,weight:'sample'};
  assert.equal(api.check({...daily,weight:'unknown'}).status,'Blocked');
  assert.equal(api.check({...daily,population:'server'}).status,'Blocked');
  assert.throws(()=>api.run(daily),/分析时刻/);
  const weighted=api.run(daily,now);
  assert.equal(weighted.rows[0].reading,35);
  assert.deepEqual(weighted.select(0,'reading').subjects.map(p=>[p.id,p.samples]),[['A',3],['B',1]]);
  assert.equal(weighted.select(1,'reading').subjects[0].reading,0);
  assert.equal(api.run({...daily,weight:'subject'},now).rows[0].reading,50);
  assert.throws(()=>weighted.select(0,'total'),/无有效/);
  detail=false;
  assert.throws(()=>weighted.select(0,'reading'),/未授权/);
  detail=true;
  assert.throws(() => api.run({ ...request, tenant: 'T2' }, now), /汇总未授权/);
  const off = api.run({ ...request, drillDown: 'off' }, now);
  assert.equal(off.interaction.status, 'Blocked');
  assert.deepEqual(off.evidence.at(-1).targets, []);
  assert.deepEqual(off.rows.map(x => x.value), [35, 0]);
  assert.throws(() => off.select(0), /无有效/);
  const empty = api.run(request, Date.parse('2026-01-01T00:00:00Z'));
  assert.deepEqual(empty.rows, []);
  for (const [weight, expected] of [['sample', 35], ['subject', 50]]) {
    const whole = api.run({ ...request, recipe: 'daily', attribution: undefined, weight }, now);
    assert.equal(whole.status, 'Proven', whole.reason);
    assert.equal(whole.rows.length, 1);
    assert.ok(Math.abs(whole.rows[0].value - (weight === 'sample' ? 28 : 100 / 3)) < 1e-8);
    assert.deepEqual(whole.select(0).devices.map(x => x.id), ['B', 'A', 'D']);
    const r = api.run({ ...request, weight }, now);
    assert.equal(r.evidence[0].metric.member, 'device_cpu_sample');
    assert.equal(r.evidence.filter(e => e.operation === 'Mean').length, weight === 'subject' ? 2 : 1);
    assert.equal(r.interaction.status, 'Conditional');
    assert.deepEqual(r.evidence.at(-1).targets, ['device']);
    assert.equal(r.rows[0].category, '2026-12-08');
    assert.deepEqual(r.rows.map(x => x.value), [expected, 0]);
    assert.deepEqual(r.select(0).devices.map(x => [x.id, x.samples]), [['B', 1], ['A', 3]]);
    assert.equal(r.select(1).devices[0].id, 'D');
    assert.throws(() => r.select(-1), /无有效/);
    detail = false;
    assert.throws(() => r.select(0), /未授权/);
    detail = true;
    version++;
    assert.throws(() => r.select(0), /版本/);
  }
  detail = false;
  const memory = api.run({ ...request, metric: 'mem_usage' }, now);
  assert.equal(memory.rows[0].value, 30);
  assert.deepEqual(memory.selectable, [false, false]);
  detail = true;
  const stale = api.run(request, now);
  const staleDaily=api.run(daily,now);
  db.exec("UPDATE NetworkDeviceKPI SET cpuUsage=70 WHERE resId='B'");
  assert.throws(()=>weighted.select(0,'reading'),/版本/);
  assert.throws(()=>staleDaily.select(0,'reading'),/复算/);
  assert.throws(() => stale.select(0), /do not match/);
  db.exec("UPDATE NetworkDeviceKPI SET cpuUsage=NULL WHERE resId='D'");
  const missing = api.run(request, now);
  assert.equal(missing.rows[1].value, null);
  assert.throws(() => missing.select(1), /无有效/);
  db.exec(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<501)
    INSERT INTO NetworkDeviceKPI SELECT 'Z'||i,'T1','2026-12-08T10:00:00.000Z',20,30,'S1' FROM n`);
  const crowded = api.run(request, now);
  assert.throws(() => crowded.select(0), /不完整/);
  db.exec("UPDATE NetworkDeviceKPI SET projectId=resId WHERE resId LIKE 'Z%'");
  assert.throws(() => api.run(request, now), /上限/);
});

const knowledge = loadModel(model);
test('IC 发布台账角色，身份方向来自模型关系', () => {
  const directory = knowledge.request('inventory', {});
  const entries = new Map(directory.map(n=>[n.label,n]));
  assert.equal(entries.size,directory.length);
  assert.equal(entries.get('服务器').role,'owner');
  assert.equal(entries.get('网络插槽').role,'part');
  assert.equal(entries.get('存储磁盘').role,'part');
  assert.equal(entries.get('服务器风扇').role,'part');
  const fan = knowledge.discover(entries.get('服务器风扇').dataset);
  const disk = knowledge.discover(entries.get('服务器磁盘').dataset);
  assert.ok(fan.relations.some(r=>r.to===entries.get('服务器').dataset && r.toCardinality==='Optional'));
  assert.ok(disk.relations.some(r=>r.from===entries.get('服务器').dataset && r.fromCardinality==='Optional'));
});
test('观测发现拒绝冲突与过期声明，按权重独立验证', async t => {
  const backend = await createIntegration({model, checkOnly:true});
  t.after(() => backend.close());
  const entries = knowledge.request('catalog', {});
  assert.equal(entries.length, 15);
  assert.ok(!entries.some(m => /_errors$/.test(m.metric)));
  const temp = entries.find(m => m.unit.symbol === '°C');
  const stub = list => ({...backend, observation(method, input) {
    if (method === 'catalog') return list;
    if (method === 'verify' && input.weight === 'subject') return {status:'Blocked'};
    return backend.observation(method, input);
  }});
  for (const list of [null, [temp,temp], [{...temp,clock:'other'}],
    [{...temp,series:{...temp.series,scope:temp.subject}}],
    [{...temp,unit:{...temp.unit,symbol:'K'}}], [{...temp,goal:'bad name'}]]) {
    const api = stub(list);
    assert.deepEqual(discoverObservations(api), []);
    assert.equal(planObservation(api,{goal:temp.goal,tenant:'T1',zone:'UTC',days:1,weight:'sample'}).status,'Blocked');
  }
  assert.deepEqual(discoverObservations(stub([temp])).map(m=>m.weights), [['sample']]);
  assert.deepEqual(discoverObservations({observation(){throw Error('unsupported')}}), []);
});
const dataset = knowledge.discover('device_kpi');
const raw = { dataset: 'device_kpi', metric: 'cpu_usage' };
const mean = { op: 'Mean', field: 'sample', keys: ['raw_project_id'] };

test('发布的观测包含业务统计声明和结果类型', () => {
  const publication = readBuildInformation(readFileSync(model))['ontology.knowledge'];
  const source = readFileSync(new URL('../../ontology/src/knowledge.js', import.meta.url), 'utf8');
  const { graph } = new Function('data', source)(publication.data);
  const fields = graph.facts.find(f => f.key === 'datasets/device_kpi').value.fields;
  assert.equal(fields.cpu_usage.observation.primary, 'Mean');
  assert.equal(fields.cpu_usage.observation.mean_type, fields.cpu_usage.type);
  assert.deepEqual(fields.cpu_usage.observation.summaries, ['Latest', 'Min', 'Max']);
  assert.equal(fields.ts.observation, undefined);
  assert.equal(fields.cpu_usage.unit.symbol, '%');
  assert.equal(dataset.metrics.find(m => m.field === raw.metric).unit.symbol, '%');
  assert.equal(dataset.members.find(m => m.field === raw.metric).result, fields.cpu_usage.type);
  if (process.env.IC_MODEL) assert.equal(publication.program.replaceAll('\r\n', '\n'), source.replaceAll('\r\n', '\n'));
});

const derive = (...steps) => knowledge.request('derive', { ...raw, steps });
const identify = { op: 'Identify', field: 'res_id' };
const bySite = { ...raw, recipe: 'site_daily', weight: 'sample' };
const expected = ['day', 'raw_project_id'];

test('峰值需要独立许可，阈值比较保留主体再按站点日计数', async t => {
  const backend = await createIntegration({model,checkOnly:true});
  t.after(() => backend.close());
  const q = {goal:'cpu_mean',tenant:'T1',zone:'Asia/Shanghai',days:7};
  const peak = planObservation(backend,{...q,reduction:'max'});
  assert.equal(peak.status,'Proven');
  assert.equal(peak.plan.operations.at(-1),'Max');
  const packets = {goal:'interface_kpi__if_in_pkt_speed_mean'};
  assert.equal(planObservation(backend,{...q,...packets,reduction:'max'}).status,'Blocked');
  const share = {...q,reduction:'above_mean_share',threshold:80};
  for(const metric of [{},packets]){
    const result = planObservation(backend,{...share,...metric});
    assert.equal(result.status,'Proven');
    assert.deepEqual(result.plan.operations.slice(-4),['Mean','GreaterThan','CountIfValid','Ratio']);
    const path = result.evidence[1].path;
    assert.deepEqual(path[0].keys,path[1].keys);
    assert.deepEqual(path[0].keys,[...result.plan.group_key,result.plan.subject]);
    assert.deepEqual(path[2].keys,result.plan.group_key);
  }
  for(const threshold of [null,NaN,Infinity,-1,101,'80','80);select']){
    assert.equal(planObservation(backend,{...share,threshold}).status,'Blocked');
  }
});

test('发现模型内注册的组合和计算许可，策略只提供缺省值', () => {
  assert.deepEqual(dataset.recipes.map(x => x.name), ['site_daily', 'daily']);
  assert.ok(dataset.relations.some(edge => edge.to === 'network_device'));
  const explain = knowledge.request('explain', { ...bySite, weight: '', policy: 'subject' });
  assert.equal(explain.metric.statistic, true);
  assert.equal(explain.metric.repeat_mean, true);
  assert.equal(explain.result.state.weight, 'subject');
  assert.equal(explain.weight_source, 'policy');
  assert.equal(knowledge.request('compose', { ...bySite, policy: 'subject' }).state.weight, 'sample');
  assert.equal(knowledge.request('compose', { ...bySite, metric: 'device_name' }).status, 'Blocked');
  assert.equal(knowledge.request('compose', { ...bySite, recipe: 'unknown' }).status, 'Blocked');
  assert.equal(knowledge.request('compose', { ...bySite, dataset: 'site' }).status, 'Blocked');
  assert.equal(knowledge.request('compose', { ...bySite, weight: '', policy: 'port' }).status, 'Blocked');
});

test('同一模型内的非均值观测不能从数字类型获得业务许可', () => {
  const input = { dataset: 'source_PonDeviceEthernetPortKPI', metric: 'if_hc_in_octets' };
  const facts = knowledge.discover(input.dataset);
  const member = facts.members.find(m => m.field === input.metric);
  assert.equal(member.observation, true);
  assert.equal(member.statistic, false);
  const rejected = knowledge.request('derive', { ...input, steps: [{ ...mean, keys: [] }] });
  assert.equal(rejected.status, 'Blocked');
  assert.match(rejected.reason, /许可/);
});

test('导航按方向传播基数，设备反向展开端口阻断采样平均', () => {
  const device = { op: 'Navigate', field: 'network_device_kpi_belongs_to_network_device' };
  const port = { op: 'Navigate', field: 'port_belongs_to_network_device', reverse: true };
  assert.deepEqual(derive(device).state.grain, dataset.grain);
  assert.equal(derive(device, mean).status, 'Proven');
  const invalid = derive(device, port, mean, identify);
  assert.equal(invalid.state.expanded, true);
  assert.deepEqual(invalid.state.grain, []);
  assert.match(invalid.reason, /重复/);
  assert.equal(invalid.evidence.length, 3);
  assert.equal(derive(port).status, 'Blocked');
});

test('验证从模型重放，拒绝错误键、伪造步骤和缺失的贡献者', () => {
  const steps = knowledge.request('compose', bySite).evidence.map(e => e.step);
  const input = { ...bySite, steps, expected, trace: true };
  assert.equal(knowledge.request('verify', input).status, 'Proven');
  for (const change of [{ expected: ['day'] }, { expected: ['day','day'] },
    { steps: steps.slice(1) }, { weight: 'subject' }]) {
    assert.equal(knowledge.request('verify', { ...input, ...change }).status, 'Blocked');
  }
  const plain = { ...raw, steps: [mean], expected: mean.keys, weight: 'sample' };
  assert.equal(knowledge.request('verify', plain).status, 'Proven');
  assert.equal(knowledge.request('verify', { ...plain, trace: true }).status, 'Blocked');
  assert.equal(derive(identify, mean).traceable, true);
  assert.equal(derive(identify, mean, { op: 'DropLineage' }).traceable, false);
  assert.equal(derive(identify, mean, { op: 'Project', keys: mean.keys }).traceable, false);
  assert.equal(derive({ op: 'Reference', field: 'raw_project_id', keys: ['Device'] }).status, 'Blocked');
  assert.equal(derive(mean, mean).status, 'Blocked');
  assert.equal(derive(identify, { ...mean, keys: ['raw_project_id', 'res_id', 'ts'] },
    { ...mean, field: 'subject' }).status, 'Blocked');
});
test('业务口径缺失时明确返回歧义，非法参数阻断', () => {
  for (const key of ['weight', 'attribution']) {
    assert.equal(plan(knowledge, { ...request, [key]: undefined }).status, 'Ambiguous');
  }
  for (const override of [{ zone: 'Bad/Zone' }, { tenant: 'T1")' }, { days: 0 },
    { weight: 'port' }, { policy: {} }, { attribution: 'current' }, { metric: 'unknown' }]) {
    assert.equal(plan(knowledge, { ...request, ...override }).status, 'Blocked');
  }
});
