//! The ledger folder on disk (PRD §8.2, §8.3), behind the page's `Folder` interface: atomic writes, a
//! `.<name>.lock` file held while checking the version and writing, and versions that are the SHA-256 of the
//! bytes, as in the browser.

use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::fs::{self, OpenOptions};
use std::io::{self, ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::sync::{Condvar, Mutex, PoisonError};
use std::thread::sleep;
use std::time::{Duration, Instant};

use crate::files::write_atomic;

/// A lock file older than this belongs to a writer that died.
const STALE_LOCK: Duration = Duration::from_secs(10);
/// How long a write waits for another writer's lock before failing (and being retried by the page).
const LOCK_WAIT: Duration = Duration::from_secs(2);
const LOCK_POLL: Duration = Duration::from_millis(25);

/// A failed call. `kind` is one the page acts on (`conflict`, `exists`, `missing`, `name`), or None for an
/// ordinary error, which the page shows and tries again.
#[derive(Debug)]
pub struct FolderError {
    pub kind: Option<&'static str>,
    pub message: String,
}

impl FolderError {
    fn new(kind: &'static str, message: String) -> Self {
        Self { kind: Some(kind), message }
    }
}

impl From<io::Error> for FolderError {
    fn from(e: io::Error) -> Self {
        Self { kind: None, message: e.to_string() }
    }
}

type Result<T> = std::result::Result<T, FolderError>;

pub fn version_of(bytes: &[u8]) -> String {
    Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect()
}

pub struct LedgerFolder {
    root: PathBuf,
    /// The files this app is writing, moving or deleting: one change at a time each. The lock files keep other
    /// programs out.
    busy: Mutex<HashSet<PathBuf>>,
    /// Signalled when a file leaves `busy`.
    freed: Condvar,
}

impl LedgerFolder {
    pub fn new(root: PathBuf) -> Self {
        Self { root, busy: Mutex::default(), freed: Condvar::new() }
    }

    /// The absolute path for a folder path (`Ledger.iou.json`, `.iouinator/trash/Ledger.iou.json`), refusing any that
    /// leave it.
    fn resolve(&self, relative: &str) -> Result<PathBuf> {
        let bad = |p: &str| {
            p.is_empty()
                || p == "."
                || p == ".."
                || p.contains(['\\', '\0'])
                || (cfg!(windows) && p.contains(':'))
        };
        if relative.split('/').any(bad) {
            return Err(FolderError::new("name", format!("“{relative}” isn’t a file name in the folder.")));
        }
        Ok(relative.split('/').fold(self.root.clone(), |path, part| path.join(part)))
    }

    fn list(&self, dir: &str) -> Result<Vec<String>> {
        let full = if dir.is_empty() { self.root.clone() } else { self.resolve(dir)? };
        let entries = match fs::read_dir(full) {
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
            other => other?,
        };
        let mut names = Vec::new();
        for entry in entries {
            let entry = entry?;
            if entry.file_type()?.is_file() {
                names.push(entry.file_name().to_string_lossy().into_owned());
            }
        }
        Ok(names)
    }

    /// The file's text and version, or None when it isn't there.
    fn read(&self, relative: &str) -> Result<Option<(String, String)>> {
        match fs::read(self.resolve(relative)?) {
            Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
            Err(e) => Err(e.into()),
            Ok(bytes) => Ok(Some((String::from_utf8_lossy(&bytes).into_owned(), version_of(&bytes)))),
        }
    }

    /// Writes `text` when the file is still at `expected` (None: when there is no file). Returns the new version.
    fn write(&self, relative: &str, text: &str, expected: Option<&str>) -> Result<String> {
        let file = self.resolve(relative)?;
        self.locked(&file, || {
            let now = self.read(relative)?.map(|(_, version)| version);
            if now.as_deref() != expected {
                return Err(FolderError::new("conflict", format!("“{relative}” changed somewhere else.")));
            }
            write_atomic(&file, text.as_bytes())?;
            Ok(version_of(text.as_bytes()))
        })
    }

    /// Moves a file to a free name, making its folder. Never replaces a file.
    fn rename(&self, from: &str, to: &str) -> Result<()> {
        let (a, b) = (self.resolve(from)?, self.resolve(to)?);
        let missing = || FolderError::new("missing", format!("“{from}” isn’t there any more."));
        let taken = || FolderError::new("exists", format!("“{to}” is taken."));
        self.locked(&a, || {
            if let Some(folder) = b.parent() {
                fs::create_dir_all(folder)?;
            }
            // A hard link fails if the name is taken, so nothing is ever replaced, even by a race.
            match fs::hard_link(&a, &b) {
                Ok(()) => Ok(fs::remove_file(&a)?),
                Err(e) if e.kind() == ErrorKind::NotFound => Err(missing()),
                Err(e) if e.kind() == ErrorKind::AlreadyExists => Err(taken()),
                // A file system without hard links (FAT, some network drives): check, then rename.
                Err(_) if !a.try_exists()? => Err(missing()),
                Err(_) if b.try_exists()? => Err(taken()),
                Err(_) => Ok(fs::rename(&a, &b)?),
            }
        })
    }

    /// Deletes a file that is still at `expected`.
    fn remove(&self, relative: &str, expected: &str) -> Result<()> {
        let file = self.resolve(relative)?;
        self.locked(&file, || {
            let now = self.read(relative)?.map(|(_, version)| version);
            if now.as_deref() != Some(expected) {
                return Err(FolderError::new("conflict", format!("“{relative}” changed somewhere else.")));
            }
            Ok(fs::remove_file(&file)?)
        })
    }

    /// Waits for this app's own change to `file`, if any, and marks it busy until the guard is dropped.
    fn claim(&self, file: &Path) -> Busy<'_> {
        let busy = self.busy.lock().unwrap_or_else(PoisonError::into_inner);
        let mut busy =
            self.freed.wait_while(busy, |b| b.contains(file)).unwrap_or_else(PoisonError::into_inner);
        busy.insert(file.to_path_buf());
        Busy { folder: self, file: file.to_path_buf() }
    }

    /// Runs `task` holding `.<name>.lock` beside `file`, so a second copy of the app can't write in between.
    fn locked<T>(&self, file: &Path, task: impl FnOnce() -> Result<T>) -> Result<T> {
        let _busy = self.claim(file);
        let (Some(folder), Some(name)) = (file.parent(), file.file_name()) else {
            return Err(io::Error::from(ErrorKind::InvalidInput).into());
        };
        fs::create_dir_all(folder)?;
        let lock = LockFile::take(folder.join(format!(".{}.lock", name.to_string_lossy())))?;
        let result = task();
        drop(lock);
        result
    }

    /// Waits for the changes under way, so quitting doesn't cut them off.
    pub fn finish_writing(&self) {
        let busy = self.busy.lock().unwrap_or_else(PoisonError::into_inner);
        drop(self.freed.wait_while(busy, |b| !b.is_empty()));
    }

    /// One call from the page: `list`, `read`, `write`, `move` or `remove`, with its arguments.
    fn run(&self, op: &str, args: &[Value]) -> Result<Value> {
        let text = |i: usize| {
            args.get(i)
                .and_then(Value::as_str)
                .ok_or_else(|| FolderError::new("name", "A file name is missing.".into()))
        };
        match op {
            "list" => {
                Ok(json!(self.list(if args.first().is_none_or(Value::is_null) { "" } else { text(0)? })?))
            }
            "read" => Ok(match self.read(text(0)?)? {
                Some((text, version)) => json!({ "text": text, "version": version }),
                None => Value::Null,
            }),
            "write" => {
                let expected = if args.get(2).is_some_and(Value::is_null) { None } else { Some(text(2)?) };
                Ok(json!(self.write(text(0)?, text(1)?, expected)?))
            }
            "move" => self.rename(text(0)?, text(1)?).map(|()| Value::Null),
            "remove" => self.remove(text(0)?, text(1)?).map(|()| Value::Null),
            _ => Err(FolderError { kind: None, message: format!("Unknown folder call {op}.") }),
        }
    }
}

/// Answers a folder call. Errors are values, so the page gets their kind.
pub fn folder_call(folder: Option<&LedgerFolder>, op: &str, args: &[Value]) -> Value {
    let result = match folder {
        Some(folder) => folder.run(op, args),
        None => Err(FolderError { kind: None, message: "No ledger folder is open.".into() }),
    };
    match result {
        Ok(value) => json!({ "ok": true, "value": value }),
        Err(e) => json!({ "ok": false, "kind": e.kind, "message": e.message }),
    }
}

/// A file marked busy, until dropped.
struct Busy<'a> {
    folder: &'a LedgerFolder,
    file: PathBuf,
}

impl Drop for Busy<'_> {
    fn drop(&mut self) {
        self.folder.busy.lock().unwrap_or_else(PoisonError::into_inner).remove(&self.file);
        self.folder.freed.notify_all();
    }
}

/// A lock file, removed when dropped.
struct LockFile(PathBuf);

impl LockFile {
    fn take(path: PathBuf) -> Result<Self> {
        let deadline = Instant::now() + LOCK_WAIT;
        loop {
            match OpenOptions::new().write(true).create_new(true).open(&path) {
                Ok(mut handle) => {
                    let lock = Self(path);
                    handle.write_all(std::process::id().to_string().as_bytes())?;
                    return Ok(lock);
                }
                Err(e) if e.kind() != ErrorKind::AlreadyExists => return Err(e.into()),
                Err(_) => {}
            }
            let age = fs::metadata(&path).and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok());
            if age.is_some_and(|age| age > STALE_LOCK) {
                let _ = fs::remove_file(&path);
            } else if Instant::now() > deadline {
                let name = path.file_name().unwrap_or_default().to_string_lossy();
                return Err(FolderError {
                    kind: None,
                    message: format!("{name} is held by another writer."),
                });
            } else {
                sleep(LOCK_POLL);
            }
        }
    }
}

impl Drop for LockFile {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::{TempDir, temp_dir};

    fn kind(reply: &Value) -> Option<&str> {
        assert_eq!(reply["ok"], false, "{reply}");
        reply["kind"].as_str()
    }

    /// A folder in a throwaway place, called as the page calls it.
    struct Fixture {
        temp: TempDir,
        folder: LedgerFolder,
    }

    impl Fixture {
        fn new() -> Self {
            let temp = temp_dir();
            let folder = LedgerFolder::new(temp.path().to_path_buf());
            Self { temp, folder }
        }

        fn call(&self, op: &str, args: Value) -> Value {
            folder_call(Some(&self.folder), op, args.as_array().unwrap())
        }

        /// The value of a call that works.
        fn value(&self, op: &str, args: Value) -> Value {
            let reply = self.call(op, args);
            assert_eq!(reply["ok"], true, "{reply}");
            reply["value"].clone()
        }

        fn path(&self, name: &str) -> PathBuf {
            self.temp.path().join(name)
        }

        /// Everything in the folder, hidden files included.
        fn names(&self) -> Vec<String> {
            let entries = fs::read_dir(self.temp.path()).unwrap();
            let mut names: Vec<_> =
                entries.map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
            names.sort();
            names
        }
    }

    #[test]
    fn writes_reads_and_lists_files_with_sha_256_versions_as_in_the_browser() {
        let f = Fixture::new();
        assert_eq!(f.value("read", json!(["Ledger.txt"])), Value::Null);
        let version = f.value("write", json!(["Ledger.txt", "1 + 1  # = 2\n", null]));
        assert_eq!(version, version_of(b"1 + 1  # = 2\n"));
        assert_eq!(version_of(b"abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
        let read = f.value("read", json!(["Ledger.txt"]));
        assert_eq!(read, json!({ "text": "1 + 1  # = 2\n", "version": version }));
        assert_eq!(f.value("list", json!([""])), json!(["Ledger.txt"]));
        assert_eq!(f.value("list", json!([".iouinator/trash"])), json!([]));
    }

    #[test]
    fn makes_the_folder_for_a_write_when_it_went_away() {
        let temp = temp_dir();
        let folder = LedgerFolder::new(temp.path().join("IOUinator"));
        assert_eq!(folder_call(Some(&folder), "list", &[]), json!({ "ok": true, "value": [] }));
        let reply = folder_call(Some(&folder), "write", &[json!("a.txt"), json!("é 🎉\n"), Value::Null]);
        assert_eq!(reply["ok"], true);
        assert_eq!(fs::read_to_string(temp.path().join("IOUinator/a.txt")).unwrap(), "é 🎉\n");
    }

    #[test]
    fn only_files_are_listed() {
        let f = Fixture::new();
        fs::create_dir(f.path("Folder.iou.json")).unwrap();
        f.value("write", json!(["Trip.iou.json", "{}", null]));
        assert_eq!(f.value("list", json!([""])), json!(["Trip.iou.json"]));
    }

    #[test]
    fn leaves_no_temporary_or_lock_files_behind() {
        let f = Fixture::new();
        let version = f.value("write", json!(["Ledger.txt", "a\n", null]));
        f.value("write", json!(["Ledger.txt", "b\n", version]));
        assert_eq!(f.names(), ["Ledger.txt"]);
        // Nor after a change that was refused.
        assert_eq!(kind(&f.call("write", json!(["Ledger.txt", "c\n", version]))), Some("conflict"));
        assert_eq!(f.names(), ["Ledger.txt"]);
    }

    #[test]
    fn refuses_a_stale_version_and_a_new_file_over_one_that_appeared() {
        let f = Fixture::new();
        let version = f.value("write", json!(["Ledger.txt", "a\n", null]));
        fs::write(f.path("Ledger.txt"), "edited elsewhere\n").unwrap();
        assert_eq!(kind(&f.call("write", json!(["Ledger.txt", "b\n", version]))), Some("conflict"));
        let new = f.call("write", json!(["Ledger.txt", "b\n", null]));
        assert_eq!(new["message"], "“Ledger.txt” changed somewhere else.");
        assert_eq!(kind(&new), Some("conflict"));
        assert_eq!(fs::read_to_string(f.path("Ledger.txt")).unwrap(), "edited elsewhere\n");
        // A version for a file that isn't there any more.
        fs::remove_file(f.path("Ledger.txt")).unwrap();
        assert_eq!(kind(&f.call("write", json!(["Ledger.txt", "b\n", version]))), Some("conflict"));
    }

    #[test]
    fn lets_one_of_several_writes_from_the_same_version_through() {
        let f = Fixture::new();
        let version = f.value("write", json!(["Ledger.txt", "a\n", null]));
        let replies: Vec<Value> = std::thread::scope(|scope| {
            let writes: Vec<_> = (0..8)
                .map(|i| {
                    let (f, version) = (&f, &version);
                    scope.spawn(move || f.call("write", json!(["Ledger.txt", format!("{i}\n"), version])))
                })
                .collect();
            writes.into_iter().map(|w| w.join().unwrap()).collect()
        });
        assert_eq!(replies.iter().filter(|r| r["ok"] == true).count(), 1);
        assert!(replies.iter().filter(|r| r["ok"] == false).all(|r| kind(r) == Some("conflict")));
        assert_eq!(f.names(), ["Ledger.txt"]);
    }

    #[test]
    fn a_held_lock_stops_a_write_but_not_one_to_another_file() {
        let f = Fixture::new();
        fs::write(f.path(".Ledger.txt.lock"), "1").unwrap();
        std::thread::scope(|scope| {
            let waiting = scope.spawn(|| f.call("write", json!(["Ledger.txt", "a\n", null])));
            sleep(LOCK_POLL * 4);
            let began = Instant::now();
            f.value("write", json!(["Other.txt", "b\n", null]));
            assert!(began.elapsed() < LOCK_WAIT / 2);
            let reply = waiting.join().unwrap();
            assert_eq!(kind(&reply), None);
            assert_eq!(reply["message"], ".Ledger.txt.lock is held by another writer.");
        });
        // The other writer's lock is still its own.
        assert_eq!(f.names(), [".Ledger.txt.lock", "Other.txt"]);
    }

    #[test]
    fn waits_for_a_lock_that_is_let_go_and_takes_over_a_stale_one() {
        let f = Fixture::new();
        let lock = f.path(".Ledger.txt.lock");
        fs::write(&lock, "1").unwrap();
        let version = std::thread::scope(|scope| {
            let waiting = scope.spawn(|| f.value("write", json!(["Ledger.txt", "a\n", null])));
            sleep(LOCK_POLL * 4);
            fs::remove_file(&lock).unwrap();
            waiting.join().unwrap()
        });
        fs::write(&lock, "1").unwrap();
        let old = std::time::SystemTime::now() - STALE_LOCK * 6;
        fs::File::options().write(true).open(&lock).unwrap().set_modified(old).unwrap();
        f.value("write", json!(["Ledger.txt", "b\n", version]));
        assert_eq!(f.names(), ["Ledger.txt"]);
    }

    #[test]
    fn quitting_waits_for_a_write_under_way() {
        let f = Fixture::new();
        let lock = f.path(".Ledger.txt.lock");
        fs::write(&lock, "1").unwrap();
        std::thread::scope(|scope| {
            scope.spawn(|| f.value("write", json!(["Ledger.txt", "a\n", null])));
            scope.spawn(|| {
                sleep(LOCK_POLL * 8);
                fs::remove_file(&lock).unwrap();
            });
            sleep(LOCK_POLL * 2);
            f.folder.finish_writing();
            assert_eq!(fs::read_to_string(f.path("Ledger.txt")).unwrap(), "a\n");
        });
        // With nothing under way it doesn't wait.
        f.folder.finish_writing();
    }

    #[test]
    fn moves_into_new_folders_and_never_replaces_a_file() {
        let f = Fixture::new();
        f.value("write", json!(["A.txt", "a\n", null]));
        f.value("write", json!(["B.txt", "b\n", null]));
        assert_eq!(kind(&f.call("move", json!(["A.txt", "B.txt"]))), Some("exists"));
        assert_eq!(f.value("move", json!(["A.txt", ".iouinator/trash/A.txt"])), Value::Null);
        assert_eq!(f.value("list", json!([""])), json!(["B.txt"]));
        assert_eq!(f.value("read", json!([".iouinator/trash/A.txt"]))["text"], "a\n");
        assert_eq!(kind(&f.call("move", json!(["A.txt", "C.txt"]))), Some("missing"));
        assert_eq!(fs::read_to_string(f.path("B.txt")).unwrap(), "b\n");
    }

    #[test]
    fn deletes_a_file_only_at_the_version_it_was_read_at() {
        let f = Fixture::new();
        let version = f.value("write", json!(["A.txt", "a\n", null]));
        let changed = f.value("write", json!(["A.txt", "b\n", version]));
        assert_eq!(kind(&f.call("remove", json!(["A.txt", version]))), Some("conflict"));
        assert_eq!(f.value("remove", json!(["A.txt", changed])), Value::Null);
        assert!(f.names().is_empty());
        assert_eq!(kind(&f.call("remove", json!(["A.txt", changed]))), Some("conflict"));
    }

    #[test]
    fn refuses_paths_that_leave_the_folder() {
        let f = Fixture::new();
        for name in ["../a.txt", "/etc/passwd", "a//b", "a/../../b", "", ".", "a\\..\\x", "a\0b"] {
            for (op, args) in [
                ("read", json!([name])),
                ("write", json!([name, "", null])),
                ("move", json!([name, "b"])),
                ("move", json!(["b", name])),
                ("remove", json!([name, "v"])),
            ] {
                assert_eq!(kind(&f.call(op, args)), Some("name"), "{op} {name:?}");
            }
        }
        assert_eq!(kind(&f.call("list", json!(["../"]))), Some("name"));
        assert!(f.names().is_empty());
    }

    #[test]
    fn answers_with_values_and_errors_with_their_kind() {
        let f = Fixture::new();
        let version = version_of(b"a\n");
        assert_eq!(
            f.call("write", json!(["Ledger.txt", "a\n", null])),
            json!({ "ok": true, "value": version })
        );
        assert_eq!(f.call("move", json!(["Ledger.txt", "T.txt"])), json!({ "ok": true, "value": null }));
        assert_eq!(kind(&f.call("read", json!([42]))), Some("name"));
        assert_eq!(kind(&f.call("list", json!([42]))), Some("name"));
        // A version left out isn't "no file yet".
        assert_eq!(kind(&f.call("write", json!(["a.txt", "x"]))), Some("name"));
        assert_eq!(kind(&f.call("remove", json!(["T.txt", null]))), Some("name"));
        assert_eq!(kind(&f.call("erase", json!([]))), None);
        assert_eq!(kind(&folder_call(None, "list", &[json!("")])), None);
    }
}
