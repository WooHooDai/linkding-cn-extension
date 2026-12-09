# linkding-cn Bookmark Manager

English · [简体中文](./README.md)

A companion browser extension for [linkding-cn](https://github.com/WooHooDai/linkding-cn), compatible with [linkding](https://github.com/sissbruecker/linkding).

|                                    Bookmark & Edit                                     |                                     Search                                     |
| :------------------------------------------------------------------------------------: | :----------------------------------------------------------------------------: |
| <img src="./assets/screenshots/popup.png" width="300" alt="Bookmark and edit panel" /> | <img src="./assets/screenshots/search.png" width="522" alt="Search overlay" /> |

## Features

- Bookmarking
  - Standard bookmark: click the toolbar icon, use the keyboard shortcut, or use the context menu to open the bookmark panel
  - **Silent bookmark**: save the current page without opening the panel via a keyboard shortcut
  - Bookmark indicator: automatically checks and marks pages that are already bookmarked
  - Automatic snapshot: capture and upload a SingleFile snapshot when bookmarking; a successful upload never triggers a second server snapshot, and failures show the exact reason and never save a basic HTML fallback
  - Server-side fallback: requested only when the automatic snapshot fails; the instance's automatic snapshot setting decides whether it actually creates one
  - Manual snapshot: on an already-bookmarked page, use the snapshot icon below the author/date line to view the latest snapshot; click + when there is no snapshot or ↻ when one exists to invoke the current browser's SingleFile extension and replace the latest snapshot, without triggering a server-side rebuild
  - Reader page: when the bookmark has no snapshot yet, clicking “Reader page” creates and uploads one with SingleFile first and only opens it on success; on failure you get the reason instead of a silent server-side snapshot
- Editing
  - In-place editing: click the icon to edit the title, author, tags, bookmark state (unread, shared), description, and notes
  - **Quick tags**: after configuring quick tags, click them in the panel to add or remove tags
- Search
  - Global search: a keyboard shortcut opens the search overlay
  - Full engine: supports all linkding-cn search syntax
    - **`#`**: full tag autocomplete
    - **`~`**: lists all smart filters (bundles)
    - `/`: lists all search qualifier fields
    - `+` / `-`: lists all presence/absence filters
  - History: keeps recent searches and recently opened pages for reuse
  - Saved searches: add frequently used queries from recent searches and reuse them in one click
  - Search page: places the overlay cannot be injected into (system pages, extension pages, the PDF viewer) are searched in the extension's own search page; the page is pinned to a single tab, reused, and closes itself once the overlay is dismissed
- **Theme**: follow the system, light, or dark; applies to the popup, options page, search page, and the in-page search overlay
- **Multiple instances / accounts**: connect to multiple instances or accounts and quickly switch the target when bookmarking or searching
- Manifest V3, supports Chrome, Edge, and Firefox
- Languages: Simplified Chinese and English

## Shortcuts

- Activate extension (bookmark current page): `Alt + Shift + L` / `Option + Shift + L`
- Search bookmarks: `Alt + Shift + F` / `Option + Shift + F`
- Silent bookmark: `Alt + Shift + S` / `Option + Shift + S`

On macOS, `Alt` is the `Option` key.

## Installation & Usage

Download the latest package from [GitHub Releases](https://github.com/WooHooDai/linkding-cn-extension/releases/latest). Chrome and Edge share the same Chromium build, so there is only one package for both.

1. Open the latest release and download the package for your browser:
   - Chrome/Edge: `linkding-cn-extension-chrome-<version>.zip`
   - Firefox: `linkding-cn-extension-firefox-<version>.zip`
2. Unzip the package for your browser.
3. Load the unpacked extension in your browser:
   - Chrome: Settings → Extensions → Manage Extensions → enable Developer mode → Load unpacked
   - Edge: Settings → Extensions → Manage extensions → enable Developer mode → Load unpacked
   - Firefox: open `about:debugging#/runtime/this-firefox` → Load Temporary Add-on → select `manifest.json` in the unzipped folder
4. Open the extension settings → configure an instance → click “Test”.

Firefox release builds reject unsigned extensions. The temporary add-on above is cleared when Firefox restarts; long-term installation requires AMO signing. Chrome/Edge “Load unpacked” stays installed.

## Compatibility

Some extension features require support from the server instance. When [linkding](https://github.com/sissbruecker/linkding) is used as the instance, the following capabilities are missing or limited. Deploying the latest [linkding-cn](https://github.com/WooHooDai/linkding-cn) is recommended.

| Capability             | linkding-cn                                                                    | linkding                                        |
| ---------------------- | ------------------------------------------------------------------------------ | ----------------------------------------------- |
| Advanced search syntax | ✅ Supports `~` smart filters, `/` search scopes, and `+`/`-` presence filters | ❌ Not supported                                |
| Deletion               | ✅ Move to trash, or delete permanently                                        | ⚠️ Permanent deletion only                      |
| Author field           | ✅ Supported                                                                   | ❌ Not supported                                |
| Tag suggestions        | ✅ Literal prefix/contains plus Chinese full-pinyin/initials                   | ⚠️ Literal prefix/contains only; no pinyin      |
| Auto tags              | ✅ Auto tags can be removed                                                    | ⚠️ Auto tags cannot be removed in the extension |

## License

MIT. See [LICENSE](./LICENSE).
