<template>
  <div class="transition-colors duration-200">
    <NuxtRouteAnnouncer />
    <NuxtLayout>
      <NuxtPage />
    </NuxtLayout>
  </div>
</template>

<style>
/* Disable elastic overscroll bounce on iOS / macOS Safari. The app shell
   fills the window and scrolls inside its panes, so the page itself never
   scrolls: without this, a hidden tooltip near the right edge (still laid
   out) widens the page and the window shows scrollbars like a web page. */
html,
body {
  overscroll-behavior: none;
  overflow: hidden;
}

/* Safe area insets for notched / rounded-corner devices */
:root {
  --sat: env(safe-area-inset-top, 0px);
  --sar: env(safe-area-inset-right, 0px);
  --sab: env(safe-area-inset-bottom, 0px);
  --sal: env(safe-area-inset-left, 0px);
}

/* Smooth theme transitions, layered so Tailwind's utilities still win. */
@layer base {
  * {
    transition-property: background-color, border-color, color, fill, stroke;
    transition-timing-function: cubic-bezier(0.4, 0, 0.2, 1);
    transition-duration: 150ms;
  }
}

@media (prefers-reduced-motion: reduce) {
  * {
    transition: none !important;
    animation: none !important;
  }
}

/* ─── Custom scrollbars (Electron / Webkit) ─── */
* {
  scrollbar-width: thin;
  scrollbar-color: #c1c0c0 transparent;
}

.dark * {
  scrollbar-color: #5b595c transparent;
}

::-webkit-scrollbar {
  width: 8px;
  height: 8px;
}

::-webkit-scrollbar-track {
  background: transparent;
}

::-webkit-scrollbar-thumb {
  background-color: #c1c0c0;
  border-radius: 9999px;
  border: 2px solid transparent;
  background-clip: content-box;
}

.dark ::-webkit-scrollbar-thumb {
  background-color: #5b595c;
}
</style>
