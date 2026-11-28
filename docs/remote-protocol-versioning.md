# Remote protocol versioning

`REMOTE_PROTOCOL_VERSION` in `packages/contracts` sets the remote protocol version.
A host and a client connect only when they use the same version.
A newer host can add data in the same version, because a client skips host data that it does not know.
[Remote host protocol](remote-host-protocol.md#compatibility) gives the current version and the capabilities.

## Change rules

Change the protocol version only for a breaking change.
These changes are breaking:

- Remove or rename a field, a command, an event, or an enum value.
- Change the type or the meaning of a field.
- Make an optional field required.
- Add a required field to client input or to host data.
- Add an enum value or a variant to a field of host data outside a list or an event, when an older client reads that field.

These changes keep the current protocol version:

- Add an optional field to client input. The host uses a default value when the field is missing.
- Add an optional field to host data. A newer client reads host data that does not have the field.
- Add an enum value or a variant to a list item of host data. An older client skips that item.
- Add a host event, or a variant of an event. An older client skips that event.
- Add a command, or an optional field to client input that changes behavior. Add an optional capability for it. The client checks the capability before it uses the command or the field.

`packages/host-client/src/wire-compatibility.test.ts` compares host channel messages and host events with `wire-baseline.json`. It fails on a removed field, a removed enum value, a required field that becomes optional, and a new required field.
After a compatible change or a new protocol version, run `ODT_WRITE_WIRE_BASELINE=1 bun test src/wire-compatibility.test.ts` in `packages/host-client` to record the current data.
Command results do not have this check. Apply these rules when you review a change of a command result.

## Tolerant reads

A remote client reads all host data with `readWire` in `packages/host-client/src/wire-reader.ts`: command results, host events, and host channel messages.
It drops unknown fields, also when the contract schema is strict.
It drops a list item that has an unknown enum value or variant.
It skips a host event or a host channel message of an unknown kind.
A request fails when its error has an unknown kind. The message tells the user to update the app.
A command result fails with `invalid_protocol` when it has an unknown value outside a list. The next action tells the user to update OpenDucktor on the device.
A union without a discriminator takes the branch that drops the fewest unknown fields.
The host still checks client input with the strict contract schemas.
