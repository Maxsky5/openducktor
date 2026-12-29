# Data of an odt-verify run: the scratch repository and the copy of a development config dir.
# odt-verify sources this file. Bash 3.2 compatible (macOS /bin/bash).

seed_repo() {
  local repo=$1
  mkdir -p "$repo"
  git -C "$repo" init -q -b main
  printf '# Verification scratch repository\n' >"$repo/README.md"
  git -C "$repo" add README.md
  git -C "$repo" -c user.name=odt-verify -c user.email=odt-verify@example.invalid \
    commit -q -m "chore: initial commit"
}

# Sets DATA_WORKSPACES (open), DATA_USABLE (open, with a repository on disk), DATA_TASKS (open),
# DATA_WORKSPACE_SESSIONS (not archived), and DATA_TASK_SESSIONS from the databases in <config>.
load_data_counts() {
  local config=$1 workspace repo rows counts
  DATA_WORKSPACES=0 DATA_USABLE=0 DATA_TASKS=0 DATA_WORKSPACE_SESSIONS=0 DATA_TASK_SESSIONS=0
  # Relative names keep the paths out of the SQL text, where a quote in a path would end the string.
  rows=$(cd "$config" && sqlite3 -readonly database.sqlite "attach 'runner.sqlite' as runner;
    select w.workspace_id, c.repo_path from workspaces w
    join runner.checkouts c on c.workspace_id = w.workspace_id where w.closed = 0") || return 1
  while IFS='|' read -r workspace repo; do
    [[ -n $workspace ]] || continue
    DATA_WORKSPACES=$((DATA_WORKSPACES + 1))
    [[ ! -e $repo/.git ]] || DATA_USABLE=$((DATA_USABLE + 1))
  done <<<"$rows"
  counts=$(sqlite3 -readonly -separator ' ' "$config/database.sqlite" \
    "select (select count(*) from tasks where status != 'closed'),
      (select count(*) from workspace_sessions where archived_at_ms is null),
      (select count(*) from task_sessions)") || return 1
  read -r DATA_TASKS DATA_WORKSPACE_SESSIONS DATA_TASK_SESSIONS <<<"$counts"
}

# A run looks like real use with 2 workspaces that have a repository, 1 open task, and 1 workspace session.
data_is_seeded() { ((DATA_USABLE >= 2 && DATA_TASKS >= 1 && DATA_WORKSPACE_SESSIONS >= 1)); }

data_summary() {
  printf '%s usable workspaces, %s open tasks, %s workspace sessions, %s task sessions' \
    "$DATA_USABLE" "$DATA_TASKS" "$DATA_WORKSPACE_SESSIONS" "$DATA_TASK_SESSIONS"
}

# Copies one database to the same file name in <target dir> through a read-only connection. A
# read-only connection cannot create the -shm file of a closed WAL database; with no -wal file, no
# writer is live, so it reads it immutable. The target is a relative name for the same quote reason
# as in load_data_counts.
backup_sqlite() {
  local database=$1 target_dir=$2 uri="file:$1?mode=ro"
  if [[ $(od -An -tu1 -j18 -N1 "$database" | tr -d ' ') == 2 && ! -e $database-wal ]]; then
    uri="$uri&immutable=1"
  fi
  (cd "$target_dir" && sqlite3 "$uri" ".backup '$(basename "$database")'")
}

# The copy keeps the real repository, worktree, and session paths, because a transcript loads only
# from its saved working directory. These changes stop the copy from listening on the network,
# from removing a real worktree when it closes a merged task, and from resuming a real session after
# a usage limit. The copy also forgets which repositories the user trusts, so the commands of their
# shared files do not run. The sqlite3 CLI runs without foreign keys, so the web origins go before the
# listener.
# A workspace without a worktree folder uses <config dir>/worktrees/<workspace>, so the copy points
# it at the folder of the seed: the host accepts a task session only in its workspace's worktree folder.
prepare_copy() {
  local seed=$1 copy=$2
  sqlite3 -bail "$copy/database.sqlite" "update host_settings set remote_access_enabled = 0, remove_worktree_on_close = 0;
    delete from remote_access_web_origins; delete from remote_access_listener;
    update tasks set remove_worktree_on_close = null;" &&
    sqlite3 -bail "$copy/runner.sqlite" "update checkouts set worktree_base_path = $(sql_string "$seed/worktrees/")
      || workspace_id where worktree_base_path is null;
    update checkouts set trusted_repo_path = null, trusted_commands_digest = null;" &&
    keep_merged_sessions "$copy/database.sqlite" &&
    node -e '
      const fs = require("node:fs");
      const file = process.argv[1];
      const config = JSON.parse(fs.readFileSync(file, "utf8"));
      config.chat = { ...config.chat, autoResumeAfterUsageLimits: false };
      fs.writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`);
    ' "$copy/config.json"
}

# A seed from before migration 0019 has no merge action columns, and the host adds them as Keep.
keep_merged_sessions() {
  local database=$1
  [[ -z $(sqlite3 -bail "$database" "select 1 from pragma_table_info('host_settings')
    where name = 'session_pull_request_merge_action'") ]] && return 0
  sqlite3 -bail "$database" "update host_settings set session_pull_request_merge_action = 'keep';
    update workspace_sessions set pull_request_merge_action = null;"
}

seed_fail() {
  rm -rf "$1"
  fail "$2"
}

# Copies the data of the development config dir $SEED_DIR to <target>. Reads the source only. The
# copy grows in <target>.partial and moves to <target> only after every step passed, so a failed
# seed leaves no copy that a later launch could start.
seed_config() {
  local target=$1 evidence=$2 seed partial name
  [[ -d $SEED_DIR ]] ||
    fail "Seed dir $SEED_DIR does not exist. Set ODT_VERIFY_SEED_DIR to a development config dir with real workspaces, tasks, and sessions."
  seed=$(cd "$SEED_DIR" && pwd -P)
  [[ $seed != "$PRODUCTION_DIR" ]] || fail "ODT_VERIFY_SEED_DIR is the production config dir. Use a development config dir."
  for name in database.sqlite runner.sqlite config.json; do
    [[ -f $seed/$name ]] || fail "$seed/$name does not exist. Start the development app once with that config dir."
  done

  partial="$target.partial"
  rm -rf "$partial"
  mkdir -p "$partial"
  for name in database runner usage-index; do
    [[ ! -f $seed/$name.sqlite ]] || backup_sqlite "$seed/$name.sqlite" "$partial" ||
      seed_fail "$partial" "Could not copy $seed/$name.sqlite. Read the SQLite error above."
  done
  cp "$seed/config.json" "$partial/config.json" || seed_fail "$partial" "Could not copy $seed/config.json."
  for name in task-assets task-asset-owners session-html-previews message-queue-attachments; do
    [[ ! -d $seed/$name ]] || cp -R "$seed/$name" "$partial/$name" ||
      seed_fail "$partial" "Could not copy $seed/$name."
  done
  prepare_copy "$seed" "$partial" ||
    seed_fail "$partial" "Could not prepare the copy. Read the error above. When it names a missing table, column, or setting, the host schema changed: update prepare_copy in scripts/lib/seed.sh."

  load_data_counts "$partial" || seed_fail "$partial" "Could not count the data of the copy. Read the SQLite error above."
  data_is_seeded ||
    seed_fail "$partial" "The seed $seed has $(data_summary). A run needs at least 2 usable workspaces, 1 open task, and 1 workspace session. Add them in the development app, or set ODT_VERIFY_SEED_DIR to another development config dir."
  mv "$partial" "$target" || seed_fail "$partial" "Could not move the copy to $target."

  printf 'Seeded from %s on %s\n%s, of %s open workspaces\n' \
    "$seed" "$(date '+%Y-%m-%d %H:%M')" "$(data_summary)" "$DATA_WORKSPACES" >"$evidence/seed-summary.txt"
  info "seeded from $seed: $(data_summary)"
}
