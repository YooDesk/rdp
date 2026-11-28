//! Unadvertised v2 candidate boundaries; payload remains opaque.
use anyhow::{ensure, Result};

/// Maximum opaque data bytes per fragment.
pub const FRAGMENT: usize = 4096;
/// Maximum complete Backend WS frame bytes.
pub const MAX_FRAME: usize = 32 * 1024 * 1024;
/// Fixed YDM2 fragment header bytes.
pub const HEADER: usize = 40;
/// Fixed YMW2 Backend envelope bytes.
pub const ENVELOPE: usize = 36;

fn uint<'de, D: serde::Deserializer<'de>>(d: D) -> std::result::Result<u32, D::Error> {
    let value = <serde_json::Value as serde::Deserialize>::deserialize(d)?;
    value
        .as_f64()
        .filter(|v| v.is_finite() && *v >= 0.0 && v.fract() == 0.0 && *v <= u32::MAX as f64)
        .map(|v| v as u32)
        .ok_or_else(|| serde::de::Error::custom("v2 integer"))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
/// Codec-independent dependency metadata, not proof of picture disposability.
pub struct Description {
    /// Positive epoch number.
    pub epoch: u32,
    /// Per-WS contiguous, positive message ID.
    pub message: u64,
    /// Latest required predecessor; zero only for a new start.
    pub required: u64,
    /// Disposable=0, required=1, independent start=3.
    pub flags: u8,
}

impl Description {
    /// Validate stateless identity/class/dependency bounds.
    pub fn validate(self) -> Result<()> {
        ensure!(self.epoch != 0 && self.message != 0, "v2 picture identity");
        ensure!(
            match self.flags {
                3 => self.required == 0,
                0 | 1 => self.required > 0 && self.required < self.message,
                _ => false,
            },
            "v2 picture dependency"
        );
        Ok(())
    }
}

#[derive(Clone, Default, Debug, PartialEq, Eq)]
/// Backend-order validator; errors leave the accepted chain unchanged.
pub struct Sender {
    epoch: u32,
    message: u64,
    required: u64,
}

impl Sender {
    /// Validate and commit one picture after authoritative flow admission.
    pub fn accept(&mut self, d: Description) -> Result<()> {
        d.validate()?;
        ensure!(
            self.message.checked_add(1) == Some(d.message),
            "v2 sequence"
        );
        if d.flags == 3 {
            ensure!(self.epoch.checked_add(1) == Some(d.epoch), "v2 epoch");
        } else {
            ensure!(
                self.epoch != 0 && self.epoch == d.epoch && self.required == d.required,
                "v2 required chain"
            );
        }
        self.epoch = d.epoch;
        self.message = d.message;
        if d.flags & 1 != 0 {
            self.required = d.message;
        }
        Ok(())
    }
}

#[derive(Debug, PartialEq, Eq)]
/// Borrowed YDM2 fragment; never exposes a codec or creates a byte mux.
pub struct Fragment<'a> {
    /// Bound positive flow ID.
    pub flow: u32,
    /// Whole-message dependency metadata.
    pub description: Description,
    /// Total original Backend WS bytes.
    pub total: u32,
    /// Opaque data offset within that complete WS frame.
    pub offset: u32,
    /// Nonempty borrowed fragment data.
    pub data: &'a [u8],
}

impl<'a> Fragment<'a> {
    /// Decode fixed fields and validate before returning a borrowed payload.
    pub fn decode(input: &'a [u8]) -> Result<Self> {
        ensure!(
            input.len() > HEADER && input.len() <= HEADER + FRAGMENT,
            "v2 fragment size"
        );
        ensure!(
            &input[..4] == b"YDM2" && input[37..40] == [0; 3],
            "v2 fragment header"
        );
        let u32at = |at| u32::from_be_bytes(input[at..at + 4].try_into().unwrap());
        let u64at = |at| u64::from_be_bytes(input[at..at + 8].try_into().unwrap());
        let value = Self {
            flow: u32at(4),
            description: Description {
                epoch: u32at(8),
                message: u64at(12),
                required: u64at(20),
                flags: input[36],
            },
            total: u32at(28),
            offset: u32at(32),
            data: &input[HEADER..],
        };
        value.validate()?;
        Ok(value)
    }
    /// Validate byte ranges and the whole-message description.
    pub fn validate(&self) -> Result<()> {
        self.description.validate()?;
        ensure!(
            self.flow != 0 && self.total > 0 && self.total as usize <= MAX_FRAME,
            "v2 fragment scope"
        );
        ensure!(
            !self.data.is_empty()
                && self.data.len() <= FRAGMENT
                && self
                    .offset
                    .checked_add(self.data.len() as u32)
                    .is_some_and(|end| end <= self.total),
            "v2 fragment range"
        );
        Ok(())
    }
    /// Encode the exact big-endian YDM2 layout after validation.
    pub fn encode(&self) -> Result<Vec<u8>> {
        self.validate()?;
        let d = self.description;
        let mut bytes = Vec::with_capacity(HEADER + self.data.len());
        bytes.extend_from_slice(b"YDM2");
        bytes.extend_from_slice(&self.flow.to_be_bytes());
        bytes.extend_from_slice(&d.epoch.to_be_bytes());
        bytes.extend_from_slice(&d.message.to_be_bytes());
        bytes.extend_from_slice(&d.required.to_be_bytes());
        bytes.extend_from_slice(&self.total.to_be_bytes());
        bytes.extend_from_slice(&self.offset.to_be_bytes());
        bytes.extend_from_slice(&[d.flags, 0, 0, 0]);
        bytes.extend_from_slice(self.data);
        Ok(bytes)
    }
}

#[derive(Debug, PartialEq, Eq)]
/// Borrowed Backend envelope, including original reliable-carrier class 4.
pub struct Envelope<'a> {
    /// Picture description, or all-zero class-4 identity.
    pub description: Description,
    /// Backend creation hint; never authorizes or renews a lease.
    pub created_at_ms: u64,
    /// Nonempty opaque business payload.
    pub data: &'a [u8],
}
impl<'a> Envelope<'a> {
    /// Decode YMW2 while preserving the reliable/picture distinction.
    pub fn decode(input: &'a [u8]) -> Result<Self> {
        ensure!(
            input.len() > ENVELOPE && input.len() <= MAX_FRAME - 10,
            "v2 envelope size"
        );
        ensure!(
            &input[..4] == b"YMW2" && input[5..8] == [0; 3],
            "v2 envelope header"
        );
        let read = |at| u64::from_be_bytes(input[at..at + 8].try_into().unwrap());
        let d = Description {
            flags: input[4],
            epoch: u32::from_be_bytes(input[8..12].try_into().unwrap()),
            message: read(12),
            required: read(20),
        };
        let created_at_ms = read(28);
        if d.flags == 4 {
            ensure!(
                d.epoch == 0 && d.message == 0 && d.required == 0 && created_at_ms == 0,
                "v2 reliable metadata"
            );
        } else {
            d.validate()?;
            ensure!(created_at_ms > 0, "v2 creation time");
        }
        Ok(Self {
            description: d,
            created_at_ms,
            data: &input[ENVELOPE..],
        })
    }
}

/// Parse an exact canonical u64 string without floating-point conversion.
pub fn decimal(value: &str, zero: bool) -> Result<u64> {
    ensure!(
        !value.is_empty()
            && value.len() <= 20
            && value.bytes().all(|b| b.is_ascii_digit())
            && (value == "0" || !value.starts_with('0')),
        "v2 decimal syntax"
    );
    let number = value.parse::<u64>()?;
    ensure!(zero || number != 0, "v2 positive decimal");
    Ok(number)
}

#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
/// Receipt syntax only; authenticated stream-ledger validation is still required.
pub struct DropReceipt {
    #[serde(rename = "type")]
    kind: String,
    #[serde(deserialize_with = "uint")]
    v: u32,
    #[serde(deserialize_with = "uint")]
    /// Positive epoch within the originating WS instance.
    pub media_epoch: u32,
    /// Strictly increasing positive canonical IDs, at most sixteen.
    pub messages: Vec<String>,
}
impl DropReceipt {
    /// Reject malformed, duplicate, unordered or oversized receipt controls.
    pub fn decode(input: &[u8]) -> Result<Self> {
        ensure!(input.len() <= 1024, "v2 receipt size");
        let value: Self = serde_json::from_slice(input)?;
        ensure!(
            value.kind == "media_drop"
                && value.v == 2
                && value.media_epoch > 0
                && !value.messages.is_empty()
                && value.messages.len() <= 16,
            "v2 receipt shape"
        );
        let mut previous = 0;
        for id in &value.messages {
            let id = decimal(id, false)?;
            ensure!(id > previous, "v2 receipt order");
            previous = id;
        }
        Ok(value)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn shared_v2_vectors() {
        let vectors: serde_json::Value =
            serde_json::from_str(include_str!("../media-lane-v2-vectors.json")).unwrap();
        for row in vectors["fragments"].as_array().unwrap() {
            let bytes: Vec<u8> = row["bytes"]
                .as_array()
                .unwrap()
                .iter()
                .map(|b| b.as_u64().unwrap() as u8)
                .collect();
            let parsed = Fragment::decode(&bytes);
            assert_eq!(
                parsed.is_ok(),
                row["valid"].as_bool().unwrap(),
                "{}",
                row["name"]
            );
            if let Ok(value) = parsed {
                assert_eq!(value.encode().unwrap(), bytes);
            }
        }
        for row in vectors["envelopes"].as_array().unwrap() {
            let bytes: Vec<u8> = row["bytes"]
                .as_array()
                .unwrap()
                .iter()
                .map(|b| b.as_u64().unwrap() as u8)
                .collect();
            assert_eq!(
                Envelope::decode(&bytes).is_ok(),
                row["valid"].as_bool().unwrap(),
                "{}",
                row["name"]
            );
        }
        for row in vectors["receipts"].as_array().unwrap() {
            assert_eq!(
                DropReceipt::decode(row["text"].as_str().unwrap().as_bytes()).is_ok(),
                row["valid"].as_bool().unwrap(),
                "{}",
                row["name"]
            );
        }
    }
    #[test]
    fn required_chain_is_validated_before_advancing() {
        let mut s = Sender::default();
        s.accept(Description {
            epoch: 1,
            message: 1,
            required: 0,
            flags: 3,
        })
        .unwrap();
        s.accept(Description {
            epoch: 1,
            message: 2,
            required: 1,
            flags: 0,
        })
        .unwrap();
        let before = Sender {
            epoch: s.epoch,
            message: s.message,
            required: s.required,
        };
        assert!(s
            .accept(Description {
                epoch: 1,
                message: 3,
                required: 2,
                flags: 1
            })
            .is_err());
        assert_eq!(s, before);
        s.accept(Description {
            epoch: 1,
            message: 3,
            required: 1,
            flags: 1,
        })
        .unwrap();
        assert!(s
            .accept(Description {
                epoch: 1,
                message: 4,
                required: 1,
                flags: 0
            })
            .is_err());
        s.accept(Description {
            epoch: 2,
            message: 4,
            required: 0,
            flags: 3,
        })
        .unwrap();
    }
}

fn nonce_valid(value: &str) -> bool {
    value.len() == 32
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        && value.bytes().any(|b| b != b'0')
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(tag = "kind", deny_unknown_fields)]
#[allow(missing_docs)]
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
        required: String,
        #[serde(deserialize_with = "uint")]
        total: u32,
        #[serde(deserialize_with = "uint")]
        flags: u32,
    },
}

#[allow(missing_docs)]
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
                    *v == 2
                        && nonce_valid(peer)
                        && *fragment_bytes == FRAGMENT as u32
                        && *frame_bytes == MAX_FRAME as u32
                        && *flows == 4
                        && *ttl_ms == 200,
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
                    *v == 2 && *flow != 0 && nonce_valid(peer) && nonce_valid(nonce),
                    "media binding invalid"
                );
            }
            Self::Frame {
                v,
                peer,
                flow,
                epoch,
                message,
                required,
                total,
                flags,
            } => {
                let id = decimal(message, false)?;
                let parent = decimal(required, true)?;
                ensure!(
                    *v == 2
                        && nonce_valid(peer)
                        && *flow != 0
                        && *epoch != 0
                        && *total > 0
                        && *total as usize <= MAX_FRAME
                        && matches!(*flags, 0 | 1 | 3)
                        && id != 0,
                    "media announcement invalid"
                );
                Description {
                    epoch: *epoch,
                    message: id,
                    required: parent,
                    flags: *flags as u8,
                }
                .validate()?;
            }
        }
        Ok(control)
    }
}

#[cfg(test)]
mod control_tests {
    use super::*;
    #[test]
    fn shared_v2_control_vectors() {
        let vectors: serde_json::Value =
            serde_json::from_str(include_str!("../media-control-v2-vectors.json")).unwrap();
        for row in vectors["control"].as_array().unwrap() {
            let parsed = Control::decode(row["text"].as_str().unwrap().as_bytes());
            assert_eq!(
                parsed.is_ok(),
                row["valid"].as_bool().unwrap(),
                "{}",
                row["name"]
            );
            if let Ok(control) = parsed {
                assert_eq!(
                    Control::decode(&serde_json::to_vec(&control).unwrap()).unwrap(),
                    control
                );
            }
        }
    }
}
