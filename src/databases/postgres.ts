import type { Connection, Database } from './index';
import { run } from '../run';

// Anything a user could have created, ignoring what extensions own.
const COUNT_USER_OBJECTS = `
  WITH user_schemas AS (
    SELECT oid, nspname FROM pg_namespace
    WHERE nspname NOT LIKE 'pg\\_%' AND nspname <> 'information_schema'
  ), objects AS (
    SELECT 'pg_class'::regclass AS classid, oid FROM pg_class
      WHERE relnamespace IN (SELECT oid FROM user_schemas)
    UNION ALL
    SELECT 'pg_proc'::regclass, oid FROM pg_proc
      WHERE pronamespace IN (SELECT oid FROM user_schemas)
    UNION ALL
    SELECT 'pg_type'::regclass, oid FROM pg_type
      WHERE typnamespace IN (SELECT oid FROM user_schemas)
    UNION ALL
    SELECT 'pg_namespace'::regclass, oid FROM user_schemas WHERE nspname <> 'public'
    UNION ALL
    SELECT 'pg_largeobject'::regclass, oid FROM pg_largeobject_metadata
  )
  SELECT count(*) FROM objects o
  WHERE NOT EXISTS (
    SELECT 1 FROM pg_depend d
    WHERE d.classid = o.classid AND d.objid = o.oid AND d.deptype = 'e'
  )`;

function connectionArgs({ host, port, user, name }: Connection): string[] {
  // --dbname also accepts connection strings, so quote the name to keep it a name.
  const quoted = name.replace(/[\\']/g, '\\$&');
  const args = [`--host=${host}`, `--port=${port ?? 5432}`, '--no-password', `--dbname=dbname='${quoted}'`];
  if (user) args.push(`--username=${user}`);
  return args;
}

function passwordEnv({ password }: Connection): Record<string, string> {
  return password ? { PGPASSWORD: password } : {};
}

export const postgres: Database = {
  extension: 'dump',

  async dump(connection, file) {
    await run('pg_dump', [...connectionArgs(connection), '--format=custom', `--file=${file}`], {
      env: passwordEnv(connection),
    });
  },

  async isEmpty(connection) {
    const count = await run(
      'psql',
      [...connectionArgs(connection), '--no-psqlrc', '--tuples-only', '--no-align', `--command=${COUNT_USER_OBJECTS}`],
      { env: passwordEnv(connection) },
    );
    return count.trim() === '0';
  },

  async restore(connection, file) {
    // One transaction: either everything is restored or nothing is. Roles live
    // outside the database, so owners and grants can't be relied on to exist.
    await run(
      'pg_restore',
      [...connectionArgs(connection), '--single-transaction', '--exit-on-error', '--no-owner', '--no-privileges', file],
      { env: passwordEnv(connection) },
    );
  },
};
