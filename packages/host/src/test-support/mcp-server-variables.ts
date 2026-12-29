/** The variables that the headers of a managed MCP server carry to the host. */
export const readMcpServerVariables = (
  headers: Readonly<Record<string, string>>,
): Record<string, string> =>
  Object.fromEntries(
    Object.entries(headers).map(([name, value]) =>
      name === "x-openducktor-app-token"
        ? ["ODT_HOST_TOKEN", value]
        : [name.slice("x-".length).toUpperCase().replaceAll("-", "_"), decodeURIComponent(value)],
    ),
  );
