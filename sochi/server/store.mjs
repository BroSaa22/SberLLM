import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';

export function createTripStore(directory) {
  const values = new Map();
  const work = new Map();
  function read(type, id) {
    if (!directory) return values.get(type + ':' + id);
    try {
      return JSON.parse(readFileSync(join(directory, type, id + '.json'), 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      return undefined;
    }
  }
  function save(type, id, value) {
    if (!directory) return values.set(type + ':' + id, value);
    const folder = join(directory, type);
    const target = join(folder, id + '.json');
    const temporary = join(folder, id + '.' + randomUUID() + '.tmp');
    mkdirSync(folder, { recursive: true });
    try {
      writeFileSync(temporary, JSON.stringify(value), { flag: 'wx', mode: 0o600 });
      renameSync(temporary, target);
    } catch (error) {
      try { unlinkSync(temporary); } catch { /* The temporary file may not exist. */ }
      throw error;
    }
  }
  return {
    withChat(id, action) {
      const current = (work.get(id) ?? Promise.resolve()).catch(() => {}).then(async () => {
        const state = read('chats', id) ?? {};
      return action(state, (value) => save('chats', id, value), () => {
        if (!directory) return values.delete('chats:' + id);
        try {
          unlinkSync(join(directory, 'chats', id + '.json'));
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
        }
      });
      });
      work.set(id, current);
      return current.finally(() => { if (work.get(id) === current) work.delete(id); });
    },
  };
}

