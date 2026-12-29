# Journey runner-connection: connect a second runner with the command and the token of Settings, stop
# it, and start it again without a token. Proves the saved runner and its status in Settings.
count_runners() { db_value "select count(*) from runners"; }
before=$(count_runners)
connect_runner
id=$(runner_value "select runner_id from runner_identity")
db_value "select runner_id, kind, display_name, revoked_at_ms from runners" >"$E/60-runner-rows.txt"
expect_equal "saved runners after the registration" "$((before + 1))" "$(count_runners)"
expect_equal "saved kind and name" "remote|$RUNNER_NAME" "$(db_value "select kind, display_name from runners where runner_id = $(sql_string "$id")")"

stop_runner
expect_equal "exit code of the runner after Ctrl+C" 0 "$RUNNER_EXIT"
wait_for_runner_status Offline
ab screenshot "$E/61-runner-offline.png" >/dev/null
check_passed "Settings shows the stopped runner as Offline"

start_runner
wait_for_runner_status Online
ab screenshot "$E/62-runner-online.png" >/dev/null
check_passed "Settings shows the runner as Online after a start without a token"
expect_equal "saved runners after the second start" "$((before + 1))" "$(count_runners)"
turn_off_remote_control
