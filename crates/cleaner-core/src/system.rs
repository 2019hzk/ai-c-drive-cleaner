use crate::{DiskOverview, DriveInfo};
use std::process::Command;
use sysinfo::Disks;

/// Creates a Command that will never flash a console window on Windows GUI apps.
pub fn hidden_command(program: &str) -> Command {
    let mut cmd = Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

/// Lists all available mounted drives (e.g., C:\, D:\, E:\) with free space.
pub fn list_drives() -> Vec<DriveInfo> {
    let disks = Disks::new_with_refreshed_list();
    disks
        .iter()
        .map(|d| DriveInfo {
            mount_point: d.mount_point().to_string_lossy().to_string(),
            total_bytes: d.total_space(),
            available_bytes: d.available_space(),
        })
        .collect()
}

/// Returns disk usage overview for C:\ (falls back to first available disk if not found).
pub fn get_c_drive_overview() -> DiskOverview {
    let disks = Disks::new_with_refreshed_list();
    let target = disks
        .iter()
        .find(|d| {
            let mount = d.mount_point().to_string_lossy().to_uppercase();
            mount.starts_with("C:")
        })
        .or_else(|| disks.iter().next());

    if let Some(disk) = target {
        let total = disk.total_space();
        let available = disk.available_space();
        let used = total.saturating_sub(available);
        let usage_percent = if total > 0 {
            ((used as f64 / total as f64) * 1000.0).round() / 10.0
        } else {
            0.0
        };
        return DiskOverview {
            mount_point: disk.mount_point().to_string_lossy().to_string(),
            total_bytes: total,
            available_bytes: available,
            used_bytes: used,
            usage_percent,
            is_admin: is_elevated(),
        };
    }

    DiskOverview {
        mount_point: "C:\\".to_string(),
        total_bytes: 0,
        available_bytes: 0,
        used_bytes: 0,
        usage_percent: 0.0,
        is_admin: is_elevated(),
    }
}

/// Checks whether the current process is running with Administrator privileges on Windows.
#[cfg(windows)]
pub fn is_elevated() -> bool {
    use std::mem::size_of;
    use windows::Win32::Foundation::{CloseHandle, HANDLE};
    use windows::Win32::Security::{
        GetTokenInformation, TokenElevation, TOKEN_ELEVATION, TOKEN_QUERY,
    };
    use windows::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

    unsafe {
        let mut token = HANDLE::default();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token).is_err() {
            return false;
        }
        let mut elevation = TOKEN_ELEVATION::default();
        let mut returned_len = 0u32;
        let ok = GetTokenInformation(
            token,
            TokenElevation,
            Some(&mut elevation as *mut _ as *mut _),
            size_of::<TOKEN_ELEVATION>() as u32,
            &mut returned_len,
        )
        .is_ok();
        let _ = CloseHandle(token);
        ok && elevation.TokenIsElevated != 0
    }
}

#[cfg(not(windows))]
pub fn is_elevated() -> bool {
    false
}

/// Queries the total size (bytes) and item count in the C: drive Recycle Bin.
#[cfg(windows)]
pub fn query_recycle_bin_c() -> (u64, u64) {
    use std::ffi::OsStr;
    use std::mem::size_of;
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::UI::Shell::{SHQueryRecycleBinW, SHQUERYRBINFO};

    let wide: Vec<u16> = OsStr::new("C:\\")
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let mut info = SHQUERYRBINFO {
        cbSize: size_of::<SHQUERYRBINFO>() as u32,
        i64Size: 0,
        i64NumItems: 0,
    };
    unsafe {
        if SHQueryRecycleBinW(PCWSTR(wide.as_ptr()), &mut info).is_ok() {
            let size = info.i64Size.max(0) as u64;
            let count = info.i64NumItems.max(0) as u64;
            return (size, count);
        }
    }
    (0, 0)
}

#[cfg(not(windows))]
pub fn query_recycle_bin_c() -> (u64, u64) {
    (0, 0)
}

/// Empties the C: drive Recycle Bin without confirmation UI.
#[cfg(windows)]
pub fn empty_recycle_bin_c() -> Result<(), String> {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::Shell::{
        SHEmptyRecycleBinW, SHERB_NOCONFIRMATION, SHERB_NOPROGRESSUI, SHERB_NOSOUND,
    };

    let wide: Vec<u16> = OsStr::new("C:\\")
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    unsafe {
        SHEmptyRecycleBinW(
            HWND::default(),
            PCWSTR(wide.as_ptr()),
            SHERB_NOCONFIRMATION | SHERB_NOPROGRESSUI | SHERB_NOSOUND,
        )
        .map_err(|e| format!("清空回收站失败: {}", e))
    }
}

#[cfg(not(windows))]
pub fn empty_recycle_bin_c() -> Result<(), String> {
    Err("仅支持 Windows 平台".to_string())
}

/// Relaunches the current executable with UAC elevation.
pub fn relaunch_as_admin() -> Result<(), String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let exe_str = exe.to_string_lossy().replace('\'', "''");
    hidden_command("powershell")
        .args([
            "-NoProfile",
            "-WindowStyle",
            "Hidden",
            "-Command",
            &format!("Start-Process -FilePath '{}' -Verb RunAs", exe_str),
        ])
        .spawn()
        .map_err(|e| format!("无法触发管理员提权: {}", e))?;
    Ok(())
}
