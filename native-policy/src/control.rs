//! Bounded host-to-child framing. Successful delivery is not a render acknowledgement.
use crate::MAX_HTML_BYTES;
use std::{
    io::{Read, Write},
    os::unix::net::UnixStream,
    time::{Duration, Instant},
};

const WRITE_WINDOW: Duration = Duration::from_millis(100);

pub(crate) fn validate(bytes: &[u8]) -> Result<(), String> {
    if bytes.is_empty() {
        return Err("Preview control frame is empty".into());
    }
    if bytes.len() > MAX_HTML_BYTES {
        return Err("Preview control frame exceeds 4 MiB".into());
    }
    Ok(())
}

pub(crate) struct Writer {
    stream: UnixStream,
    retired: bool,
}
impl Writer {
    pub(crate) fn new(stream: UnixStream) -> Result<Self, String> {
        stream
            .set_nonblocking(true)
            .map_err(|error| error.to_string())?;
        Ok(Self {
            stream,
            retired: false,
        })
    }
    pub(crate) fn send(&mut self, bytes: &[u8]) -> Result<(), String> {
        if self.retired {
            return Err("Preview control stream needs confirmed cleanup".into());
        }
        // Rejected input has not entered the stream and does not retire it.
        validate(bytes)?;
        let deadline = Instant::now() + WRITE_WINDOW;
        let header = (bytes.len() as u32).to_be_bytes();
        for mut remaining in [header.as_slice(), bytes] {
            while !remaining.is_empty() {
                if Instant::now() >= deadline {
                    return self.uncertain();
                }
                match self.stream.write(remaining) {
                    Ok(0) => return self.uncertain(),
                    Ok(count) => remaining = &remaining[count..],
                    Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
                    Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                        std::thread::sleep(Duration::from_millis(1));
                    }
                    Err(_) => return self.uncertain(),
                }
            }
        }
        Ok(())
    }
    /// Native control receipt only. This never grants authority or proves that
    /// authored JavaScript rendered successfully. Unknown/partial receipts retire.
    pub(crate) fn wait_applied(&mut self, sequence: u64, window: Duration) -> Result<(), String> {
        if self.retired {
            return Err("Preview control stream needs confirmed cleanup".into());
        }
        if sequence == 0 || window.is_zero() || window > Duration::from_secs(3) {
            return Err("Invalid preview receipt deadline".into());
        }
        let deadline = Instant::now() + window;
        let mut receipt = [0u8; 8];
        let mut offset = 0;
        while offset < receipt.len() {
            if Instant::now() >= deadline {
                return self.uncertain();
            }
            match self.stream.read(&mut receipt[offset..]) {
                Ok(0) => return self.uncertain(),
                Ok(count) => offset += count,
                Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                    std::thread::sleep(Duration::from_millis(1))
                }
                Err(_) => return self.uncertain(),
            }
        }
        if u64::from_be_bytes(receipt) != sequence {
            return self.uncertain();
        }
        Ok(())
    }
    fn uncertain(&mut self) -> Result<(), String> {
        // Never append to an unknown header/body boundary. Only a fresh stream,
        // after confirmed service cleanup, can resume delivery.
        self.retired = true;
        Err("Preview control delivery is uncertain; stop before restarting".into())
    }
}
