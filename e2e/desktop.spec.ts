// Desktop checks: the built app starts headless (no window, Dock icon or system dialog) on a throwaway profile and
// records debts. `just e2e-desktop` builds it first. The throwaway profile matters: the app must never read the
// owner's ledgers, settings or window state. What the page itself does is covered by the `webkit` and `web` projects.
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DesktopApp, forgetStorage } from './desktopApp.ts';
import { expect, test } from './fixtures.ts';

const OLD_PROFILE = fileURLToPath(new URL('./fixtures/electron-profile', import.meta.url));
const MAC = process.platform === 'darwin';
const PERSON_FIELD = '[aria-label="Name of a person to add"]';

interface SavedLedger {
  people: { id: string; name: string }[];
  transactions: { cents: number; description: string }[];
}

test.describe('Desktop and browser', () => {
  let temp: string;
  let app: DesktopApp;

  const profile = () => path.join(temp, 'profile');
  const ledgers = () => path.join(profile(), 'Documents', 'IOUinator');
  const ledgerFile = () => path.join(ledgers(), 'Ledger.iou.json');

  /** Starts the app headless on the test's own profile. */
  function launch(extra: NodeJS.ProcessEnv = {}, args: readonly string[] = []): DesktopApp {
    app = new DesktopApp(
      { ...process.env, IOUINATOR_HEADLESS: '1', IOUINATOR_USER_DATA: profile(), ...extra },
      args,
    );
    return app;
  }

  const exists = (selector: string) => app.evaluate((s) => document.querySelector(s) !== null, selector);
  const text = (selector: string) =>
    app.evaluate((s) => document.querySelector(s)?.textContent ?? null, selector);
  const focus = (selector: string) =>
    app.evaluate((s) => document.querySelector<HTMLElement>(s)!.focus(), selector);
  const ready = () => expect.poll(() => exists(PERSON_FIELD), 'the panes are drawn').toBe(true);
  const transactions = () =>
    app.evaluate(() =>
      [...document.querySelectorAll('.iou-transaction')].map((r) => r.getAttribute('aria-label')),
    );
  const people = () =>
    app.evaluate(() => [...document.querySelectorAll('.iou-person-name')].map((p) => p.textContent));
  const flattened = () =>
    app.evaluate(() =>
      [...document.querySelectorAll('[role=radio]')].some(
        (r) => r.textContent === 'Flattened' && r.getAttribute('aria-checked') === 'true',
      ),
    );

  /** Presses the button called `name`, once it is there. */
  const press = (name: string, inside = 'body') =>
    expect
      .poll(
        () =>
          app.evaluate(
            (b) => {
              const buttons = [...document.querySelectorAll<HTMLElement>(`${b.inside} button`)];
              const button = buttons.find((x) => x.textContent === b.name);
              button?.click();
              return button !== undefined;
            },
            { name, inside },
          ),
        { message: `the button ${name}` },
      )
      .toBe(true);

  /**
   * A first start on a fresh profile asks where to keep ledgers: take Documents/IOUinator inside the profile (a
   * check never uses iCloud Drive).
   */
  async function firstStart(): Promise<void> {
    await press('Use Documents/IOUinator');
    await ready();
    expect(await exists('[role=dialog]')).toBe(false);
  }

  async function addPeople(...names: string[]): Promise<void> {
    for (const name of names) {
      await focus(PERSON_FIELD);
      await app.type(name);
      await press('Add', '.iou-add-person');
      await expect.poll(people).toContain(name);
    }
  }

  /** Records a transaction between the first two people. */
  async function addTransaction(amount: string, description: string): Promise<void> {
    await focus('#iou-new-amount');
    await app.type(amount);
    await focus('#iou-new-for');
    await app.type(description);
    await press('Add', '.iou-transaction-form');
  }

  /** The ledger on disk. A new one is an empty file until its first save. */
  const saved = (): SavedLedger | null => {
    const json = existsSync(ledgerFile()) ? readFileSync(ledgerFile(), 'utf8') : '';
    return json === '' ? null : (JSON.parse(json) as SavedLedger);
  };
  const savedPeople = () => saved()?.people.map((p) => p.name);

  test.beforeEach(() => {
    // realpath: macOS's temp folder is behind a symlink, and the app may report the real path.
    temp = realpathSync(mkdtempSync(path.join(tmpdir(), 'iouinator-e2e-')));
  });

  test.afterEach(async () => {
    if (app.process.exitCode === null) app.process.kill();
    await app.exited;
    forgetStorage(profile());
    rmSync(temp, { recursive: true, force: true });
  });

  test('the desktop app starts headless, records a debt, and keeps its ledger and settings', async () => {
    launch();
    await firstStart();
    // The status bar names the folder the ledgers are in.
    await expect.poll(() => text('.iou-status')).toContain('Ledgers in IOUinator');
    await addPeople('Sam', 'Alex');
    await addTransaction('12.50', 'Pizza');
    // The one ledger, `Ledger.iou.json`, saved as JSON, with no lock or temporary file beside it.
    await expect
      .poll(() => saved()?.transactions.map((t) => t.cents), { message: 'the ledger is saved' })
      .toEqual([1250]);
    await expect.poll(() => readdirSync(ledgers())).toEqual(['Ledger.iou.json']);
    await expect.poll(() => exists('.iou-drawing svg'), 'the diagram is drawn').toBe(true);

    // Flatten Debts from the menu bar: the page follows, and the menu keeps the tick.
    expect(await app.checked('view.flatten')).toBe(false);
    await app.clickMenu('view.flatten');
    await expect.poll(flattened).toBe(true);
    await expect.poll(() => app.checked('view.flatten')).toBe(true);
    // Choosing the appearance that is already on: the system unticks the item, and the page puts the tick back.
    await app.clickMenu('view.themeSystem');
    await expect.poll(() => app.checked('view.themeSystem')).toBe(true);
    // In a text field the menu's Undo takes back typing, not the ledger's last change.
    await focus('#iou-new-amount');
    await app.type('9');
    await app.clickMenu('edit.undo');
    await expect.poll(transactions).toEqual(['Sam owes Alex $12.50 for Pizza']);
    expect((await app.window()).visible, 'no window shows on the screen').toBe(false);
    expect(await app.pageErrors()).toEqual([]);
    await app.close();
    expect(app.process.exitCode).toBe(0);
    expect(app.stderr).toBe('');

    launch();
    await ready();
    await expect.poll(flattened, 'the view is remembered').toBe(true);
    await expect
      .poll(transactions, { message: 'the ledger is reopened' })
      .toEqual(['Sam owes Alex $12.50 for Pizza']);
    // ⌘Z has nothing to undo, and ⌘N (Ctrl+N) belongs to the app here, not to a browser.
    await app.clickMenu('file.new');
    await expect.poll(() => readdirSync(ledgers()).sort()).toEqual(['Ledger 2.iou.json', 'Ledger.iou.json']);
    expect(await app.pageErrors()).toEqual([]);
  });

  test('the page may copy and reach its ledger folder, and nothing else', async () => {
    launch();
    await firstStart();
    // Copying and file versions need a secure page.
    expect(await app.evaluate(() => isSecureContext && 'clipboard' in navigator && 'subtle' in crypto)).toBe(
      true,
    );
    for (const name of ['camera', 'geolocation', 'microphone', 'notifications'])
      expect(
        await app.evaluate(
          (n) =>
            navigator.permissions.query({ name: n as PermissionName }).then(
              (p) => p.state,
              () => 'unknown',
            ),
          name,
        ),
        name,
      ).not.toBe('granted');
    // The shell's commands are the app's own: Tauri's are refused.
    const invoke = (command: string, args: object) =>
      app.evaluate(
        (c) =>
          (
            globalThis as unknown as {
              __TAURI_INTERNALS__: { invoke(name: string, args: object): Promise<unknown> };
            }
          ).__TAURI_INTERNALS__
            .invoke(c.command, c.args)
            .then(
              () => 'allowed',
              (e: unknown) => String(e),
            ),
        { command, args },
      );
    expect(await invoke('plugin:opener|open_url', { url: 'https://example.com/' })).toContain('not allowed');
    expect(await invoke('plugin:dialog|open', { options: {} })).toContain('not allowed');
    // Paths that leave the folder are refused.
    const reply = await app.evaluate(() =>
      (
        globalThis as unknown as {
          iouinatorNative: { folder(op: string, args: unknown[]): Promise<{ ok: boolean; kind: string }> };
        }
      ).iouinatorNative.folder('read', ['../../window-state.json']),
    );
    expect(reply).toMatchObject({ ok: false, kind: 'name' });

    // Copy Diagram as Mermaid from the menu bar counts as the user's act, without which WebKit refuses to copy. The
    // text stays in the page: a check never writes over the clipboard of the person at the computer.
    await addPeople('Sam', 'Alex');
    await addTransaction('10', 'Taxi');
    await app.evaluate(() => {
      navigator.clipboard.writeText = (copied) => {
        document.documentElement.dataset.copied = `${navigator.userActivation.isActive} ${copied}`;
        return Promise.resolve();
      };
    });
    await app.clickMenu('edit.copyMermaid');
    await expect
      .poll(() => app.evaluate(() => document.documentElement.dataset.copied))
      .toMatch(/^true flowchart/);
    expect(await app.pageErrors()).toEqual([]);
  });

  test('on a Mac the top bar is the title bar, and Tab reaches the buttons', async () => {
    launch();
    await firstStart();
    expect(await exists('html.iou-unified'), 'other systems keep their own frame').toBe(MAC);
    if (!MAC) return;
    // The traffic lights sit in the middle of the page's 44 px top bar.
    expect(Math.abs((await app.window()).lights! - 22)).toBeLessThanOrEqual(1);
    const region = (selector: string) =>
      app.evaluate(
        (s) => getComputedStyle(document.querySelector(s)!).getPropertyValue('--app-region').trim(),
        selector,
      );
    expect([await region('.iou-top'), await region('.iou-top button')]).toEqual(['drag', 'no-drag']);
    // A press on it drags the window, so it isn't a click beside an open dialog, which would close it.
    await app.clickMenu('app.settings');
    await expect.poll(() => exists('[role=dialog]')).toBe(true);
    const clickAt = async (x: number, y: number) => void (await app.request('mouse', `${x},${y}`));
    await clickAt(300, 10);
    expect(await exists('[role=dialog]')).toBe(true);
    await clickAt(20, 300);
    await expect.poll(() => exists('[role=dialog]')).toBe(false);

    await focus(PERSON_FIELD);
    await app.tab();
    await expect
      .poll(() => app.evaluate(() => document.activeElement?.matches('.iou-add-person button')))
      .toBe(true);
  });

  test('a change made just before quitting is there after a restart, and a change on disk is picked up', async () => {
    launch();
    await firstStart();
    await addPeople('Sam');
    // Straight away: no waiting for the save a moment after the change.
    await app.close();

    launch();
    await ready();
    // Saved before quitting, or kept as unsaved changes to restore: either way Sam is back.
    const back = async () => (await people()).includes('Sam') || (await exists('[role=dialog]'));
    await expect.poll(back).toBe(true);
    if (await exists('[role=dialog]')) await press('Restore');
    await expect.poll(people).toEqual(['Sam']);
    await expect.poll(savedPeople, { message: 'the ledger is saved' }).toEqual(['Sam']);

    // Another app adds Kim to the file. With nothing unsaved, coming to the front takes the change.
    const ledger = saved()!;
    ledger.people.push({ id: 'outside', name: 'Kim' });
    writeFileSync(ledgerFile(), JSON.stringify(ledger, null, 2));
    await app.evaluate(() => void dispatchEvent(new Event('focus')));
    await expect.poll(people).toEqual(['Sam', 'Kim']);
    expect(await app.pageErrors()).toEqual([]);
  });

  for (const [how, quit] of [
    ['its window closes', () => app.close()],
    ...(MAC ? [['it is quit from the Dock', () => app.terminate()] as const] : []),
  ] as const) {
    test(`a change that could not be saved yet is offered again after ${how}`, async () => {
      launch();
      await firstStart();
      await addPeople('Sam');
      await expect.poll(savedPeople).toEqual(['Sam']);
      await expect.poll(() => readdirSync(ledgers())).toEqual(['Ledger.iou.json']);
      chmodSync(ledgers(), 0o500);
      try {
        // The app is still trying to save when it quits, so nothing but quitting keeps the change.
        await focus(PERSON_FIELD);
        await app.type('Alex');
        const kept = await app.evaluate(() => {
          document.querySelector<HTMLElement>('.iou-add-person button')!.click();
          return Object.keys(localStorage).some((k) => k.startsWith('iouinator.snapshot.'));
        });
        expect(kept).toBe(false);
        await quit();
      } finally {
        chmodSync(ledgers(), 0o700);
      }
      expect(app.process.exitCode).toBe(0);
      expect(savedPeople()).toEqual(['Sam']);

      launch();
      await press('Restore');
      await expect.poll(savedPeople).toEqual(['Sam', 'Alex']);
    });
  }

  test('--headless alone runs on a throwaway profile and shows no native UI', async () => {
    const { IOUINATOR_HEADLESS: _headless, IOUINATOR_USER_DATA: _userData, ...inherited } = process.env;
    // The app's temporary folder goes in one of the test's own, which the test removes afterwards.
    app = new DesktopApp({ ...inherited, TMPDIR: temp, TEMP: temp, TMP: temp }, ['--headless']);
    await firstStart();
    expect(readdirSync(temp)).toEqual([expect.stringMatching(/^iouinator-headless-/)]);
    // A right-click in a field, and the two file dialogs, are recorded, not shown on the screen.
    await app.evaluate((s) => {
      const asked = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
      document.querySelector(s)!.dispatchEvent(asked);
      if (!asked.defaultPrevented) throw new Error('The menu would have opened.');
    }, PERSON_FIELD);
    await expect.poll(async () => (await app.log()).context_menus).toBe(1);
    await app.clickMenu('file.export');
    await expect.poll(async () => (await app.log()).dialogs).toEqual(['Export Ledger']);
    await app.clickMenu('file.folder');
    await expect
      .poll(async () => (await app.log()).dialogs)
      .toEqual(['Export Ledger', 'Choose Ledger Folder']);
    // The dialog answered Cancel: the ledger that was open still is.
    await ready();
    expect((await app.window()).visible, 'no window shows on the screen').toBe(false);
    expect(await app.pageErrors()).toEqual([]);
  });

  test('a ledger folder that is gone is asked about, and one that is there opens', async () => {
    mkdirSync(profile());
    const chosen = path.join(temp, 'Shared');
    writeFileSync(path.join(profile(), 'folder.json'), `${JSON.stringify({ folder: chosen })}\n`);
    launch();
    await expect.poll(() => text('[role=dialog]')).toContain(chosen);
    await app.close();
    cpSync(fileURLToPath(new URL('./folders/Shared', import.meta.url)), chosen, { recursive: true });
    launch();
    await expect.poll(transactions).toEqual(['Sam owes Alex $12.50 for Pizza']);
    expect(await text('.iou-status')).toContain('Ledgers in Shared');
    // Delete Ledger moves the file to the folder's trash, and Undo moves it back.
    const trash = path.join(chosen, '.iouinator', 'trash');
    await app.clickMenu('file.delete');
    await expect.poll(() => readdirSync(trash).sort()).toEqual(['Old.iou.json', 'Trip.iou.json']);
    await press('Undo');
    await expect.poll(() => readdirSync(trash)).toEqual(['Old.iou.json']);
    await expect.poll(() => readdirSync(chosen).sort()).toEqual(['.iouinator', 'Trip.iou.json']);
  });

  test('a newer release shows in the status bar, and Download opens its page', async () => {
    const page = 'https://github.com/gridlocdev/iouinator/releases/tag/v99.0.0';
    launch({ IOUINATOR_TEST_RELEASE: JSON.stringify({ tag_name: 'v99.0.0', html_url: page }) });
    await firstStart();
    await expect.poll(() => text('.iou-notice')).toContain('IOUinator 99.0.0 is available.');
    if (MAC) {
      await app.click('.iou-notice a');
      await expect.poll(async () => (await app.log()).opened_links).toEqual([page]);
    }
    // Nor can the page leave the app.
    await app.evaluate(() => void (location.href = 'https://example.com/'));
    expect(await exists(PERSON_FIELD)).toBe(true);
    expect(await app.pageErrors()).toEqual([]);
  });

  test('the first start takes over the settings of the Electron versions, once', async () => {
    cpSync(OLD_PROFILE, profile(), { recursive: true });
    launch();
    await firstStart();
    const theme = () => app.evaluate(() => document.documentElement.dataset.theme ?? 'system');
    expect(await theme(), 'the old app was dark').toBe('dark');
    expect(await flattened(), 'and flattened').toBe(true);
    await app.clickMenu('view.themeLight');
    await expect.poll(theme).toBe('light');
    await app.close();
    launch();
    await ready();
    expect(await theme(), 'a later choice stays').toBe('light');
    expect(await flattened()).toBe(true);
  });

  for (const where of ['main', 'other'] as const) {
    test(`a bug on the ${where} thread of a headless run exits instead of showing a crash report`, async () => {
      launch();
      await firstStart();
      app.request('panic', where).catch(() => {});
      expect(await app.exited, 'the app exits with an error code').toBe(1);
      expect(app.stderr).toContain('a deliberate error from the check');
    });
  }

  // Only the Mac’s web view can be asked to end its process.
  if (process.platform === 'darwin')
    test('the page comes back when its process ends', async () => {
      launch();
      await firstStart();
      await app.request('eval', 'globalThis.before = true');
      await app.request('crash');
      // A page that is gone doesn't answer, so each question has a time limit.
      const back = () =>
        Promise.race([
          app.request('eval', "!('before' in globalThis) && document.querySelector('button') !== null"),
          new Promise((resolve) => setTimeout(() => resolve('no answer'), 300)),
        ]);
      await expect.poll(back).toBe(true);
    });

  test('a check that dies leaves no app behind', async () => {
    launch();
    await firstStart();
    app.process.stdin!.end();
    expect(await app.exited).toBe(0);
  });
});
