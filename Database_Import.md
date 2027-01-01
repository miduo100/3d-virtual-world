# Genesis database setup and upgrades

[中文](./数据库导入.md) · [Deployment guide](./Deployment_Guide.md)

| Your situation | What to do |
| --- | --- |
| First installation with an empty database | Open `/install` and let the wizard create the tables and administrator account. Skip the manual import. |
| First installation with a manual SQL step | Import one template, then finish setup in the wizard. |
| Upgrading an existing world | Use an update package that supports your current version. Never import a fresh template or run setup again. |
| Moving or restoring a world | Restore the original database, `.env` and uploads together. Start the original version and verify the world identity. |

## Prepare an empty database

Use PostgreSQL 17 or later. Create an empty UTF-8 database in your hosting panel and assign a dedicated login as its owner. The examples use `genesis_world` for the database and `genesis_app` for the login. Use lowercase letters, numbers and underscores for the database name.

Alternatively, a database administrator can run these commands in `psql` one at a time. The `\password` command prompts for a password so you can keep it out of scripts.

```sql
CREATE ROLE genesis_app LOGIN;
\password genesis_app
CREATE DATABASE genesis_world OWNER genesis_app ENCODING 'UTF8' TEMPLATE template0;
```

Use the same application login for import, installation and normal operation. It needs permission to create tables in `public` and to alter the tables it owns.

## Recommended · Install through the wizard

1. Follow the [deployment guide](./Deployment_Guide.md) to prepare a separate directory for the new site. Move the sample `.env` supplied with the source out of that directory. Keep existing sites’ configuration files in place.
2. Run `node src/server.js` from the project root and open `http://127.0.0.1:3002/install` locally. On a remote server, restrict installer access to the administrator.
3. Enter the database host, port, name and login credentials. Click **Test connection**. Confirm the target is empty, choose the world and administrator settings, and click **Start installation**.
4. The installer runs `database/00_init_all.sql`, writes the world identity and generates a private `.env`. If the process exits without restarting, start it again.

## Optional · Import SQL and finish in the wizard

Use this option only on a newly created empty database. The source distribution includes the same fresh-install template at `db_export.sql` and `database/00_init_all.sql`. You can use the latter in the full release ZIP. **Import one file once.** The template contains initial settings and seed data. Restoring an existing site requires its own database backup.

Run this command from the project root. Substitute your actual host, port, login and database. Enter the password when prompted.

```bash
psql -X -v ON_ERROR_STOP=1 --single-transaction -h 127.0.0.1 -p 5432 -U genesis_app -d genesis_world -f database/00_init_all.sql
```

To use the root copy, replace the final path with `db_export.sql`. A SQL error stops the import and rolls back the transaction. Fix the cause and confirm that the database is empty before retrying.

After a successful import, start the new site with no `.env` in its root. Open `/install` and click **Test connection**. Confirm the initialized database by typing its full name. Enter your world and administrator settings and click **Reuse and finish**. **This step writes administrator credentials, world settings and local secrets.** Never reuse an existing live site through the installer, even if it has no players.

## Check the result and back up the site

- Verify database connectivity at `/api/health`. Sign in at `/admin_login.html` with the account you created. Startup also runs migrations, so a table count alone cannot confirm a successful installation.
- The template ships without third-party API keys. For cloud and AI features, configure your own keys in the site’s admin panel.
- Keep database backups, `.env`, uploads and custom assets private. Keep production credentials, database exports and site settings out of source control.

## Upgrade an existing world

Back up your site and rehearse on an isolated copy. Check the supported source versions in the update ZIP. Follow its upgrade guide to stop the service, merge the files and run the incremental upgrade. Check the administrator login, existing players, world identity, portals and hosted works. For a rollback, restore both the database and the site files from the same pre-upgrade backup.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| Connection or authentication failure | Check the PostgreSQL instance, host, port, login and password. Test using the same settings with `psql -h 127.0.0.1 -U genesis_app -d genesis_world -c "SELECT current_database(), current_user;"`. |
| `permission denied for schema public` or table access errors | Verify database, table and sequence ownership. Check the owner of any database clone and ask the administrator to verify create privileges in `public`. |
| First start skips the wizard | Confirm you are in the new site’s directory and check for a leftover sample `.env` or old environment settings in your process manager. |
| The wizard finds users or unrelated tables | Stop and verify the target. Use another empty database for a new site or follow the restore or upgrade procedure for existing data. |
| File encoding error | Use the original UTF-8 file. Avoid saving the SQL file as UTF-16. |
| Missing column, API errors or an unreachable page | Check startup and migration logs, `/api/health`, the process and the port. Resolve permissions or missing incremental migrations before retrying. Never reimport the full template. |
