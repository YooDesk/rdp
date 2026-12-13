include!("../frontend/rust/remote_plugin.rs");

#[path = "../frontend/rust/backend/business/stateless.rs"]
pub mod business;
pub mod http;
const PLUGIN_ID: &std::ffi::CStr = c"rdp";
pub mod rdp;
