# Deployment

Two scripts, run from the dev machine, ported from JustWash v4: `scripts/release.sh` cuts a release, `scripts/deploy.sh` pushes one to a server. No CI.

## Releases

`scripts/release.sh` cuts a release on the current branch from a clean tree. `--dry-run` previews the version and notes. (`npm run release` runs it too.)

1. Finds the last `v2.*` tag on the branch. None yet: the first release is `v2.0.0` and covers every commit.
2. Works out the next version from the Conventional Commits since then. The major number stays at 2. A `feat` (or a breaking change, marked by `!` or a `BREAKING CHANGE:` footer) bumps the middle number and resets the last; any other commit bumps the last. Release commits are ignored, and a range with no other commits fails.
3. Writes the section to the top of [changelog.md](changelog.md): `## vX.Y.Z - date`, then Breaking changes, Features, Fixes and Other, each line `**scope:** text (hash)`.
4. Sets the version in the root and every workspace `package.json` and the lock file, commits `chore(release): vX.Y.Z` and tags `vX.Y.Z` (annotated).
5. Builds Jarvis for Android at that version, signed, into `.data/system/android/` (`scripts/build-android.sh .data`, [Building and running](android.md#building-and-running)), where the server serves it to phones. Skipped with a note without the Android SDK or the release key; a failed build doesn't undo the release.

Nothing is pushed: `git push --follow-tags`. The steps are in `scripts/release/release.ts`, the version and notes logic in `scripts/release/notes.ts`.

## Deploy targets

Targets are named in `scripts/deploy.jsonc` (git-ignored; copy `scripts/deploy.example.jsonc`, which has pm2, systemd and cPanel examples). Each target has a **tier**, `uat` or `prod`, and is reached over SSH with a key (never a password). The settings are described at the top of the example file.

`scripts/deploy.sh --list` shows the targets.

## Deploying

```
scripts/deploy.sh uat                # HEAD, which must be clean
scripts/deploy.sh uat v2.1.0         # a release tag, built from that tag's contents
scripts/deploy.sh uat --dirty        # uat only: the working tree as it is (reported as <commit>-dirty)
scripts/deploy.sh uat --skip-tests   # uat only: without typecheck and tests
scripts/deploy.sh prod v2.1.0        # prod: only a release tag that is on main (or master), with every test
```

A release is built from the tag, not the working tree: `git archive` into a temporary folder, then `npm ci`. The voiceprint model isn't part of a deploy: it lives in the host's data folder (`<data>/system/models/`, [Hands-free → Voiceprints](hands-free.md#voiceprints)). On a new host, copy it there once (`npm run fetch-models -- --from <file>` on the host, or restore a backup, which includes it).

Steps:

1. **Check:** the target, the tier's rules, the release tag exists (or the tree is clean, or `--dirty`), a prod release is on the main branch, SSH works.
2. **Test:** `npm run typecheck` and `npm test`.
3. **Build** the client.
4. **Stage:** the server's `app.js`, `package.json` and `src/`, the built client as `client/`, and `shared/`. The server's dependencies are pinned to the versions installed here and `@jarvis/shared` points at `file:./shared`. A `build.json` (`repoVersion`, `commit`, `builtAt`) is added.
5. **Upload** with `rsync --delete` to `<appRoot>/app/`. `<appRoot>/data/` (the database, `.env`, config, logs, backups) is never touched, and neither is the host's `node_modules`, `tmp/` and `.htaccess`.
6. **Install** the production dependencies on the host (after the target's `nodeSetup`).
7. **Restart** with the target's `restart` command, run in the app root.
8. **Check:** waits up to `healthTimeout` seconds for `/api/v1/health` to report the deployed `commit`. It asks **on the host, over SSH** (`curl -k` to the target's `localUrl`, `https://127.0.0.1:6080` by default: the server's own port, `http://` if its `tls` is off), because `/health` tells the commit only to the machine itself or a signed-in caller, never to the internet ([Authentication → Health](auth.md#health)). The host needs `curl`. If it doesn't report it, the last log lines are printed and the deploy fails. (On cPanel the server has no port of its own, only the web server's, so this check can't see the commit there.)
9. **Tag (prod only):** a release deployed to prod is tagged `prod/vX.Y.Z` and the tag pushed to `origin`. `git tag -l 'prod/*'` lists what has been in production. If it fails the deploy still counts and the command to run by hand is printed.

**Rollback:** deploy the previous release tag again.

## First setup of a host

The first start is by hand, since the script only replaces code. Make `<appRoot>/data/` with `.env` and `config.jsonc` (see [Configuration](config.md)), set `DOTENV_CONFIG_PATH` and `JARVIS_CONFIG_FILE` for the process, and start `app/app.js` under pm2, systemd, or the cPanel Node app. **Restart server** on the Maintenance page relies on the manager to start the server again after it exits: pm2 does by default (don't list `0` in `stop_exit_codes`); under systemd set `"restart": "exit"` in the config file and `Restart=always` in the unit ([Restart](restart.md)). `/health` reports `commit: null` (to the machine itself or a signed-in caller) until the first deploy has written `build.json`.

The server backs up `<appRoot>/data/` itself, daily at 03:30 into `data/backups/` (see [Backup](backup.md)); no cron job is needed. Those zips are on the same disk: pull them to another machine for a copy that survives the host. A backup now, on the host: `cd <appRoot>/app && node src/cli/backup.ts --env ../data/.env`.

## Files

| File                         | Role                                               |
| ---------------------------- | -------------------------------------------------- |
| `scripts/release.sh`         | Starts `scripts/release/release.ts`.               |
| `scripts/release/release.ts` | The release steps.                                 |
| `scripts/release/notes.ts`   | Version and changelog logic.                       |
| `scripts/deploy.sh`          | Starts `scripts/deploy/deploy.ts`.                 |
| `scripts/deploy/deploy.ts`   | The deploy steps.                                  |
| `scripts/deploy/config.ts`   | Reads and validates `deploy.jsonc` (zod).          |
| `scripts/deploy/options.ts`  | The command line and the tier rules.               |
| `scripts/tests/*.test.ts`    | Tests, run by `npm test` (`npm run test:scripts`). |
