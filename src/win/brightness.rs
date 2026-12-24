//! Changes screen brightness, on its own thread because screens answer slowly.

use std::{
    ptr::{null, null_mut},
    sync::mpsc::Receiver,
};

use serde::Deserialize;
use windows_sys::Win32::{
    Devices::Display::{
        DestroyPhysicalMonitor, GetMonitorBrightness, GetNumberOfPhysicalMonitorsFromHMONITOR,
        GetPhysicalMonitorsFromHMONITOR, PHYSICAL_MONITOR, SetMonitorBrightness,
    },
    Foundation::{LPARAM, RECT},
    Graphics::Gdi::{EnumDisplayMonitors, HDC, HMONITOR},
};
use wmi::{WMIConnection, WMIResult};

use super::log::log;

/// Applies steps, in percent, until the sender is dropped.
pub fn worker(steps: Receiver<i32>) {
    let wmi = WMIConnection::with_namespace_path("ROOT\\WMI")
        .inspect_err(|e| log!("brightness: no WMI: {e}"))
        .ok();
    while let Ok(first) = steps.recv() {
        // Merge the steps that arrived while the screens were busy.
        let step = first + steps.try_iter().sum::<i32>();
        if step == 0 {
            continue;
        }
        let built_in = wmi.as_ref().map_or(0, |wmi| {
            change_built_in(wmi, step).unwrap_or_else(|e| {
                log!("brightness: built-in screen not available: {e}");
                0
            })
        });
        let external = change_external(step);
        log!("brightness {step:+}%: changed {built_in} built-in and {external} external screens");
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct WmiMonitorBrightness {
    current_brightness: u8,
}

#[derive(Deserialize)]
struct WmiMonitorBrightnessMethods {
    #[serde(rename = "__Path")]
    path: String,
}

/// Windows offers this only for built-in screens, as on a laptop.
fn change_built_in(wmi: &WMIConnection, step: i32) -> WMIResult<usize> {
    let levels: Vec<WmiMonitorBrightness> = wmi.query()?;
    let Some(level) = levels.first() else { return Ok(0) };
    let target = (i32::from(level.current_brightness) + step).clamp(0, 100) as u8;
    let screens: Vec<WmiMonitorBrightnessMethods> = wmi.query()?;
    let Some(method) = wmi
        .get_object("WmiMonitorBrightnessMethods")?
        .get_method("WmiSetBrightness")?
    else {
        return Ok(0);
    };
    for screen in &screens {
        let input = method.spawn_instance()?;
        input.put_property("Timeout", 0u32)?;
        input.put_property("Brightness", target)?;
        wmi.exec_method(&screen.path, "WmiSetBrightness", Some(&input))?;
    }
    Ok(screens.len())
}

unsafe extern "system" fn collect(monitor: HMONITOR, _: HDC, _: *mut RECT, list: LPARAM) -> i32 {
    unsafe { (*(list as *mut Vec<HMONITOR>)).push(monitor) };
    1
}

/// Talks to monitors over the display cable (DDC/CI). Monitors without
/// DDC/CI, or with it turned off in their own menu, are skipped.
fn change_external(step: i32) -> usize {
    let mut changed = 0;
    unsafe {
        let mut monitors: Vec<HMONITOR> = vec![];
        EnumDisplayMonitors(null_mut(), null(), Some(collect), &raw mut monitors as LPARAM);
        for monitor in monitors {
            let mut count = 0;
            if GetNumberOfPhysicalMonitorsFromHMONITOR(monitor, &mut count) == 0 || count == 0 {
                continue;
            }
            let mut screens: Vec<PHYSICAL_MONITOR> = vec![std::mem::zeroed(); count as usize];
            if GetPhysicalMonitorsFromHMONITOR(monitor, count, screens.as_mut_ptr()) == 0 {
                continue;
            }
            for screen in screens {
                let handle = screen.hPhysicalMonitor;
                let (mut low, mut now, mut high) = (0, 0, 0);
                if GetMonitorBrightness(handle, &mut low, &mut now, &mut high) != 0 && high > low {
                    let target = now as i32 + step * (high - low) as i32 / 100;
                    let target = target.clamp(low as i32, high as i32) as u32;
                    changed += usize::from(SetMonitorBrightness(handle, target) != 0);
                }
                DestroyPhysicalMonitor(handle);
            }
        }
    }
    changed
}
