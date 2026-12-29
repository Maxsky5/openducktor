export const tokenExpiry = (expiresAtMs: number) =>
  `Expires at ${new Date(expiresAtMs).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;
