#!/usr/bin/env node

import { Command, InvalidArgumentError, Option } from 'commander';
import { backup, restore } from './backup';
import { databases, type Connection, type DatabaseType } from './databases';

interface Options {
  db: DatabaseType;
  host: string;
  port?: number;
  user?: string;
  name: string;
  authDb: string;
}

function parsePort(value: string): number {
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new InvalidArgumentError('Expected a port number.');
  return port;
}

function addConnectionOptions(command: Command): Command {
  return command
    .addOption(new Option('--db <type>', 'database type').choices(Object.keys(databases)).makeOptionMandatory())
    .requiredOption('--name <name>', 'database name')
    .option('--host <host>', 'database host', 'localhost')
    .option('--port <port>', 'database port (default: 5432 for postgres, 27017 for mongodb)', parsePort)
    .option('--user <user>', 'database user')
    .option('--auth-db <name>', 'MongoDB only: database the user was created in', 'admin');
}

function toConnection({ host, port, user, name, authDb }: Options): Connection {
  return { host, port, user, name, authDb, password: process.env.DB_PASSWORD || undefined };
}

try {
  process.loadEnvFile(); // .env in the current directory, if there is one
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
}

const program = new Command()
  .name('db-backup')
  .description('Full backup and restore for PostgreSQL and MongoDB. Set the password in DB_PASSWORD.')
  .version('2.0.0');

addConnectionOptions(program.command('backup').description('back up a database'))
  .requiredOption('--to <folder>', 'local folder or s3://bucket/prefix')
  .action(async (options: Options & { to: string }) => {
    console.error(`Backing up ${options.db} database "${options.name}"...`);
    console.log(await backup(options.db, toConnection(options), options.to));
  });

addConnectionOptions(program.command('restore').description('restore a backup into an empty database'))
  .requiredOption('--from <file>', 'backup file: a local path or s3://bucket/key')
  .action(async (options: Options & { from: string }) => {
    console.error(`Restoring into ${options.db} database "${options.name}"...`);
    await restore(options.db, toConnection(options), options.from);
    console.error('Restore complete');
  });

program.parseAsync().catch((error: Error) => {
  console.error(`Error: ${error.message}`);
  process.exitCode = 1;
});
