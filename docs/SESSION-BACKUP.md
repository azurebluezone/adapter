# Session backup (read-only)

OpenCode owns the session store. This module never writes to it, never disables
session creation, and never deletes a client project's conversation.

## Why a backup exists

The working directory is not the session store. OpenCode keeps sessions in
`~/.local/share/opencode/opencode.db` and links each one to a stable
`project_id`; the project row is not a hash of the directory, so deleting files
in the working directory does not delete the session. That is the behaviour we
want: a client project can be opened again later and the conversation is still
there.

What the working directory does not give us is a portable snapshot. A backup in
the adapter repo covers three cases:

- a review or handoff needs the conversation without the OpenCode app;
- a personal share needs one project's sessions, not the whole machine;
- a recovery needs a copy if the central database is damaged.

## What it does

`scripts/session-backup.mjs` opens `opencode.db` with `readOnly` (the
node:sqlite equivalent of SQLite's `mode=ro`) and `PRAGMA query_only = ON`.
It exports `session_v2`, `session_message` and `session_part` for one
`project_id`, redacts obvious secrets, and writes:

```text
<out>/sessions.json    one project's sessions with messages and parts
<out>/manifest.json    counts, project id, database path, readOnly marker
```

The default output is `./sessions/` in the adapter checkout, which is
gitignored. Nothing is committed and nothing is pushed.

## Usage

```bash
node scripts/session-backup.mjs --project /home/xubuntu/zombiecoder
node scripts/session-backup.mjs --project /home/xubuntu/zombiecoder --out /tmp/opencode/sessions
node scripts/session-backup.mjs --all --out /tmp/opencode/sessions
```

Expected output:

```text
SESSION_BACKUP_OK sessions=12 messages=840 parts=4200 out=/tmp/opencode/sessions
```

## Guarantees

- The database is opened read-only; the script never writes to `opencode.db`.
- Session creation in a client project is never disabled or redirected.
- The script only reads; it never deletes a working directory or a session.
- Secrets are redacted before writing, and the output directory is gitignored.
- The snapshot is a copy, not a second source of truth. OpenCode remains the
  only writer.
