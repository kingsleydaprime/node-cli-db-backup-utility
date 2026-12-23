// Runs the built CLI against the throwaway servers in compose.yml.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readdir, readFile, stat, truncate, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { CreateBucketCommand, S3Client } from '@aws-sdk/client-s3';
import { BSON, Decimal128, Long, MongoClient } from 'mongodb';
import pg from 'pg';

const CLI = path.resolve('dist/cli.js');
// Quotes, spaces, a variable, a command and non-ASCII: all must arrive untouched.
const PASSWORD = `p'a"s $HOME; touch /tmp/PWNED #\\é`;
const ODD_NAME = `odd $HOME 'name`;

const work = await mkdtemp(path.join(tmpdir(), 'test-'));
const shims = path.join(work, 'shims');
const argLog = path.join(work, 'args.log');

/** Run the CLI in its own directory; tools go through shims that log their arguments. */
function cli(args: string[], env: Record<string, string> = {}) {
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
    const child = spawn('node', [CLI, ...args], {
      cwd: work,
      env: { ...process.env, PATH: `${shims}:${process.env.PATH}`, DB_PASSWORD: PASSWORD, ...env },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (data) => { stdout += data; });
    child.stderr.on('data', (data) => { stderr += data; });
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

async function cliOk(args: string[]): Promise<string> {
  const result = await cli(args);
  assert.equal(result.code, 0, result.stderr);
  assert.ok(!(result.stdout + result.stderr).includes(PASSWORD), 'password was printed');
  return result.stdout.trim();
}

async function cliFails(args: string[], message: RegExp, env?: Record<string, string>) {
  const result = await cli(args, env);
  assert.notEqual(result.code, 0, 'expected the command to fail');
  assert.match(result.stderr, message);
}

/** What the tests need from each database. */
interface Server {
  type: 'postgres' | 'mongodb';
  args(name: string): string[];
  /** Make the database exist and be empty. */
  wipe(name: string): Promise<void>;
  seed(name: string): Promise<void>;
  /** Every record, index and other object, in a comparable form. */
  snapshot(name: string): Promise<unknown>;
}

const pgConfig = { host: 'postgres', user: 'postgres', password: 'admin-password' };

async function withPg<T>(database: string, use: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ ...pgConfig, database });
  await client.connect();
  try {
    return await use(client);
  } finally {
    await client.end();
  }
}

const postgres: Server = {
  type: 'postgres',
  args: (name) => ['--db', 'postgres', '--host', 'postgres', '--user', 'backup', '--name', name],

  async wipe(name) {
    await withPg('postgres', async (client) => {
      const id = client.escapeIdentifier(name);
      await client.query(`DROP DATABASE IF EXISTS ${id} WITH (FORCE)`);
      await client.query(`CREATE DATABASE ${id}`);
    });
  },

  async seed(name) {
    await withPg(name, (client) => client.query(`
      CREATE EXTENSION pgcrypto;
      CREATE SCHEMA sales;
      CREATE TYPE sales.status AS ENUM ('new', 'paid');
      CREATE TABLE sales.customers (id serial PRIMARY KEY, name text NOT NULL UNIQUE);
      CREATE TABLE orders (
        id bigserial PRIMARY KEY,
        customer_id int NOT NULL REFERENCES sales.customers,
        status sales.status NOT NULL DEFAULT 'new',
        total numeric(20, 4) CHECK (total >= 0),
        placed_at timestamptz,
        details jsonb,
        tags text[],
        file bytea
      );
      CREATE INDEX orders_paid ON orders (placed_at DESC) WHERE status = 'paid';
      CREATE VIEW paid_orders AS SELECT * FROM orders WHERE status = 'paid';
      CREATE FUNCTION double(n int) RETURNS int LANGUAGE sql AS 'SELECT n * 2';
      INSERT INTO sales.customers (name) VALUES ('Zoë 🎉'), ('日本語'), (E'tab\\tnew\\nline'), ('');
      INSERT INTO orders (customer_id, status, total, placed_at, details, tags, file)
        SELECT 1 + i % 4, CASE WHEN i % 3 = 0 THEN 'paid' ELSE 'new' END::sales.status,
          i * 12345.6789, '2024-02-29 23:59:59.123456+01'::timestamptz + i * interval '1 hour',
          jsonb_build_object('n', i, 'nested', jsonb_build_array(null, true, '"é"')),
          ARRAY['a,b', NULL, i::text], decode(md5(i::text), 'hex')
        FROM generate_series(1, 2000) i;
      INSERT INTO orders (customer_id) VALUES (1);
    `));
  },

  snapshot: (name) => withPg(name, async (client) => {
    const rows = async (sql: string) => (await client.query({ text: sql, rowMode: 'array' })).rows;
    const schemas = `('public', 'sales')`;
    return {
      customers: await rows('SELECT c::text FROM sales.customers c ORDER BY id'),
      orders: await rows('SELECT o::text FROM orders o ORDER BY id'),
      view: await rows('SELECT count(*) FROM paid_orders'),
      function: await rows('SELECT double(21)'),
      sequences: await rows('SELECT schemaname, sequencename, last_value FROM pg_sequences ORDER BY 1, 2'),
      indexes: await rows(`SELECT indexdef FROM pg_indexes WHERE schemaname IN ${schemas} ORDER BY 1`),
      constraints: await rows(`SELECT conrelid::regclass::text, conname, pg_get_constraintdef(oid) FROM pg_constraint
        WHERE connamespace::regnamespace::text IN ${schemas} ORDER BY 1, 2`),
      columns: await rows(`SELECT table_name, column_name, data_type, is_nullable, column_default
        FROM information_schema.columns WHERE table_schema IN ${schemas} ORDER BY 1, ordinal_position`),
      extensions: await rows('SELECT extname, extversion FROM pg_extension ORDER BY 1'),
    };
  }),
};

const mongo = new MongoClient('mongodb://root:admin-password@mongo:27017/', { promoteValues: false });

const mongodb: Server = {
  type: 'mongodb',
  args: (name) => ['--db', 'mongodb', '--host', 'mongo', '--user', 'backup', '--name', name],

  async wipe(name) {
    await mongo.db(name).dropDatabase();
  },

  async seed(name) {
    const db = mongo.db(name);
    await db.createCollection('orders', { validator: { n: { $exists: true } } });
    await db.collection('orders').insertMany(Array.from({ length: 2000 }, (_, n) => ({
      n,
      customer: ['Zoë 🎉', '日本語', 'tab\tnew\nline', ''][n % 4],
      total: Decimal128.fromString(`${n}.10`),
      big: Long.MAX_VALUE,
      placedAt: new Date(Date.UTC(2024, 1, 29, 23, 59, 59, 123) + n * 3_600_000),
      details: { nested: [null, true, { deep: 1.5 }] },
      file: new BSON.Binary(Buffer.from([0, 255, n % 256])),
    })));
    await db.collection('orders').createIndex({ n: 1 }, { unique: true });
    await db.collection('orders').createIndex({ placedAt: -1 }, { partialFilterExpression: { n: { $gt: 5 } } });
    await db.collection('events').insertOne({ _id: 'text id' as never, ok: true });
    await db.createCollection('empty');
    await db.createCollection('small_orders', { viewOn: 'orders', pipeline: [{ $match: { n: { $lt: 10 } } }] });
  },

  async snapshot(name) {
    const db = mongo.db(name);
    const result: Record<string, unknown> = {};
    for (const info of await db.listCollections({}, { nameOnly: false }).toArray()) {
      if (info.name.startsWith('system.')) continue;
      const collection = db.collection(info.name);
      const documents = await collection.find().sort({ _id: 1 }).toArray();
      result[info.name] = {
        type: String(info.type),
        options: BSON.EJSON.stringify(info.options, { relaxed: false }),
        documents: documents.map((document) => BSON.EJSON.stringify(document, { relaxed: false })),
        indexes: String(info.type) === 'view' ? [] : (await collection.indexes())
          .map((index) => BSON.EJSON.stringify(index, { relaxed: false })).sort(),
      };
    }
    return result;
  },
};

before(async () => {
  await withPg('postgres', async (client) => {
    await client.query(`CREATE ROLE backup SUPERUSER LOGIN PASSWORD ${client.escapeLiteral(PASSWORD)}`);
  });
  await mongo.connect();
  await mongo.db('admin').command({ createUser: 'backup', pwd: PASSWORD, roles: ['root'] });
  await new S3Client({ forcePathStyle: true }).send(new CreateBucketCommand({ Bucket: 'backups' }));

  await writeFile(argLog, '');
  await mkdir(shims);
  for (const tool of ['pg_dump', 'pg_restore', 'psql', 'mongodump', 'mongorestore']) {
    const real = (process.env.PATH ?? '').split(':').map((dir) => path.join(dir, tool)).find(existsSync);
    assert.ok(real, `${tool} is not installed in the test image`);
    await writeFile(path.join(shims, tool), `#!/bin/sh\nprintf '%s\\n' "${tool} $*" >> '${argLog}'\nexec '${real}' "$@"\n`);
    await chmod(path.join(shims, tool), 0o755);
  }
});

after(() => mongo.close());

for (const server of [postgres, mongodb]) {
  const other = server === postgres ? mongodb : postgres;

  describe(server.type, () => {
    for (const [storage, to] of [['local', './backups/nested'], ['S3', 's3://backups/some/prefix']]) {
      test(`${storage}: back up, wipe, restore, compare`, async () => {
        const name = `shop_${storage.toLowerCase()}`;
        await server.wipe(name);
        const empty = await server.snapshot(name).catch(() => 'empty');
        await server.seed(name);
        const original = await server.snapshot(name);

        const file = await cliOk(['backup', ...server.args(name), '--to', to]);
        await server.wipe(name);
        assert.notDeepEqual(await server.snapshot(name).catch(() => 'empty'), original);
        assert.deepEqual(await server.snapshot(name).catch(() => 'empty'), empty);

        await cliOk(['restore', ...server.args(name), '--from', file]);
        assert.deepEqual(await server.snapshot(name), original);
      });
    }

    test('restores into a database with a different, awkward name', async () => {
      const source = server === postgres ? ODD_NAME : 'odd-source';
      const target = server === postgres ? `${ODD_NAME} 2` : 'odd-target';
      await server.wipe(source);
      await server.wipe(target);
      await server.seed(source);
      const file = await cliOk(['backup', ...server.args(source), '--to', 'renamed']);
      await cliOk(['restore', ...server.args(target), '--from', file]);
      assert.deepEqual(await server.snapshot(target), await server.snapshot(source));
    });

    test('refuses to restore over existing data', async () => {
      await server.wipe('full');
      await server.seed('full');
      const file = await cliOk(['backup', ...server.args('full'), '--to', 'full']);
      const original = await server.snapshot('full');
      await cliFails(['restore', ...server.args('full'), '--from', file], /not empty/);
      assert.deepEqual(await server.snapshot('full'), original);
    });

    test('refuses a damaged file, a missing file and the wrong database type', async () => {
      await server.wipe('checks');
      await server.seed('checks');
      const file = await cliOk(['backup', ...server.args('checks'), '--to', 'checks']);
      await server.wipe('checks');
      await other.wipe('checks');
      const empty = await server.snapshot('checks').catch(() => 'empty');

      await cliFails(['restore', ...other.args('checks'), '--from', file], /This is a \w+ backup/);
      await cliFails(['restore', ...server.args('checks'), '--from', 'checks/nope'], /File not found/);
      await cliFails(['restore', ...server.args('checks'), '--from', 's3://backups/nope'], /File not found/);
      const damaged = path.join(work, file);
      await truncate(damaged, Math.floor((await stat(damaged)).size / 2));
      await cliFails(['restore', ...server.args('checks'), '--from', file], /damaged/);
      assert.deepEqual(await server.snapshot('checks').catch(() => 'empty'), empty);
    });

    test('a failed backup reports an error and leaves nothing behind', async () => {
      await cliFails(['backup', ...server.args('no_such_db'), '--to', 'failed'], /does not exist/);
      await cliFails(['backup', ...server.args('shop_local'), '--to', 'failed'], /authenticat/i, { DB_PASSWORD: 'wrong' });
      assert.deepEqual(await readdir(path.join(work, 'failed')), []);
    });
  });
}

test('rejects unknown database types and password flags', async () => {
  const rest = ['--name', 'x', '--to', 'x'];
  await cliFails(['backup', '--db', 'banana', ...rest], /Allowed choices are postgres, mongodb/);
  await cliFails(['backup', '--db', 'postgres', '--password', 'x', ...rest], /unknown option '--password'/);
});

test('backup files are private to the user', async () => {
  for (const name of await readdir(path.join(work, 'backups/nested'))) {
    assert.equal((await stat(path.join(work, 'backups/nested', name))).mode & 0o777, 0o600, name);
  }
});

test('the password never reaches a command line, a shell or a file', async () => {
  const log = await readFile(argLog, 'utf8');
  for (const tool of ['pg_dump', 'pg_restore', 'psql', 'mongodump', 'mongorestore']) assert.match(log, new RegExp(`^${tool} `, 'm'));
  assert.ok(!existsSync('/tmp/PWNED'), 'the password was run as a command');
  for (const entry of await readdir(work, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const content = await readFile(path.join(entry.parentPath, entry.name));
    assert.ok(!content.includes('touch /tmp/PWNED'), `password found in ${entry.name}`);
  }
});
