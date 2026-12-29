// The data of a browser tab that the panel tab and the toolbar show.

/**
 * Who opened a browser tab. Agents can use a user tab only when it is shared, and a tab that an
 * agent opened shows the Agent badge.
 */
export type BrowserOwner = "user" | "agent";
