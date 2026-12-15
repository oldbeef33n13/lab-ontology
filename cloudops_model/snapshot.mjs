// UTC epoch seconds. This laboratory snapshot assumes stable NIC ownership,
// fixed cluster membership of hosts and immutable capacities in the window.
import {DatabaseSync} from 'node:sqlite';
const schema={
  regions:'id text',
  clusters:'id text,region_id text',
  hosts:'id text,cluster_id text,cores integer,ram integer',
  vms:'id text,host_id text,state text,vcpu integer,ram integer',
  networks:'id text,region_id text',
  subnets:'id text,network_id text',
  nics:'id text,vm_id text,subnet_id text',
  disks:'id text,vm_id text,gib integer',
  stays:'vm_id text,host_id text,start integer,stop integer',
  readings:'vm_id text,ts integer,cpu real,mem real',
  packets:'nic_id text,ts integer,drops integer,attempts integer,bytes integer,seconds integer',
  host_samples:'host_id text,ts integer,cpu real',
};
const keys={stays:'vm_id,start',readings:'vm_id,ts',packets:'nic_id,ts',host_samples:'host_id,ts'};
export const sources=Object.keys(schema);
export function snapshot(data,tenant){
  if(typeof tenant!=='string'||!tenant.trim())throw Error('TENANT_REQUIRED');
  const db=new DatabaseSync(':memory:');
  try {
    for(const [name,columns] of Object.entries(schema)){
      const size=columns.split(',').length+1;
      db.exec('create table '+name+'(tenant_id text,'+columns+',primary key(tenant_id,'+(keys[name]??'id')+')) strict');
      const add=db.prepare('insert into '+name+' values ('+Array(size).fill('?').join(',')+')');
      for(const row of data[name])if(row[0]===tenant)add.run(...row);
    }
    const reject=(sql,code)=>{if(db.prepare(sql).get())throw Error(code)};
    for(const [name,columns] of Object.entries(schema)){
      for(const [,role] of columns.matchAll(/(\w+)_id text/g)){
        reject(`select 1 from ${name} a left join ${role}s b on a.${role}_id=b.id where b.id is null`,'MISSING_'+role);
      }
    }
    reject('select 1 from hosts where not coalesce(cores>0 and ram>0,0)','INVALID_HOST');
    reject('select 1 from vms where not coalesce(vcpu>0 and ram>0,0)','INVALID_VM');
    reject(`select 1 from stays a left join stays b on a.vm_id=b.vm_id and b.start>a.start
      where (a.stop is not null and a.stop<=a.start) or b.start<coalesce(a.stop,9223372036854775807)`,'AMBIGUOUS_STAY');
    reject(`select 1 from vms v left join stays s on s.vm_id=v.id and s.stop is null
      where s.host_id is not v.host_id`,'STALE_LOCATION');
    reject(`select 1 from (select vm_id,ts from readings union select vm_id,ts from packets join nics on nic_id=id) r
      left join stays s on r.vm_id=s.vm_id and ts>=start and (stop is null or ts<stop)
      where s.host_id is null`,'UNBOUND_SAMPLE');
    return db;
  } catch(e){db.close();throw e}
}

export const end=Date.parse('2026-12-15T00:00:00Z')/1000;
export function synthetic(){
  const start=end-7*86400, move=end-43200;
  const rows={
    regions:[['east']],clusters:[['A','east'],['B','east'],['empty','east']],
    hosts:[['h1','A',4,16],['h2','B',8,32],['h3','A',4,16]],
    vms:[['x','h2','running',4,8],['y','h1','running',2,4],['z','h1','running',4,8],
         ['idle','h1','stopped',2,4],['low','h2','running',8,8]],
    networks:[['prod','east']],subnets:[['s','prod']],
    nics:[['x1','x','s'],['x2','x','s'],['y1','y','s'],['z1','z','s'],['i1','idle','s'],['l1','low','s']],
    disks:[['d1','x',64],['d2','x',128]],
    stays:[['x','h1',start,move],['x','h2',move,null],['y','h1',start,null],
           ['z','h1',start,null],['idle','h1',start,null],['low','h2',start,null]],
    readings:[],packets:[],host_samples:[],
  };
  for(let day=start;day<end;day+=86400){
    const am=day+41400,pm=day+43200;
    rows.readings.push(['x',am,90,60],['x',pm,70,30],['y',am,82,50],['z',am,88,40],
      ['idle',am,null,null],['low',am,8,25]);
    rows.packets.push(['x1',am,2,100,1000,10],['x2',am,0,200,4000,20],
      ['x1',pm,0,900,1000,10],['y1',am,1,100,500,10],['z1',am,0,0,0,10],['l1',am,0,50,500,10]);
    rows.host_samples.push(['h1',am,60],['h2',am,30]);
  }
  for(const table of Object.values(rows)){
    const copy=[...table];
    table.length=0;
    for(const tenant of ['demo','other'])for(const row of copy)table.push([tenant,...row]);
  }
  return rows;
}
