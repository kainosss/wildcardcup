# Deployment, backup and recovery

The Wildcard Cup runs as **one dedicated Cloudflare Worker** with **one dedicated D1 database**, on a free `workers.dev` address. It does not use or change any other Cloudflare application, website, database or domain.

> There is **no sign-in**. Anyone who learns the address can view and change the tournament. The address is hard to guess and is not advertised; search engines are told not to index it (`X-Robots-Tag: noindex` on every response, `robots.txt`, and a `robots` meta tag). That is not a security measure. Remove or disable the Worker after the event (see below).

## Cloudflare resources

| Resource | Name | Notes |
|---|---|---|
| Worker | `wildcardcup-<12 random characters>` | Created by `scripts/deploy.sh`. Static files and the API in one Worker. Address: `https://wildcardcup-xxxxxxxxxxxx.<your-subdomain>.workers.dev` |
| D1 database | `wildcardcup-tournament` | Created once by `scripts/deploy.sh`. A full tournament is well under 1 MB. |

Nothing else is created: no Access, no custom domain, no KV/R2/Queues, no paid add-ons, no third-party services. One tournament day is far inside the Workers and D1 allowances included with a paid Workers plan.

The Worker name and database id are written to `wrangler.production.jsonc`. That file is **git-ignored** because the repository is public. Keep a copy of it (e.g. in a private note) so later deploys reuse the same Worker and database.

## Deploying from a computer (about 10 minutes)

Needs Node.js 22 or newer and the repository checked out on branch `claude/funny-ride-f9sptz`.

```bash
npm install
```

```bash
npx wrangler login
```

```bash
scripts/deploy.sh
```

The script:
1. checks you are logged in;
2. **first run only:** creates the D1 database `wildcardcup-tournament` and writes `wrangler.production.jsonc` with a random Worker name (it stops without deploying if the database can't be created, e.g. the name is already taken);
3. runs type-checking, all unit/API tests and the build (`SKIP_CHECKS=1 scripts/deploy.sh` skips this on a repeat deploy);
4. applies the database migrations to the new database;
5. deploys the Worker and prints its `workers.dev` address.

Open that address on your phone. Then, in Chrome: **⋮ → Add to Home screen** for one-tap access.

### Checking it on the phone (Stage 6)

1. The app opens on **New tournament**: the real tournament is empty.
2. **More → Open practice mode** (or "Practise first" on the setup screen). Add practice teams, draw pools, enter a few scores by hand, simulate the rest, then **Return to the real tournament**.
3. Create the real tournament and add the 16 teams.
4. **More → Download backup (JSON)** once to check downloads work on the phone.

## Backups during the event

**More → Backup**:
- **Download backup (JSON)**: the complete tournament (teams, pools, every match and score, courts, tie decisions, Plate entries, settings) plus its full score history. Works at any point.
- **Download results (CSV)**: every match and the pool tables, for a spreadsheet.

Suggested: download a backup after each pool round and after the finals.

Cloudflare also keeps D1 **Time Travel** history (30 days on paid plans) automatically, which can return the whole database to any minute.

## Recovery

Pick the simplest that fits:

| Problem | What to do |
|---|---|
| A wrong score | Correct it in the app (tap the match). Every change is logged. |
| The phone dies or the browser is cleared | Open the address on any other phone or computer: everything is on the server. Unsaved scores are the only thing kept on the phone. |
| The tournament data is wrong in a way corrections can't fix | Restore a backup in the app (below). |
| The database itself is lost or damaged | D1 Time Travel (below), or deploy to a new database and restore a backup in the app. |

### Restore a backup in the app

1. **More → Danger zone → Archive tournament** (type its name). Archiving hides it but deletes nothing.
2. The app shows **New tournament**. Tap **Restore from a backup file** and choose the `…-backup.json` file.
3. The backup is rebuilt as a **new copy** of the tournament (new internal ids, same teams, matches, scores, courts and standings) and opens on Live. Its score history is kept and a "restored from backup" entry is logged.

A restore is refused while a tournament is open, and a damaged or inconsistent file is rejected as a whole. It never overwrites or deletes anything.

### Restore the whole database to an earlier time (computer)

```bash
npx wrangler d1 time-travel info wildcardcup-tournament -c wrangler.production.jsonc
```

```bash
npx wrangler d1 time-travel restore wildcardcup-tournament --timestamp=2026-12-12T14:30:00Z -c wrangler.production.jsonc
```

This only affects `wildcardcup-tournament`. It prints a bookmark that can undo the restore.

## After the event

Results stay in the database whatever you do to the Worker.

1. **Download a final backup and CSV** (More → Backup).
2. Optionally archive the tournament (More → Danger zone).
3. Take the app offline, keeping the database. Either:
   - **Disable the address:** Cloudflare dashboard → Workers & Pages → `wildcardcup-…` → Settings → Domains & Routes → turn off `workers.dev`. Turn it back on any time.
   - **Delete the Worker:** `npx wrangler delete -c wrangler.production.jsonc` (or the dashboard). This removes only the Worker. The D1 database `wildcardcup-tournament` and all results are kept.
4. To read the results later without the app:

```bash
npx wrangler d1 execute wildcardcup-tournament --remote -c wrangler.production.jsonc --command "SELECT name, stage, created_at FROM tournaments"
```

Or redeploy with `scripts/deploy.sh` and download a backup.

5. Delete the database only when you no longer want the results: `npx wrangler d1 delete wildcardcup-tournament`. This is permanent apart from a backup file you kept.
