// UTC seconds, Pod-wide millicores at a single timestamp, observed restart
// increments per interval. Duplicate facts model a replayed collection batch.
export const end=Date.parse('2026-12-15T00:00:00Z')/1000;
export function synthetic(){
  const pods=[],usage=[],restarts=[];
  for(const [cluster_id,namespace,uid,name] of [
    ['east','pay','a','api'],['east','pay','b','api'],['east','pay','c','worker'],
    ['east','pay','d','old'],['east','pay','e','queue'],['east','web','f','api'],
    ['west','pay','a','api'],
  ]){
    const identity={tenant_id:'demo',cluster_id,uid};
    pods.push({...identity,namespace,name});
    for(let start=end-7*86400;start<end;start+=86400){
      const ts=start+3600;
      const cpu=(used_mc,request_mc,offset=0)=>usage.push({...identity,ts:ts+offset,used_mc,request_mc});
      const event=(container,delta)=>restarts.push({...identity,ts,container,delta});
      if(cluster_id==='west'){cpu(100,500);event('app',1);continue}
      if(uid==='a'){
        cpu(120,100);cpu(500,1000,3600);
        event('app',1);event('sidecar',2);
      }
      if(uid==='b'){cpu(400,500);event('app',2)}
      if(uid==='c'){cpu(450,500);event('app',-1)}
      if(uid==='d'){cpu(100,0);event('app',3)}
      if(uid==='e'){cpu(1000,1000);event('app',0)}
      if(uid==='f'){cpu(900,1000);event('app',1)}
    }
  }
  usage.push({...usage[0]});
  restarts.push({...restarts[0]});
  for(const rows of [pods,usage,restarts])rows.push({...rows[0],tenant_id:'other'});
  return {pods,usage,restarts};
}
