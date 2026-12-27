// SPDX-License-Identifier: MIT
use super::{Checked, Dependency, StageError, input, plan::Package};
use flate2::bufread::GzDecoder;
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    fs::{self, File},
    io::{self, BufRead, BufReader, Read},
    path::Path,
};
use tar::{Archive, EntryType};

struct Hashed {
    file: io::Take<File>,
    digest: Sha256,
}

impl Read for Hashed {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let n = self.file.read(buf)?;
        self.digest.update(&buf[..n]);
        Ok(n)
    }
}

// Hash precisely the bytes fed to the decoder. No reopening an archive
// between checking its digest and extraction. Nothing staged is run here.
pub(super) fn verify(
    source: &Path,
    asset: &Dependency,
    read: impl FnOnce(&mut dyn Read) -> Checked<()>,
) -> Checked<()> {
    let file = input(&source.join(&asset.file))?;
    let mut stream = Hashed {
        file: file.take(asset.bytes + 1),
        digest: Sha256::new(),
    };
    read(&mut stream)?;
    if stream.file.limit() != 1 || format!("{:x}", stream.digest.finalize()) != asset.sha256 {
        return Err(format!("Incorrect component size or SHA-256: {}", asset.file).into());
    }
    Ok(())
}

// Node tar emits local PAX records for long and non-ASCII names. Read
// these in raw mode to bound their size before the tar reader allocates.
fn pax<R: Read>(entry: &mut tar::Entry<'_, R>) -> Checked<(String, Option<u64>)> {
    let mut path = None;
    let mut size = None;
    for field in entry.pax_extensions()?.ok_or("Missing PAX metadata")? {
        let field = field?;
        match field.key()? {
            "path" if path.is_none() => path = Some(field.value()?.to_owned()),
            "size" if size.is_none() => size = Some(field.value()?.parse()?),
            "linkpath" if field.value_bytes().is_empty() => {}
            _ => return Err("Unexpected PAX metadata".into()),
        }
    }
    Ok((path.ok_or("Missing PAX path")?, size))
}

// io::copy cannot say which side failed. Retrying a download cannot fix
// a full destination, including when a file was only partially written.
pub(super) fn copy_contents(
    mut source: impl Read,
    mut target: impl io::Write,
    read_error: fn(io::Error) -> Box<dyn std::error::Error>,
) -> Checked<u64> {
    let mut buffer = [0; 16 * 1024];
    let mut total = 0;
    loop {
        let n = match source.read(&mut buffer) {
            Ok(0) => return Ok(total),
            Ok(n) => n,
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(read_error(e)),
        };
        target
            .write_all(&buffer[..n])
            .map_err(|_| StageError::Write)?;
        total += n as u64;
    }
}

// A previous installation is usable only if every byte copied to the new
// version matches the *incoming signed* file list. No links or cache mirrors.
pub(super) fn reuse(
    from: &Path,
    package: Package<'_>,
    output: Option<&Path>,
    files: &mut Vec<String>,
) -> Checked<()> {
    use StageError::{NeedArchive, Write};
    super::directory(from).map_err(|_| NeedArchive)?;
    if package.files.len() != package.digests.len() {
        return Err(NeedArchive.into());
    }
    let mut parents = HashSet::new();
    for (name, size) in package.files {
        let path = Path::new(name);
        for parent in path.ancestors().skip(1) {
            if !parents.insert(parent) {
                break;
            }
            super::directory(&from.join(parent)).map_err(|_| NeedArchive)?;
        }
        let bytes = size.ok_or(NeedArchive)?;
        let mut source = Hashed {
            file: input(&from.join(name))
                .map_err(|_| NeedArchive)?
                .take(bytes + 1),
            digest: Sha256::new(),
        };
        let copied = if let Some(output) = output {
            let path = output.join(name);
            fs::create_dir_all(path.parent().ok_or(Write)?).map_err(|_| Write)?;
            let dest = File::create_new(path).map_err(|_| Write)?;
            copy_contents(&mut source, dest, |_| NeedArchive.into())?
        } else {
            io::copy(&mut source, &mut io::sink()).map_err(|_| NeedArchive)?
        };
        if copied != bytes || format!("{:x}", source.digest.finalize()) != package.digests[name] {
            return Err(NeedArchive.into());
        }
        files.push(name.to_owned());
    }
    Ok(())
}

pub(super) fn unpack(
    source: &Path,
    mut package: Package<'_>,
    output: &Path,
    files: &mut Vec<String>,
) -> Checked<()> {
    verify(source, &package.asset, |stream| {
        let mut gzip = GzDecoder::new(BufReader::with_capacity(64 * 1024, stream));
        let mut archive = Archive::new(&mut gzip);
        let mut dirs = HashSet::new();
        let mut parents = HashSet::new();
        let mut pending = None;
        let mut metadata = 0;
        for item in archive.entries()?.raw(true) {
            let mut entry = item?;
            let kind = entry.header().entry_type();
            let bytes = entry.size();
            if kind.is_pax_local_extensions() {
                if pending.is_some() || bytes > 128 * 1024 {
                    return Err("Invalid PAX entry".into());
                }
                metadata += bytes;
                if metadata > 32 * 1024 * 1024 {
                    return Err("Too much PAX metadata".into());
                }
                pending = Some(pax(&mut entry)?);
                continue;
            }
            let name = if let Some((path, length)) = pending.take() {
                if length.is_some_and(|n| n != bytes) {
                    return Err("Conflicting entry sizes".into());
                }
                path
            } else {
                String::from_utf8(entry.path_bytes().into_owned())?
            };
            // Never use tar::unpack or apply ownership, timestamps or modes.
            // Only previously validated manifest paths may produce files.
            if entry.link_name_bytes().is_some() {
                return Err("Unexpected component link".into());
            }
            if kind == EntryType::Directory {
                let prefix = format!("{}/", name.strip_suffix('/').unwrap_or(&name));
                if bytes != 0
                    || dirs.len() >= 100_000
                    || !package
                        .files
                        .range(prefix.as_str()..)
                        .next()
                        .is_some_and(|(p, _)| p.starts_with(&prefix))
                    || !dirs.insert(prefix)
                {
                    return Err("Unexpected component directory".into());
                }
                continue;
            }
            if kind != EntryType::Regular
                || package.files.get_mut(name.as_str()).and_then(Option::take) != Some(bytes)
            {
                return Err("Unexpected, duplicate or invalid component entry".into());
            }
            let path = output.join(&name);
            let parent = path.parent().ok_or("Missing output directory")?;
            if !parents.contains(parent) {
                fs::create_dir_all(parent).map_err(|_| StageError::Write)?;
                parents.insert(parent.to_owned());
            }
            let file = File::create_new(&path).map_err(|_| StageError::Write)?;
            if copy_contents(&mut entry, file, Into::into)? != bytes {
                return Err("Incomplete component file".into());
            }
            files.push(name);
        }
        if pending.is_some() || package.files.values().any(Option::is_some) {
            return Err("Incomplete component archive".into());
        }
        // tar consumed the first zero block. Check remaining padding and
        // force validation of the gzip trailer, rejecting concatenated data.
        let mut padding = Vec::new();
        (&mut gzip)
            .take(1024 * 1024 + 1)
            .read_to_end(&mut padding)?;
        if padding.is_empty()
            || padding.len() % 512 != 0
            || padding.iter().any(|b| *b != 0)
            || !gzip.into_inner().fill_buf()?.is_empty()
        {
            return Err("Invalid component archive trailer".into());
        }
        Ok(())
    })
}
