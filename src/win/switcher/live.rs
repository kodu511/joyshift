//! Live frames for the window that was in front when the switcher opened.

use windows::{
    Graphics::{
        Capture::{Direct3D11CaptureFramePool, GraphicsCaptureItem, GraphicsCaptureSession},
        DirectX::{Direct3D11::IDirect3DDevice, DirectXPixelFormat},
        SizeInt32,
    },
    Win32::{
        Foundation::HWND,
        Graphics::{Direct3D11::ID3D11Multithread, Dxgi::IDXGIDevice},
        System::WinRT::{
            Direct3D11::{CreateDirect3D11DeviceFromDXGIDevice, IDirect3DDxgiInterfaceAccess},
            Graphics::Capture::IGraphicsCaptureItemInterop,
        },
    },
    core::{Interface, Result, factory},
};

use super::draw::{Painter, Texture};

const FORMAT: DirectXPixelFormat = DirectXPixelFormat::B8G8R8A8UIntNormalized;
const BUFFERS: i32 = 2;

pub struct Live {
    session: GraphicsCaptureSession,
    pool: Direct3D11CaptureFramePool,
    device: IDirect3DDevice,
    size: SizeInt32,
}

impl Live {
    pub fn start(painter: &Painter, id: isize) -> Result<Option<Self>> {
        if !GraphicsCaptureSession::IsSupported()? {
            return Ok(None);
        }
        let factory = factory::<GraphicsCaptureItem, IGraphicsCaptureItemInterop>()?;
        let item: GraphicsCaptureItem = unsafe { factory.CreateForWindow(HWND(id as *mut _))? };
        let size = item.Size()?;
        if size.Width <= 0 || size.Height <= 0 {
            return Ok(None);
        }
        // The pool uses its own worker thread and shares the renderer's device.
        let device: IDirect3DDevice = unsafe {
            let _ = painter
                .device
                .cast::<ID3D11Multithread>()?
                .SetMultithreadProtected(true);
            CreateDirect3D11DeviceFromDXGIDevice(&painter.device.cast::<IDXGIDevice>()?)?.cast()?
        };
        let pool = Direct3D11CaptureFramePool::CreateFreeThreaded(&device, FORMAT, BUFFERS, size)?;
        let session = pool.CreateCaptureSession(&item)?;
        let live = Self {
            session,
            pool,
            device,
            size,
        };
        let _ = live.session.SetIsCursorCaptureEnabled(false);
        live.session.StartCapture()?;
        Ok(Some(live))
    }

    /// Never wait for the source to draw. A paused video can go a long time between frames.
    pub fn update(&mut self, painter: &Painter, picture: &mut Option<Texture>) -> Result<bool> {
        let Ok(frame) = self.pool.TryGetNextFrame() else {
            return Ok(false);
        };
        let size = frame.ContentSize()?;
        if size.Width <= 0 || size.Height <= 0 {
            return Ok(false);
        }
        if size != self.size {
            drop(frame);
            self.pool.Recreate(&self.device, FORMAT, BUFFERS, size)?;
            self.size = size;
            return Ok(false);
        }
        let surface: IDirect3DDxgiInterfaceAccess = frame.Surface()?.cast()?;
        let source = unsafe { surface.GetInterface()? };
        painter.copy_frame(&source, size.Width as u32, size.Height as u32, picture)?;
        Ok(true)
    }
}

impl Drop for Live {
    fn drop(&mut self) {
        let _ = self.session.Close();
        let _ = self.pool.Close();
    }
}
