import { MongoClient } from 'mongodb';
import type { Connection, Database } from './index';
import { run } from '../run';

function toolArgs({ host, port, user, authDb }: Connection): string[] {
  const args = [`--host=${host}`, `--port=${port ?? 27017}`];
  if (user) args.push(`--username=${user}`, `--authenticationDatabase=${authDb}`);
  return args;
}

/** The tools read the password from stdin when it isn't in their arguments. */
function passwordInput({ user, password }: Connection): string | undefined {
  if (!user) return undefined;
  if (!password) throw new Error('Set DB_PASSWORD to the password for --user');
  if (/[\r\n]/.test(password)) throw new Error('MongoDB passwords containing line breaks are not supported');
  return `${password}\n`;
}

async function collectionNames(connection: Connection): Promise<string[]> {
  const { host, port, user, password, authDb, name } = connection;
  if (/[/@?,\s]/.test(host)) throw new Error(`Invalid --host "${host}": expected a single host name`);
  const client = new MongoClient(`mongodb://${host}:${port ?? 27017}/`, {
    directConnection: true,
    serverSelectionTimeoutMS: 10_000,
    ...(user && { auth: { username: user, password }, authSource: authDb }),
  });
  try {
    const collections = await client.db(name).listCollections({}, { nameOnly: true }).toArray();
    return collections.map((collection) => collection.name).filter((n) => n !== 'system.profile');
  } finally {
    await client.close();
  }
}

/** Namespace options treat * $ and \ as special characters. */
const escapeNamespace = (name: string) => name.replace(/[*$\\]/g, '\\$&');

export const mongodb: Database = {
  extension: 'archive.gz',

  async dump(connection, file) {
    const input = passwordInput(connection);
    // mongodump succeeds with an empty file if the name is misspelled.
    if ((await collectionNames(connection)).length === 0) {
      throw new Error(`MongoDB database "${connection.name}" does not exist or is empty`);
    }
    await run('mongodump', [...toolArgs(connection), `--db=${connection.name}`, `--archive=${file}`, '--gzip'], { input });
  },

  async isEmpty(connection) {
    passwordInput(connection);
    return (await collectionNames(connection)).length === 0;
  },

  async restore(connection, file, sourceName) {
    const from = `${escapeNamespace(sourceName)}.*`;
    const to = `${escapeNamespace(connection.name)}.*`;
    try {
      await run(
        'mongorestore',
        [
          ...toolArgs(connection), `--archive=${file}`, '--gzip', '--stopOnError',
          `--nsInclude=${from}`, `--nsFrom=${from}`, `--nsTo=${to}`,
        ],
        { input: passwordInput(connection) },
      );
    } catch (error) {
      // Unlike PostgreSQL there is no transaction to roll back.
      throw new Error(`${(error as Error).message}\n"${connection.name}" may be partly restored: drop it before trying again`);
    }
  },
};
