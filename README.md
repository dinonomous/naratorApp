# Nextron + shadcn/ui Starter

A clean desktop-app base built with **Nextron (Next.js + Electron)**, **TypeScript**,
**Tailwind CSS v4**, and **shadcn/ui**.

## Stack

| Layer      | Tech                                   |
| ---------- | -------------------------------------- |
| Shell      | Electron 35 (via Nextron 9)            |
| Renderer   | Next.js 14 (Pages Router) + React 18   |
| Language   | TypeScript                             |
| Styling    | Tailwind CSS v4 (CSS-first)            |
| Components | shadcn/ui (new-york, neutral base)     |
| IPC        | Preloaded `contextBridge` (`window.ipc`) |

## Getting started

```bash
pnpm install   # runs Electron's post-install (allowed via pnpm.onlyBuiltDependencies)
pnpm dev       # start renderer + Electron with hot reload
```

Other scripts:

```bash
pnpm build      # package the app with electron-builder (output in apps/desktop/dist/)
pnpm typecheck  # type-check both the main process and the renderer
```

## Project structure

```
main/                    # Electron main process (TypeScript, bundled by Nextron -> app/)
  background.ts          # app lifecycle, window creation, IPC handlers
  preload.ts             # contextBridge API exposed to the renderer as window.ipc
  helpers/create-window.ts  # BrowserWindow factory with persisted window state
renderer/                # Next.js app (the UI)
  pages/                 # _app, _document, and routes (home, next)
  components/ui/         # shadcn/ui components (button, ...)
  lib/utils.ts           # cn() class-name helper
  styles/globals.css     # Tailwind v4 + shadcn theme tokens
  components.json        # shadcn/ui config
  next.config.js         # static export -> ../app for production
electron-builder.yml     # packaging config
tsconfig.json            # main-process TS config (renderer has its own)
```

## Adding shadcn/ui components

The renderer is a configured shadcn/ui project. From the `renderer` directory:

```bash
cd renderer
pnpm dlx shadcn@latest add dialog input card
```

Components land in `renderer/components/ui` and import via the `@/` alias.

## Main ⇄ renderer IPC

The preload script exposes a typed `window.ipc` bridge. Example round-trip lives on
the home page: the renderer sends `message`, and `main/background.ts` replies. Extend it
by adding `ipcMain` handlers in `background.ts` and using `window.ipc.send/on` in the UI.

## Notes

- This is a **pnpm** project. `pnpm.onlyBuiltDependencies` in `package.json` permits
  Electron's install script to download its binary (pnpm 10 blocks build scripts by default).
- The app defaults to dark mode (`<Html className="dark">` in `_document.tsx`).
