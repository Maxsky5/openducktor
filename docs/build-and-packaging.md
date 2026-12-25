# Build and packaging

Electron and the web runner bundle the shared frontend and host from workspace source. Use `bun run build` for the full workspace build and `bun run electron:package` for the local desktop package.

## Build outputs

| Package | Output | Builder |
| --- | --- | --- |
| Electron | Main process, preload, workers, shared chunks | Bun, Node target |
| Electron | Renderer | Vite |
| Electron | MCP relay, as the `openducktor-mcp` sidecar | Cargo |
| Web runner | CLI, workers, shared chunks | Bun, Node target |
| Web runner | Browser UI | Vite |
| Web runner | MCP relays | Cargo |
| Web runner | MCP entrypoint for platforms without a relay | Bun, Node target |
| MCP package | JavaScript entrypoint | Bun, Bun target |

The standalone MCP package bundles the MCP SDK and Zod in `dist/index.js`. Its public entrypoint exports no library API, so the build copies the empty module declaration to `dist/index.d.ts`.

The Bun builds use `--minify --keep-names` to reduce output size and keep function and class names for errors and logs. See [Bun minification](https://bun.com/docs/bundler/minifier).

The Electron main process and the web CLI use Bun code splitting to share modules with their workers. Keep the shared chunks beside the entrypoints in `dist`. Code that uses `import.meta.url` finds its worker scripts and SQLite migration folders there. Publish the full `dist` directory.

Both Vite builds set `reportCompressedSize: false` to skip gzip work that only produces size reports. This option does not change the generated assets or package compression. See [Vite compressed size reports](https://vite.dev/config/build-options.html#build-reportcompressedsize).

The web package builds the web shell, CLI, and MCP entrypoint in parallel. It builds the standalone client after that group completes to keep only one Vite build in memory at a time.

## Runtime dependencies

| Dependency | Distribution rule |
| --- | --- |
| `@azure/msal-node-extensions` | External; retain its native persistence dependencies. |
| `@ff-labs/fff-node` | External; retain the binary for the package platform. |
| `node-pty` | External; retain its native terminal dependencies. |
| `playwright-core` | External; the agent browser tools load it from the installed package at runtime. |
| `node-mac-permissions` | Retain the optional Electron dependency on macOS. |
| `@openducktor/process-native` | Copy the `.node` file into `dist/native`. Electron Builder unpacks it from the archive. |
| `@openducktor/mcp-relay` | Copy the executable into the `dist/native` directory of the web package. |
| Bundled JavaScript libraries | Declare them as build dependencies in the shell package. |

Electron bundles `electron-updater`, `semver`, and `yaml`. The web runner bundles `mime-types`, `undici`, `ws`, and `zod`. These libraries do not need a second copy in the installed package. Electron Builder reads the entrypoint and dependency metadata from `apps/electron/package.json`.

The host owns the Claude Agent SDK dependency, and both host bundles include its JavaScript. The host supplies the selected external Claude executable through `pathToClaudeCodeExecutable`. The web package therefore does not install another SDK copy and its optional Claude binaries. The external Claude installation remains required as described in the [runtime integration guide](runtime-integration-guide.md).

## Local macOS signing

`bun run electron:package` signs the macOS app ad hoc and needs no certificate. An ad hoc signature identifies the app by the hash of its code, and each build changes this hash. Thus macOS sees each new build as a different app. The Privacy & Security permissions, such as Accessibility, stop working, and the app asks again for access to its keychain items.

Use `bun run electron:package:signed` when your login keychain contains a `Developer ID Application` certificate. Electron Builder finds the certificate and signs the app with it. macOS then identifies the app by its bundle ID and team ID, and each build keeps the permissions and the keychain access. The command stops with an error when the keychain contains no signing identity. The local package is for this Mac only. It skips the secure timestamp and notarization. A secure timestamp sends one request to Apple for each signed file, and this step made the build approximately 6 minutes slower. Release packages use `--stage-release-artifacts --signed` and keep both steps.

After you change from ad hoc builds to signed builds, remove the old permission records one time with `tccutil reset All com.openducktor.app`. Then give the permissions again. At the next keychain prompt, select "Always Allow".

## Native process module

`packages/process-native` builds the Rust module of the Processes view with Cargo. The Electron and web builds compile the module for the host platform first, so `bun run electron:package` and the web build work from a fresh checkout with the Rust toolchain. Cargo skips the work when the build is current. Each shell build then copies the module into its `dist/native` directory, and the host loads it from there on first use.

A release job downloads the modules first and sets `OPENDUCKTOR_PROCESS_NATIVE=prebuilt`. Its shell build then copies the downloaded modules and compiles nothing.

The Electron build copies the module of its own platform. The web build copies every module in `packages/process-native/native`, so a web release contains the modules of all platforms.

`.github/workflows/build-process-native.yml` builds the release modules for macOS, Linux, and Windows on x64 and arm64. Linux builds run in a Debian 11 container, so the modules need only glibc 2.31. The desktop and web release workflows download these modules before they build a shell. `scripts/prepare-web-publish-packages.ts` stops a web release that lacks one of them.

## MCP relay

`packages/mcp-relay` builds the program that connects a runtime to an MCP server in the host. It uses the Rust standard library, and `libc` on macOS and Linux to wait for a stream in non-blocking mode. The build follows the rules of the native process module: Cargo compiles the relay for the host platform first, a release job downloads the relays and sets `OPENDUCKTOR_MCP_RELAY=prebuilt`, and `.github/workflows/build-process-native.yml` builds and tests the release relays. The Linux relays are static, so they run on each distribution.

`packages/mcp-relay/src/index.ts` lists the platforms that have a relay: macOS, Linux, and Windows on x64 and arm64. A release build of the web package copies every downloaded relay. A source build copies the relay of the machine, with the file name for the Node on `PATH`, because Bun and Node can have different architectures. The Electron build copies the relay to `Resources/bin/openducktor-mcp`. The development commands compile the relay first, as they do for the native process module.

`.github/workflows/native-packages.yml` starts the packaged relay without a release. It runs when the relay or a script that packages it changes. On Linux x64, macOS arm64, and Windows x64, it packs the npm package, installs it in an empty folder, and completes an MCP initialization with its relay. It does the same with the relay of the desktop resources. The release build also runs the relay tests on Linux arm64 and macOS x64. No runner starts the relay of Windows on arm64.

## Measurements

These measurements cover task `openduckto-hauuo` on 2026-10-12, with base commit `edf889c86f3b1fec735858968e5182a102015141`. The machine ran macOS arm64, Bun `1.4.2`, and Node `24.14.0`. The table uses decimal MB, where one MB is 1,000,000 bytes.

| Output | Before | After | Reduction |
| --- | --- | --- | --- |
| Electron `dist` | 32.05 MB | 28.38 MB | 11.4% |
| Web `dist` | 34.59 MB | 29.12 MB | 15.8% |
| Electron `app.asar` | 38.86 MB | 32.41 MB | 16.6% |
| Electron app | 416.00 MB | 409.00 MB | 1.7% |
| Electron DMG | 165.92 MB | 164.89 MB | 0.6% |
| Web tarball | 9.82 MB | 8.63 MB | 12.1% |
| Web production install files | 385.61 MB | 116.47 MB | 69.8% |

The install comparison used isolated directories and `bun install --production --ignore-scripts` for each local tarball. It counts regular files below `node_modules`, without following directory links. It measures package contents before native installation scripts run. It does not prove a fresh native installation.

The web build took 3.16 seconds before and 2.04 seconds after in one local comparison. The Electron build took 1.48 seconds before and 1.55 seconds after. Electron packaging took 24.45 seconds before and 25.54 seconds after, including binary download and signing work. These single runs do not show an Electron build or packaging speed gain.

The change also removes the private `BrowserTabs` and `TaskSelector` modules, their tests, and the browser-tabs guide. Their only callers were their own tests, and neither module was part of the frontend package exports. Three symbols that only have callers in their own files are now private.

## Verification

Run the five full repository checks from [Contributing](../CONTRIBUTING.md#verification-commands). Also run the dependency gate from [Dependency hygiene](dependency-hygiene.md).

The full test suite builds the image and Claude transcript worker bundles and runs them under Node, Bun, and Electron. Run it with `bun run test`. The tests use the Electron runtime from `apps/electron` and download it on first use when it is missing.

After `bun run build`, run `bun run test:post-build`. This command checks that the SQLite import workers from the Electron and web builds can each import a legacy task under Node and Bun. It also closes the terminal of the built web CLI and checks that each command stops its runtimes.

Before a web release, build the package and check its required files:

```sh
bun run --filter @openducktor/web build
bun run scripts/prepare-web-publish-packages.ts 1.0.0-beta.2
```

Use the actual release version for the second command. Pack the web workspace with `bun pm pack --ignore-scripts`, install that tarball in an isolated directory, and verify its Node CLI and MCP startup. The isolated package must work without workspace source or workspace dependencies.

The local macOS arm64 package check starts the MCP relay and verifies native file search after packaging. The worker bundle tests cover the worker protocol under Node, Bun, and Electron. Windows, Linux, notarization, live agent sessions, and visual browser behavior still need their own platform or runtime checks.

## Remaining costs

The shared frontend still includes syntax grammars for the supported file viewers, Mermaid diagram modules, and editor extensions. Removing those assets would need a separate decision about supported content. The desktop app also includes the Electron framework.
