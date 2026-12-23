import { createHash } from 'crypto';
import { createReadStream, rmSync } from 'fs';
import { mkdtemp, readFile, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import path from 'path';
import { pipeline } from 'stream/promises';
import { databases, type Connection, type DatabaseType } from './databases';
import { killRunningTools } from './run';
import { openStorage, splitLocation } from './storage';

/** Saved next to each backup as `<backup>.json`. */
interface Manifest {
  type: DatabaseType;
  database: string;
  createdAt: string;
  sha256: string;
}

async function sha256(file: string): Promise<string> {
  const hash = createHash('sha256');
  await pipeline(createReadStream(file), hash);
  return hash.digest('hex');
}

/** Run `work` with a private directory that is removed afterwards, even on Ctrl-C. */
async function withWorkDir<T>(parent: string, work: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(path.join(parent, '.db-backup-'));
  const cleanUp = () => rmSync(dir, { recursive: true, force: true });
  const interrupted = () => {
    killRunningTools();
    cleanUp();
    process.exit(130);
  };
  process.once('SIGINT', interrupted).once('SIGTERM', interrupted);
  try {
    return await work(dir);
  } finally {
    process.off('SIGINT', interrupted).off('SIGTERM', interrupted);
    cleanUp();
  }
}

/** Back up a database and return the location of the backup file. */
export async function backup(type: DatabaseType, connection: Connection, to: string): Promise<string> {
  const database = databases[type];
  const storage = openStorage(to);

  return withWorkDir(await storage.prepareWorkParent(), async (dir) => {
    const createdAt = new Date().toISOString();
    const safeName = connection.name.replace(/[^\w.-]/g, '_');
    const name = `${safeName}-${createdAt.replace(/[:.]/g, '-')}.${database.extension}`;

    const file = path.join(dir, name);
    await database.dump(connection, file);

    const manifest: Manifest = { type, database: connection.name, createdAt, sha256: await sha256(file) };
    const manifestFile = `${file}.json`;
    await writeFile(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`);

    // Manifest last: a backup that has one is known to be complete.
    const location = await storage.save(file, name);
    await storage.save(manifestFile, `${name}.json`);
    return location;
  });
}

/** Restore a backup into an empty database. Everything is checked before writing. */
export async function restore(type: DatabaseType, connection: Connection, from: string): Promise<void> {
  const database = databases[type];
  const { folder, name } = splitLocation(from);
  const storage = openStorage(folder);

  await withWorkDir(tmpdir(), async (dir) => {
    const manifest: Manifest = JSON.parse(await readFile(await storage.fetch(`${name}.json`, dir), 'utf8'));
    if (manifest.type !== type) {
      throw new Error(`This is a ${manifest.type} backup, but --db is ${type}`);
    }
    if (!(await database.isEmpty(connection))) {
      throw new Error(`Database "${connection.name}" is not empty. Restore into an empty database instead`);
    }
    const file = await storage.fetch(name, dir);
    if ((await sha256(file)) !== manifest.sha256) {
      throw new Error('The backup file is damaged: its checksum does not match. Nothing was restored');
    }
    await database.restore(connection, file, manifest.database);
  });
}
