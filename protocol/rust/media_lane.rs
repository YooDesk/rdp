//! 媒体消息的版本化边界；不读取业务 payload，不把它当作可靠字节流。
use anyhow::{ensure, Result};
use serde::{Deserialize, Deserializer, Serialize};

pub const HEADER: usize = 32;
pub const FRAGMENT: usize = 4096;
pub const MAX_FRAME: usize = 32 * 1024 * 1024;
pub const MAX_FLOWS: u32 = 4;
pub const TTL_MS: u32 = 200;
pub const ENVELOPE: usize = 20;
pub const WS_PROTOCOL: &str = "raccess.media-ws.v1";
pub const CAP_PROTOCOL: &str = "raccess.media-cap.v1";

pub fn nonce_valid(value: &str) -> bool {
    value.len() == 32
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        && value.bytes().any(|b| b != b'0')
}

// 与 JS/JSON Schema 的数字语义一致，不因 1.0/1e0 在两端产生不同判定。
fn uint<'de, D: Deserializer<'de>>(d: D) -> std::result::Result<u32, D::Error> {
    let value = serde_json::Value::deserialize(d)?;
    value
        .as_f64()
        .filter(|v| v.is_finite() && *v >= 0.0 && v.fract() == 0.0 && *v <= u32::MAX as f64)
        .map(|v| v as u32)
        .ok_or_else(|| serde::de::Error::custom("media integer invalid"))
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", deny_unknown_fields)]
pub enum Control {
    #[serde(rename = "hello")]
    Hello {
        #[serde(deserialize_with = "uint")]
        v: u32,
        peer: String,
        #[serde(rename = "fragmentBytes", deserialize_with = "uint")]
        fragment_bytes: u32,
        #[serde(rename = "frameBytes", deserialize_with = "uint")]
        frame_bytes: u32,
        #[serde(deserialize_with = "uint")]
        flows: u32,
        #[serde(rename = "ttlMs", deserialize_with = "uint")]
        ttl_ms: u32,
    },
    #[serde(rename = "ready")]
    Ready {
        #[serde(deserialize_with = "uint")]
        v: u32,
        peer: String,
        #[serde(deserialize_with = "uint")]
        flow: u32,
        nonce: String,
    },
    #[serde(rename = "bind")]
    Bind {
        #[serde(deserialize_with = "uint")]
        v: u32,
        peer: String,
        #[serde(deserialize_with = "uint")]
        flow: u32,
        nonce: String,
    },
    #[serde(rename = "frame")]
    Frame {
        #[serde(deserialize_with = "uint")]
        v: u32,
        peer: String,
        #[serde(deserialize_with = "uint")]
        flow: u32,
        #[serde(deserialize_with = "uint")]
        epoch: u32,
        message: String,
        #[serde(deserialize_with = "uint")]
        total: u32,
        #[serde(deserialize_with = "uint")]
        flags: u32,
    },
}

impl Control {
    pub fn decode(input: &[u8]) -> Result<Self> {
        ensure!(input.len() <= 1024, "media control size");
        let control: Self =
            serde_json::from_slice(input).map_err(|_| anyhow::anyhow!("media control invalid"))?;
        match &control {
            Self::Hello {
                v,
                peer,
                fragment_bytes,
                frame_bytes,
                flows,
                ttl_ms,
            } => {
                ensure!(
                    *v == 1
                        && nonce_valid(peer)
                        && *fragment_bytes == FRAGMENT as u32
                        && *frame_bytes == MAX_FRAME as u32
                        && *flows == MAX_FLOWS
                        && *ttl_ms == TTL_MS,
                    "media profile invalid"
                );
            }
            Self::Bind {
                v,
                peer,
                flow,
                nonce,
            }
            | Self::Ready {
                v,
                peer,
                flow,
                nonce,
            } => {
                ensure!(
                    *v == 1 && *flow != 0 && nonce_valid(peer) && nonce_valid(nonce),
                    "media binding invalid"
                );
            }
            Self::Frame {
                v,
                peer,
                flow,
                epoch,
                message,
                total,
                flags,
            } => {
                let id = message.parse::<u64>().ok();
                ensure!(
                    *v == 1
                        && nonce_valid(peer)
                        && *flow != 0
                        && *epoch != 0
                        && *total > 0
                        && *total as usize <= MAX_FRAME
                        && matches!(*flags, 0 | 1 | 3)
                        && id.is_some_and(|id| id != 0 && id.to_string() == *message),
                    "media announcement invalid"
                );
            }
        }
        Ok(control)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Fragment<'a> {
    pub flow: u32,
    pub epoch: u32,
    pub message: u64,
    pub total: u32,
    pub offset: u32,
    pub flags: u8,
    pub data: &'a [u8],
}

impl<'a> Fragment<'a> {
    pub fn validate(&self) -> Result<()> {
        ensure!(
            self.flow != 0
                && self.epoch != 0
                && self.message != 0
                && self.total != 0
                && self.total as usize <= MAX_FRAME,
            "media fragment scope or length"
        );
        ensure!(
            matches!(self.flags, 0 | 1 | 3)
                && !self.data.is_empty()
                && self.data.len() <= FRAGMENT
                && u64::from(self.offset) + self.data.len() as u64 <= u64::from(self.total),
            "media fragment range"
        );
        Ok(())
    }

    pub fn decode(input: &'a [u8]) -> Result<Self> {
        ensure!(
            input.len() > HEADER
                && input.len() <= HEADER + FRAGMENT
                && &input[..4] == b"YDM1"
                && input[29..32] == [0; 3],
            "media fragment header"
        );
        let value = Self {
            flow: u32::from_be_bytes(input[4..8].try_into()?),
            epoch: u32::from_be_bytes(input[8..12].try_into()?),
            message: u64::from_be_bytes(input[12..20].try_into()?),
            total: u32::from_be_bytes(input[20..24].try_into()?),
            offset: u32::from_be_bytes(input[24..28].try_into()?),
            flags: input[28],
            data: &input[HEADER..],
        };
        value.validate()?;
        Ok(value)
    }

    pub fn encode(&self) -> Result<Vec<u8>> {
        self.validate()?;
        let mut bytes = vec![0; HEADER + self.data.len()];
        bytes[..4].copy_from_slice(b"YDM1");
        bytes[4..8].copy_from_slice(&self.flow.to_be_bytes());
        bytes[8..12].copy_from_slice(&self.epoch.to_be_bytes());
        bytes[12..20].copy_from_slice(&self.message.to_be_bytes());
        bytes[20..24].copy_from_slice(&self.total.to_be_bytes());
        bytes[24..28].copy_from_slice(&self.offset.to_be_bytes());
        bytes[28] = self.flags;
        bytes[HEADER..].copy_from_slice(self.data);
        Ok(bytes)
    }
}

pub fn envelope(input: &[u8]) -> Result<(u8, u32, u64, &[u8])> {
    ensure!(
        input.len() > ENVELOPE
            && input.len() <= MAX_FRAME
            && &input[..4] == b"YMW1"
            && input[5..8] == [0; 3],
        "media envelope header"
    );
    let flags = input[4];
    let epoch = u32::from_be_bytes(input[8..12].try_into()?);
    let created = u64::from_be_bytes(input[12..20].try_into()?);
    ensure!(
        (flags == 4 && epoch == 0 && created == 0)
            || (matches!(flags, 0 | 1 | 3) && epoch != 0 && created != 0),
        "media envelope class"
    );
    Ok((flags, epoch, created, &input[ENVELOPE..]))
}

/// 独立媒体消息携带一条完整 Backend binary WS 帧，不进入可靠流 parser。
/// 先检查固定头和总长度，调用方再申请有界内存读取载荷。
pub fn ws_binary_header(input: &[u8]) -> Result<(usize, usize)> {
    ensure!(
        input.len() >= 2 && input[0] == 0x82 && input[1] & 0x80 == 0,
        "media websocket profile"
    );
    let marker = input[1];
    let (header, length) = match marker {
        126 => {
            ensure!(input.len() >= 4, "media websocket header truncated");
            let length = u16::from_be_bytes(input[2..4].try_into()?) as u64;
            ensure!(length >= 126, "media websocket noncanonical length");
            (4, length)
        }
        127 => {
            ensure!(input.len() >= 10, "media websocket header truncated");
            let length = u64::from_be_bytes(input[2..10].try_into()?);
            ensure!(length >= 65536, "media websocket noncanonical length");
            (10, length)
        }
        length => (2, u64::from(length)),
    };
    ensure!(
        length > ENVELOPE as u64 && length <= (MAX_FRAME - header) as u64,
        "media websocket length budget"
    );
    Ok((header, length as usize))
}

pub fn ws_binary(input: &[u8]) -> Result<(u8, u32, u64, &[u8])> {
    let (header, length) = ws_binary_header(input)?;
    ensure!(
        input.len() == header + length,
        "media websocket frame boundary"
    );
    envelope(&input[header..])
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn shared_media_wire_vectors() {
        let vectors: serde_json::Value =
            serde_json::from_str(include_str!("../media-lane-v1-vectors.json")).unwrap();
        for row in vectors["control"].as_array().unwrap() {
            assert_eq!(
                Control::decode(row["text"].as_str().unwrap().as_bytes()).is_ok(),
                row["valid"].as_bool().unwrap(),
                "{}",
                row["name"]
            );
        }
        for row in vectors["fragments"].as_array().unwrap() {
            let bytes: Vec<u8> = row["bytes"]
                .as_array()
                .unwrap()
                .iter()
                .map(|v| v.as_u64().unwrap() as u8)
                .collect();
            let parsed = Fragment::decode(&bytes);
            assert_eq!(
                parsed.is_ok(),
                row["valid"].as_bool().unwrap(),
                "{}",
                row["name"]
            );
            if let Ok(parsed) = parsed {
                assert_eq!(parsed.encode().unwrap(), bytes);
            }
        }
        for row in vectors["envelopes"].as_array().unwrap() {
            let bytes: Vec<u8> = row["bytes"]
                .as_array()
                .unwrap()
                .iter()
                .map(|v| v.as_u64().unwrap() as u8)
                .collect();
            assert_eq!(
                envelope(&bytes).is_ok(),
                row["valid"].as_bool().unwrap(),
                "{}",
                row["name"]
            );
        }
        for row in vectors["websockets"].as_array().unwrap() {
            let bytes: Vec<u8> = row["bytes"]
                .as_array()
                .unwrap()
                .iter()
                .map(|v| v.as_u64().unwrap() as u8)
                .collect();
            assert_eq!(
                ws_binary(&bytes).is_ok(),
                row["valid"].as_bool().unwrap(),
                "{}",
                row["name"]
            );
        }
    }
}
