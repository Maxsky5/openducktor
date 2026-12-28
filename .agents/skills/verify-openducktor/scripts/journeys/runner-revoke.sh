# Journey runner-revoke: connect a second runner and revoke its access in Settings. Proves that the
# runner stops, that the host saves the revocation, and that the runner cannot connect again.
connect_runner
id=$(runner_value "select runner_id from runner_identity")
press_runner_menu "$RUNNER_NAME" "Revoke access"
press "Revoke runner"
wait_for_runner_status Revoked
ab screenshot "$E/65-runner-revoked.png" >/dev/null
check_passed "Settings shows the runner as Revoked"
expect_true "the host saved the revocation" test -n "$(db_value "select revoked_at_ms from runners where runner_id = $(sql_string "$id")")"
wait_for_runner_exit
check_passed "the runner stopped after the revocation (exit code $RUNNER_EXIT)"

start_runner
wait_for_runner_exit
expect_true "a start without a token fails (exit code $RUNNER_EXIT)" test "$RUNNER_EXIT" -ne 0
wait_for_runner_status Revoked
turn_off_remote_control
