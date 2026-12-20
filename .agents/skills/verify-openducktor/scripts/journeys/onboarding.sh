# Journey onboarding: drive first-run onboarding with the scratch repository (--empty runs only).
# Proves the workspace row and the repository path of the runner.
cmd_onboard
expect_equal "workspace row (id|name|target branch)" "$WORKSPACE_NAME|$WORKSPACE_NAME|main" "$(db_value "select workspace_id || '|' || workspace_name || '|' || default_target_branch from workspaces")"
expect_equal "repository path of the runner" "$REPO_DIR" "$(sqlite3 -readonly "$CONFIG_DIR/runner.sqlite" "select repo_path from checkouts where workspace_id = $(sql_string "$WORKSPACE_NAME")")"
