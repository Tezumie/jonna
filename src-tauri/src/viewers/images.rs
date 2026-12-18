//! Pictures the web view can't draw by itself, turned into ones it can (D472): TIFF, TGA, DDS,
//! HDR, QOI and PNM through the `image` crate; Photoshop files by their flattened picture, read
//! here; camera raw files by the JPEG preview every camera embeds (developing the raw data needs
//! a library per camera maker, and the open ones aren't permissively licensed); HEIC through
//! Windows' own codecs where they're installed (its decoder is patent-bound, so none is
//! shipped). The result is a PNG (or a JPEG for a large photo), at most `MAX_SIDE` on a side.
use crate::error::{Error, Result};
use image::{DynamicImage, ImageDecoder, ImageReader};
use std::io::Cursor;
use std::path::Path;

/// A larger file isn't read (it is all in memory while decoded).
const MAX_FILE: u64 = 1 << 30;
/// A picture with more pixels than this isn't decoded.
const MAX_PIXELS: u64 = 300_000_000;
/// The longest side sent to the viewer (a larger picture is scaled down).
const MAX_SIDE: u32 = 8192;

pub const RAW_EXTENSIONS: &[&str] = &[
    "cr2", "cr3", "crw", "nef", "nrw", "arw", "sr2", "srf", "dng", "orf", "rw2", "raf", "pef",
    "srw", "3fr", "erf", "kdc", "dcr", "mrw", "mos", "raw", "rwl", "iiq",
];

fn bad(what: impl std::fmt::Display) -> Error {
    Error::Exec(what.to_string())
}

pub struct Preview {
    pub bytes: Vec<u8>,
    /// The picture's own size (before any scaling down).
    pub width: u32,
    pub height: u32,
    /// What was shown instead of the file's full content, when that needs saying.
    pub note: Option<&'static str>,
}

pub fn preview(path: &Path) -> Result<Preview> {
    let size = std::fs::metadata(path)?.len();
    if size > MAX_FILE {
        return Err(bad("This file is too large to decode here (limit 1 GB)."));
    }
    let ext = path
        .extension()
        .map(|e| e.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    let mut note = None;
    let image = match ext.as_str() {
        "psd" | "psb" => {
            note = Some("The file's flattened picture (layers aren't shown).");
            psd(&std::fs::read(path)?)?
        }
        "heic" | "heif" | "hif" => system(path).map_err(|e| {
            bad(format!(
                "This HEIC picture can't be decoded here: {e}. On Windows it needs the HEIF and HEVC video extensions from the Microsoft Store."
            ))
        })?,
        e if RAW_EXTENSIONS.contains(&e) => {
            note = Some("The camera's embedded preview (the raw data isn't developed).");
            let bytes = std::fs::read(path)?;
            match raw_preview(&bytes) {
                Ok(image) => image,
                // Windows' Raw Image Extension, when it's installed, reads what has no preview.
                Err(e) => system(path).map_err(|_| e)?,
            }
        }
        _ => match decode_file(path) {
            Ok(image) => image,
            Err(e) => system(path).map_err(|_| e)?,
        },
    };
    let (width, height) = (image.width(), image.height());
    Ok(Preview {
        bytes: encode(image)?,
        width,
        height,
        note,
    })
}

fn limits() -> image::Limits {
    let mut limits = image::Limits::default();
    limits.max_alloc = Some(2 << 30);
    limits
}

fn check_size(width: u32, height: u32) -> Result<()> {
    if width == 0 || height == 0 {
        return Err(bad("The picture has no size."));
    }
    if u64::from(width) * u64::from(height) > MAX_PIXELS {
        return Err(bad(format!(
            "{width} × {height} pixels is too large to decode here."
        )));
    }
    Ok(())
}

/// Decodes with the picture's own orientation applied (a TIFF or JPEG that says "rotated").
fn decode(reader: ImageReader<impl std::io::BufRead + std::io::Seek>) -> Result<DynamicImage> {
    let mut reader = reader;
    reader.limits(limits());
    let mut decoder = reader.into_decoder().map_err(bad)?;
    let (width, height) = decoder.dimensions();
    check_size(width, height)?;
    let orientation = decoder.orientation().ok();
    let mut image = DynamicImage::from_decoder(decoder).map_err(bad)?;
    if let Some(orientation) = orientation {
        image.apply_orientation(orientation);
    }
    Ok(image)
}

fn decode_file(path: &Path) -> Result<DynamicImage> {
    decode(ImageReader::open(path)?.with_guessed_format()?)
}

fn encode(image: DynamicImage) -> Result<Vec<u8>> {
    let image = if image.width() > MAX_SIDE || image.height() > MAX_SIDE {
        image.thumbnail(MAX_SIDE, MAX_SIDE)
    } else {
        image
    };
    let mut out = Cursor::new(Vec::new());
    // A large photo as a JPEG: a PNG of it takes seconds to write and is many times the size.
    let photo = !image.color().has_alpha()
        && u64::from(image.width()) * u64::from(image.height()) > 2_000_000;
    if photo {
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 92)
            .encode_image(&image.to_rgb8())
            .map_err(bad)?;
    } else if image.color().has_alpha() {
        image
            .to_rgba8()
            .write_to(&mut out, image::ImageFormat::Png)
            .map_err(bad)?;
    } else {
        image
            .to_rgb8()
            .write_to(&mut out, image::ImageFormat::Png)
            .map_err(bad)?;
    }
    Ok(out.into_inner())
}

// ---- Camera raw: the embedded JPEG ----

fn be16(data: &[u8], at: usize) -> Option<usize> {
    Some(usize::from(u16::from_be_bytes([
        *data.get(at)?,
        *data.get(at + 1)?,
    ])))
}

/// A whole baseline or progressive JPEG starting at `start`: where it ends and its size. Lossless
/// JPEG (how some cameras pack the raw data itself) isn't one the viewer can draw.
fn jpeg_at(data: &[u8], start: usize) -> Option<(usize, u32, u32)> {
    let mut i = start + 2;
    let mut size = None;
    loop {
        if *data.get(i)? != 0xFF {
            return None;
        }
        while *data.get(i + 1)? == 0xFF {
            i += 1;
        }
        let marker = data[i + 1];
        i += 2;
        match marker {
            0xD9 => return size.map(|(w, h)| (i, w, h)),
            0x01 | 0xD0..=0xD7 => continue,
            0x00 | 0xD8 => return None,
            _ => {}
        }
        let len = be16(data, i)?;
        if len < 2 {
            return None;
        }
        match marker {
            0xC0..=0xC2 => {
                size = Some((be16(data, i + 5)? as u32, be16(data, i + 3)? as u32));
            }
            // Lossless, hierarchical and arithmetic-coded frames.
            0xC3 | 0xC5..=0xC7 | 0xC9..=0xCB | 0xCD..=0xCF => return None,
            _ => {}
        }
        i += len;
        if marker == 0xDA {
            // The compressed data: up to the next marker that isn't a stuffed FF or a restart.
            loop {
                let found = data.get(i..)?.iter().position(|b| *b == 0xFF)?;
                i += found;
                match *data.get(i + 1)? {
                    0x00 | 0xD0..=0xD7 => i += 2,
                    0xFF => i += 1,
                    _ => break,
                }
            }
        }
    }
}

/// The largest JPEG inside the file.
fn largest_jpeg(data: &[u8]) -> Option<&[u8]> {
    let mut best: Option<(u64, usize, usize)> = None;
    let mut i = 0;
    while i + 3 < data.len() {
        let Some(found) = data[i..].windows(3).position(|w| w == [0xFF, 0xD8, 0xFF]) else {
            break;
        };
        let start = i + found;
        match jpeg_at(data, start) {
            Some((end, w, h)) => {
                let area = u64::from(w) * u64::from(h);
                if best.is_none_or(|(a, _, _)| area > a) {
                    best = Some((area, start, end));
                }
                // A thumbnail inside this one's metadata is smaller: go on after it.
                i = end;
            }
            None => i = start + 2,
        }
    }
    best.map(|(_, start, end)| &data[start..end])
}

/// The orientation tag of a TIFF-shaped raw file's first directory (1–8; None when absent).
fn tiff_orientation(data: &[u8]) -> Option<u8> {
    let little = match data.get(0..2)? {
        b"II" => true,
        b"MM" => false,
        _ => return None,
    };
    let u16_at = |at: usize| -> Option<u16> {
        let b = [*data.get(at)?, *data.get(at + 1)?];
        Some(if little {
            u16::from_le_bytes(b)
        } else {
            u16::from_be_bytes(b)
        })
    };
    let u32_at = |at: usize| -> Option<u32> {
        let b = [
            *data.get(at)?,
            *data.get(at + 1)?,
            *data.get(at + 2)?,
            *data.get(at + 3)?,
        ];
        Some(if little {
            u32::from_le_bytes(b)
        } else {
            u32::from_be_bytes(b)
        })
    };
    let ifd = u32_at(4)? as usize;
    let count = usize::from(u16_at(ifd)?);
    for n in 0..count.min(512) {
        let entry = ifd + 2 + n * 12;
        if u16_at(entry)? == 0x0112 {
            let value = u16_at(entry + 8)?;
            return u8::try_from(value).ok().filter(|v| (1..=8).contains(v));
        }
    }
    None
}

fn raw_preview(data: &[u8]) -> Result<DynamicImage> {
    let jpeg = largest_jpeg(data)
        .ok_or_else(|| bad("This raw file has no embedded preview the viewer can show."))?;
    let reader = ImageReader::with_format(Cursor::new(jpeg), image::ImageFormat::Jpeg);
    let mut decoder = reader.into_decoder().map_err(bad)?;
    let (width, height) = decoder.dimensions();
    check_size(width, height)?;
    let own = decoder.orientation().ok();
    let mut image = DynamicImage::from_decoder(decoder).map_err(bad)?;
    // The preview's own orientation, else the raw file's (most cameras store it only there).
    let orientation = match own {
        Some(o) if o != image::metadata::Orientation::NoTransforms => Some(o),
        _ => tiff_orientation(data).and_then(image::metadata::Orientation::from_exif),
    };
    if let Some(orientation) = orientation {
        image.apply_orientation(orientation);
    }
    Ok(image)
}

// ---- Photoshop: the flattened picture at the file's end ----

struct Bytes<'a> {
    data: &'a [u8],
    at: usize,
}

impl<'a> Bytes<'a> {
    fn take(&mut self, n: usize) -> Result<&'a [u8]> {
        let end = self.at.checked_add(n).filter(|e| *e <= self.data.len());
        let end = end.ok_or_else(|| bad("The Photoshop file ends early."))?;
        let out = &self.data[self.at..end];
        self.at = end;
        Ok(out)
    }
    fn u16(&mut self) -> Result<u16> {
        let b = self.take(2)?;
        Ok(u16::from_be_bytes([b[0], b[1]]))
    }
    fn u32(&mut self) -> Result<u32> {
        let b = self.take(4)?;
        Ok(u32::from_be_bytes([b[0], b[1], b[2], b[3]]))
    }
    fn u64(&mut self) -> Result<u64> {
        let b = self.take(8)?;
        Ok(u64::from_be_bytes([
            b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7],
        ]))
    }
    fn skip(&mut self, n: u64) -> Result<()> {
        self.take(usize::try_from(n).map_err(bad)?).map(|_| ())
    }
}

/// One row of PackBits: a count byte, then that many literal bytes or one byte repeated.
fn unpack_bits(packed: &[u8], out: &mut [u8]) {
    let (mut i, mut o) = (0, 0);
    while i < packed.len() && o < out.len() {
        let n = packed[i] as i8;
        i += 1;
        if n >= 0 {
            let count = (n as usize + 1).min(out.len() - o).min(packed.len() - i);
            out[o..o + count].copy_from_slice(&packed[i..i + count]);
            i += count;
            o += count;
        } else if n != -128 {
            let count = (1 - isize::from(n)) as usize;
            let Some(value) = packed.get(i) else { break };
            i += 1;
            let count = count.min(out.len() - o);
            out[o..o + count].fill(*value);
            o += count;
        }
    }
}

fn psd(data: &[u8]) -> Result<DynamicImage> {
    let mut r = Bytes { data, at: 0 };
    if r.take(4)? != b"8BPS" {
        return Err(bad("This isn't a Photoshop file."));
    }
    let big = match r.u16()? {
        1 => false,
        2 => true,
        v => return Err(bad(format!("Photoshop file version {v} isn't known."))),
    };
    r.skip(6)?;
    let channels = usize::from(r.u16()?);
    let height = r.u32()?;
    let width = r.u32()?;
    let depth = r.u16()?;
    let mode = r.u16()?;
    check_size(width, height)?;
    if depth != 8 && depth != 16 {
        return Err(bad(format!(
            "{depth}-bit Photoshop files can't be shown here."
        )));
    }
    let palette_len = r.u32()?;
    let palette = r.take(palette_len as usize)?;
    let resources = r.u32()?;
    r.skip(u64::from(resources))?;
    let layers = if big { r.u64()? } else { u64::from(r.u32()?) };
    r.skip(layers)?;
    let compression = r.u16()?;
    let (w, h) = (width as usize, height as usize);
    let sample = usize::from(depth / 8);
    let row_bytes = w * sample;
    // The colors used and, after them, transparency.
    let colors = match mode {
        1 | 2 | 8 => 1, // grayscale, indexed, duotone (shown as gray)
        3 => 3,
        4 => 4,
        m => {
            return Err(bad(format!(
                "Photoshop color mode {m} can't be shown here."
            )))
        }
    };
    if channels < colors {
        return Err(bad(
            "The Photoshop file has fewer channels than its color mode needs.",
        ));
    }
    let used = channels.min(colors + 1);
    // Each channel as 8-bit rows (the high byte of a 16-bit sample).
    let mut planes: Vec<Vec<u8>> = Vec::with_capacity(used);
    let mut row = vec![0u8; row_bytes];
    match compression {
        0 => {
            for c in 0..channels {
                let plane = r.take(row_bytes * h)?;
                if c < used {
                    planes.push(plane.iter().step_by(sample).copied().collect());
                }
            }
        }
        1 => {
            let mut lengths = Vec::with_capacity(channels * h);
            for _ in 0..channels * h {
                lengths.push(if big {
                    r.u32()? as usize
                } else {
                    usize::from(r.u16()?)
                });
            }
            for c in 0..channels {
                let mut plane = Vec::with_capacity(if c < used { w * h } else { 0 });
                for y in 0..h {
                    let packed = r.take(lengths[c * h + y])?;
                    if c < used {
                        unpack_bits(packed, &mut row);
                        plane.extend(row.iter().step_by(sample));
                    }
                }
                if c < used {
                    planes.push(plane);
                }
            }
        }
        _ => {
            return Err(bad(
                "This Photoshop file's picture is packed in a way that can't be read here (ZIP).",
            ))
        }
    }
    let alpha = (used > colors).then(|| &planes[colors]);
    let mut out = Vec::with_capacity(w * h * 4);
    for i in 0..w * h {
        let (red, green, blue) = match mode {
            3 => (planes[0][i], planes[1][i], planes[2][i]),
            4 => {
                // Stored inverted: 255 is no ink.
                let k = u16::from(planes[3][i]);
                let ink = |v: u8| ((u16::from(v) * k) / 255) as u8;
                (ink(planes[0][i]), ink(planes[1][i]), ink(planes[2][i]))
            }
            2 => {
                let p = usize::from(planes[0][i]);
                let third = palette.len() / 3;
                let at = |o: usize| palette.get(o * third + p).copied().unwrap_or(0);
                (at(0), at(1), at(2))
            }
            _ => (planes[0][i], planes[0][i], planes[0][i]),
        };
        out.extend([red, green, blue, alpha.map_or(255, |a| a[i])]);
    }
    let image = image::RgbaImage::from_raw(width, height, out)
        .ok_or_else(|| bad("The Photoshop file's picture couldn't be put together."))?;
    Ok(if alpha.is_some() {
        DynamicImage::ImageRgba8(image)
    } else {
        DynamicImage::ImageRgb8(DynamicImage::ImageRgba8(image).to_rgb8())
    })
}

// ---- The system's own codecs ----

/// Windows Imaging Component: whatever codecs the system has (HEIC and camera raw come as
/// extensions from the Store; many machines have them from the maker).
#[cfg(windows)]
fn system(path: &Path) -> Result<DynamicImage> {
    use windows::core::HSTRING;
    use windows::Win32::Foundation::GENERIC_READ;
    use windows::Win32::Graphics::Imaging::{
        CLSID_WICImagingFactory, GUID_WICPixelFormat32bppRGBA, IWICImagingFactory,
        WICBitmapDitherTypeNone, WICBitmapPaletteTypeCustom, WICDecodeMetadataCacheOnDemand,
    };
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER,
        COINIT_MULTITHREADED,
    };

    /// Balances a successful `CoInitializeEx` on this thread.
    struct Com(bool);
    impl Drop for Com {
        fn drop(&mut self) {
            if self.0 {
                // SAFETY: only after this thread's own successful CoInitializeEx.
                unsafe { CoUninitialize() };
            }
        }
    }

    // SAFETY: COM calls on interfaces created here and released before `_com` is dropped; the
    // pixel buffer handed to CopyPixels is as large as the stride and height say.
    unsafe {
        // Already initialized another way on this thread: COM is usable all the same.
        let _com = Com(CoInitializeEx(None, COINIT_MULTITHREADED).is_ok());
        let factory: IWICImagingFactory =
            CoCreateInstance(&CLSID_WICImagingFactory, None, CLSCTX_INPROC_SERVER).map_err(bad)?;
        let decoder = factory
            .CreateDecoderFromFilename(
                &HSTRING::from(path.as_os_str()),
                None,
                GENERIC_READ,
                WICDecodeMetadataCacheOnDemand,
            )
            .map_err(|e| {
                bad(format!(
                    "no codec on this system reads it ({})",
                    e.message()
                ))
            })?;
        let frame = decoder.GetFrame(0).map_err(bad)?;
        let converter = factory.CreateFormatConverter().map_err(bad)?;
        converter
            .Initialize(
                &frame,
                &GUID_WICPixelFormat32bppRGBA,
                WICBitmapDitherTypeNone,
                None,
                0.0,
                WICBitmapPaletteTypeCustom,
            )
            .map_err(bad)?;
        let (mut width, mut height) = (0u32, 0u32);
        converter.GetSize(&mut width, &mut height).map_err(bad)?;
        check_size(width, height)?;
        let stride = width * 4;
        let mut pixels = vec![0u8; stride as usize * height as usize];
        converter
            .CopyPixels(std::ptr::null(), stride, &mut pixels)
            .map_err(bad)?;
        let image = image::RgbaImage::from_raw(width, height, pixels)
            .ok_or_else(|| bad("the decoded picture has the wrong size"))?;
        let opaque = image.pixels().all(|p| p.0[3] == 255);
        let image = DynamicImage::ImageRgba8(image);
        Ok(if opaque {
            DynamicImage::ImageRgb8(image.to_rgb8())
        } else {
            image
        })
    }
}

#[cfg(not(windows))]
fn system(_path: &Path) -> Result<DynamicImage> {
    Err(bad("no decoder for it is built in"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str, bytes: &[u8]) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("ide-images-{}", std::process::id()));
        std::fs::create_dir_all(&dir).expect("temp dir");
        let path = dir.join(name);
        std::fs::write(&path, bytes).expect("write");
        path
    }

    fn gradient(width: u32, height: u32) -> image::RgbImage {
        image::RgbImage::from_fn(width, height, |x, y| {
            image::Rgb([(x * 255 / width) as u8, (y * 255 / height) as u8, 90])
        })
    }

    fn encoded(image: &image::RgbImage, format: image::ImageFormat) -> Vec<u8> {
        let mut out = Cursor::new(Vec::new());
        image.write_to(&mut out, format).expect("encode");
        out.into_inner()
    }

    #[test]
    fn a_tiff_and_a_tga_become_pngs() {
        let source = gradient(40, 30);
        for (name, format) in [
            ("a.tiff", image::ImageFormat::Tiff),
            ("a.tga", image::ImageFormat::Tga),
        ] {
            let p = preview(&temp(name, &encoded(&source, format))).expect(name);
            assert_eq!((p.width, p.height), (40, 30));
            assert!(p.bytes.starts_with(b"\x89PNG"));
            let back = image::load_from_memory(&p.bytes).expect("png").to_rgb8();
            assert_eq!(back.get_pixel(20, 10), source.get_pixel(20, 10));
        }
    }

    #[test]
    fn a_raw_file_shows_its_largest_embedded_jpeg() {
        let small = encoded(&gradient(16, 12), image::ImageFormat::Jpeg);
        let large = encoded(&gradient(64, 48), image::ImageFormat::Jpeg);
        // A TIFF header saying "rotated 90° clockwise" (6), then junk, a thumbnail, the preview.
        let mut raw = b"II*\x00\x08\x00\x00\x00\x01\x00".to_vec();
        raw.extend([0x12, 0x01, 3, 0, 1, 0, 0, 0, 6, 0, 0, 0, 0, 0, 0, 0]);
        raw.extend([0xFF, 0xD8, 0xFF, 0x00, 7, 7, 7]); // not a JPEG
        raw.extend(&small);
        raw.extend([1u8; 100]);
        raw.extend(&large);
        raw.extend([2u8; 50]);
        assert_eq!(largest_jpeg(&raw).map(<[u8]>::len), Some(large.len()));
        assert_eq!(tiff_orientation(&raw), Some(6));
        let p = preview(&temp("shot.nef", &raw)).expect("raw");
        // Turned as the file says.
        assert_eq!((p.width, p.height), (48, 64));
        assert!(p.note.is_some());
        assert!(preview(&temp("empty.cr2", b"II*\x00 nothing here")).is_err());
    }

    /// A Photoshop file of `planes` (one per channel), raw or PackBits.
    fn psd_bytes(width: u32, height: u32, mode: u16, planes: &[Vec<u8>], packed: bool) -> Vec<u8> {
        let mut b = b"8BPS\x00\x01\x00\x00\x00\x00\x00\x00".to_vec();
        b.extend((planes.len() as u16).to_be_bytes());
        b.extend(height.to_be_bytes());
        b.extend(width.to_be_bytes());
        b.extend(8u16.to_be_bytes());
        b.extend(mode.to_be_bytes());
        b.extend([0u8; 12]); // no palette, resources or layers
        if !packed {
            b.extend(0u16.to_be_bytes());
            for plane in planes {
                b.extend(plane);
            }
            return b;
        }
        b.extend(1u16.to_be_bytes());
        // Every row as one literal run.
        let w = width as usize;
        for _ in 0..planes.len() * height as usize {
            b.extend(((w + 1) as u16).to_be_bytes());
        }
        for plane in planes {
            for row in plane.chunks(w) {
                b.push((w - 1) as u8);
                b.extend(row);
            }
        }
        b
    }

    #[test]
    fn a_photoshop_file_shows_its_flattened_picture() {
        let (w, h) = (5u32, 3u32);
        let n = (w * h) as usize;
        let red: Vec<u8> = (0..n).map(|i| (i * 10) as u8).collect();
        let green = vec![200u8; n];
        let blue = vec![7u8; n];
        let alpha: Vec<u8> = (0..n).map(|i| if i == 0 { 0 } else { 255 }).collect();
        for packed in [false, true] {
            let bytes = psd_bytes(w, h, 3, &[red.clone(), green.clone(), blue.clone()], packed);
            let image = psd(&bytes).expect("psd").to_rgb8();
            assert_eq!(image.dimensions(), (w, h));
            assert_eq!(image.get_pixel(4, 2).0, [140, 200, 7]);
            let bytes = psd_bytes(
                w,
                h,
                3,
                &[red.clone(), green.clone(), blue.clone(), alpha.clone()],
                packed,
            );
            let image = psd(&bytes).expect("psd");
            assert!(image.color().has_alpha());
            assert_eq!(image.to_rgba8().get_pixel(0, 0).0[3], 0);
        }
        let gray = psd(&psd_bytes(w, h, 1, std::slice::from_ref(&red), true))
            .expect("gray")
            .to_rgb8();
        assert_eq!(gray.get_pixel(1, 0).0, [10, 10, 10]);
        assert!(psd(b"8BPS\x00\x09").is_err());
        let p = preview(&temp(
            "art.psd",
            &psd_bytes(w, h, 3, &[red, green, blue], true),
        ))
        .expect("file");
        assert_eq!((p.width, p.height), (w, h));
    }

    #[test]
    fn pack_bits_runs_and_literals() {
        let mut out = [0u8; 8];
        // 3 literals, then one byte five times.
        unpack_bits(&[2, 1, 2, 3, (-4i8) as u8, 9], &mut out);
        assert_eq!(out, [1, 2, 3, 9, 9, 9, 9, 9]);
    }

    #[test]
    fn a_large_photo_is_scaled_down_as_a_jpeg() {
        let p = preview(&temp(
            "wide.tiff",
            &encoded(&gradient(9000, 300), image::ImageFormat::Tiff),
        ))
        .expect("tiff");
        assert_eq!((p.width, p.height), (9000, 300));
        assert!(p.bytes.starts_with(&[0xFF, 0xD8]));
        let back = image::load_from_memory(&p.bytes).expect("jpeg");
        assert_eq!(back.width(), MAX_SIDE);
    }

    #[cfg(windows)]
    #[test]
    fn the_system_codecs_decode_a_file() {
        // A format Windows always reads, to prove the path: the same call reads HEIC where its
        // codec is installed.
        let path = temp(
            "system.png",
            &encoded(&gradient(12, 8), image::ImageFormat::Png),
        );
        let image = system(&path).expect("wic");
        assert_eq!((image.width(), image.height()), (12, 8));
        assert_eq!(
            image.to_rgb8().get_pixel(6, 4),
            gradient(12, 8).get_pixel(6, 4)
        );
        assert!(system(&temp("system.heic", b"not a picture")).is_err());
    }
}
