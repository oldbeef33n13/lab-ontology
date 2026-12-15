import { resolve } from '../../../dari/packages/dari-core/src/index.ts';
import { readMean } from '../../../dari/packages/dari-model/src/observations.ts';
import { compileGrouped, validatedGroupExecutor, readContributors } from '../../../dari/packages/dari-model/src/grouped.ts';
export { compileGrouped };

export function runGrouped(knowledge, backend, request, canRead = () => false, version, epochMillis) {
  const { report, program } = compileGrouped(knowledge, backend, request);
  if (!program) return report;
  const scan = validatedGroupExecutor(backend);
  const { model, rows } = scan;
  const {contributors, ...summary} = report;
  if(contributors?.weight && !Number.isSafeInteger(epochMillis))throw Error('缺少分析时刻');
  const context=contributors?.weight?{epochMillis}:undefined;
  resolve(program, {}, { model, context, contextContractId: backend.options.contextContractId });
  const actions = contributors && canRead() ? contributors.actions : [];
  const selectable = rows.map(row => actions.filter(a => row[a.metric] != null &&
    (a.set==='reading'?row.valid:row[a.set]) > 0).map(a => a.metric));
  return { ...summary, rows:structuredClone(rows), selectable:structuredClone(selectable),
    evidence: [...report.evidence, { kind: 'Runtime', pages: scan.pages, groups: rows.length }],
    select(index, metric) {
      if (!Number.isSafeInteger(index) || !selectable[index]?.includes(metric)) throw Error('无有效贡献列');
      if (!canRead()) throw Error('明细未授权或数据版本改变');
      const {detail,domain,union} = contributors;
      const {set} = actions.find(a => a.metric === metric);
      const {weight,zone}=contributors;
      const devices = weight ? readMean(backend,detail,context,{row:rows[index],domain,weight,zone})
        : readContributors(backend,detail,{domain,union,set,row:rows[index]});
      if (!canRead()) throw Error('明细未授权或数据版本改变');
      return {...(weight?{subjects:devices}:{devices}),
        evidence:{kind:'Runtime',operation:'Trace',metric,set,weight,count:devices.length,snapshot:version}};
    },
  };
}
