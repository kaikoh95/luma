import {cpus,freemem,totalmem} from 'node:os'
import {statfsSync,readFileSync} from 'node:fs'
import {execFileSync} from 'node:child_process'

function cpu(){
  const list=cpus()
  let total=0,idle=0
  for(const {times} of list){
    idle+=times.idle
    total+=times.user+times.nice+times.sys+times.idle+times.irq
  }
  return {total,idle,cores:list.length}
}
export function availableMemory(os,read,free){
  try{
    if(os==='linux'){
      const match=/^MemAvailable:\s*(\d+) kB/m.exec(read())
      if(match) return Number(match[1])*1024
    }else if(os==='darwin'){
      const vm=read()
      const size=Number(vm.match(/page size of (\d+) bytes/)?.[1])
      const pages=Number(vm.match(/Pages free:\s+(\d+)/)?.[1])+Number(vm.match(/Pages inactive:\s+(\d+)/)?.[1])
      if(size && pages>=0) return size*pages
    }
  } catch { /* Fall back to the OS free-memory counter. */ }
  return free
}
export function systemSampler(dir){
  let last=cpu()
  return ()=>{
    const next=cpu(),delta=next.total-last.total
    const m={memoryTotalBytes:totalmem(),memoryAvailableBytes:0}
    if(next.cores) m.cores=next.cores
    if(delta>0 && next.cores===last.cores) m.cpuPercent=Math.round(Math.max(0,Math.min(100,100*(1-(next.idle-last.idle)/delta))))
    last=next
    const read=()=>process.platform==='darwin'?execFileSync('/usr/bin/vm_stat',[],{encoding:'utf8',timeout:750}):readFileSync('/proc/meminfo','utf8')
    m.memoryAvailableBytes=Math.min(m.memoryTotalBytes,availableMemory(process.platform,read,freemem()))
    try{
      const disk=statfsSync(dir)
      if(disk.blocks>0 && disk.bavail>=0 && Number.isSafeInteger(disk.blocks*disk.bsize)){
        m.diskTotalBytes=disk.blocks*disk.bsize
        m.diskAvailableBytes=disk.bavail*disk.bsize
      }
    }catch{ /* The platform may not expose filesystem statistics. */ }
    return m
  }
}
