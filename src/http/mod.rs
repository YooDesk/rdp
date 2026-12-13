include!("../../frontend/rust/backend/http/remote_modules.rs");

use crate::business::remote::RemoteSession;
use axum::extract::ws::WebSocket;
use std::sync::Arc;

impl router::RemoteProtocol for AppState {
    async fn stream(socket: WebSocket, session: Arc<RemoteSession>, _: Arc<AppState>) {
        crate::rdp::stream(socket, session).await;
    }
}
