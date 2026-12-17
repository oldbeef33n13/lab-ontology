import { seedSites } from './site-fixture.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, unlinkSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openCapabilities } from '../capabilities/runtime.mjs';
import { loadModel } from '../../ontology/tools/capability.mjs';

const model = process.env.IC_MODEL || 'dist/ic-model.wasm';
const goal = { goal: 'online_rate', tenant: 'T1' };
const raw = { dataset: 'ic::AbstractDevice::ALL', group: 'site', scope: 'tenant',
  kind: 'share', field: 'unified_status', matches: ['Normal'] };

test('目标求解按完整身份和关系取证，拒绝错误总体和伪造计划', () => {
  const service = loadModel(model);
  const solve = override => service.request('solve', { ...raw, ...override });
  const { plan, proof } = solve({});
  assert.deepEqual(plan.identity, ['resource_kind', 'device_id']);
  assert.deepEqual(plan.route[0].absent, ['collaboration_device']);
  assert.deepEqual(plan.operations.slice(-5), ['DistinctIdentity','CountIf','Count','Ratio','IncludeEmptyGroups']);
  assert.equal(solve({ proof }).status, 'Proven');
  assert.equal(solve({ matches: [] }).status, 'Ambiguous');
  for (const bad of [{ proof: 'forged' }, { proof, matches: ['Alarm'] }, { field: 'id' },
    { matches: ['Gone'] }, { eligible: ['Offline'] }, { dataset: 'device_kpi' },
    { group: 'port' }, { scope: 'site' }, { group: 'unknown' }]) {
    assert.equal(solve(bad).status, 'Blocked', JSON.stringify(bad));
  }
  const ports = solve({ dataset: 'port', kind: 'count', field: '', matches: [] });
  assert.deepEqual(ports.plan.route.map(e => e.target), ['network_device', 'site']);
  assert.ok(!ports.plan.operations.includes('Ratio'));
});

test('SQLite 覆盖含 FC 交换机的五域联合、站点去重、状态策略、空分母和跨页', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'ic-goals-'));
  const database = join(dir, 'test.db');
  const db = new DatabaseSync(database);
  let api;
  t.after(async () => { await api?.close(); db.close(); unlinkSync(database); rmdirSync(dir); });
  const records = seedSites(db);
  let detail=false, version=1;
  api = await openCapabilities({ model, database, snapshot:()=>version,
    authorize: (op, id) => (op === 'aggregate' || (op === 'detail' && detail)) && id === 'T1' });
  const denied=api.run(goal);
  assert.throws(()=>denied.select(0,'rate'),/无有效/);
  detail=true;
  const allowed=api.run(goal);
  allowed.rows[0].site='B';
  allowed.selectable[2].push('rate');
  assert.equal(allowed.select(0,'rate').devices.length,7);
  assert.equal(allowed.select(0,'online').devices.length,6);
  assert.throws(()=>allowed.select(2,'rate'),/无有效/);
  assert.throws(()=>allowed.select(0,'site'),/无有效/);
  detail=false;
  assert.throws(()=>allowed.select(0,'online'),/未授权/);
  detail=true;
  version++;
  assert.throws(()=>allowed.select(0,'rate'),/版本/);
  const changed = api.run(goal);
  db.exec("UPDATE EntNetworkElementView SET unifiedStatus='1' WHERE id='2'");
  assert.throws(()=>changed.select(0,'rate'),/counts mismatch/);
  db.exec("UPDATE EntNetworkElementView SET unifiedStatus='2' WHERE id='2'");
  for(const population of ['all','managed','network','server','storage']){
    for(const target of ['online_rate','count','online_count']){
      const stats=api.run({...goal,population,goal:target});
      const metric=target==='online_rate'?'rate':target==='count'?'total':'online';
      const set=metric==='online'?'online':'total';
      assert.equal(stats.select(0,metric).devices.length,stats.rows[0][set],population+'/'+target);
    }
  }
  const ports=api.run({...goal,population:'port',goal:'count'});
  assert.throws(()=>ports.select(0,'total'),/无有效/);
  detail=false;
  const run = options => {
    const result = api.run({ ...goal, ...options });
    assert.equal(result.status, 'Proven', result.reason);
    return result.rows;
  };
  assert.throws(() => run({ tenant: 'T2' }), /未授权/);
  for (const options of [{}, { population: 'network' }, { population: 'server' }, { population: 'storage' },
    { online: 'normal' }, { online: 'normal_alarm', denominator: 'registered' }, { population: 'managed' }]) {
    const rows = run(options);
    assert.deepEqual(rows.map(r => r.site), ['A','B','C']);
    for (const row of rows) {
      const members = new Map();
      for (const [kind,id,status,project,subnet,tenant='T1'] of records) {
        if (tenant !== 'T1' || kind === 5 || ![project,subnet].includes(row.site)) continue;
        if (options.population === 'managed' && kind === 4) continue;
        if (options.population === 'network' && kind !== 0 || options.population === 'server' && kind !== 1) continue;
        if (options.population === 'storage' && ![2,3].includes(kind)) continue;
        if (options.denominator === 'registered' && !['0','1','2','3'].includes(status)) continue;
        members.set(kind + '/' + id, status);
      }
      const online = [...members.values()].filter(s => s === '0' || s === '2' && options.online !== 'normal').length;
      assert.deepEqual([row.online,row.total,row.rate], [online,members.size,members.size ? online/members.size : null],
        JSON.stringify({ options, row }));
    }
  }
  assert.equal(run({ goal: 'count' })[0].total, 7);
  assert.equal(run({ goal: 'online_count' })[0].online, 6);
  assert.equal(run({})[0].rate, 6 / 7);
  assert.equal(api.check({ ...goal, denominator: 'other' }).status, 'Blocked');
  assert.equal(api.check({ ...goal, tenant: 'T1")' }).status, 'Blocked');
  assert.deepEqual(run({ goal: 'count', population: 'port' }).map(r => r.total), [2, 1, 0]);
  db.exec(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<220)
    INSERT INTO V_SITE SELECT 'Z'||i,'empty','T1' FROM n`);
  assert.equal(run({ population: 'network' }).length, 223);
  db.exec("INSERT INTO EntNetworkElementView(id,tenantId,unifiedStatus,projectId) VALUES ('1','T1','1','A')");
  assert.throws(() => run({ population: 'network' }), /冲突/);
});
