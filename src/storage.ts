import { createReadStream, createWriteStream } from 'fs';
import { access, chmod, mkdir, rename } from 'fs/promises';
import { tmpdir } from 'os';
import path from 'path';
import type { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';

/** A folder that holds backups: a local directory, or an S3 bucket and prefix. */
export interface Storage {
  /** Where to build a backup before saving it. */
  prepareWorkParent(): Promise<string>;
  /** Move a finished file into storage and return its full location. */
  save(file: string, name: string): Promise<string>;
  /** Return a local path to a stored file, downloading into `workDir` if needed. */
  fetch(name: string, workDir: string): Promise<string>;
}

class LocalStorage implements Storage {
  constructor(private directory: string) {}

  // Same disk as the destination, so saving is an instant, all-or-nothing rename.
  async prepareWorkParent() {
    await mkdir(this.directory, { recursive: true });
    return this.directory;
  }

  async save(file: string, name: string) {
    const destination = path.join(this.directory, name);
    await chmod(file, 0o600);
    await rename(file, destination);
    return destination;
  }

  async fetch(name: string) {
    const file = path.join(this.directory, name);
    await access(file).catch(() => { throw new Error(`File not found: ${file}`); });
    return file;
  }
}

class S3Storage implements Storage {
  // Region and credentials come from the usual AWS environment and config files.
  // S3-compatible servers (AWS_ENDPOINT_URL) generally need path-style URLs.
  private client = new S3Client({
    forcePathStyle: Boolean(process.env.AWS_ENDPOINT_URL_S3 || process.env.AWS_ENDPOINT_URL),
  });

  constructor(private bucket: string, private prefix: string) {}

  private key(name: string) {
    return this.prefix ? `${this.prefix}/${name}` : name;
  }

  async prepareWorkParent() {
    return tmpdir();
  }

  async save(file: string, name: string) {
    const Key = this.key(name);
    await new Upload({
      client: this.client,
      params: { Bucket: this.bucket, Key, Body: createReadStream(file) },
    }).done();
    return `s3://${this.bucket}/${Key}`;
  }

  async fetch(name: string, workDir: string) {
    const Key = this.key(name);
    const file = path.join(workDir, name);
    try {
      const { Body } = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key }));
      await pipeline(Body as Readable, createWriteStream(file, { mode: 0o600 }));
    } catch (error) {
      if ((error as Error).name === 'NoSuchKey') throw new Error(`File not found: s3://${this.bucket}/${Key}`);
      throw error;
    }
    return file;
  }
}

export function openStorage(location: string): Storage {
  if (!location.startsWith('s3://')) return new LocalStorage(location);
  const [bucket, ...prefix] = location.slice('s3://'.length).split('/');
  if (!bucket) throw new Error(`Invalid S3 location "${location}": expected s3://bucket/prefix`);
  return new S3Storage(bucket, prefix.filter(Boolean).join('/'));
}

/** Split a backup's location into its folder and file name. */
export function splitLocation(location: string): { folder: string; name: string } {
  const slash = location.lastIndexOf('/');
  const name = location.slice(slash + 1);
  const folder = slash === -1 ? '.' : location.slice(0, slash) || '/';
  if (!name || folder === 's3:/') throw new Error(`"${location}" is not a backup file`);
  return { folder, name };
}
