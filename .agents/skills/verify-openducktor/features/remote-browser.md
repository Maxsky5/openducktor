# Remote browser tabs

The web app shows a live picture of a page from Chrome for Testing on the selected runner. The runner receives input from the client.

## Open a live tab

1. [Connect a runner](runners.md) and link a repository to the workspace on that runner.
2. Open a new session draft and select the runner.
3. Show the right panel. Select the new tab button and then `Browser`.
4. In `Page size`, select `Mobile`. Enter the address of a dev server on the runner.
5. Click a control on the page. Stop the runner and check that the tab shows `Runner offline`.

## Verify with odt-verify

Run `$V journey <run> remote-browser` on a seeded run. The journey uses a scratch repository and a second [runner](runners.md). It starts no agent session.

The journey runs `browser setup` in the second runner folder. It needs network access for the Chrome for Testing download and the [browser dependencies](../../../../docs/web-runner.md) of the runner. Read `evidence/remote-browser/setup.log` if setup fails.

A temporary HTTP server on loopback serves a page with one button in the center. A click on the live picture makes the page show its own width and height in the tab title. The journey checks for `390 by 844` in the title and a change from white to green in the streamed picture. It then stops the second runner. It saves the page, the result of the click, and the offline message in `evidence/remote-browser/`.

Both runners use the same computer. This journey does not test a separate network or a system browser port forward.
