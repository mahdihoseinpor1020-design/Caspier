# Caspier database backups

A GitHub Actions job (`.github/workflows/supabase-backup.yml`) backs up the database **every day at 04:00 Tehran time**
(and whenever you press *Run workflow*). The file is **encrypted** (AES-256, key derived from your passphrase with PBKDF2,
200 000 iterations) and kept **privately** inside this private repository. Free plan only.

## What is backed up

`casper_*` (the bot: members, settings, outbox, broadcasts, payments…), `learn_*` (questions, attempts, exams, learner state),
`coach_*` (study coach, when installed) and the platform rows those point at (`users`, `tg_links`, `panels`, `sync_blobs`,
`app_settings`). Short-lived tables (sessions, login codes, rate counters, AI cache, logs) are **not** backed up on purpose.
Change the list with the repository variable `BACKUP_TABLES` (space separated, `*` allowed).

## One-time setup (owner)

Settings → Secrets and variables → Actions:

| Name | Kind | What |
|---|---|---|
| `BACKUP_PASSPHRASE` | secret, **required** | ≥ 16 random characters. **Keep a copy outside GitHub** (password manager): without it no backup can ever be opened. |
| `SUPABASE_DB_URL` | secret, preferred | Supabase → *Connect* → **Session pooler** connection string (`postgresql://postgres.<ref>:<password>@aws-0-….pooler.supabase.com:5432/postgres`). The *direct* string is IPv6-only and does not work from GitHub. |
| `SUPABASE_URL`, `SUPABASE_SECRET_KEY` | secrets (already there) | used when `SUPABASE_DB_URL` is not set: a JSON export through the REST API (slower, still complete). |
| `BACKUP_RETENTION_DAYS` | variable, optional | days an artifact is kept (default 14). |
| `BACKUP_TO_RELEASE` | variable, optional | `1` = also attach each file to the private draft release `db-backups` (keeps the newest `BACKUP_KEEP_RELEASE`, default 7). |

Without `BACKUP_PASSPHRASE` (or without any database secret) the job ends green with a notice and writes nothing — an
unencrypted backup is never stored.

## Where the files are

Actions → *Daily Supabase backup (encrypted)* → a run → **Artifacts** → `caspier-db-backup-<run>` (a zip with
`caspier-<date>.dump.enc` and its `.sha256`). With `BACKUP_TO_RELEASE=1` also under Releases → draft `db-backups`.

## Restore (tested on every push: `bash ops/backup/selftest.sh` in CI)

You need: the `.enc` file (+ its `.sha256`), the passphrase, a computer with `psql`/`pg_restore` **17** and `openssl`
(or a GitHub Codespace / any Linux).

1. **Target database with the schema.** For a disaster: create a new Supabase project. In its SQL Editor run, in this order:
   `cloudflare_workers/RUN_THIS_IN_SUPABASE.sql`, `cloudflare_workers/RUN_THIS_PLATFORM_IN_SUPABASE.sql`,
   `cloudflare_workers/RUN_THIS_LEARNING_IN_SUPABASE.sql`, then (if you use them) `RUN_THIS_COACH_IN_SUPABASE.sql`,
   `RUN_THIS_BROADCAST_FIX.sql`, `RUN_THIS_INFRA_IN_SUPABASE.sql`. (Restoring into the existing project: skip this step.)
2. **Look inside first (changes nothing):**
   ```bash
   export BACKUP_PASSPHRASE='…'
   DRY_RUN=1 bash ops/backup/restore.sh caspier-20261205T003012Z.dump.enc x
   ```
3. **Restore** (one transaction: the backed-up tables are emptied and refilled; if anything fails nothing changes):
   ```bash
   bash ops/backup/restore.sh caspier-20261205T003012Z.dump.enc "postgresql://postgres.<ref>:<password>@…pooler.supabase.com:5432/postgres"
   ```
   A REST backup (`…rest.tar.gz.enc`) is restored with `SUPABASE_URL=… SUPABASE_SECRET_KEY=… bash ops/backup/restore.sh <file> rest`
   (rows are upserted, parents before children).
4. **Point the Workers at the database** (only for a new project): update the GitHub secrets `SUPABASE_URL` and
   `SUPABASE_SECRET_KEY`, then Actions → *Build & Deploy Caspier Cloudflare Workers* → *Run workflow*.
5. **Check:** `https://caspier.mahdi-hoseinpor1020.workers.dev/health` shows `"ok": true`, and the admin panel shows the members.

What the self-test proves: a backup restores **byte-identical rows** for every table (md5 of each table), sequences continue
after the restored ids, the file contains no readable data, a wrong passphrase or a modified file is refused and leaves the
target unchanged, and no backup is written without a passphrase.
