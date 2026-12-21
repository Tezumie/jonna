//! A recording as a file (D502), for dictation through a program of the person's own: 16 kHz
//! mono samples written as a 16-bit WAV into `<data>/speech/recordings/`, removed once the
//! program has read it.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::{Duration, SystemTime};

use crate::error::{Error, Result};

use super::decode::SAMPLE_RATE;

/// A file a run left behind (the IDE closed mid-way) goes the next time one is saved.
const STALE: Duration = Duration::from_secs(60 * 60);

fn folder(data: &Path) -> PathBuf {
    data.join("speech").join("recordings")
}

/// The samples as a WAV file's bytes (PCM, 16 bit, mono).
pub fn wav(samples: &[f32]) -> Vec<u8> {
    let data_len = (samples.len() * 2) as u32;
    let rate = SAMPLE_RATE as u32;
    let mut out = Vec::with_capacity(44 + samples.len() * 2);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(36 + data_len).to_le_bytes());
    out.extend_from_slice(b"WAVEfmt ");
    out.extend_from_slice(&16u32.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes()); // PCM
    out.extend_from_slice(&1u16.to_le_bytes()); // one channel
    out.extend_from_slice(&rate.to_le_bytes());
    out.extend_from_slice(&(rate * 2).to_le_bytes()); // bytes a second
    out.extend_from_slice(&2u16.to_le_bytes()); // bytes a sample
    out.extend_from_slice(&16u16.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data_len.to_le_bytes());
    for s in samples {
        let v = (s.clamp(-1.0, 1.0) * f32::from(i16::MAX)).round() as i16;
        out.extend_from_slice(&v.to_le_bytes());
    }
    out
}

/// Writes the recording; its path. Files older than an hour are cleared on the way.
pub fn save(data: &Path, samples: &[f32]) -> Result<PathBuf> {
    static NEXT: AtomicU32 = AtomicU32::new(0);
    if samples.is_empty() {
        return Err(Error::Invalid("no audio was recorded".into()));
    }
    let dir = folder(data);
    std::fs::create_dir_all(&dir)?;
    if let Ok(entries) = std::fs::read_dir(&dir) {
        for entry in entries.flatten() {
            let old = entry
                .metadata()
                .and_then(|m| m.modified())
                .ok()
                .and_then(|at| SystemTime::now().duration_since(at).ok())
                .is_some_and(|age| age > STALE);
            if old {
                let _ = std::fs::remove_file(entry.path());
            }
        }
    }
    let stamp = SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or_default();
    let path = dir.join(format!(
        "recording-{stamp}-{}.wav",
        NEXT.fetch_add(1, Ordering::Relaxed)
    ));
    crate::store::atomic_write(&path, &wav(samples))?;
    Ok(path)
}

/// Removes a file `save` wrote; false for anything else (only that folder's own files go).
pub fn remove(data: &Path, path: &Path) -> bool {
    let inside = path.parent() == Some(folder(data).as_path())
        && path.extension().is_some_and(|e| e == "wav")
        && path
            .file_name()
            .and_then(|n| n.to_str())
            .is_some_and(|n| n.starts_with("recording-"));
    inside && std::fs::remove_file(path).is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_recording_is_a_wav_file_that_only_its_own_folder_gives_up() {
        let dir = std::env::temp_dir().join(format!("ide-speech-recording-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let path = save(&dir, &[0.0, 1.0, -1.0, 2.0]).unwrap();
        let bytes = std::fs::read(&path).unwrap();
        assert_eq!(&bytes[..4], b"RIFF");
        assert_eq!(&bytes[8..16], b"WAVEfmt ");
        assert_eq!(bytes.len(), 44 + 8);
        assert_eq!(
            u32::from_le_bytes(bytes[24..28].try_into().unwrap()),
            16_000
        );
        // Full scale, and what is past it held there.
        assert_eq!(i16::from_le_bytes([bytes[46], bytes[47]]), i16::MAX);
        assert_eq!(i16::from_le_bytes([bytes[50], bytes[51]]), i16::MAX);

        let other = dir.join("speech").join("keep.wav");
        std::fs::write(&other, b"x").unwrap();
        assert!(!remove(&dir, &other));
        assert!(other.exists());
        assert!(remove(&dir, &path));
        assert!(!path.exists());
        assert!(save(&dir, &[]).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
