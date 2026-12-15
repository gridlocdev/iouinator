// Runs in the page before its own scripts: gives it `iouinatorNative` (apps/web/src/app/native.ts), the only way
// it reaches the desktop app. `__HOST__` is replaced by the version, the window style and the settings to import.
(() => {
  const host = __HOST__;
  const call = (name, args) => globalThis.__TAURI_INTERNALS__.invoke(name, args);
  const tell = (name, args) => void call(name, args).catch((e) => console.warn(`${name} failed:`, e));
  const commands = [];
  const fullScreen = [];

  // What the Electron versions kept in their own storage, once; anything this version saved already wins.
  for (const [key, value] of Object.entries(host.imported))
    if (localStorage.getItem(key) === null) localStorage.setItem(key, value);

  // Called by the Rust side.
  Object.defineProperty(globalThis, '__iouinatorHost', {
    value: Object.freeze({
      command: (id) => commands.forEach((fn) => fn(id)),
      fullScreen: (on) => fullScreen.forEach((fn) => fn(on)),
      // The window is about to close: the page keeps a snapshot of unsaved work, as when a tab goes away.
      closing: () => dispatchEvent(new PageTransitionEvent('pagehide')),
    }),
  });

  Object.defineProperty(globalThis, 'iouinatorNative', {
    value: Object.freeze({
      version: host.version,
      chrome: host.chrome,
      onFullScreen: (fn) => void fullScreen.push(fn),
      setMenu: (items) => tell('set_menu', { items }),
      onCommand: (fn) => void commands.push(fn),
      folderInfo: () => call('folder_info'),
      useDefaultFolder: () => call('use_default_folder'),
      chooseFolder: () => call('choose_folder'),
      folder: (op, args) => call('folder', { op, args }),
      exportLedger: (name, text) => call('export_ledger', { name, text }),
      latestRelease: () => call('latest_release'),
    }),
  });

  // The web view's own right-click menu (spelling, Cut, Copy, Paste) belongs on text. The page opens its menus
  // itself; anywhere else the web view would offer to reload the page. A headless run only counts it.
  addEventListener('contextmenu', (e) => {
    if (e.defaultPrevented) return;
    const field = e.target instanceof Element && e.target.closest('input, textarea, [contenteditable]');
    const onText = field || getSelection()?.toString().trim();
    if (!onText || host.headless) e.preventDefault();
    if (onText && host.headless) tell('skipped_context_menu');
  });

  // WebKit checks a link to a new window against the rule that the page never leaves the app, and drops it.
  // `window.open` skips that check and reaches the app, which opens the link in the browser.
  addEventListener('click', (e) => {
    const link = e.target instanceof Element && e.target.closest('a[target="_blank"]');
    if (!link || e.defaultPrevented) return;
    e.preventDefault();
    open(link.href);
  });

  // With no title bar, the top row drags the window, also while a dialog covers it, and a double-click on it acts
  // as on a title bar. Styles mark what else drags (`--app-region: drag`) and the controls that don't (`no-drag`).
  if (host.chrome === 'unified') {
    const drags = (e) => {
      if (e.button !== 0 || !(e.target instanceof Element)) return false;
      const region = getComputedStyle(e.target).getPropertyValue('--app-region').trim();
      const top = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--iou-titlebar'));
      return region !== 'no-drag' && (region === 'drag' || e.clientY < top);
    };
    // The page doesn't hear of the press: dragging the window isn't a click beside a dialog, which closes it.
    addEventListener('pointerdown', (e) => drags(e) && e.stopPropagation(), true);
    addEventListener(
      'mousedown',
      (e) => {
        if (!drags(e)) return;
        e.preventDefault();
        e.stopPropagation();
        tell(e.detail === 2 ? 'title_bar_double_click' : 'drag_window');
      },
      true,
    );
  }
})();
