// Direct Modbus links for the page's LocalLink (../src/local-link.js), as an
// alternative to the GbbOptimizer relay: the page hands over complete Modbus
// RTU request frames (hex, with CRC) and gets complete RTU replies back,
// whatever the transport underneath:
//
// - rtu:         a serial port (USB-RS485 adapter);
// - rtutcp:      the RTU frame as-is over TCP (transparent gateways);
// - tcp:         Modbus TCP: CRC dropped, MBAP header added; the reply is
//                turned back into an RTU frame with a fresh CRC;
// - solarmanv5:  the RTU frame wrapped in a Solarman V5 frame for a
//                Solarman/Deye Wi-Fi logger (needs the logger's serial).
//
// Framing, timeouts and retries follow gbbconnect-go's drivers
// (internal/driver/*), which match GbbConnect2. Line results follow the
// GbbDongle rules (docs/protocol.md "Error semantics"): the first failing
// line gets an Error and the lines after it are not run; a reply from
// another slave or with another function code is ignored; at least 100 ms
// after a read and 3000 ms after a write pass before the next frame.
//
// TCP targets must resolve to a local-network address (private, loopback,
// link-local, CGNAT, IPv6 ULA): Modbus has no authentication or encryption
// and this app should not speak it across the internet.

use std::io::{Read, Write};
use std::net::{IpAddr, SocketAddr, TcpStream, ToSocketAddrs, UdpSocket};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::State;

const READ_GAP: Duration = Duration::from_millis(100);
const WRITE_GAP: Duration = Duration::from_millis(3000);
const SERIAL_MIN_TIMEOUT: Duration = Duration::from_millis(1000);
const TCP_TIMEOUT: Duration = Duration::from_secs(5);
const MAX_FRAME: usize = 1024;
const MAX_LINES: usize = 50;

// ---- Modbus RTU helpers -------------------------------------------------------

pub fn crc16(data: &[u8]) -> u16 {
    let mut crc: u16 = 0xFFFF;
    for &b in data {
        crc ^= b as u16;
        for _ in 0..8 {
            crc = if crc & 1 != 0 { (crc >> 1) ^ 0xA001 } else { crc >> 1 };
        }
    }
    crc
}

pub fn append_crc(payload: &[u8]) -> Vec<u8> {
    let mut f = payload.to_vec();
    let c = crc16(payload);
    f.push(c as u8);
    f.push((c >> 8) as u8);
    f
}

pub fn crc_ok(frame: &[u8]) -> bool {
    frame.len() >= 4 && {
        let n = frame.len() - 2;
        let c = crc16(&frame[..n]);
        frame[n] == c as u8 && frame[n + 1] == (c >> 8) as u8
    }
}

fn is_write(rtu: &[u8]) -> bool {
    rtu.len() > 1 && rtu[1] >= 5 && rtu[1] != 23
}

/// Length of the reply that starts with `data`, once enough of it is known.
pub fn expected_len(data: &[u8]) -> Option<usize> {
    if data.len() < 2 {
        return None;
    }
    let f = data[1];
    if f & 0x80 != 0 {
        return Some(5);
    }
    if f >= 5 && f != 23 {
        return Some(8);
    }
    data.get(2).map(|&n| 3 + n as usize + 2)
}

/// Whether `reply` answers `request`: same slave, same function (or its
/// exception form).
fn matches(request: &[u8], reply: &[u8]) -> bool {
    reply.len() >= 2 && reply[0] == request[0] && (reply[1] & 0x7F) == request[1]
}

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02X}")).collect()
}

fn unhex(s: &str) -> Option<Vec<u8>> {
    if s.len() % 2 != 0 {
        return None;
    }
    (0..s.len()).step_by(2).map(|i| u8::from_str_radix(s.get(i..i + 2)?, 16).ok()).collect()
}

// ---- addresses ------------------------------------------------------------------

pub fn is_local_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v) => {
            let o = v.octets();
            v.is_private() || v.is_loopback() || v.is_link_local() || (o[0] == 100 && (o[1] & 0xC0) == 64)
        }
        IpAddr::V6(v) => {
            let s = v.segments();
            v.is_loopback() || (s[0] & 0xFE00) == 0xFC00 || (s[0] & 0xFFC0) == 0xFE80
        }
    }
}

fn resolve_local(host: &str, port: u16) -> Result<SocketAddr, String> {
    let host = host.trim();
    if host.is_empty() {
        return Err("address is required".into());
    }
    let addrs: Vec<SocketAddr> = (host, port).to_socket_addrs().map_err(|e| format!("resolve {host}: {e}"))?.collect();
    addrs
        .into_iter()
        .find(|a| is_local_ip(a.ip()))
        .ok_or_else(|| format!("{host} is not a local-network address; Modbus links are limited to the LAN"))
}

fn tcp_connect(addr: SocketAddr) -> Result<TcpStream, String> {
    let s = TcpStream::connect_timeout(&addr, TCP_TIMEOUT).map_err(|e| format!("connect {addr}: {e}"))?;
    let _ = s.set_nodelay(true);
    s.set_read_timeout(Some(TCP_TIMEOUT)).map_err(|e| e.to_string())?;
    s.set_write_timeout(Some(TCP_TIMEOUT)).map_err(|e| e.to_string())?;
    Ok(s)
}

fn read_some(r: &mut impl Read, buf: &mut Vec<u8>, deadline: Instant) -> Result<(), String> {
    if Instant::now() >= deadline {
        return Err("Response timeout".into());
    }
    let mut chunk = [0u8; 512];
    match r.read(&mut chunk) {
        Ok(0) => Err("connection closed by the device".into()),
        Ok(n) => {
            buf.extend_from_slice(&chunk[..n]);
            Ok(())
        }
        // Serial reads time out every 50 ms; keep waiting until the deadline.
        Err(e) if matches!(e.kind(), std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut | std::io::ErrorKind::Interrupted) => {
            if Instant::now() >= deadline { Err("Response timeout".into()) } else { Ok(()) }
        }
        Err(e) => Err(e.to_string()),
    }
}

// ---- transports -----------------------------------------------------------------

trait Exchange: Send {
    /// One request frame (RTU, with CRC) -> one matching RTU reply.
    fn exchange(&mut self, rtu: &[u8]) -> Result<Vec<u8>, String>;
}

/// Reads RTU replies off a byte stream until one answers `request`. Bytes
/// after it stay in `pending` for the next exchange (stream transports).
fn read_rtu(src: &mut impl Read, pending: &mut Vec<u8>, request: &[u8], deadline: Instant) -> Result<Vec<u8>, String> {
    loop {
        if let Some(n) = expected_len(pending) {
            if n > MAX_FRAME {
                pending.clear();
                return Err("Response too long".into());
            }
            if pending.len() >= n {
                let frame: Vec<u8> = pending.drain(..n).collect();
                if !crc_ok(&frame) {
                    pending.clear();
                    return Err("Invalid CRC in response".into());
                }
                if matches(request, &frame) {
                    return Ok(frame);
                }
                continue; // late answer or cross-talk: keep listening
            }
        }
        read_some(src, pending, deadline)?;
    }
}

struct Serial {
    port: Box<dyn serialport::SerialPort>,
    char_bits: u32,
    baud: u32,
}

impl Exchange for Serial {
    fn exchange(&mut self, rtu: &[u8]) -> Result<Vec<u8>, String> {
        // Reply length for the timeout: the register count for reads, 8 bytes for writes.
        let len = if is_write(rtu) { 8 } else if rtu.len() >= 6 { 5 + 2 * u16::from_be_bytes([rtu[4], rtu[5]]) as u64 } else { 256 };
        let transfer = Duration::from_micros(len * self.char_bits as u64 * 1_000_000 / self.baud as u64);
        let timeout = (Duration::from_millis(100) + 2 * transfer).max(SERIAL_MIN_TIMEOUT);
        let _ = self.port.clear(serialport::ClearBuffer::Input);
        self.port.write_all(rtu).map_err(|e| format!("serial write: {e}"))?;
        self.port.flush().map_err(|e| format!("serial write: {e}"))?;
        let deadline = Instant::now() + timeout;
        read_rtu(&mut self.port, &mut Vec::new(), rtu, deadline)
    }
}

struct RtuTcp {
    addr: SocketAddr,
    stream: Option<TcpStream>,
    pending: Vec<u8>,
}

impl Exchange for RtuTcp {
    fn exchange(&mut self, rtu: &[u8]) -> Result<Vec<u8>, String> {
        // One reconnect: gateways drop idle connections.
        for attempt in 0..2 {
            if self.stream.is_none() {
                self.stream = Some(tcp_connect(self.addr)?);
                self.pending.clear();
            }
            let s = self.stream.as_mut().unwrap();
            let r = s.write_all(rtu).map_err(|e| e.to_string()).and_then(|_| read_rtu(s, &mut self.pending, rtu, Instant::now() + TCP_TIMEOUT));
            match r {
                Err(e) if attempt == 0 && e != "Response timeout" && !e.starts_with("Invalid CRC") => self.stream = None,
                other => return other,
            }
        }
        unreachable!()
    }
}

/// Modbus TCP. The transaction id is written little-endian, as GbbConnect2
/// and gbbconnect-go do; devices echo it back either way.
pub fn mbap_request(txid: u16, rtu: &[u8]) -> Vec<u8> {
    let pdu = &rtu[..rtu.len() - 2]; // unit id + PDU, CRC dropped
    let mut f = Vec::with_capacity(6 + pdu.len());
    f.extend_from_slice(&txid.to_le_bytes());
    f.extend_from_slice(&[0, 0]);
    f.extend_from_slice(&(pdu.len() as u16).to_be_bytes());
    f.extend_from_slice(pdu);
    f
}

struct ModbusTcp {
    addr: SocketAddr,
    stream: Option<TcpStream>,
    txid: u16,
}

impl ModbusTcp {
    fn once(&mut self, rtu: &[u8]) -> Result<Vec<u8>, String> {
        if self.stream.is_none() {
            self.stream = Some(tcp_connect(self.addr)?);
        }
        self.txid = self.txid.wrapping_add(1);
        let txid = self.txid;
        let s = self.stream.as_mut().unwrap();
        s.write_all(&mbap_request(txid, rtu)).map_err(|e| e.to_string())?;
        let deadline = Instant::now() + TCP_TIMEOUT;
        let mut buf = Vec::new();
        loop {
            while buf.len() < 6 {
                read_some(s, &mut buf, deadline)?;
            }
            let len = u16::from_be_bytes([buf[4], buf[5]]) as usize;
            if !(2..=MAX_FRAME).contains(&len) {
                return Err("Response too short".into());
            }
            while buf.len() < 6 + len {
                read_some(s, &mut buf, deadline)?;
            }
            let frame: Vec<u8> = buf.drain(..6 + len).collect();
            let reply = append_crc(&frame[6..]);
            if u16::from_le_bytes([frame[0], frame[1]]) == txid && matches(rtu, &reply) {
                return Ok(reply);
            }
        }
    }
}

impl Exchange for ModbusTcp {
    fn exchange(&mut self, rtu: &[u8]) -> Result<Vec<u8>, String> {
        match self.once(rtu) {
            Err(e) if e != "Response timeout" => {
                self.stream = None;
                self.once(rtu)
            }
            other => other,
        }
    }
}

// Solarman V5 (Deye/Solarman Wi-Fi loggers), as in gbbconnect-go
// internal/driver/solarmanv5/frame.go.
pub fn v5_request(seq: u8, serial: u32, rtu: &[u8]) -> Vec<u8> {
    let mut f = vec![0u8; 28 + rtu.len()];
    f[0] = 0xA5;
    f[1..3].copy_from_slice(&((rtu.len() + 15) as u16).to_le_bytes());
    f[3] = 0x10;
    f[4] = 0x45;
    f[5] = seq;
    f[7..11].copy_from_slice(&serial.to_le_bytes());
    f[11] = 0x02;
    f[26..26 + rtu.len()].copy_from_slice(rtu);
    let n = f.len();
    f[n - 2] = f[1..n - 2].iter().fold(0u8, |a, &b| a.wrapping_add(b));
    f[n - 1] = 0x15;
    f
}

/// The RTU frame inside a V5 reply. Like GbbConnect2, the V5 checksum is not
/// checked (some loggers get it wrong); the RTU CRC is.
pub fn v5_reply(seq: u8, serial: u32, f: &[u8]) -> Result<Vec<u8>, String> {
    if f.len() < 5 || f.len() != u16::from_le_bytes([f[1], f[2]]) as usize + 13 {
        return Err("SolarmanV5: bad frame length".into());
    }
    if f[0] != 0xA5 || f[f.len() - 1] != 0x15 || f[3] != 0x10 || f[4] != 0x15 {
        return Err("SolarmanV5: not a response frame".into());
    }
    if f[5] != seq {
        return Err("SolarmanV5: wrong sequence number".into());
    }
    if f.len() < 12 || f[7..11] != serial.to_le_bytes() {
        return Err("SolarmanV5: wrong logger serial number".into());
    }
    if f.len() < 25 + 2 + 5 {
        return Err("SolarmanV5: no Modbus frame in the response (is the inverter connected to the logger?)".into());
    }
    Ok(f[25..f.len() - 2].to_vec())
}

struct SolarmanV5 {
    addr: SocketAddr,
    serial: u32,
    stream: Option<TcpStream>,
    seq: u8,
}

impl SolarmanV5 {
    fn read_frame(s: &mut TcpStream, deadline: Instant) -> Result<Vec<u8>, String> {
        let mut buf = Vec::new();
        while buf.len() < 3 {
            read_some(s, &mut buf, deadline)?;
        }
        let n = u16::from_le_bytes([buf[1], buf[2]]) as usize + 13;
        if n > MAX_FRAME {
            return Err("SolarmanV5: frame too long".into());
        }
        while buf.len() < n {
            read_some(s, &mut buf, deadline)?;
        }
        buf.truncate(n);
        Ok(buf)
    }

    fn once(&mut self, rtu: &[u8]) -> Result<Vec<u8>, String> {
        if self.stream.is_none() {
            self.stream = Some(tcp_connect(self.addr)?);
        }
        self.seq = self.seq.wrapping_add(1).max(1);
        let seq = self.seq;
        let s = self.stream.as_mut().unwrap();
        s.write_all(&v5_request(seq, self.serial, rtu)).map_err(|e| e.to_string())?;
        let deadline = Instant::now() + TCP_TIMEOUT;
        // Loggers also push their own frames (heartbeats, data); skip what
        // is not the answer to this sequence number.
        for _ in 0..10 {
            let f = Self::read_frame(s, deadline)?;
            if f.len() > 5 && f[4] == 0x15 && f[5] == seq {
                let reply = v5_reply(seq, self.serial, &f)?;
                if !crc_ok(&reply) {
                    return Err("Invalid CRC in response".into());
                }
                if !matches(rtu, &reply) {
                    continue;
                }
                return Ok(reply);
            }
        }
        Err("SolarmanV5: no answer with this sequence number".into())
    }
}

impl Exchange for SolarmanV5 {
    fn exchange(&mut self, rtu: &[u8]) -> Result<Vec<u8>, String> {
        match self.once(rtu) {
            Err(e) if e != "Response timeout" && !e.starts_with("SolarmanV5: no Modbus") => {
                self.stream = None;
                self.once(rtu)
            }
            other => other,
        }
    }
}

// ---- session + commands ---------------------------------------------------------

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum LocalArgs {
    #[serde(rename = "rtu", rename_all = "camelCase")]
    Rtu { device: String, baud: u32, parity: String, stop_bits: u8 },
    #[serde(rename = "rtutcp")]
    RtuTcp { host: String, port: u16 },
    #[serde(rename = "tcp")]
    Tcp { host: String, port: u16 },
    #[serde(rename = "solarmanv5")]
    SolarmanV5 { host: String, port: u16, serial: u32 },
}

fn open(args: LocalArgs) -> Result<Box<dyn Exchange>, String> {
    Ok(match args {
        LocalArgs::Rtu { device, baud, parity, stop_bits } => {
            if !(1200..=230_400).contains(&baud) {
                return Err("baud rate must be 1200-230400".into());
            }
            let (par, pbits) = match parity.as_str() {
                "N" => (serialport::Parity::None, 0),
                "E" => (serialport::Parity::Even, 1),
                "O" => (serialport::Parity::Odd, 1),
                _ => return Err("parity must be N, E or O".into()),
            };
            let stop = if stop_bits == 2 { serialport::StopBits::Two } else { serialport::StopBits::One };
            let port = serialport::new(&device, baud)
                .data_bits(serialport::DataBits::Eight)
                .parity(par)
                .stop_bits(stop)
                .flow_control(serialport::FlowControl::None)
                .timeout(Duration::from_millis(50))
                .open()
                .map_err(|e| format!("open {device}: {e}"))?;
            Box::new(Serial { port, char_bits: 1 + 8 + pbits + stop_bits.clamp(1, 2) as u32, baud })
        }
        LocalArgs::RtuTcp { host, port } => {
            let addr = resolve_local(&host, port)?;
            Box::new(RtuTcp { stream: Some(tcp_connect(addr)?), addr, pending: Vec::new() })
        }
        LocalArgs::Tcp { host, port } => {
            let addr = resolve_local(&host, port)?;
            Box::new(ModbusTcp { stream: Some(tcp_connect(addr)?), addr, txid: 0 })
        }
        LocalArgs::SolarmanV5 { host, port, serial } => {
            if serial == 0 {
                return Err("the logger serial number is required".into());
            }
            let addr = resolve_local(&host, port)?;
            Box::new(SolarmanV5 { stream: Some(tcp_connect(addr)?), addr, serial, seq: (std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.subsec_nanos()).unwrap_or(0) % 250) as u8 + 1 })
        }
    })
}

struct Session {
    id: u64,
    link: Box<dyn Exchange>,
    /// When the next frame may go out (read/write gap).
    ready_at: Instant,
}

#[derive(Default)]
pub struct LocalState {
    next_id: AtomicU64,
    session: std::sync::Arc<Mutex<Option<Session>>>,
}

#[derive(Serialize, Default)]
pub struct LineResult {
    response: Option<String>,
    error: Option<String>,
}

#[tauri::command]
pub async fn local_connect(state: State<'_, LocalState>, args: LocalArgs) -> Result<u64, String> {
    let id = state.next_id.fetch_add(1, Ordering::Relaxed) + 1;
    let slot = state.session.clone();
    tauri::async_runtime::spawn_blocking(move || {
        // Close the previous link first: a serial port opens only once.
        slot.lock().unwrap().take();
        let link = open(args)?;
        *slot.lock().unwrap() = Some(Session { id, link, ready_at: Instant::now() });
        Ok(id)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn local_send(state: State<'_, LocalState>, session: u64, frames: Vec<String>) -> Result<Vec<LineResult>, String> {
    if frames.len() > MAX_LINES {
        return Err(format!("at most {MAX_LINES} lines per request"));
    }
    let slot = state.session.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut guard = slot.lock().unwrap();
        let s = guard.as_mut().filter(|s| s.id == session).ok_or("not connected")?;
        let mut out: Vec<LineResult> = frames.iter().map(|_| LineResult::default()).collect();
        for (i, hexframe) in frames.iter().enumerate() {
            let rtu = match unhex(hexframe) {
                Some(b) if b.len() >= 4 => b,
                _ => {
                    out[i].error = Some("Invalid Modbus hex string".into());
                    break;
                }
            };
            let wait = s.ready_at.saturating_duration_since(Instant::now());
            std::thread::sleep(wait);
            let r = s.link.exchange(&rtu);
            s.ready_at = Instant::now() + if is_write(&rtu) { WRITE_GAP } else { READ_GAP };
            match r {
                Ok(reply) => out[i].response = Some(hex(&reply)),
                Err(e) => {
                    out[i].error = Some(e);
                    break;
                }
            }
        }
        Ok(out)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn local_close(state: State<'_, LocalState>, session: u64) -> Result<(), String> {
    let slot = state.session.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut guard = slot.lock().unwrap();
        if guard.as_ref().is_some_and(|s| s.id == session) {
            guard.take();
        }
    })
    .await
    .map_err(|e| e.to_string())
}

#[derive(Serialize)]
pub struct PortInfo {
    name: String,
    description: String,
}

#[tauri::command]
pub async fn local_ports() -> Result<Vec<PortInfo>, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let ports = serialport::available_ports().map_err(|e| e.to_string())?;
        Ok(ports
            .into_iter()
            .map(|p| {
                let description = match p.port_type {
                    serialport::SerialPortType::UsbPort(u) => [u.manufacturer, u.product].into_iter().flatten().collect::<Vec<_>>().join(" "),
                    serialport::SerialPortType::BluetoothPort => "Bluetooth".into(),
                    _ => String::new(),
                };
                PortInfo { name: p.port_name, description }
            })
            .collect())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(Serialize)]
pub struct Logger {
    ip: String,
    mac: String,
    serial: u32,
}

/// Solarman logger discovery: broadcast "WIFIKIT-214028-READ" to UDP 48899;
/// loggers answer "ip,mac,serial". Same as gbbconnect-go internal/discovery.
#[tauri::command]
pub async fn local_discover() -> Result<Vec<Logger>, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let sock = UdpSocket::bind("0.0.0.0:0").map_err(|e| e.to_string())?;
        sock.set_broadcast(true).map_err(|e| e.to_string())?;
        sock.set_read_timeout(Some(Duration::from_millis(200))).map_err(|e| e.to_string())?;
        sock.send_to(b"WIFIKIT-214028-READ", "255.255.255.255:48899").map_err(|e| e.to_string())?;
        let end = Instant::now() + Duration::from_millis(2500);
        let mut found: Vec<Logger> = Vec::new();
        let mut buf = [0u8; 256];
        while Instant::now() < end {
            let Ok((n, from)) = sock.recv_from(&mut buf) else { continue };
            if !is_local_ip(from.ip()) {
                continue;
            }
            let text = String::from_utf8_lossy(&buf[..n]);
            let parts: Vec<&str> = text.trim().split(',').collect();
            if let [ip, mac, serial, ..] = parts.as_slice() {
                if let Ok(serial) = serial.trim().parse::<u32>() {
                    if !found.iter().any(|l| l.serial == serial) {
                        found.push(Logger { ip: ip.trim().into(), mac: mac.trim().into(), serial });
                    }
                }
            }
        }
        Ok(found)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn crc_and_lengths() {
        // Read 1 register at 588 from slave 1.
        let req = append_crc(&[0x01, 0x03, 0x02, 0x4C, 0x00, 0x01]);
        assert!(crc_ok(&req));
        assert_eq!(expected_len(&[0x01, 0x03, 0x02]), Some(7));
        assert_eq!(expected_len(&[0x01, 0x83]), Some(5));
        assert_eq!(expected_len(&[0x01, 0x10]), Some(8));
    }

    #[test]
    fn mbap_round_trip() {
        let req = append_crc(&[0x01, 0x03, 0x00, 0x00, 0x00, 0x02]);
        let m = mbap_request(0x0102, &req);
        assert_eq!(m, vec![0x02, 0x01, 0, 0, 0, 6, 0x01, 0x03, 0x00, 0x00, 0x00, 0x02]);
    }

    #[test]
    fn solarman_v5_frames() {
        let rtu = append_crc(&[0x01, 0x03, 0x00, 0x00, 0x00, 0x01]);
        let f = v5_request(7, 2_712_345_678, &rtu);
        assert_eq!(f.len(), 28 + rtu.len());
        assert_eq!((f[0], f[3], f[4], f[5], f[11], *f.last().unwrap()), (0xA5, 0x10, 0x45, 7, 0x02, 0x15));
        assert_eq!(u16::from_le_bytes([f[1], f[2]]) as usize, rtu.len() + 15);
        // A response: header (11) + frame type + 13 status bytes, RTU at 25.
        let reply_rtu = append_crc(&[0x01, 0x03, 0x02, 0x05, 0x00]);
        let mut r = vec![0u8; 27 + reply_rtu.len()];
        r[0] = 0xA5;
        let payload = (r.len() - 13) as u16;
        r[1..3].copy_from_slice(&payload.to_le_bytes());
        r[3] = 0x10;
        r[4] = 0x15;
        r[5] = 7;
        r[7..11].copy_from_slice(&2_712_345_678u32.to_le_bytes());
        r[11] = 0x02;
        r[25..25 + reply_rtu.len()].copy_from_slice(&reply_rtu);
        let n = r.len();
        r[n - 1] = 0x15;
        assert_eq!(v5_reply(7, 2_712_345_678, &r).unwrap(), reply_rtu);
        assert!(v5_reply(8, 2_712_345_678, &r).is_err());
    }

    #[test]
    fn local_addresses_only() {
        for ok in ["192.168.1.10", "10.0.0.1", "172.16.5.5", "127.0.0.1", "169.254.1.1", "100.64.0.1", "fd00::1", "fe80::1", "::1"] {
            assert!(is_local_ip(ok.parse().unwrap()), "{ok}");
        }
        for bad in ["8.8.8.8", "172.32.0.1", "100.128.0.1", "2001:db8::1"] {
            assert!(!is_local_ip(bad.parse().unwrap()), "{bad}");
        }
    }
}
