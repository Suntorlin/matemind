# Backup

Matemind can put a copy of what cannot be made again into a storage of your own, once a day. Everything is encrypted on your machine before it is sent. Set it up in **设置 › 备份** (Settings, Backup).

## What is in a backup

| Part | Content | Kept |
| --- | --- | --- |
| Database | Text of reports, dialogues, memory, items. With the pictures and files that belong to it | 7 days |
| Memory and employee files | Homes of the employees, notes that Claude keeps for projects, the global rules, the memories as text | 30 days, and the first of each month for a year |
| Report attachments | Of useful reports only (handovers, starred or in the gallery, with an answer of yours), or all | Never deleted |

Not in a backup: `settings.json`, the logins of Claude and Codex, and your repositories. After a restore you sign in again.

A file that you delete on your machine stays in the storage. Only old databases and old memory are deleted there.

## Set it up with Cloudflare R2

1. In the Cloudflare dashboard open **R2 Object Storage** and create a bucket. Keep public access off.
2. On the R2 page open **Manage API tokens** and create a token. Permission: **Object Read & Write**. Apply it to this bucket only.
3. Copy the **Access Key ID** and the **Secret Access Key**. Cloudflare shows the secret once. The account ID is part of the address `https://<account id>.r2.cloudflarestorage.com`.
4. Fill them in on the backup page and press **测试连接** (Test connection). It writes, reads and deletes one small file.
5. Press **生成密钥** (Create key) and save the encryption key in your password manager. Without it nobody can open the backups.
6. Turn on **自动备份** (Automatic backup), or press **现在备份一次** (Back up now).

Any other S3-compatible storage works too: choose **别的 S3 存储** and give its address and region.

## The text of the reports on GitHub

A second copy, off until you turn it on. Once a day the text of every report goes into a repository of yours: one markdown file a report under `reports/`, one commit a day. No attachments, database, memory or employee files.

The text is not encrypted there. So:

- The repository must be private. Matemind asks GitHub before each push, and pushes nothing when others can read it.
- A report whose text looks like it has a key, a token or a password in it stays on your machine. The page lists these reports with the line. They are still in the encrypted backup.
- What is deleted on your machine stays in the repository. Matemind never pushes by force and leaves other files alone.

To set it up, create a private repository. Then create a fine-grained token for this repository only, with **Contents: Read and write**, and fill both in. In place of a token you can use the login that git has on the machine.

## Bring something back

A restore writes into a new or empty folder. It never writes over data in use.

```bash
matemind hub backup list
matemind hub backup restore report <report id> --to ./one-report
matemind hub backup restore memory --date 2026-01-15 --to ./memory
matemind hub backup restore database --to ./database
matemind hub backup restore all --to ./everything
```

From the source it is `bun hub/src/backup/main.ts list`, and so on. Without `--date` the newest backup is used. Each file is compared with its hash; the command says when one is missing or damaged, and then ends with code 1.

The text of a report is in the database, so `restore report` first downloads the database of that day.

## Start again on an empty machine

You need the encryption key, the access key of the storage, the bucket and the account ID.

1. Install Matemind and do not start it yet.
2. Save the encryption key as `key.txt` (one line, `AGE-SECRET-KEY-1…`), then `chmod 600 key.txt`.
3. Give the access, without writing the secret into the history of the shell:

   ```bash
   export MATEMIND_BACKUP_ENDPOINT=https://<account id>.r2.cloudflarestorage.com
   export MATEMIND_BACKUP_BUCKET=<bucket> MATEMIND_BACKUP_FOLDER=matemind
   export MATEMIND_BACKUP_ACCESS_KEY_ID=<access key id>
   read -rs MATEMIND_BACKUP_SECRET_ACCESS_KEY && export MATEMIND_BACKUP_SECRET_ACCESS_KEY
   ```

4. `matemind hub backup restore all --key-file key.txt --to ~/restored`
5. `~/restored` lies as the data folder of Matemind does. When there is no data folder yet (`MATEMIND_HOME`, by default `~/.matemind`), move it there: `mv ~/restored ~/.matemind`.
6. To go on in the same folder of the storage, put the key back before the first run: `mkdir -m 700 ~/.matemind/backup && install -m 600 key.txt ~/.matemind/backup/key.txt`. With a new key, choose another folder name.
7. Copy by hand what lies outside of Matemind: `memory/projects/` holds the notes of Claude (`default` is `~/.claude/projects`), `memory/rules/` the global rules.
8. Start Matemind, sign in, add the accounts again, and fill in the backup page.

## Without Matemind

The files are in open formats: [age](https://age-encryption.org), zstd, tar and SQLite.

```bash
age -d -i key.txt db/<run>.db.zst.age | zstd -d > matemind.db
age -d -i key.txt memory/<run>.tar.zst.age | zstd -d | tar -x
age -d -i key.txt runs/<run>.json.zst.age | zstd -d   # which files/… is which file
```

## Where the secrets are

`<MATEMIND_HOME>/backup/credentials.json` holds the access key and the GitHub token, `key.txt` the encryption key. Only your user can read them (mode 600). They are not in the database, the log or a backup. The page shows only their last 4 characters.

## Attachments of temporary reports

Under **设置 › 用量和报告** (Settings, Usage and reports) Matemind can delete the attachments of temporary reports after some days (30 by default). A report is temporary when it is no handover, never stood in the gallery or had a star, and has no answer of yours. This is the same rule as for the useful reports of the backup.

It is off at first: once a day it only makes a list, `<MATEMIND_HOME>/cleanup/list-<date>.json`, and moves nothing. Turned on, files that are due wait 7 days in `<MATEMIND_HOME>/reports-trash` and are then deleted. The text and the page of a report always stay; 已清理 (Cleaned up) stands where a picture was.

A file stays while a link to its report is open, or while another report shows it. A file in the trash goes back by itself when its report is changed, starred or answered. To bring files back by hand, use the page or:

```bash
matemind hub cleanup trash
matemind hub cleanup restore <report id>    # or: all
```

Files you bring back are not cleaned again.

An instance that took over the reports of an older one can leave those alone: write `"since": "2026-01-01T00:00:00Z"` into `<MATEMIND_HOME>/cleanup/config.json`. Reports made before that moment are then never cleaned. A new installation has no such limit.
