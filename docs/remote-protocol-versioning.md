# Remote protocol versioning

`REMOTE_PROTOCOL_VERSION` in `packages/contracts` sets the remote protocol version.
A host and a client connect only when they use the same version.
A newer host can add data in the same version, because a client skips host data that it does not know.
[Remote host protocol](remote-host-protocol.md#compatibility) gives the current version and the capabilities.
The server and its runners use a separate runner protocol version. [Runner protocol](remote-host-protocol.md#runner-protocol) gives its change rules.

## Change rules

Change the protocol version only for a breaking change.
These changes are breaking:

- Remove or rename a field, a command, an event, or an enum value.
- Change the type or the meaning of a field.
- Make an optional field required.
- Add a required field to client input or to host data.
- Add an enum value or a variant to a field of host data outside a list or an event, when an older client reads that field and the field has no wire fallback.
- Add a value to a host channel control message: the `result`, `result_part`, `error`, `heartbeat`, and `remote_access_state` messages, and the `attached` and `snapshot_required` frames. The connection depends on each of them.

These changes keep the current protocol version:

- Add an optional field to client input. The host uses a default value when the field is missing.
- Add an optional field to host data. A newer client reads host data that does not have the field.
- Add an enum value or a variant to a list item of host data. An older client skips that item.
- Add an enum value to a field of host data that has a wire fallback, such as the theme preference. An older client reads the fallback.
- Add a host event, or a variant of an event. An older client skips that event.
- Add a variant of a task event. An older client skips the frame and reads a new task snapshot.
- Add a command, or an optional field to client input that changes behavior. Add an optional capability for it. The client checks the capability before it uses the command or the field.

## Tolerant reads

A remote client reads all host data with `readWire` in `packages/contracts/src/wire-reader.ts`: command results, host events, and host channel messages.
The reader takes the result schema of each command from `HOST_COMMAND_RESULT_SCHEMAS` in `packages/contracts`.
`readWire` drops unknown fields, also when the contract schema is strict.
It drops a list item that has an unknown enum value or variant.
It skips a host event or a host channel message of an unknown kind.
A value that `wireFallbacks` in `packages/contracts` lists reads an unknown value as its fallback, and the rest of the data stays the same. Give a value a fallback when a client can show a default for it, such as a theme.
When a check across a list fails after a dropped item, the reader reports newer data.
A skipped task frame makes its subscription read a new task snapshot, because the task stream applies changes in order.
A command fails when its error has an unknown kind. The connection stays open, and the next action tells the user to update OpenDucktor on the device.
A command result fails with `invalid_protocol` when it has an unknown value outside a list. The next action tells the user to update OpenDucktor on the device.
A union without a discriminator takes the branch that drops the fewest unknown fields.
After a skipped event, message, or list item, the remote connection state has `newerHostData: true` until the host process changes.
The mobile app then shows a notice to update the app. The user can hide it.
The local channel of the desktop app sets `newerHostData` to `null`, so data that it does not know fails the channel. Its host runs the same build.
The host still checks client input with the strict contract schemas.
