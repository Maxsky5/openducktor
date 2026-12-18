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

# Prints "<open workspaces>|<with a repository on disk>|<open tasks>|<workspace sessions>|<task sessions>".
data_counts() {
  local config=$1 workspaces=0 usable=0 workspace repo rows
  rows=$(sqlite3 -readonly "$config/database.sqlite" "attach '$config/runner.sqlite' as runner;
    select w.workspace_id, c.repo_path from workspaces w
    join runner.checkouts c on c.workspace_id = w.workspace_id where w.closed = 0") || return 1
  while IFS='|' read -r workspace repo; do
    [[ -n $workspace ]] || continue
    workspaces=$((workspaces + 1))
    [[ ! -e $repo/.git ]] || usable=$((usable + 1))
  done <<<"$rows"
  printf '%s|%s|%s\n' "$workspaces" "$usable" "$(sqlite3 -readonly -separator '|' "$config/database.sqlite" \
    "select (select count(*) from tasks where status != 'closed'),
      (select count(*) from workspace_sessions where archived_at_ms is null),
      (select count(*) from task_sessions)")"
}

# Copies one database through a read-only connection. A read-only connection cannot create the
# -shm file of a closed WAL database; with no -wal file, no writer is live, so it reads it immutable.
backup_sqlite() {
  local database=$1 target=$2 uri="file:$1?mode=ro"
  if [[ $(od -An -tu1 -j18 -N1 "$database" | tr -d ' ') == 2 && ! -e $database-wal ]]; then
    uri="$uri&immutable=1"
  fi
  sqlite3 "$uri" ".backup '$target'"
}

# The copy keeps the real repository, worktree, and session paths, because a transcript loads only
# from its saved working directory. These updates stop the copy from listening on the network and
# from removing a real worktree when it closes a merged task.
prepare_copy() {
  sqlite3 -bail "$1/database.sqlite" "update host_settings set remote_access_enabled = 0, remove_worktree_on_close = 0;
    delete from remote_access_listener; update tasks set remove_worktree_on_close = null;"
}

seed_fail() {
  rm -rf "$1"
  fail "$2"
}

# Copies the data of the development config dir $SEED_DIR to <target>. Reads the source only. The
# copy grows in <target>.partial and moves to <target> only after every step passed, so a failed
# seed leaves no copy that a later launch could start.
seed_config() {
  local target=$1 evidence=$2 seed partial name counts workspaces usable tasks workspace_sessions task_sessions
  [[ -d $SEED_DIR ]] ||
    fail "Seed dir $SEED_DIR does not exist. Set ODT_VERIFY_SEED_DIR to a development config dir with real workspaces, tasks, and sessions."
  seed=$(cd "$SEED_DIR" && pwd -P)
  [[ $seed != "$PRODUCTION_DIR" ]] || fail "ODT_VERIFY_SEED_DIR is the production config dir. Use a development config dir."
  [[ $seed != *"'"* ]] || fail "The seed dir path contains a quote: $seed"
  for name in database runner; do
    [[ -f $seed/$name.sqlite ]] ||
      fail "$seed/$name.sqlite does not exist. Start the development app once with that config dir."
  done

  partial="$target.partial"
  rm -rf "$partial"
  mkdir -p "$partial"
  for name in database runner usage-index; do
    [[ ! -f $seed/$name.sqlite ]] || backup_sqlite "$seed/$name.sqlite" "$partial/$name.sqlite" ||
      seed_fail "$partial" "Could not copy $seed/$name.sqlite. Read the SQLite error above."
  done
  [[ ! -f $seed/config.json ]] || cp "$seed/config.json" "$partial/config.json" ||
    seed_fail "$partial" "Could not copy $seed/config.json."
  for name in task-assets session-html-previews; do
    [[ ! -d $seed/$name ]] || cp -R "$seed/$name" "$partial/$name" ||
      seed_fail "$partial" "Could not copy $seed/$name."
  done
  prepare_copy "$partial" ||
    seed_fail "$partial" "Could not prepare the copy. Read the SQLite error above. When it names a missing table or column, the host schema changed: update prepare_copy in scripts/lib/seed.sh."

  counts=$(data_counts "$partial") || seed_fail "$partial" "Could not count the data of the copy. Read the SQLite error above."
  IFS='|' read -r workspaces usable tasks workspace_sessions task_sessions <<<"$counts"
  if ((usable < 2 || tasks < 1 || workspace_sessions < 1)); then
    seed_fail "$partial" "The seed $seed has $usable workspaces with a repository on disk, $tasks open tasks, and $workspace_sessions workspace sessions. A run needs at least 2, 1, and 1. Add them in the development app, or set ODT_VERIFY_SEED_DIR to another development config dir."
  fi
  mv "$partial" "$target" || seed_fail "$partial" "Could not move the copy to $target."

  printf 'Seeded from %s on %s\nOpen workspaces: %s (%s with a repository on disk)\nOpen tasks: %s\nWorkspace sessions: %s\nTask sessions: %s\n' \
    "$seed" "$(date '+%Y-%m-%d %H:%M')" "$workspaces" "$usable" "$tasks" "$workspace_sessions" "$task_sessions" \
    >"$evidence/seed-summary.txt"
  info "seeded from $seed: $usable usable workspaces, $tasks open tasks, $workspace_sessions workspace sessions, $task_sessions task sessions"
}
