//! What an archive holds, for the archive viewer (D472): ZIP (and what is one: .jar, .docx…),
//! tar with gzip / bzip2 / xz around it, a lone .gz, 7z and RAR. Only the lists are read: nothing
//! is unpacked to disk, and no entry's content is kept. ZIP and 7z have their lists at one place
//! (the `zip` and `sevenz-rust2` crates read them); a tar's are spread through it, so the whole
//! stream is walked; RAR's block headers are read here (they aren't compressed), since its
//! decompressor's license isn't an open one and a list needs none of it.
use crate::error::{Error, Result};
use serde::Serialize;
use std::fs::File;
use std::io::{BufReader, Read, Seek, SeekFrom};
use std::path::Path;

/// The most entries sent (the rest is counted).
const MAX_ENTRIES: usize = 20_000;

#[derive(Serialize, Debug, Default, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub name: String,
    pub dir: bool,
    /// Unpacked size; -1 when the archive doesn't say.
    pub size: i64,
    /// Packed size; -1 when entries aren't packed one by one (tar.gz, a solid 7z).
    pub compressed: i64,
    /// Milliseconds since 1970; None when the archive doesn't say.
    pub modified_ms: Option<i64>,
    pub encrypted: bool,
}

#[derive(Serialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Listing {
    /// "zip", "tar", "tar.gz", "gz", "7z", "rar"…
    pub format: String,
    pub entries: Vec<Entry>,
    /// Files in the archive (folders aren't counted), also past what `entries` holds.
    pub files: u64,
    /// Their unpacked sizes together (what is known of them).
    pub unpacked: u64,
    pub truncated: bool,
    pub comment: String,
    /// The archive's own size.
    pub packed: u64,
}

impl Listing {
    fn new(format: &str, packed: u64) -> Self {
        Listing {
            format: format.into(),
            packed,
            ..Default::default()
        }
    }

    fn push(&mut self, entry: Entry) {
        if !entry.dir {
            self.files += 1;
            self.unpacked += u64::try_from(entry.size).unwrap_or(0);
        }
        if self.entries.len() < MAX_ENTRIES {
            self.entries.push(entry);
        } else {
            self.truncated = true;
        }
    }
}

fn bad(what: &str) -> Error {
    Error::Exec(what.to_string())
}

/// The kind of archive, from the file's first bytes and (for what wraps a tar) its name.
pub fn list(path: &Path) -> Result<Listing> {
    let mut file = File::open(path)?;
    let packed = file.metadata()?.len();
    let mut head = [0u8; 512];
    let n = read_up_to(&mut file, &mut head)?;
    let head = &head[..n];
    file.seek(SeekFrom::Start(0))?;
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().to_lowercase())
        .unwrap_or_default();

    if head.starts_with(b"PK\x03\x04") || head.starts_with(b"PK\x05\x06") {
        return list_zip(file, packed);
    }
    if head.starts_with(b"7z\xBC\xAF\x27\x1C") {
        return list_7z(path, packed);
    }
    if head.starts_with(b"Rar!\x1A\x07") {
        return list_rar(&mut BufReader::new(file), packed);
    }
    if head.starts_with(&[0x1F, 0x8B]) {
        let tar = name.ends_with(".tgz") || name.ends_with(".tar.gz");
        let reader = flate2::read::MultiGzDecoder::new(BufReader::new(file));
        if tar || gz_holds_tar(path)? {
            return list_tar(reader, "tar.gz", packed);
        }
        return list_gz(path, &name, packed);
    }
    if head.starts_with(b"BZh") {
        let reader = bzip2::read::MultiBzDecoder::new(BufReader::new(file));
        return list_tar(reader, "tar.bz2", packed);
    }
    if head.starts_with(&[0xFD, b'7', b'z', b'X', b'Z', 0x00]) {
        let reader = lzma_rust2::XzReader::new(BufReader::new(file), true);
        return list_tar(reader, "tar.xz", packed);
    }
    if is_tar_header(head) {
        return list_tar(BufReader::new(file), "tar", packed);
    }
    // A ZIP with something before it (a self-extracting .exe), or one whose first entry is odd.
    if name.ends_with(".zip") || name.ends_with(".jar") || name.ends_with(".apk") {
        return list_zip(file, packed);
    }
    Err(bad("This isn't an archive the viewer knows (ZIP, tar, gzip, bzip2, xz, 7z or RAR), or it's damaged."))
}

fn read_up_to(reader: &mut impl Read, buf: &mut [u8]) -> Result<usize> {
    let mut n = 0;
    while n < buf.len() {
        match reader.read(&mut buf[n..])? {
            0 => break,
            k => n += k,
        }
    }
    Ok(n)
}

/// A tar's first block: "ustar" at 257, or (an old tar) a header whose checksum is right.
fn is_tar_header(block: &[u8]) -> bool {
    if block.len() < 512 {
        return false;
    }
    if &block[257..262] == b"ustar" {
        return true;
    }
    let stored = std::str::from_utf8(&block[148..156])
        .ok()
        .and_then(|s| u32::from_str_radix(s.trim_matches(|c| c == ' ' || c == '\0'), 8).ok());
    let sum: u32 = block
        .iter()
        .enumerate()
        .map(|(i, b)| {
            if (148..156).contains(&i) {
                32
            } else {
                u32::from(*b)
            }
        })
        .sum();
    block[0] != 0 && stored == Some(sum)
}

/// A .gz named otherwise (`backup.gz`) that holds a tar all the same.
fn gz_holds_tar(path: &Path) -> Result<bool> {
    let mut reader = flate2::read::MultiGzDecoder::new(BufReader::new(File::open(path)?));
    let mut block = [0u8; 512];
    // A damaged stream is told as one by whichever list is made next.
    let n = read_up_to(&mut reader, &mut block).unwrap_or(0);
    Ok(is_tar_header(&block[..n]))
}

fn list_zip(file: File, packed: u64) -> Result<Listing> {
    let mut zip = zip::ZipArchive::new(BufReader::new(file))
        .map_err(|e| bad(&format!("This ZIP archive can't be read: {e}")))?;
    let mut out = Listing::new("zip", packed);
    out.comment = String::from_utf8_lossy(zip.comment()).trim().to_string();
    for i in 0..zip.len() {
        let Ok(entry) = zip.by_index_raw(i) else {
            continue;
        };
        let name = match entry.name() {
            Ok(name) => name.into_owned(),
            Err(_) => continue,
        };
        let modified_ms = entry.last_modified().and_then(|t| {
            civil_ms(
                i64::from(t.year()),
                u32::from(t.month()),
                u32::from(t.day()),
                u32::from(t.hour()),
                u32::from(t.minute()),
                u32::from(t.second()),
            )
        });
        out.push(Entry {
            dir: entry.is_dir(),
            size: i64::try_from(entry.size()).unwrap_or(-1),
            compressed: i64::try_from(entry.compressed_size()).unwrap_or(-1),
            modified_ms,
            encrypted: entry.encrypted(),
            name,
        });
    }
    Ok(out)
}

/// A calendar time as milliseconds since 1970 (the archive's clock: no time zone is stored).
fn civil_ms(year: i64, month: u32, day: u32, hour: u32, minute: u32, second: u32) -> Option<i64> {
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }
    // Days from the civil date (Howard Hinnant's algorithm).
    let y = if month <= 2 { year - 1 } else { year };
    let era = y.div_euclid(400);
    let yoe = y.rem_euclid(400);
    let mp = (i64::from(month) + 9) % 12;
    let doy = (153 * mp + 2) / 5 + i64::from(day) - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe - 719_468;
    Some(
        (days * 86_400 + i64::from(hour) * 3600 + i64::from(minute) * 60 + i64::from(second))
            * 1000,
    )
}

fn list_tar(reader: impl Read, format: &str, packed: u64) -> Result<Listing> {
    let mut out = Listing::new(format, packed);
    let mut archive = tar::Archive::new(reader);
    let entries = archive
        .entries()
        .map_err(|e| bad(&format!("This archive can't be read: {e}")))?;
    for entry in entries {
        let entry = match entry {
            Ok(entry) => entry,
            // What was read so far is still worth showing (a download cut short).
            Err(e) if !out.entries.is_empty() => {
                out.comment = format!("The archive ends early or is damaged: {e}");
                break;
            }
            // A compressed file that isn't a tar inside (a lone .bz2 or .xz).
            Err(_) if format != "tar" => return Ok(single(format, packed)),
            Err(e) => return Err(bad(&format!("This archive can't be read: {e}"))),
        };
        let header = entry.header();
        let kind = header.entry_type();
        if kind.is_pax_global_extensions() || kind.is_pax_local_extensions() {
            continue;
        }
        let name = entry
            .path()
            .map(|p| p.to_string_lossy().replace('\\', "/"))
            .unwrap_or_default();
        if name.is_empty() {
            continue;
        }
        out.push(Entry {
            name,
            dir: kind.is_dir(),
            size: i64::try_from(entry.size()).unwrap_or(-1),
            compressed: -1,
            modified_ms: header
                .mtime()
                .ok()
                .and_then(|s| i64::try_from(s).ok())
                .map(|s| s * 1000),
            encrypted: false,
        });
    }
    if out.entries.is_empty() && format != "tar" {
        return Ok(single(format, packed));
    }
    Ok(out)
}

/// One compressed file that isn't a tar: there is nothing to list but the fact.
fn single(format: &str, packed: u64) -> Listing {
    let mut out = Listing::new(format.trim_start_matches("tar."), packed);
    out.comment = "One compressed file, not an archive of several.".into();
    out
}

/// A lone .gz: its one file, named in the header or after the archive, sized by its trailer.
fn list_gz(path: &Path, lower_name: &str, packed: u64) -> Result<Listing> {
    let mut file = File::open(path)?;
    let mut out = Listing::new("gz", packed);
    let mut header = vec![0u8; 4096.min(usize::try_from(packed).unwrap_or(4096))];
    let n = read_up_to(&mut file, &mut header)?;
    let header = &header[..n];
    let mut name = None;
    let mut modified_ms = None;
    if header.len() >= 10 {
        let flags = header[3];
        let mtime = u32::from_le_bytes([header[4], header[5], header[6], header[7]]);
        if mtime != 0 {
            modified_ms = Some(i64::from(mtime) * 1000);
        }
        let mut at = 10;
        if flags & 0x04 != 0 && header.len() >= at + 2 {
            at += 2 + usize::from(u16::from_le_bytes([header[at], header[at + 1]]));
        }
        if flags & 0x08 != 0 && at < header.len() {
            let end = header[at..].iter().position(|b| *b == 0).map(|i| at + i);
            if let Some(end) = end {
                // The header's name is Latin-1.
                name = Some(
                    header[at..end]
                        .iter()
                        .map(|b| char::from(*b))
                        .collect::<String>(),
                );
            }
        }
    }
    let name = name.filter(|n| !n.is_empty()).unwrap_or_else(|| {
        let shown = path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        if lower_name.ends_with(".gz") {
            shown[..shown.len() - 3].to_string()
        } else {
            shown
        }
    });
    // The last four bytes: the unpacked size, modulo 4 GB.
    let mut size = -1;
    if packed >= 18 {
        file.seek(SeekFrom::End(-4))?;
        let mut tail = [0u8; 4];
        file.read_exact(&mut tail)?;
        size = i64::from(u32::from_le_bytes(tail));
    }
    out.push(Entry {
        name,
        dir: false,
        size,
        compressed: i64::try_from(packed).unwrap_or(-1),
        modified_ms,
        encrypted: false,
    });
    if packed > u64::from(u32::MAX) {
        out.comment = "The size is the archive's own count, which wraps at 4 GB.".into();
    }
    Ok(out)
}

fn list_7z(path: &Path, packed: u64) -> Result<Listing> {
    let archive = sevenz_rust2::Archive::open(path).map_err(|e| {
        let text = e.to_string();
        if text.to_lowercase().contains("password") {
            bad("This 7z archive's list of files is encrypted: it can't be shown without the password.")
        } else {
            bad(&format!("This 7z archive can't be read: {text}"))
        }
    })?;
    let mut out = Listing::new("7z", packed);
    for f in &archive.files {
        if f.is_anti_item {
            continue;
        }
        // 100 ns steps since 1601 → milliseconds since 1970.
        let modified_ms = f.has_last_modified_date.then(|| {
            let ticks: u64 = f.last_modified_date.into();
            i64::try_from(ticks / 10_000).unwrap_or(0) - 11_644_473_600_000
        });
        out.push(Entry {
            name: f.name.replace('\\', "/"),
            dir: f.is_directory,
            size: i64::try_from(f.size).unwrap_or(-1),
            // Files packed together (a solid archive) have no size of their own.
            compressed: if f.compressed_size > 0 || f.size == 0 {
                i64::try_from(f.compressed_size).unwrap_or(-1)
            } else {
                -1
            },
            modified_ms,
            encrypted: false,
        });
    }
    if archive.is_solid {
        out.comment = "Solid: the files are packed together.".into();
    }
    Ok(out)
}

/// A RAR 5 number: seven bits a byte, the low ones first, the top bit says another follows.
fn vint(data: &[u8], at: &mut usize) -> Option<u64> {
    let mut value = 0u64;
    for shift in (0..70).step_by(7) {
        let byte = *data.get(*at)?;
        *at += 1;
        if shift < 64 {
            value |= u64::from(byte & 0x7F) << shift;
        }
        if byte & 0x80 == 0 {
            return Some(value);
        }
    }
    None
}

const RAR_ENCRYPTED: &str =
    "This RAR archive's list of files is encrypted: it can't be shown without the password.";
/// A header larger than this isn't one (2 MB is RAR's own limit).
const RAR_MAX_HEADER: u64 = 2 << 20;

fn list_rar<R: Read + Seek>(reader: &mut R, packed: u64) -> Result<Listing> {
    let mut sig = [0u8; 8];
    let n = read_up_to(reader, &mut sig)?;
    if n >= 8 && sig == *b"Rar!\x1A\x07\x01\x00" {
        return list_rar5(reader, packed);
    }
    if n >= 7 && sig[..7] == *b"Rar!\x1A\x07\x00" {
        reader.seek(SeekFrom::Start(7))?;
        return list_rar4(reader, packed);
    }
    Err(bad("This RAR archive can't be read (an unknown version)."))
}

fn list_rar5<R: Read + Seek>(reader: &mut R, packed: u64) -> Result<Listing> {
    let mut out = Listing::new("rar", packed);
    let mut pos = 8u64;
    loop {
        reader.seek(SeekFrom::Start(pos))?;
        // CRC (4), then the header's size as a number of at most 3 bytes.
        let mut start = [0u8; 7];
        let n = read_up_to(reader, &mut start)?;
        if n < 6 {
            break;
        }
        let mut at = 4;
        let Some(header_size) = vint(&start[..n], &mut at) else {
            break;
        };
        if header_size == 0 || header_size > RAR_MAX_HEADER {
            break;
        }
        let header_start = pos + at as u64;
        reader.seek(SeekFrom::Start(header_start))?;
        let mut header = vec![0u8; header_size as usize];
        if read_up_to(reader, &mut header)? < header.len() {
            break;
        }
        let mut at = 0;
        let (Some(kind), Some(flags)) = (vint(&header, &mut at), vint(&header, &mut at)) else {
            break;
        };
        let extra_size = if flags & 1 != 0 {
            vint(&header, &mut at)
        } else {
            Some(0)
        };
        let data_size = if flags & 2 != 0 {
            vint(&header, &mut at)
        } else {
            Some(0)
        };
        let (Some(extra_size), Some(data_size)) = (extra_size, data_size) else {
            break;
        };
        match kind {
            // The headers after this one are encrypted.
            4 => return Err(bad(RAR_ENCRYPTED)),
            5 => break,
            2 => {
                if let Some(entry) = rar5_file(&header, at, extra_size, data_size) {
                    out.push(entry);
                }
            }
            _ => {}
        }
        let Some(next) = header_start
            .checked_add(header_size)
            .and_then(|p| p.checked_add(data_size))
        else {
            break;
        };
        if next <= pos || next >= packed {
            break;
        }
        pos = next;
    }
    Ok(out)
}

fn rar5_file(header: &[u8], mut at: usize, extra_size: u64, data_size: u64) -> Option<Entry> {
    let file_flags = vint(header, &mut at)?;
    let unpacked = vint(header, &mut at)?;
    let _attributes = vint(header, &mut at)?;
    let mut modified_ms = None;
    if file_flags & 2 != 0 {
        let bytes = header.get(at..at + 4)?;
        modified_ms =
            Some(i64::from(u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]])) * 1000);
        at += 4;
    }
    if file_flags & 4 != 0 {
        at += 4;
    }
    let _compression = vint(header, &mut at)?;
    let _host = vint(header, &mut at)?;
    let name_len = usize::try_from(vint(header, &mut at)?).ok()?;
    let name = String::from_utf8_lossy(header.get(at..at.checked_add(name_len)?)?).into_owned();
    // The extra area ends the header: records of (size, type, data); type 1 is encryption.
    let mut encrypted = false;
    let extra_start = header
        .len()
        .checked_sub(usize::try_from(extra_size).ok()?)?;
    let mut x = extra_start;
    while x < header.len() {
        let Some(size) = vint(header, &mut x) else {
            break;
        };
        let record_end = x.checked_add(usize::try_from(size).ok()?)?;
        let mut t = x;
        if vint(header, &mut t) == Some(1) {
            encrypted = true;
        }
        if record_end <= x {
            break;
        }
        x = record_end;
    }
    Some(Entry {
        name,
        dir: file_flags & 1 != 0,
        size: if file_flags & 8 != 0 {
            -1
        } else {
            i64::try_from(unpacked).unwrap_or(-1)
        },
        compressed: i64::try_from(data_size).unwrap_or(-1),
        modified_ms,
        encrypted,
    })
}

fn list_rar4<R: Read + Seek>(reader: &mut R, packed: u64) -> Result<Listing> {
    let mut out = Listing::new("rar", packed);
    let mut pos = 7u64;
    loop {
        reader.seek(SeekFrom::Start(pos))?;
        let mut base = [0u8; 7];
        if read_up_to(reader, &mut base)? < 7 {
            break;
        }
        let kind = base[2];
        let flags = u16::from_le_bytes([base[3], base[4]]);
        let head_size = u64::from(u16::from_le_bytes([base[5], base[6]]));
        if head_size < 7 {
            break;
        }
        let mut rest = vec![0u8; (head_size - 7) as usize];
        if read_up_to(reader, &mut rest)? < rest.len() {
            break;
        }
        let u32_at = |i: usize| -> Option<u32> {
            let b = rest.get(i..i + 4)?;
            Some(u32::from_le_bytes([b[0], b[1], b[2], b[3]]))
        };
        let mut data_size = 0u64;
        match kind {
            // The archive's own header: 0x80 says every header after it is encrypted.
            0x73 if flags & 0x0080 != 0 => return Err(bad(RAR_ENCRYPTED)),
            0x7B => break,
            0x74 => {
                let (Some(pack), Some(unpacked), Some(time)) = (u32_at(0), u32_at(4), u32_at(13))
                else {
                    break;
                };
                let name_size = rest
                    .get(19..21)
                    .map(|b| usize::from(u16::from_le_bytes([b[0], b[1]])));
                let Some(name_size) = name_size else { break };
                let mut pack = u64::from(pack);
                let mut unpacked = u64::from(unpacked);
                let mut name_at = 25;
                if flags & 0x100 != 0 {
                    let (Some(high_pack), Some(high_unpacked)) = (u32_at(25), u32_at(29)) else {
                        break;
                    };
                    pack |= u64::from(high_pack) << 32;
                    unpacked |= u64::from(high_unpacked) << 32;
                    name_at = 33;
                }
                data_size = pack;
                if let Some(raw) = rest.get(name_at..name_at + name_size) {
                    // With 0x200 the name is "plain\0packed Unicode": the plain part is shown.
                    let plain = raw.split(|b| *b == 0).next().unwrap_or(raw);
                    out.push(Entry {
                        name: String::from_utf8_lossy(plain).replace('\\', "/"),
                        dir: flags & 0xE0 == 0xE0,
                        size: i64::try_from(unpacked).unwrap_or(-1),
                        compressed: i64::try_from(pack).unwrap_or(-1),
                        modified_ms: dos_ms(time),
                        encrypted: flags & 0x04 != 0,
                    });
                }
            }
            // Any other block that says data follows it.
            _ if flags & 0x8000 != 0 => data_size = u64::from(u32_at(0).unwrap_or(0)),
            _ => {}
        }
        let Some(next) = pos
            .checked_add(head_size)
            .and_then(|p| p.checked_add(data_size))
        else {
            break;
        };
        if next <= pos || next >= packed {
            break;
        }
        pos = next;
    }
    Ok(out)
}

/// An MS-DOS date and time (what ZIP and old RAR store) as milliseconds since 1970.
fn dos_ms(value: u32) -> Option<i64> {
    let date = value >> 16;
    let time = value & 0xFFFF;
    civil_ms(
        i64::from((date >> 9) & 0x7F) + 1980,
        (date >> 5) & 0x0F,
        date & 0x1F,
        (time >> 11) & 0x1F,
        (time >> 5) & 0x3F,
        (time & 0x1F) * 2,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Cursor, Write};

    fn temp(name: &str, bytes: &[u8]) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("ide-archives-{}", std::process::id()));
        std::fs::create_dir_all(&dir).expect("temp dir");
        let path = dir.join(name);
        std::fs::write(&path, bytes).expect("write");
        path
    }

    fn tar_bytes() -> Vec<u8> {
        let mut builder = tar::Builder::new(Vec::new());
        for (name, body) in [("docs/readme.md", "hello"), ("src/main.rs", "fn main() {}")] {
            let mut header = tar::Header::new_gnu();
            header.set_size(body.len() as u64);
            header.set_mode(0o644);
            header.set_mtime(1_700_000_000);
            header.set_cksum();
            builder
                .append_data(&mut header, name, body.as_bytes())
                .expect("append");
        }
        builder.into_inner().expect("tar")
    }

    #[test]
    fn lists_a_tar_and_a_tar_gz() {
        let tar = tar_bytes();
        let plain = list(&temp("a.tar", &tar)).expect("tar");
        assert_eq!(plain.format, "tar");
        assert_eq!(plain.files, 2);
        assert_eq!(plain.entries[0].name, "docs/readme.md");
        assert_eq!(plain.entries[0].size, 5);
        assert_eq!(plain.entries[0].modified_ms, Some(1_700_000_000_000));
        assert_eq!(plain.unpacked, 17);

        let mut gz = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
        gz.write_all(&tar).expect("gz");
        let gz = gz.finish().expect("gz");
        // Told by what is inside, whatever the name.
        for name in ["a.tgz", "a.tar.gz", "backup.gz"] {
            let listing = list(&temp(name, &gz)).expect("tar.gz");
            assert_eq!(listing.format, "tar.gz");
            assert_eq!(listing.files, 2);
            assert_eq!(listing.entries[1].compressed, -1);
        }
    }

    #[test]
    fn lists_a_lone_gz_with_its_size() {
        let mut gz = flate2::GzBuilder::new()
            .filename("notes.txt")
            .mtime(1_600_000_000)
            .write(Vec::new(), flate2::Compression::default());
        gz.write_all(b"twelve bytes").expect("gz");
        let gz = gz.finish().expect("gz");
        let listing = list(&temp("whatever.gz", &gz)).expect("gz");
        assert_eq!(listing.format, "gz");
        assert_eq!(listing.entries.len(), 1);
        assert_eq!(listing.entries[0].name, "notes.txt");
        assert_eq!(listing.entries[0].size, 12);
        assert_eq!(listing.entries[0].modified_ms, Some(1_600_000_000_000));
    }

    #[test]
    fn says_what_it_cannot_read() {
        assert!(list(&temp("text.zip", b"not an archive at all")).is_err());
        assert!(list(&temp("plain.bin", &[0u8; 2048])).is_err());
    }

    fn put_vint(out: &mut Vec<u8>, mut value: u64) {
        loop {
            let byte = (value & 0x7F) as u8;
            value >>= 7;
            if value == 0 {
                out.push(byte);
                return;
            }
            out.push(byte | 0x80);
        }
    }

    /// One RAR 5 block: CRC (not checked), size, then the header; `data` follows it.
    fn rar5_block(header: &[u8], data: &[u8]) -> Vec<u8> {
        let mut out = vec![0, 0, 0, 0];
        put_vint(&mut out, header.len() as u64);
        out.extend_from_slice(header);
        out.extend_from_slice(data);
        out
    }

    fn rar5_file_header(name: &str, unpacked: u64, data_len: u64, dir: bool) -> Vec<u8> {
        let mut h = Vec::new();
        put_vint(&mut h, 2); // a file
        put_vint(&mut h, 2); // data follows
        put_vint(&mut h, data_len);
        put_vint(&mut h, if dir { 1 | 2 } else { 2 }); // a time is stored
        put_vint(&mut h, unpacked);
        put_vint(&mut h, 0x20);
        h.extend_from_slice(&1_650_000_000u32.to_le_bytes());
        put_vint(&mut h, 0);
        put_vint(&mut h, 0);
        put_vint(&mut h, name.len() as u64);
        h.extend_from_slice(name.as_bytes());
        h
    }

    #[test]
    fn lists_a_rar5_archive() {
        let mut bytes = b"Rar!\x1A\x07\x01\x00".to_vec();
        bytes.extend(rar5_block(&[1, 0, 0], &[])); // the archive's header
        bytes.extend(rar5_block(&rar5_file_header("dir", 0, 0, true), &[]));
        bytes.extend(rar5_block(
            &rar5_file_header("dir/a long name.txt", 300, 5, false),
            b"12345",
        ));
        bytes.extend(rar5_block(
            &rar5_file_header("b.bin", 70_000, 3, false),
            b"abc",
        ));
        bytes.extend(rar5_block(&[5, 0, 0], &[])); // the end
        let listing = list_rar(&mut Cursor::new(&bytes), bytes.len() as u64).expect("rar");
        assert_eq!(listing.files, 2);
        assert_eq!(listing.entries.len(), 3);
        assert!(listing.entries[0].dir);
        assert_eq!(listing.entries[1].name, "dir/a long name.txt");
        assert_eq!(listing.entries[1].size, 300);
        assert_eq!(listing.entries[1].compressed, 5);
        assert_eq!(listing.entries[1].modified_ms, Some(1_650_000_000_000));
        assert_eq!(listing.entries[2].size, 70_000);
        assert_eq!(listing.unpacked, 70_300);
    }

    #[test]
    fn a_rar5_with_encrypted_headers_says_so() {
        let mut bytes = b"Rar!\x1A\x07\x01\x00".to_vec();
        bytes.extend(rar5_block(&[4, 0, 0, 0], &[]));
        bytes.extend([0u8; 64]);
        let err = list_rar(&mut Cursor::new(&bytes), bytes.len() as u64).expect_err("encrypted");
        assert!(err.to_string().contains("encrypted"));
    }

    fn rar4_file(name: &str, pack: &[u8], unpacked: u32, flags: u16) -> Vec<u8> {
        let head_size = (7 + 25 + name.len()) as u16;
        let mut b = vec![0, 0, 0x74];
        b.extend((flags | 0x8000).to_le_bytes());
        b.extend(head_size.to_le_bytes());
        b.extend((pack.len() as u32).to_le_bytes());
        b.extend(unpacked.to_le_bytes());
        b.push(2); // host
        b.extend([0u8; 4]); // crc
                            // 2024-03-05 10:20:30
        let date: u32 = ((2024 - 1980) << 9) | (3 << 5) | 5;
        let time: u32 = (10 << 11) | (20 << 5) | 15;
        b.extend(((date << 16) | time).to_le_bytes());
        b.push(29);
        b.push(0x33);
        b.extend((name.len() as u16).to_le_bytes());
        b.extend(0x20u32.to_le_bytes());
        b.extend(name.as_bytes());
        b.extend(pack);
        b
    }

    #[test]
    fn lists_a_rar4_archive() {
        let mut bytes = b"Rar!\x1A\x07\x00".to_vec();
        bytes.extend([0, 0, 0x73, 0, 0, 13, 0, 0, 0, 0, 0, 0, 0]); // the archive's header
        bytes.extend(rar4_file("one.txt", b"abcd", 40, 0));
        bytes.extend(rar4_file("sub\\two.txt", b"xy", 9, 0x04));
        bytes.extend(rar4_file("sub", b"", 0, 0xE0));
        bytes.extend([0, 0, 0x7B, 0, 0x40, 7, 0]);
        let listing = list_rar(&mut Cursor::new(&bytes), bytes.len() as u64).expect("rar");
        assert_eq!(listing.entries.len(), 3);
        assert_eq!(listing.entries[0].name, "one.txt");
        assert_eq!(listing.entries[0].size, 40);
        assert_eq!(listing.entries[0].compressed, 4);
        assert_eq!(
            listing.entries[0].modified_ms,
            civil_ms(2024, 3, 5, 10, 20, 30)
        );
        assert_eq!(listing.entries[1].name, "sub/two.txt");
        assert!(listing.entries[1].encrypted);
        assert!(listing.entries[2].dir);
        assert_eq!(listing.files, 2);
    }

    #[test]
    fn civil_dates() {
        assert_eq!(civil_ms(1970, 1, 1, 0, 0, 0), Some(0));
        assert_eq!(civil_ms(2000, 3, 1, 0, 0, 0), Some(951_868_800_000));
        assert_eq!(civil_ms(2024, 13, 1, 0, 0, 0), None);
    }
}
