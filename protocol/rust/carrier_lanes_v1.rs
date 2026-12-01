//! Unadvertised carrier-lanes.v1 boundary. Binding is not an authorization grant.
use anyhow::{ensure, Result};
use serde::{Deserialize, Serialize};

pub const PROTOCOL: &str = "raccess.carrier-lanes.v1";
pub const CAPABILITY: &str = "carrier-lanes.v1";
pub const MAX_BINDING: usize = 512;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    Interactive,
    Bulk,
    Media,
}

impl Role {
    pub fn name(self) -> &'static str {
        match self {
            Self::Interactive => "interactive",
            Self::Bulk => "bulk",
            Self::Media => "media",
        }
    }
    pub fn index(self) -> usize {
        match self {
            Self::Interactive => 0,
            Self::Bulk => 1,
            Self::Media => 2,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Bind,
    Bound,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Binding {
    pub protocol: String,
    pub kind: Kind,
    pub role: Role,
    pub generation: String,
}

impl Binding {
    pub fn new(kind: Kind, role: Role, generation: u64) -> Result<Self> {
        ensure!(generation != 0, "carrier lane generation");
        Ok(Self {
            protocol: PROTOCOL.into(),
            kind,
            role,
            generation: generation.to_string(),
        })
    }

    pub fn decode(bytes: &[u8]) -> Result<Self> {
        ensure!(
            !bytes.is_empty() && bytes.len() <= MAX_BINDING,
            "carrier lane binding size"
        );
        let binding: Self = serde_json::from_slice(bytes)
            .map_err(|_| anyhow::anyhow!("carrier lane binding invalid"))?;
        binding.generation()?;
        Ok(binding)
    }

    pub fn generation(&self) -> Result<u64> {
        ensure!(self.protocol == PROTOCOL, "carrier lane protocol");
        let generation = self
            .generation
            .parse::<u64>()
            .map_err(|_| anyhow::anyhow!("carrier lane generation"))?;
        ensure!(
            generation != 0 && generation.to_string() == self.generation,
            "carrier lane generation"
        );
        Ok(generation)
    }

    pub fn encode(&self) -> Result<Vec<u8>> {
        self.generation()?;
        let bytes = serde_json::to_vec(self)?;
        ensure!(bytes.len() <= MAX_BINDING, "carrier lane binding size");
        Ok(bytes)
    }

    pub fn check_expected(&self, kind: Kind, role: Role, generation: u64) -> Result<()> {
        ensure!(
            self.generation()? == generation && self.role == role && self.kind == kind,
            "carrier lane scope mismatch"
        );
        Ok(())
    }

    pub fn check_channel(
        &self,
        label: &str,
        protocol: &str,
        ordered: bool,
        max_packet_life_time: Option<u16>,
        max_retransmits: Option<u16>,
    ) -> Result<()> {
        self.generation()?;
        ensure!(
            label == format!("{PROTOCOL}:{}", self.role.name())
                && protocol == PROTOCOL
                && ordered
                && max_packet_life_time.is_none()
                && max_retransmits.is_none(),
            "carrier lane bootstrap channel"
        );
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    fn vectors() -> Value {
        serde_json::from_str(include_str!("../carrier-lanes-v1-vectors.json")).unwrap()
    }

    #[test]
    fn shared_wire_and_schema_vectors_preserve_raw_boundaries() {
        let schema: Value =
            serde_json::from_str(include_str!("../carrier-lanes-v1.schema.json")).unwrap();
        let validator = jsonschema::validator_for(&schema).unwrap();
        for row in vectors()["bindings"].as_array().unwrap() {
            let raw = row["text"].as_str().unwrap();
            let decoded = Binding::decode(raw.as_bytes());
            assert_eq!(
                decoded.is_ok(),
                row["valid"].as_bool().unwrap(),
                "{}",
                row["name"]
            );
            if let Ok(binding) = decoded {
                assert_eq!(
                    Binding::decode(&binding.encode().unwrap()).unwrap(),
                    binding
                );
            }
            if let Some(expected) = row["schemaValid"].as_bool() {
                assert_eq!(
                    validator.is_valid(&serde_json::from_str::<Value>(raw).unwrap()),
                    expected,
                    "{}",
                    row["name"]
                );
            }
        }
    }

    #[test]
    fn shared_channel_vectors_require_full_reliability_and_exact_role() {
        for row in vectors()["channels"].as_array().unwrap() {
            let role = serde_json::from_value(row["role"].clone()).unwrap();
            let binding = Binding::new(Kind::Bind, role, 1).unwrap();
            let c = &row["channel"];
            let accepted = binding
                .check_channel(
                    c["label"].as_str().unwrap(),
                    c["protocol"].as_str().unwrap(),
                    c["ordered"].as_bool().unwrap(),
                    c["maxPacketLifeTime"].as_u64().map(|n| n as u16),
                    c["maxRetransmits"].as_u64().map(|n| n as u16),
                )
                .is_ok();
            assert_eq!(accepted, row["valid"].as_bool().unwrap(), "{}", row["name"]);
        }
    }

    #[test]
    fn shared_scope_vectors_reject_wrong_role_kind_and_generation() {
        for row in vectors()["matches"].as_array().unwrap() {
            let binding = Binding::new(
                serde_json::from_value(row["kind"].clone()).unwrap(),
                serde_json::from_value(row["role"].clone()).unwrap(),
                row["generation"].as_str().unwrap().parse().unwrap(),
            )
            .unwrap();
            let accepted = binding
                .check_expected(
                    serde_json::from_value(row["expectedKind"].clone()).unwrap(),
                    serde_json::from_value(row["expectedRole"].clone()).unwrap(),
                    row["expectedGeneration"].as_str().unwrap().parse().unwrap(),
                )
                .is_ok();
            assert_eq!(accepted, row["valid"].as_bool().unwrap(), "{}", row["name"]);
        }
    }
}
