# Changelog

## Unreleased

### What's new

- **What does this key do?** The Keyboard Shortcuts window has a **Press a Shortcut…** button: press any keys and it names the command each one runs, without running it. Esc or Stop ends it, and so do 30 seconds with no key.

### Improvements

- **A much smaller desktop app that uses less memory.** The Mac app is about 11 MB instead of 294 MB and takes about half the memory, because it uses the system's web view instead of bringing its own browser. Your ledgers, settings and window position carry over. It needs macOS 13 or later.
- **Ledgers in iCloud Drive.** On a Mac with iCloud Drive turned on, the desktop app's default ledger folder is now IOUinator at the top of iCloud Drive, not in Documents, and Export Ledger… starts there too. Windows, Linux and Macs without iCloud Drive keep Documents/IOUinator. A folder you already use stays where it is.
- **⌘↩ from any field.** In every window with a main button (Save, Rename, Done) and in the new person and new transaction forms, **⌘↩** (**Ctrl+Enter** on Windows and Linux) does what clicking that button does, from any field. A button that deletes or discards something still needs a click.
- **Clearer status bar.** On the desktop it says which folder holds your ledgers. Settings is a labelled button, and a notice's action (Undo, Download) is easier to see.
- **Less to read when you start.** With fewer than two people the transactions pane shows one line, not two, and with two or more a hint says that clicking a person shows only their transactions.
- **Undo brings back a deleted ledger.** After **Delete Ledger**, **⌘Z** restores it from the trash with all its people and transactions, and **⇧⌘Z** deletes it again.
- **Deleting your only ledger says what happened.** The notice says a new, empty ledger was started, so it no longer looks as if the data was wiped.
- **Focus you can always see.** Wherever the keyboard is shows in IOUinator's own colour, in light and dark. The transaction list and the Raw/Flattened switch are one Tab stop each, moved with the arrows, and after a delete, an undo or closing a dialog the keyboard is back on the chosen row.

### Bugs fixed

- **Errors point at the right field.** A missing description or person now marks that field and moves the keyboard there, not to Amount. An error also goes away when you move on from the form, and the hints in Amount and For read as examples.
- **Readable buttons and chosen rows.** Text on the green accent was hard to read, worst in the dark theme. Both themes now meet the 4.5:1 contrast for text.
- **The right-click menu takes the keyboard.** Opened with the menu key or Shift+F10, it now focuses its first item, so the arrows and Esc work in it.
- **Safari: From and To work with the keyboard after a click.** A list opened with the mouse now takes the arrow keys, Tab, letters, Enter and Esc, and closes when you click somewhere else.
- **Safari: the menu key and Shift+F10 open the right-click menu on a Mac.**
- **Safari and Firefox: keys no longer act on the transaction list after it has lost the keyboard.** After deleting the only transaction and undoing that, the arrows and Delete could still choose and delete it.

## 1.1.0

### What's new

- **Open a ledger folder in Firefox and Safari.** **Open Ledger Folder…** now works in Firefox and Safari too. These browsers can open a folder only to read it, so its ledgers show with their diagram, **Flattened** view and totals, and **Export Ledger…** saves a copy. Commands that would change a ledger are off and say why, and the status bar shows "Read-only" with the folder's name. Pick the folder again on each visit. Ledgers kept in the browser's own storage stay editable: **Keep Ledgers in This Browser** goes back to them.

## 1.0.0

The first release of IOUinator, which keeps track of who owes whom in a group. You list the people, record each debt with an amount and what it was for, and a diagram shows the totals between everyone. It runs on macOS, Windows and Linux, and in the browser.

### What's new

- **Keep a list of the people in the group.** Add people, rename them, or remove them along with their transactions. Each person shows their balance: what they're owed, what they owe, or settled.
- **Record who owes whom.** Each transaction has an amount in dollars and what it was for. The form keeps **From** and **To** for the next one, and amounts are exact to the cent. Edit, swap or delete a transaction from the list or its right-click menu.
- **Pick From and To with the keyboard.** Open either list with **Space**, then move through the names with **Tab** and **Shift+Tab** or the arrow keys, or type a name's first letter.
- **See the totals in a diagram.** A Mermaid diagram shows one arrow per direction between two people with its total, and a **Totals** table lists the same totals. Click an arrow, a person or a row to see the transactions behind it. **Copy Diagram as Mermaid** copies the diagram's text for Markdown.
- **Cancel debts that go round in a loop.** **F** or the **Raw / Flattened** switch nets what each pair owes each other, cancels the loops and says how much less money changes hands. Everyone's balance stays the same, and the transactions themselves never change.
- **Undo changes.** **⌘Z** goes back through your last 200 changes, and when you remove something, a notice with an **Undo** button says what went.
- **Keep your ledgers as plain files.** The desktop app saves each ledger as you go, as a `.iou.json` file in a folder you choose (Documents/IOUinator by default). The browser version keeps them in its own storage, or in a folder on disk in Chrome and Edge. Rename, export and delete them, with a trash to bring deleted ones back. If another app changes the file while you have unsaved changes, IOUinator asks which version to keep, and unsaved work is restored after a crash.
- **Run every command from the keyboard.** **⌘K** runs any command by name, and **⌘/** lists every shortcut.
- **Use it in light or dark.** It follows the system, or you can pick one in **Settings** (**⌘,**).

### Download

- **macOS:** `IOUinator-1.0.0-mac-arm64.dmg` for Apple silicon or `IOUinator-1.0.0-mac-x64.dmg` for Intel. Drag IOUinator to Applications. The build isn't notarized by Apple, so the first time macOS won't open it: choose **Open Anyway** in System Settings → Privacy & Security.
- **Windows:** the installer, `IOUinator-1.0.0-win-x64.exe`.
- **Linux:** `IOUinator-1.0.0-linux-x86_64.AppImage`. Make it executable and run it: `chmod +x IOUinator-1.0.0-linux-x86_64.AppImage && ./IOUinator-1.0.0-linux-x86_64.AppImage`.

See [Getting started](https://github.com/gridlocdev/iouinator/blob/main/docs/getting-started.md) for running it in the browser and from source.

**Full Changelog**: https://github.com/gridlocdev/iouinator/commits/v1.0.0
