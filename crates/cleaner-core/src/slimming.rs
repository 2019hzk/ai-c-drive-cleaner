use crate::system::{hidden_command, is_elevated};
use crate::SystemSlimmingInfo;
use std::fs;
use std::path::Path;

/// Inspects Windows hibernation file (hiberfil.sys) and pagefile (pagefile.sys) sizes on C:.
pub fn get_system_slimming_info() -> SystemSlimmingInfo {
    let hiber_size = file_size_if_exists(Path::new(r"C:\hiberfil.sys"));
    let page_size = file_size_if_exists(Path::new(r"C:\pagefile.sys"));

    SystemSlimmingInfo {
        hibernation_enabled: hiber_size > 0,
        hiberfil_size_bytes: hiber_size,
        pagefile_size_bytes: page_size,
        is_admin: is_elevated(),
    }
}

/// Enables or disables Windows hibernation via official `powercfg /h on|off`.
/// Requires Administrator privileges.
pub fn set_hibernation(enabled: bool) -> Result<SystemSlimmingInfo, String> {
    if !is_elevated() {
        return Err("切换休眠文件状态需要以管理员身份运行".to_string());
    }

    let arg = if enabled { "on" } else { "off" };
    let output = hidden_command("powercfg")
        .args(["/h", arg])
        .output()
        .map_err(|e| format!("无法执行 powercfg 命令: {}", e))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!(
            "powercfg /h {} 执行失败 (退出码 {:?}): {}",
            arg,
            output.status.code(),
            stderr.trim()
        ));
    }

    Ok(get_system_slimming_info())
}

fn file_size_if_exists(path: &Path) -> u64 {
    fs::symlink_metadata(path).map(|m| m.len()).unwrap_or(0)
}
