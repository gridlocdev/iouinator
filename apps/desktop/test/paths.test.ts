import { mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  allowPermission,
  appFile,
  appRequestFile,
  dataPaths,
  defaultParent,
  HEADLESS_PREFIX,
  isAppUrl,
  isHeadless,
  removeStaleHeadlessProfiles,
} from '../src/index.ts';

describe('dataPaths', () => {
  it('moves the app files only when a check asks', () => {
    expect(dataPaths({})).toEqual({ userData: null, temporary: false });
    expect(dataPaths({ IOUINATOR_USER_DATA: '/tmp/check' })).toEqual({
      userData: path.resolve('/tmp/check'),
      temporary: false,
    });
  });

  it('gives a headless run a throwaway profile unless a check names one', () => {
    const temp = () => '/tmp/iouinator-headless-1';
    expect(dataPaths({}, true, temp)).toEqual({ userData: '/tmp/iouinator-headless-1', temporary: true });
    expect(dataPaths({ IOUINATOR_USER_DATA: '/tmp/check' }, true, temp).temporary).toBe(false);
  });
});

describe('isHeadless', () => {
  it('takes the flag or the variable', () => {
    expect(isHeadless(['electron', 'out/main.js', '--headless'], {})).toBe(true);
    expect(isHeadless(['electron', 'out/main.js'], { IOUINATOR_HEADLESS: '1' })).toBe(true);
    expect(isHeadless(['electron', 'out/main.js'], {})).toBe(false);
  });
});

describe('app:// files', () => {
  const root = path.resolve('/app/web');

  it('serves only inside the web build', () => {
    expect(appFile(root, '/')).toBe(path.join(root, 'index.html'));
    expect(appFile(root, '/assets/index.js')).toBe(path.join(root, 'assets/index.js'));
    expect(appFile(root, '/../main.js')).toBeNull();
    expect(appFile(root, '/%2e%2e/main.js')).toBeNull();
    expect(appFile(root, '/%E0%A4%A')).toBeNull();
  });

  it('serves only the iouinator host', () => {
    expect(appRequestFile(root, 'app://iouinator/index.html')).toBe(path.join(root, 'index.html'));
    expect(appRequestFile(root, 'app://other/index.html')).toBeNull();
    expect(appRequestFile(root, 'app://iouinator.evil/index.html')).toBeNull();
    expect(appRequestFile(root, 'not a url')).toBeNull();
  });

  it('gives our page only the clipboard, and other pages nothing', () => {
    expect(allowPermission('clipboard-sanitized-write', 'app://iouinator/index.html')).toBe(true);
    expect(allowPermission('clipboard-sanitized-write', 'app://iouinator')).toBe(true);
    expect(allowPermission('clipboard-sanitized-write', 'https://example.com/')).toBe(false);
    expect(allowPermission('media', 'app://iouinator/index.html')).toBe(false);
    expect(allowPermission('notifications', undefined)).toBe(false);
  });

  it('trusts only our own page', () => {
    expect(isAppUrl('app://iouinator/index.html')).toBe(true);
    expect(isAppUrl('app://iouinator.evil/index.html')).toBe(false);
    expect(isAppUrl('https://example.com/')).toBe(false);
    expect(isAppUrl(undefined)).toBe(false);
  });
});

describe('removeStaleHeadlessProfiles', () => {
  it('removes old, unlocked headless profiles and nothing else', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'iouinator-sweep-'));
    try {
      const make = (name: string, ageMs: number, lock = false) => {
        const folder = path.join(root, name);
        mkdirSync(folder);
        writeFileSync(path.join(folder, 'Preferences'), '{}');
        if (lock) writeFileSync(path.join(folder, 'SingletonLock'), '');
        const when = (Date.now() - ageMs) / 1000;
        utimesSync(folder, when, when);
      };
      make(`${HEADLESS_PREFIX}old`, 3_600_000);
      make(`${HEADLESS_PREFIX}running`, 3_600_000, true);
      make(`${HEADLESS_PREFIX}starting`, 1_000);
      make('someone-else', 3_600_000);
      expect(removeStaleHeadlessProfiles(root).map((f) => path.basename(f))).toEqual([
        `${HEADLESS_PREFIX}old`,
      ]);
      expect(readdirSync(root).sort()).toEqual([
        `${HEADLESS_PREFIX}running`,
        `${HEADLESS_PREFIX}starting`,
        'someone-else',
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('does nothing when the folder can’t be read', () => {
    expect(removeStaleHeadlessProfiles(path.join(tmpdir(), 'iouinator-no-such-folder'))).toEqual([]);
  });
});

describe('defaultParent (PRD §8.2)', () => {
  const home = '/Users/x';
  const documents = '/Users/x/Documents';
  const iCloud = path.join(home, 'Library', 'Mobile Documents', 'com~apple~CloudDocs');
  const base = { home, documents, overridden: false };

  it('uses the root of iCloud Drive on a Mac that has it', () => {
    const seen: string[] = [];
    const exists = (folder: string) => (seen.push(folder), true);
    expect(defaultParent({ ...base, platform: 'darwin', exists })).toEqual({
      folder: iCloud,
      label: 'iCloud Drive',
    });
    expect(seen).toEqual([iCloud]);
  });

  it('falls back to Documents on a Mac with iCloud Drive off', () => {
    expect(defaultParent({ ...base, platform: 'darwin', exists: () => false })).toEqual({
      folder: documents,
      label: 'Documents',
    });
  });

  it('uses Documents on Linux and Windows without looking for iCloud Drive', () => {
    const exists = () => {
      throw new Error('looked for iCloud Drive');
    };
    for (const platform of ['linux', 'win32'] as const)
      expect(defaultParent({ ...base, platform, exists })).toEqual({ folder: documents, label: 'Documents' });
  });

  it("never reaches the owner's iCloud Drive in a check that moved the app's files", () => {
    const exists = () => {
      throw new Error('looked for iCloud Drive');
    };
    const checkDocuments = '/tmp/check/Documents';
    expect(
      defaultParent({ ...base, documents: checkDocuments, overridden: true, platform: 'darwin', exists }),
    ).toEqual({ folder: checkDocuments, label: 'Documents' });
  });
});
