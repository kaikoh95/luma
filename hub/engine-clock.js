// @ts-check
/** @import {Clock} from '../types/engine.js' */
/** @returns {Clock} */
export function realClock() {
  /** @type {Clock} */
  const port = {
    now: () => Date.now(),
    sleep(ms, signal) {
      if (signal?.aborted) return Promise.resolve()
      return new Promise(resolve => {
        const done = () => {
          clearTimeout(timer)
          signal?.removeEventListener('abort', done)
          resolve()
        }
        const timer = setTimeout(done, ms)
        signal?.addEventListener('abort', done, {once: true})
      })
    },
    every(ms, fn) {
      const timer = setInterval(fn, ms)
      return () => clearInterval(timer)
    },
    skew: offset => skewed(port, offset)
  }
  return port
}

/** @type {(base: Clock, offset: number) => Clock} */
const skewed = (base, offset) => ({...base, now: () => base.now() + offset, skew: more => skewed(base, offset + more)})
