import { describe, it, expect } from 'vitest';
import { CachedFileSystem, MemoryCacheStore } from '../src/index';
import type { CacheableFileSystem } from '../src/types.js';

/**
 * 已删除的文件仍留在缓存的目录清单里时，每次读到 404 都会重新发一次 GET，
 * 因为目录清单按 revision 复用、删除不会改变 revision。
 * 这里锁住「404 之后把父目录清单作废」这一自愈行为。
 */
function createInner(files: Record<string, string>) {
  const calls: string[] = [];
  const inner: CacheableFileSystem = {
    async readdir(path: string) {
      calls.push(`readdir:${path}`);
      const prefix = path === '/' ? '' : `${path}/`;
      return Object.keys(files)
        .filter((f) => f.startsWith(prefix) && !f.slice(prefix.length).includes('/'))
        .map((f) => f.slice(prefix.length));
    },
    async readFile(path: string) {
      calls.push(`readFile:${path}`);
      if (!(path in files)) {
        const err = new Error(`File not found: ${path}`) as Error & { code: string };
        err.code = 'ENOENT';
        throw err;
      }
      return new TextEncoder().encode(files[path]);
    },
    async getRevision() {
      calls.push('getRevision');
      return 'stable-rev'; // 删除不会改变 revision —— 与 RemoteStorage 的 ETag 行为一致
    },
  } as unknown as CacheableFileSystem;
  return { inner, calls };
}

describe('CachedFileSystem 对 404 的自愈', () => {
  it('读到 404 后作废父目录清单，后续 readdir 不再列举该文件', async () => {
    const files: Record<string, string> = { '/d/live.json': 'a', '/d/dead.json': 'b' };
    const { inner, calls } = createInner(files);
    const fs = new CachedFileSystem(inner, new MemoryCacheStore());

    expect((await fs.readdir('/d')).sort()).toEqual(['dead.json', 'live.json']);

    delete files['/d/dead.json']; // 服务端删除，缓存清单仍是旧的
    await expect(fs.readFile('/d/dead.json')).rejects.toThrow(/not found/i);

    expect(await fs.readdir('/d')).toEqual(['live.json']);
    expect(calls.filter((c) => c === 'readFile:/d/dead.json')).toHaveLength(1);
  });
});


