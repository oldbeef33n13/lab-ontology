import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { TeloraWasm } from '../../../dari/packages/dari-model/src/telora-wasm.mjs';
import { encodeLocatedInput } from '../../../dari/packages/dari-model/src/located-input.mjs';
import { readBuildInformation } from '../../../dari/packages/dari-model/src/service-metadata.ts';

// 只适配协议。所有状态和证明均由本次加载的模型计算。
export function loadModel(path) {
  const bytes = readFileSync(path);
  const wasm = new TeloraWasm(bytes);
  // 单位、显示名等沿用知识发布元数据，不参与证明。
  const instructions = readBuildInformation(bytes)?.['ontology.knowledge']?.data?.instructions ?? [];
  const descriptions = new Map(instructions.filter(([op]) => op === 'dataset').map(([, d]) => [d.id, d]));
  function request(method, input) {
    if (!['inventory','catalog','discover', 'compose', 'derive', 'verify', 'explain', 'solve'].includes(method))
      throw Error('未知能力方法');
    const { dataset, metric = '', recipe = '', weight = '', policy = '',
      steps = [], expected = [], trace = false } = input;
    const { kind, group, scope, field = '', matches = [], eligible = [], proof = '' } = input;
    const wire = method === 'catalog'||method==='inventory' ? {} : method === 'solve' ? { dataset, kind, group, scope, field, matches, eligible, proof }
      : { dataset, metric, recipe, weight, policy, expected, trace,
      steps: steps.map(({ op, field = '', keys = [], reverse = false }) => ({ op, field, keys, reverse })) };
    const packet = encodeLocatedInput({ method: 'ontology/model', input: { method: 'capability.' + method, input: wire } });
    const response = wasm.request(packet);
    if (response.error) throw Error('能力服务调用失败，请检查模型版本和请求 ' + JSON.stringify(response.diagnostics));
    const result = response.ok;
    if (method === 'solve'||method==='catalog'||method==='inventory') return result;
    if (result.state?.reason) return { ...result, reason: result.state.reason };
    if (method === 'explain') return { ...result, status: result.result.status, reason: result.result.state.reason };
    if (method === 'discover') {
      const { facts, recipes, relations } = result;
      const d = descriptions.get(dataset);
      const metrics = facts.members.filter(m => m.observation).map(m => {
        const source = d?.fields.find(f => f.name === m.field);
        const group = d?.samples.find(s => s.field === m.field)?.definition;
        return { field: m.field, member: m.symbol, type: source?.type, unit: source?.unit,
          nullable: source?.nullable, statistics: group ? [group.primary, ...group.summaries] : [],
          meanType: m.result, mean: facts.avg && m.result != null, repeatMean: m.repeat_mean };
      });
      return structuredClone({ ...facts, id: dataset, metrics, roles: d?.roles, subjects: d?.subjects, recipes, relations });
    }
    return result;
  }
  return {
    implementationId: createHash('sha256').update(bytes).update('Sqlite').digest('hex'),
    discover: dataset => request('discover', { dataset }), request,
  };
}
