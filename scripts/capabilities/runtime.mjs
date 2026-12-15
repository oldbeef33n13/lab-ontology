import { check, resolve } from '../../../dari/packages/dari-core/src/index.ts';
import { createIntegration, deviceQuery, planDeviceDrill, preflightInteractions }
  from '../../../dari/packages/dari-model/src/index.ts';
import { inspectDrill, rulesFor } from '../../../dari/packages/dari-model/src/device-query.ts';
import { loadModel, plan } from './ic.mjs';
import { compileGrouped, runGrouped } from './grouped.mjs';

// 宿主保管编译结果、运行参数和图点，调用者只能选择已展示的点。
export async function openCapabilities({ model, database, authorize, snapshot }) {
  const knowledge = loadModel(model);
  const backend = await createIntegration({ model, database, checkOnly: !database });
  if (backend.checker.implementationId !== knowledge.implementationId) {
    await backend.close();
    throw Error('模型在读取知识后发生变化');
  }
  function compile(request) {
    if ('goal' in request) return compileGrouped(knowledge, backend, request);
    const candidate = plan(knowledge, request);
    if (candidate.status !== 'Proven') return { report: candidate };
    const { source, proof, drill, bySite, input } = candidate;
    const { evidence } = proof;
    let program;
    try {
      program = check(source, backend.checker, backend.options);
    } catch (error) {
      return { report: { status: 'Blocked', reason: error.message, evidence } };
    }
    const binding = program.bindings.get('daily');
    const expected = binding?.result?.keyColumns?.map(k => k === 'site' ? 'raw_project_id' : k) ?? [];
    const verified = knowledge.request('verify', { ...input, expected, steps: evidence.map(e => e.step),
      trace: drill.status === 'Conditional' });
    if (verified.status !== 'Proven') return { report: verified };
    const axes = { x: 'day', ...(bySite ? { series: 'site' } : {}), value: 'reading' };
    const rules = rulesFor(program.interactions, 'daily', axes.value, 'trend');
    const inspected = inspectDrill(binding, axes, rules);
    const target = inspected.targets.includes('device') && drill.status === 'Conditional';
    const report = {
      status: 'Proven', source, evidence: [
        { kind: 'Declared', operation: 'Observe', dataset: input.dataset, metric: candidate.observation },
        ...verified.evidence.map(({ step, after }) => ({ kind: 'Derived', operation: step.op, step, after })),
        { kind: 'Checked', operation: 'DARI', contract: backend.checker.contractId,
          implementation: knowledge.implementationId, keys: binding.result.keyColumns, targets: inspected.targets }],
      interaction: target ? drill : { status: 'Blocked', reason: drill.reason ?? inspected.reason ?? '未证明设备下钻' },
      preflight: preflightInteractions(program),
    };
    return { report, program };
  }
  return {
    request: knowledge.request,
    discover: knowledge.discover,
    check: request => compile(request).report,
    run(request, epochMillis) {
      const input = structuredClone(request);
      const { tenant } = input;
      if (!database || authorize?.('aggregate', tenant) !== true) throw Error('汇总未授权');
      const version = snapshot?.();
      const stable = () => (typeof version === 'string' || Number.isSafeInteger(version)) && version === snapshot?.();
      const canRead = () => authorize('aggregate', tenant) === true && authorize('detail', tenant) === true && stable();
      if ('goal' in input) return runGrouped(knowledge, backend, input, canRead, version, epochMillis);
      if (!Number.isSafeInteger(epochMillis)) throw Error('缺少分析时刻');
      const { report, program } = compile(input);
      if (!program) return report;
      let drill;
      const result = resolve(program, {}, {
        model: backend.executor, contextContractId: backend.options.contextContractId,
        context: { epochMillis }, onLine: line => { drill = planDeviceDrill(line); },
      });
      const rows = result.interactionChart?.rows ?? [];
      if (rows.length >= 500) throw Error('达到行数上限，无法证明趋势完整');
      const available = report.interaction.status === 'Conditional' && drill?.targets.includes('device');
      const enabled = available && canRead();
      const selectable = rows.map((_, i) => Boolean(enabled && drill.points[i]));
      return {
        ...report, rows,
        selectable: [...selectable],
        select(index) {
          if (!Number.isSafeInteger(index) || !selectable[index]) throw Error('无有效贡献点');
          if (!canRead()) throw Error('明细未授权或数据版本改变');
          const { points, targets, ...rest } = drill;
          const page = deviceQuery(backend, report.source, { ...rest, point: points[index], target: 'device' }, false);
          if (page.truncated || !canRead()) throw Error('贡献者不完整、授权或数据版本改变');
          if (page.internalTenants?.length !== page.devices.length || page.internalTenants.some(id => id !== tenant))
            throw Error('贡献设备租户与汇总范围不一致');
          return { devices: page.devices, evidence: { kind: 'Runtime', operation: 'Trace',
            count: page.devices.length, snapshot: version } };
        },
      };
    },
    close: () => backend.close(),
  };
}
