// @ts-check
import { randomBytes } from 'node:crypto';

const MAX_OPEN = 8;

export function dashboardCodes({ clock = Date.now, bytes = randomBytes } = {}) {
  const open = new Map(); // code -> { family, born, ttl }, oldest first
  const used = new Map(); // code -> family; never pruned, so a late second use still counts
  const keys = new Map(); // key -> family; keys of ended families stay, so they cannot begin a new one

  const fresh = () => bytes(32).toString('base64url');
  const expired = ({ born, ttl }) => clock() - born >= ttl;

  function end(family) {
    family.ended = true;
    for (const [code, entry] of open) if (entry.family === family) open.delete(code);
  }

  return {
    mint({ ttl = 60000, key = null } = {}) {
      const family = keys.get(key) ?? { ended: false };
      const code = fresh();
      // A code of an ended family is never stored: it is not open and must not evict one.
      if (family.ended) return code;
      for (const [other, entry] of open) if (expired(entry)) open.delete(other);
      if (open.size >= MAX_OPEN) open.delete(open.keys().next().value);
      open.set(code, { family, born: clock(), ttl });
      return code;
    },
    redeem(code) {
      const spent = used.get(code);
      if (spent) {
        end(spent);
        return null;
      }
      const entry = open.get(code);
      if (!entry) return null;
      open.delete(code);
      if (expired(entry)) return null;
      used.set(code, entry.family);
      const key = fresh();
      keys.set(key, entry.family);
      return key;
    },
    owns: key => keys.get(key)?.ended === false,
    close() {
      open.clear();
      used.clear();
      keys.clear();
    },
  };
}
