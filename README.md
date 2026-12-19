# Libre WebUI Desktop

The Electron desktop app for [Libre WebUI](https://github.com/libre-webui/libre-webui). It wraps the web frontend in a native window and connects to a local or remote Libre WebUI server. The landing screen probes for a local server and also accepts any reachable server URL.

## How it builds

The app pins a released libre-webui version in `package.json` under `librewebui.tag`. The prepare step clones that tag, builds the frontend in Electron mode (relative asset paths so `file://` loading works), and stages it under `app/` for electron-builder.

```bash
npm install
npm run build:mac      # dmg + zip for Apple Silicon
npm run build:win      # nsis + portable
npm run build:linux    # AppImage + deb
npm run verify:mac     # checks the packaged dmg
npm test               # packaging and signing guards
```

To ship a new app version: bump `version` and `librewebui.tag` together, then build.

## Release flow

The main repository's release workflow dispatches this repo's Build workflow with the new tag (`repository_dispatch`, type `release`). The workflow builds macOS, Windows, and Linux installers and uploads them onto that tag's release in `libre-webui/libre-webui`, so download URLs and the Homebrew cask stay exactly where they always were. It can also be run by hand from the Actions tab with a tag input.

Two secrets make the hand-off work, both fine-grained PATs:

- `DESKTOP_DISPATCH_TOKEN` in **libre-webui/libre-webui**: contents read/write on this repo, used only to send the dispatch.
- `RELEASE_UPLOAD_TOKEN` in **this repo**: contents read/write on `libre-webui/libre-webui`, used to upload release assets.

Without the tokens nothing breaks: the release workflow prints a warning and you start the build manually; the build keeps its artifacts on the workflow run.

## Development

Run the main libre-webui repo dev servers (`npm run dev`), then:

```bash
npm run dev
```

The window loads the Vite dev server on port 5173.

## Security

The window shows a server's pages, the sign-in providers they pass through, and frames of generated content inside them. What each may do is decided in the main process, by rules that import nothing from Electron and are tested by `npm test`:

- **Permissions** (`electron/window-policy.js`): what the rules do not name is refused. The page on screen may use the microphone, write to the clipboard, show notifications, go full screen and read the location. A frame inside it may write to the clipboard and go full screen. The camera is never granted.
- **Navigation**: a web page may go to another web page, a bundled page stays inside the bundle, and no page reaches any other local file. No page may embed a webview. The landing page's controls answer only the app's own landing page.
- **Windows**: no page opens a window by itself. The page a window shows may ask the app for a second window onto itself. That is what a browser's **Open in new tab** becomes here, where there are no tabs, and the interface names it **Open in new window**. It opens at the same server, or the same bundled interface, and nowhere else. A frame inside the page cannot ask, the landing page gets none, and there are at most eight. Every window is held to all of these rules. The interface asks this way from the release after 0.46.3; an older one still calls for a browser tab, which the app answers as any other request to leave it.
- **Leaving the app** (`electron/external-links.js`): a link opens in the browser by itself only when you have just clicked that very link in the page the window shows. Any other request to open the browser, from the page's script or from a frame, names the host and the address and waits for your answer, one question at a time. Addresses that are not web addresses are refused.

### Weaknesses fixed after 0.46.3

- **Generated content could open the browser without a click.** A window opened by script went straight to the system browser. Electron has no popup blocker and does not say which frame asked, so a preview of generated content could open the browser at an address of its choosing, carrying whatever the content held, with nobody clicking anything. _Affected:_ every release up to 0.46.3. _Severity:_ medium.
- **Every permission a page asked for was granted.** The app set no rule, and Electron grants what is not refused. Any page shown in the window, a sign-in provider's included, could use the camera, the microphone and the location without a question from the app. _Affected:_ every release up to 0.46.3. _Severity:_ medium.
- **Nothing kept a page from steering the window to another local file,** where the preload API would have been available to it. The browser engine already refuses that step from a web page; the app now refuses it from every page. _Affected:_ every release up to 0.46.3. _Severity:_ low.
- **Dependency advisory**: semver moves to 7.8.6 (GHSA-rfgr-cjwv-66j6, moderate), build tooling only. The build tooling still carries GHSA-c6wh-w8c3-cv3g in `glob`, which `@electron/asar` 3.4.1 requires; it does not ship in the app.

There is nothing to configure. A local backend that serves the interface itself is loaded from its own origin, which keeps the session in an HttpOnly cookie; the bundled copy of the interface remains the fallback and keeps a token in page storage.

## License

Apache-2.0. Copyright Kroonen AI, Inc.
