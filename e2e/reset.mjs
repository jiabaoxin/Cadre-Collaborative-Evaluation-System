import { rm } from 'node:fs/promises';
import { resolve } from 'node:path';

for (const suffix of ['', '-shm', '-wal']) {
  await rm(resolve(`data/e2e.db${suffix}`), { force: true });
}
