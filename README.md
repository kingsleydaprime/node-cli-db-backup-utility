# Database Backup Utility

A small command line tool that makes full backups of PostgreSQL and MongoDB databases, saves them to a local folder or Amazon S3, and restores them.

It runs the databases' own tools (`pg_dump`, `mongodump` and so on) and adds one command for both databases, S3 storage, and checks that stop a bad restore before it starts.

## Requirements

- Node.js 22.18 or newer
- For PostgreSQL: `pg_dump`, `pg_restore` and `psql`, the same version as your server or newer
- For MongoDB: `mongodump` and `mongorestore`, from the [MongoDB Database Tools](https://www.mongodb.com/docs/database-tools/installation/)

## Installation

```bash
git clone https://github.com/kingsleydaprime/node-cli-db-backup-utility.git
cd node-cli-db-backup-utility
yarn install
yarn build
```

## Usage

Put the password in `DB_PASSWORD`, either in the environment or in a `.env` file in the current folder (see `.env.example`). There is no password option, because other users on the machine can read command line arguments.

```bash
# Back up to a local folder. Prints the path of the new backup.
node dist/cli.js backup --db postgres --user admin --name shop --to ./backups

# Back up to S3
node dist/cli.js backup --db mongodb --user admin --name shop --to s3://my-bucket/shop

# Restore, using the path that the backup printed
node dist/cli.js restore --db postgres --user admin --name shop_restored --from ./backups/shop-2026-01-31T09-00-00-000Z.dump
```

| Option | Meaning |
| --- | --- |
| `--db` | `postgres` or `mongodb` (required) |
| `--name` | Database name (required) |
| `--host` | Database host, `localhost` by default |
| `--port` | Database port, 5432 or 27017 by default |
| `--user` | Database user |
| `--auth-db` | MongoDB only: the database the user was created in, `admin` by default |
| `--to` | `backup` only: a local folder or `s3://bucket/prefix` (required) |
| `--from` | `restore` only: a local file or `s3://bucket/key` (required) |

S3 uses the standard AWS settings: `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` and `AWS_REGION`, or your `~/.aws` files.

### Backups

Each backup is one compressed file, with a small `.json` file next to it that holds its checksum. **Keep the two together**: restore needs both.

A backup is built on your disk before it is uploaded to S3. Set `TMPDIR` if your temporary folder is too small.

### Restoring

Restore only works on an **empty database**, so it can never overwrite data. It also checks the database type and the checksum before writing anything.

- **PostgreSQL:** create the database first with `createdb`. If a restore fails, nothing is changed.
- **MongoDB:** the database is created for you. If a restore fails, it may be partly filled, so drop it before trying again.

## Limits

- Backups contain one database. Users and roles are not included, and PostgreSQL owners and grants are not restored.
- MongoDB backups are not a snapshot of one moment. Pause writes during the backup if collections must agree with each other.
- MongoDB connections are to a single host, without TLS or `mongodb+srv://` addresses, so MongoDB Atlas is not supported.

## Tests

You need Docker, but not the database tools.

```bash
yarn test
```

This starts throwaway PostgreSQL, MongoDB and S3-compatible servers on a network with no outside access. For each database and storage type, it backs up, wipes, restores and compares the data. It has not been tested against Amazon's own S3.
