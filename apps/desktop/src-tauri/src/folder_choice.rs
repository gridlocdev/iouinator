//! Which ledger folder the app uses (PRD §8.2), remembered in its data folder. The page names no paths of its own:
//! it may only take the default folder or one the user picked in the open dialog.

use serde_json::{Value, json};
use std::fs;
use std::io::{self, ErrorKind};
use std::path::{Path, PathBuf};

use crate::files::write_json;

/// The folder the app last used. None when it was never chosen or the file is damaged: the page asks again.
pub fn load(file: &Path) -> io::Result<Option<PathBuf>> {
    let bytes = match fs::read(file) {
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
        other => other?,
    };
    let raw: Value = serde_json::from_slice(&bytes).unwrap_or_default();
    Ok(raw["folder"].as_str().map(PathBuf::from).filter(|folder| folder.is_absolute()))
}

pub fn save(file: &Path, folder: &str) -> io::Result<()> {
    write_json(file, &json!({ "folder": folder }))
}

/// True when `folder` is there and is a folder (a drive may be unplugged). Not being allowed to look is an error.
pub fn exists(folder: &Path) -> io::Result<bool> {
    match fs::metadata(folder) {
        Ok(found) => Ok(found.is_dir()),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(false),
        Err(e) => Err(e),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn is_saved_and_read_back_and_a_damaged_file_means_none() {
        let temp = crate::testing::temp_dir();
        let file = temp.path().join("profile/folder.json");
        assert_eq!(load(&file).unwrap(), None);
        // Absolute on every system.
        let folder = temp.path().join("IOUinator");
        save(&file, &folder.to_string_lossy()).unwrap();
        assert_eq!(load(&file).unwrap(), Some(folder));
        for damaged in ["{", "null", r#"{"folder":"relative"}"#, r#"{"folder":4}"#] {
            fs::write(&file, damaged).unwrap();
            assert_eq!(load(&file).unwrap(), None, "{damaged}");
        }
        // A folder in the file's place can't be read, which isn't the same as never chosen.
        fs::remove_file(&file).unwrap();
        fs::create_dir(&file).unwrap();
        assert!(load(&file).is_err());
    }

    #[test]
    fn a_missing_folder_or_a_file_in_its_place_is_not_there() {
        let temp = crate::testing::temp_dir();
        assert!(exists(temp.path()).unwrap());
        assert!(!exists(&temp.path().join("gone")).unwrap());
        fs::write(temp.path().join("file"), "").unwrap();
        assert!(!exists(&temp.path().join("file")).unwrap());
    }
}
