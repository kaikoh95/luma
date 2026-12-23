// The named conditions of a baseline run and the pace of its attempts. The
// measuring pieces and the published record share these numbers, so they
// change only together with the step's contract.
export const profiles={
  // 0 means no cap
  none:{rttMs:0,downKbps:0,upKbps:0,cpuSlowdown:1,viewport:[1220,870],touch:false},
  constrained:{rttMs:400,downKbps:400,upKbps:400,cpuSlowdown:1,viewport:[1220,870],touch:false},
  'slow-mobile':{rttMs:150,downKbps:1600,upKbps:750,cpuSlowdown:4,viewport:[390,844],touch:true}
}
// turnMs and saveMs: the least time between two starts on the portal
export const pace={turnMs:5000,saveMs:1500,keyMs:100}
