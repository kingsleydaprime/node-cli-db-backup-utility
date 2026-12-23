import { mongodb } from './mongodb';
import { postgres } from './postgres';

export interface Connection {
  host: string;
  port?: number;
  user?: string;
  password?: string;
  /** Database name. */
  name: string;
  /** MongoDB only: the database the user was created in. */
  authDb: string;
}

export interface Database {
  extension: string;
  /** Write a full backup of the database to `file`. */
  dump(connection: Connection, file: string): Promise<void>;
  isEmpty(connection: Connection): Promise<boolean>;
  /** Load `file`, a backup of the database called `sourceName`. */
  restore(connection: Connection, file: string, sourceName: string): Promise<void>;
}

export const databases = { postgres, mongodb } satisfies Record<string, Database>;
export type DatabaseType = keyof typeof databases;
