declare global {
  interface Window {
    // Native helpers exposed by the preload (see main/preload.ts).
    native: {
      getPathForFile: (file: File) => string
    }
  }
}

export {}
