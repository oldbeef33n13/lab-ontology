// VM identity remains stable across migrations. Daily values use all valid
// samples for that VM, regardless of the number of residence segments.
const cpu={kind:'mean',value:'cpu',unit:'percent',min:0,max:100,permit:'mean_proof'};
export const temporal={
  series:{vm:{keys:['vm_id'],port:'location',clock:'ts',step:86400,
    metrics:{cpu,memory:{...cpu,value:'mem'}}}},
  events:{migration:{keys:['vm_id'],port:'moves',clock:'ts',start:'prior_start',stop:'next_stop',
    context:['old_host','new_host'],metrics:{
      cpu:{...cpu,source:'location',clock:'ts',better:'decrease'},
      loss:{source:'net',clock:'ts',kind:'ratioOfSums',unit:'percent',min:0,value:'drops',divisor:'attempts',bounded:true,better:'decrease'},
    }}}
};
