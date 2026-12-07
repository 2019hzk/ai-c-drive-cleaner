use std::fs;
use std::path::{Path, PathBuf};

/// Hardcoded critical Windows paths that must NEVER be deleted by this tool.
const PROTECTED_PREFIXES: &[&str] = &[
    r"c:\windows\system32",
    r"c:\windows\syswow64",
    r"c:\windows\boot",
    r"c:\windows\winsxs",
    r"c:\windows\servicing",
    r"c:\windows\fonts",
    r"c:\windows\inf",
    r"c:\windows\drivers",
    r"c:\program files",
    r"c:\program files (x86)",
    r"c:\programdata\microsoft\windows\start menu",
    r"c:\users\default",
    r"c:\recovery",
    r"c:\system volume information",
    r"c:\boot",
];

#[derive(Debug, Clone)]
pub struct SafetyGuard {
    whitelist: Vec<String>,
}

impl SafetyGuard {
    pub fn new(whitelist: Vec<String>) -> Self {
        let normalized = whitelist
            .into_iter()
            .filter(|p| !p.trim().is_empty())
            .map(|p| normalize_path_str(&p))
            .collect();
        Self {
            whitelist: normalized,
        }
    }

    /// Validates whether a target path is safe to scan/delete.
    /// Returns Ok(()) if allowed, or Err(reason) if blocked.
    pub fn check_path(&self, path: &Path) -> Result<(), String> {
        let raw_str = path.to_string_lossy();
        if raw_str.trim().is_empty() {
            return Err("路径为空".to_string());
        }

        let norm = normalize_path_str(&raw_str);

        // Block drive roots like "c:" or "c:\"
        if is_drive_root(&norm) {
            return Err("禁止操作磁盘根目录".to_string());
        }

        // Check hardcoded protected prefixes
        for protected in PROTECTED_PREFIXES {
            if is_same_or_child(&norm, protected) {
                return Err(format!("命中系统核心保护路径: {}", protected));
            }
        }

        // Check user whitelist
        for allowed in &self.whitelist {
            if is_same_or_child(&norm, allowed) {
                return Err(format!("命中用户白名单: {}", allowed));
            }
        }

        // Reject symlinks / junctions to prevent directory escape attacks
        if let Ok(meta) = fs::symlink_metadata(path) {
            if meta.file_type().is_symlink() {
                return Err("跳过符号链接以防路径逃逸".to_string());
            }
        }

        // Also inspect canonical path if it exists on disk
        if let Ok(canonical) = fs::canonicalize(path) {
            let canon_norm = normalize_path_str(&canonical.to_string_lossy());
            for protected in PROTECTED_PREFIXES {
                if is_same_or_child(&canon_norm, protected) {
                    return Err(format!("真实路径命中系统核心保护区: {}", protected));
                }
            }
            for allowed in &self.whitelist {
                if is_same_or_child(&canon_norm, allowed) {
                    return Err(format!("真实路径命中用户白名单: {}", allowed));
                }
            }
        }

        Ok(())
    }

    pub fn is_safe(&self, path: &Path) -> bool {
        self.check_path(path).is_ok()
    }
}

pub fn normalize_path_str(input: &str) -> String {
    let mut s = input.trim().replace('/', "\\").to_lowercase();
    if let Some(stripped) = s.strip_prefix(r"\\?\") {
        s = stripped.to_string();
    }
    while s.len() > 3 && s.ends_with('\\') {
        s.pop();
    }
    s
}

fn is_drive_root(norm: &str) -> bool {
    let bytes = norm.as_bytes();
    (bytes.len() == 2 && bytes[1] == b':')
        || (bytes.len() == 3 && bytes[1] == b':' && bytes[2] == b'\\')
}

fn is_same_or_child(candidate: &str, prefix: &str) -> bool {
    if candidate == prefix {
        return true;
    }
    if candidate.starts_with(prefix) {
        let rest = &candidate[prefix.len()..];
        return rest.starts_with('\\');
    }
    false
}

pub fn expand_env_path(template: &str) -> Option<PathBuf> {
    let mut result = template.to_string();
    let vars = [
        ("%TEMP%", "TEMP"),
        ("%TMP%", "TMP"),
        ("%LOCALAPPDATA%", "LOCALAPPDATA"),
        ("%APPDATA%", "APPDATA"),
        ("%USERPROFILE%", "USERPROFILE"),
        ("%WINDIR%", "WINDIR"),
    ];
    for (token, env_name) in vars {
        if result.contains(token) {
            let val = std::env::var(env_name).ok()?;
            result = result.replace(token, &val);
        }
    }
    Some(PathBuf::from(result))
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn blocks_system_protected_paths() {
        let guard = SafetyGuard::new(vec![]);
        assert!(guard.check_path(Path::new(r"C:\Windows\System32\cmd.exe")).is_err());
        assert!(guard.check_path(Path::new(r"c:/windows/syswow64/test.dll")).is_err());
        assert!(guard.check_path(Path::new(r"C:\Program Files\App\data.bin")).is_err());
        assert!(guard.check_path(Path::new(r"C:\")).is_err());
    }

    #[test]
    fn blocks_user_whitelisted_paths() {
        let dir = tempdir().unwrap();
        let protected = dir.path().join("important");
        fs::create_dir_all(&protected).unwrap();
        let file = protected.join("doc.txt");
        fs::write(&file, b"hello").unwrap();

        let guard = SafetyGuard::new(vec![protected.to_string_lossy().to_string()]);
        assert!(guard.check_path(&file).is_err());
        assert!(guard.check_path(&dir.path().join("other.tmp")).is_ok());
    }

    #[test]
    fn allows_temp_test_file() {
        let dir = tempdir().unwrap();
        let file = dir.path().join("cache.tmp");
        fs::write(&file, b"12345").unwrap();

        let guard = SafetyGuard::new(vec![]);
        assert!(guard.check_path(&file).is_ok());
    }
}
