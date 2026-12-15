import {model} from './semantics.mjs';
import {sources} from './snapshot.mjs';
export const catalog={
  inventory:'当前各集群虚机数量与运行率',host_load:'当前各宿主机运行数量、CPU 超分比与内存分配比',
  daily:'各集群每日虚机等权 CPU 日均、当前 vCPU 加权日均',
  high:'各集群逐日 CPU 日均超限虚机占比',lossy:'各集群逐日有高丢包网卡的虚机占比（有有效网卡采样）',
  joint:'各集群逐日 CPU 日均超限且存在高丢包网卡的虚机占比（有效 CPU 分母，未知单列）',
  comparison:'按集群、日、虚机并列 CPU、内存与网络吞吐量',
  high_config:'高 CPU 虚机当前网卡数、磁盘容量',ranking:'各日按超限虚机数量排列采样时宿主机',
  low_use:'七天持续低利用且当前配置较高的运行虚机',
  history:'虚机历史宿主机驻留区间',moves:'窗口内跨宿主迁移事件',
  before_after:'迁移前后相邻驻留段内各最多一小时 CPU 均值',
  location:'采样时宿主机和集群',nic_day:'每网卡每日丢包率',
  health:'按集群逐日健康度（当前运行率与当日 CPU、网络达标率混合）',
  host_cpu:'宿主机采样日均 CPU',
};
export const details={inventory:['current_vm'],
  health:['current_vm','cpu_day','loss_vm']};
const q=(sql,...requires)=>({sql,requires});
export function domain({lowerSemantics,ratioOfSums}){
  const generated=lowerSemantics(model);
  const recipes={
    ...generated.recipes,
    current_vm:q(`select v.id vm_id,h.cluster_id,v.host_id,v.vcpu,v.ram,v.state,
      coalesce(v.state='running',0) running from @vms v join @hosts h on v.host_id=h.id`),
    inventory:q(`select c.id cluster_id,count(vm_id) total,coalesce(sum(running),0) running,
      avg(running) rate from @clusters c left join @current_vm v on c.id=v.cluster_id group by c.id`),
    host_load:q(`select h.id host_id,h.cluster_id,coalesce(sum(running),0) running,
      1.0*coalesce(sum(v.vcpu),0)/h.cores overcommit,1.0*coalesce(sum(v.ram),0)/h.ram allocation
      from @hosts h left join @current_vm v on h.id=v.host_id group by h.id`),
    // A cheaper shortcut cannot preserve historical attribution.
    shortcut:{...q('select r.*,v.host_id,v.cluster_id,date(ts,\'unixepoch\') day from @readings r join @current_vm v using(vm_id)'),
      output:'location',loses:['sample_location']},
    memory:q(`select cluster_id,day,vm_id,avg(mem) mem from @location where mem between 0 and 100 group by cluster_id,day,vm_id`),
    speed:q(`select cluster_id,day,vm_id,nic_id,8.0*${ratioOfSums('bytes','seconds')} bps
      from @net where bytes>=0 and seconds>0 group by cluster_id,day,vm_id,nic_id`),
    throughput:q('select cluster_id,day,vm_id,sum(bps) bps from @speed group by cluster_id,day,vm_id'),
    comparison:q(`select c.*,m.mem,t.bps from @cpu_day c left join @memory m using(cluster_id,day,vm_id)
      left join @throughput t using(cluster_id,day,vm_id)`),
    high_config:q(`select c.*,(select count(*) from @nics n where n.vm_id=c.vm_id) current_nics,
      (select sum(gib) from @disks d where d.vm_id=c.vm_id) current_gib from @cpu_day c where hot`),
    host_cpu:q(`select host_id,date(ts,'unixepoch') day,avg(cpu) cpu from @host_samples
      where ts >= $since and ts < $until and cpu between 0 and 100 group by host_id,day`),
    host_vm:q(`select day,host_id,vm_id,avg(cpu)>$cpu hot from @location where cpu between 0 and 100 group by day,host_id,vm_id`),
    ranking:q(`select day,host_id,sum(hot) overloaded,dense_rank() over(partition by day order by sum(hot) desc) position
      from @host_vm group by day,host_id`),
    low_use:q(`select vm_id,vcpu,max(cpu) peak from @cpu_day join @vms on vm_id=id
      where vcpu >= $cores and state='running' group by vm_id having count(distinct day)=7 and max(cpu)<$low`),
    moves:q(`select a.vm_id,a.host_id old_host,b.host_id new_host,b.start ts,a.start prior_start,b.stop next_stop
      from @history a join @history b on a.vm_id=b.vm_id and a.stop=b.start and a.host_id<>b.host_id
      where b.start >= $since and b.start < $until`),
    before_after:q(`select m.vm_id,m.ts,m.old_host,m.new_host,
      avg(case when r.ts<m.ts then cpu end) before_cpu,avg(case when r.ts>=m.ts then cpu end) after_cpu
      from @moves m left join @location r on r.vm_id=m.vm_id and r.cpu between 0 and 100
      and r.ts>=max(m.ts-3600,m.prior_start) and r.ts<min(m.ts+3600,coalesce(m.next_stop,$until))
      group by m.vm_id,m.ts`),
    health:q(`select h.cluster_id,h.day,i.rate current_running,1-h.share cpu_ok,1-l.share net_ok,
      100*($runningWeight*i.rate+$cpuWeight*(1-h.share)+$netWeight*(1-l.share)) score
      from @high h left join @lossy l using(cluster_id,day) left join @inventory i using(cluster_id)`),
  };
  return {sources,recipes,lineage:generated.lineage,scope:generated.scope,details:{...details,...generated.details},permissions:['unique_interval','stable_owner','mean_proof'],preserve:['sample_location']};
}
