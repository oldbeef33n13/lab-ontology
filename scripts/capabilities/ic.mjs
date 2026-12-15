import { meanStages } from '../../../dari/packages/dari-model/src/metric-reduction.ts';
export { loadModel } from '../../ontology/tools/capability.mjs';

const site = 'raw_project_id';
const device = 'res_id';
const choice = (reason, choices) => ({ status: 'Ambiguous', reason, choices });
const deny = reason => ({ status: 'Blocked', reason });

export function plan(model, { metric, tenant, zone, attribution, weight, policy, days = 7,
  drillDown = 'auto', recipe = 'site_daily' }) {
  if (!['cpu_usage', 'mem_usage'].includes(metric)) return deny('未知 IC 设备指标');
  if (!['daily', 'site_daily'].includes(recipe)) return deny('不支持的 IC 展示组合');
  const bySite = recipe === 'site_daily';
  if (bySite && attribution == null) return choice('请确认站点归属', ['recorded-project']);
  if (bySite ? attribution !== 'recorded-project' : attribution != null) return deny('站点归属与分组不匹配');
  if (!['auto', 'off'].includes(drillDown)) return deny('未知下钻策略');
  if (typeof tenant !== 'string' || !/^[\w.-]+$/.test(tenant)) return deny('租户标识无效');
  if (typeof zone !== 'string' || !/^[\w/+.-]+$/.test(zone)) return deny('时区无效');
  try { new Intl.DateTimeFormat('zh', { timeZone: zone }); } catch { return deny('时区无效'); }
  if (!Number.isInteger(days) || days < 1 || days > 31) return deny('完整自然日数须在 1 至 31 之间');
  const dataset = 'device_kpi';
  const facts = model.discover(dataset);
  if ((weight != null && typeof weight !== 'string') || (policy != null && typeof policy !== 'string'))
    return deny('权重和策略必须是字符串');
  const input = { dataset, metric, recipe, weight: weight ?? '', policy: policy ?? '' };
  const proof = model.request('compose', input);
  if (proof.status === 'Ambiguous') return choice(proof.reason, ['sample', 'subject']);
  if (proof.status !== 'Proven') return proof;
  const { evidence, state, traceable } = proof;
  const column = field => {
    const name = facts.members.find(m => m.field === field)?.symbol;
    if (!/^[a-z_]\w*$/.test(name ?? '')) throw Error('未发布的列 ' + field);
    return 'k.' + name;
  };
  const lineage = { identity: state.lineage, nonNull: metric, zone, tenant, days, attribution };
  const drill = drillDown === 'off' ? deny('已关闭下钻') : traceable
    ? { status: 'Conditional', keys: state.grain, lineage, requires: ['授权', '快照一致', '贡献者复算'] }
    : deny('无法验证贡献主体');
  const binding = { metric, zone, tenant, days, bySite, clock: facts.clock, evidence, weight: state.weight };
  return { status: 'Proven', proof, input, drill, bySite, observation: facts.metrics.find(m => m.field === metric),
    source: render(binding, column, drill.status === 'Conditional') };
}

// 直接引用 KPI 的站点，无需连接当前资产。DARI 由已证明的分组阶段生成。
function render(state, column, allowDrill) {
  const { tenant: equals, days: completeDays, bySite } = state;
  const labels = { day: 'day', [site]: 'site', [device]: 'device' };
  const columns = {
    day: `calendar_bucket(${column(state.clock)}, CalendarUnit::Day, zone)`,
    [site]: bySite ? column(site) : undefined, [device]: state.weight === 'subject' ? column(device) : undefined,
  };
  const {input,stages:groups} = meanStages(state.evidence.map(e => e.step),labels,columns,column(state.metric));
  const title = state.metric === 'cpu_usage' ? 'CPU' : '内存';
  const weighting = state.weight === 'sample' ? '有效采样等权' : '有有效采样的设备等权';
  return `data ctx = context! { now: Context::Now };
data zone = TimeZone("${state.zone}");
data days = time_windows({epoch_millis: ctx.now, time_zone: zone},
    {unit: TimeUnit::Day, count: ${completeDays}, mode: WindowMode::Complete});
data start = days[0].start.date_time_utc;
data end = days[${completeDays - 1}].end.date_time_utc;
data daily = query_remote! {
    let samples = from(ic::NetworkDeviceKpi::SOURCE).as!(k);
    let scoped = samples
        |> filter(${column(state.clock)} >= start && ${column(state.clock)} < end)
        |> filter(${column('tenant_id')} == ic::TenantId("${equals}"));
${groups.join('\n')}
    ${input} |> order_by(asc(${input}.day)${bySite ? `, asc(${input}.site)` : ''}) |> top(500)
};
${allowDrill ? '' : 'interaction! { on daily.reading in trend { drill_down(by: ic::NetworkDevice::SOURCE, mode: off); } }'}
answer tree! { Answer [
    p ["最近 ${completeDays} 个完整自然日，${bySite ? '按采样记录的项目站点 ID 分组，' : ''}${weighting}。"],
    LineChart(view="trend", data=daily, spec={
        title: "${bySite ? '各站点' : ''}网络设备 ${title} 日均利用率", x: $.day, ${bySite ? 'series: $.site, ' : ''}value: $.reading,
        formats: {day: {time_zone: zone, date_style: DateStyle::Date}}
    })
] };`;
}
