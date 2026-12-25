//! SSH Agent 认证实现
//!
//! 通过本机 SSH Agent 完成公钥列表拉取与签名挑战握手：
//! - Unix（macOS / Linux）：读取 `SSH_AUTH_SOCK` 连接到 Unix Domain Socket；
//! - Windows：优先连接 OpenSSH Named Pipe（`\\.\pipe\openssh-ssh-agent`），失败回落 Pageant。
//!
//! 对每把公钥仅当其为 RSA 算法时向服务端协商最佳摘要算法（`best_supported_rsa_hash`），
//! Ed25519 / ECDSA 等非 RSA 算法固定传 `hash_alg = None`。

#[cfg(test)]
use russh::client::Handler;
use russh::client::{AuthResult, Handle};
use russh::keys::agent::client::AgentClient;
#[cfg(test)]
use russh::keys::agent::client::AgentStream;
use russh::keys::{ssh_key::HashAlg, Error as KeyError};
use russh::AgentAuthError;

use crate::SshTunnelError;

#[cfg(windows)]
const WINDOWS_OPENSSH_AGENT_PIPE: &str = r"\\.\pipe\openssh-ssh-agent";

struct AbortOnDrop<T>(tokio::task::JoinHandle<T>);

impl<T> Drop for AbortOnDrop<T> {
    fn drop(&mut self) {
        self.0.abort();
    }
}

/// 在已连接的 `AgentClient` 上执行公钥拉取与签名挑战循环。
/// 使用宏展开为具体 `Handler` 类型，避免泛型 `async fn<H>` 在 `rustc` 下触发
/// `best_supported_rsa_hash` / `Signer` RPITIT 的高阶生命周期 `Send` 推导缺陷。
macro_rules! run_agent_auth_loop {
    ($session:expr, $username:expr, $hop_index:expr, $agent:expr) => {{
        let mut session = $session;
        let username = $username;
        let hop_index = $hop_index;
        let mut agent = $agent;

        let identities = match agent.request_identities().await {
            Ok(keys) => keys,
            Err(err) if is_agent_unavailable_error(&err) => {
                return Err(SshTunnelError::AgentUnavailable { hop_index });
            }
            Err(_) => return Err(SshTunnelError::AuthFailed { hop_index }),
        };

        if identities.is_empty() {
            return Err(SshTunnelError::AuthFailed { hop_index });
        }

        // 仅在首次遇到 RSA 公钥时向服务端询问 server-sig-algs 并缓存，避免无谓等待
        let mut cached_rsa_hash: Option<Option<HashAlg>> = None;

        for pubkey in identities {
            let hash_alg = if pubkey.algorithm().is_rsa() {
                if let Some(cached) = cached_rsa_hash {
                    cached
                } else {
                    let negotiated = match session.best_supported_rsa_hash().await {
                        Ok(Some(alg)) => alg,
                        _ => None,
                    };
                    cached_rsa_hash = Some(negotiated);
                    negotiated
                }
            } else {
                None
            };

            match session
                .authenticate_publickey_with(username.clone(), pubkey, hash_alg, &mut agent)
                .await
            {
                Ok(AuthResult::Success) => return Ok(session),
                Ok(AuthResult::Failure { .. }) => continue,
                Err(AgentAuthError::Send(_)) => {
                    return Err(SshTunnelError::AuthFailed { hop_index });
                }
                Err(AgentAuthError::Key(err)) => {
                    if is_agent_unavailable_error(&err) {
                        return Err(SshTunnelError::AgentUnavailable { hop_index });
                    }
                    continue;
                }
            }
        }

        Err(SshTunnelError::AuthFailed { hop_index })
    }};
}

/// 使用本机 SSH Agent 对当前 SSH 会话执行公钥认证。
///
/// 通过 `tokio::spawn` 隔离内部 `russh` `Signer` RPITIT，
/// 使外层 `ssh_multihop::open` 与上层 `#[tauri::command]` 只需 await `JoinHandle`。
///
/// 连接 Agent 失败返回 [`SshTunnelError::AgentUnavailable`]；
/// Agent 返回空密钥列表或全部公钥均被服务端拒绝时返回 [`SshTunnelError::AuthFailed`]。
pub(crate) async fn authenticate_with_agent(
    session: Handle<crate::TunnelHandler>,
    username: String,
    hop_index: usize,
) -> Result<Handle<crate::TunnelHandler>, SshTunnelError> {
    let mut guard = AbortOnDrop(tokio::spawn(connect_and_run_agent(
        session, username, hop_index,
    )));
    (&mut guard.0)
        .await
        .map_err(|_| SshTunnelError::AuthFailed { hop_index })?
}

/// 连接到当前平台的 SSH Agent 并执行认证。
#[cfg(unix)]
async fn connect_and_run_agent(
    session: Handle<crate::TunnelHandler>,
    username: String,
    hop_index: usize,
) -> Result<Handle<crate::TunnelHandler>, SshTunnelError> {
    let agent = AgentClient::connect_env()
        .await
        .map_err(|_| SshTunnelError::AgentUnavailable { hop_index })?;
    run_agent_auth_loop!(session, username, hop_index, agent)
}

#[cfg(windows)]
async fn connect_and_run_agent(
    session: Handle<crate::TunnelHandler>,
    username: String,
    hop_index: usize,
) -> Result<Handle<crate::TunnelHandler>, SshTunnelError> {
    match AgentClient::connect_named_pipe(WINDOWS_OPENSSH_AGENT_PIPE).await {
        Ok(agent) => run_agent_auth_loop!(session, username, hop_index, agent),
        Err(_) => {
            let agent = AgentClient::connect_pageant().await;
            run_agent_auth_loop!(session, username, hop_index, agent)
        }
    }
}

#[cfg(not(any(unix, windows)))]
async fn connect_and_run_agent(
    _session: Handle<crate::TunnelHandler>,
    _username: String,
    hop_index: usize,
) -> Result<Handle<crate::TunnelHandler>, SshTunnelError> {
    Err(SshTunnelError::AgentUnavailable { hop_index })
}

/// 判断 russh keys 错误是否代表 Agent 不可达（而非单纯拒绝签名）。
fn is_agent_unavailable_error(err: &KeyError) -> bool {
    match err {
        KeyError::IO(_) | KeyError::EnvVar(_) | KeyError::BadAuthSock => true,
        #[cfg(windows)]
        KeyError::Pageant(_) => true,
        _ => false,
    }
}

/// 使用已连接的 `AgentClient` 遍历其公钥并逐一尝试 `authenticate_publickey_with`（供单元测试复用）。
#[cfg(test)]
pub(crate) async fn authenticate_with_agent_client<H, S>(
    session: Handle<H>,
    username: String,
    hop_index: usize,
    agent: AgentClient<S>,
) -> Result<Handle<H>, SshTunnelError>
where
    H: Handler + Sync,
    H::Error: Sync,
    S: AgentStream + Send + Unpin + 'static,
{
    run_agent_auth_loop!(session, username, hop_index, agent)
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use russh::keys::ssh_encoding::{Decode, Encode};
    use russh::keys::ssh_key::{rand_core::OsRng, Algorithm, PrivateKey, PublicKey};
    use russh::keys::{signature::Signer, PrivateKeyWithHashAlg};
    use russh::server::{self, Auth, Msg, Server as _, Session};
    use russh::{client, ChannelId};
    use std::collections::HashMap;
    use std::net::SocketAddr;
    use std::path::PathBuf;
    use std::sync::{Arc, Mutex};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::{TcpListener, UnixListener};

    static ENV_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

    /// 仅用于单元测试的临时生成 RSA-2048 OpenSSH 私钥（避免 debug 模式下实时素数生成耗时数十秒）
    const TEST_RSA_PRIVATE_KEY: &str = "\
-----BEGIN OPENSSH PRIVATE KEY-----
b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAABFwAAAAdzc2gtcn
NhAAAAAwEAAQAAAQEArFCLfzs9TBrkQDjXrmYB7wzrtwdzOZtiIonrvx1CSWlVZ/+HT27a
0zpBGgCv/2juER1tDqcXdIPwN/BLWE0GKe5nMNRSCW/pM4nxd/LUm2NhldrZ4+0eDncqHM
wi9FDVErBy2Faq39yM923icY0qP+dCWmAYeQTTHRocsBH3hVxICGw5JfzwBAUcMnvYxtBq
H/3PiNihoXG2lxl5CriodnyYvLnC859H5ZBZlbrLqWfz5QE5tPFe/gpkvn9ttQAVXI3ccY
iwzpOHiYBuMIw7V8S4rbQAEden07mnC3jQ/sJw1dnogcibCfWLoInkwEx0KIs0Ut+W1U4w
dNIYev6/fwAAA8AbXzx+G188fgAAAAdzc2gtcnNhAAABAQCsUIt/Oz1MGuRAONeuZgHvDO
u3B3M5m2Iiieu/HUJJaVVn/4dPbtrTOkEaAK//aO4RHW0Opxd0g/A38EtYTQYp7mcw1FIJ
b+kzifF38tSbY2GV2tnj7R4OdyoczCL0UNUSsHLYVqrf3Iz3beJxjSo/50JaYBh5BNMdGh
ywEfeFXEgIbDkl/PAEBRwye9jG0Gof/c+I2KGhcbaXGXkKuKh2fJi8ucLzn0flkFmVusup
Z/PlATm08V7+CmS+f221ABVcjdxxiLDOk4eJgG4wjDtXxLittAAR16fTuacLeND+wnDV2e
iByJsJ9YugieTATHQoizRS35bVTjB00hh6/r9/AAAAAwEAAQAAAQArActfTQTGiuuvD8Dd
GT6gUGRAgU6D8UE0B6JcR8w0kGKtmzxFWhCpqZ94AvXqVGEeym5eutuCzC9XdtUHS+oe6w
68RDHZgyH8KBCpdGUWB17izQWW+qaGy70qBNUwj0Au8vUnA7KQPva8BqP+3VHPM0P/VH6n
LcoXOF4yn7lcgjvpU2Hdrp7K/WvTRyThzLfUeGY8UV5dLabojpw74vjToS4PAC0X/7sJP1
Mw6DLq4WVhvsqs2kC5ZUjTqyFSbcriMwkM2X3qEN89jlvffLSjL6sfQY06XjPcdWXTeiO4
3tIwQ09tkM1HdKogVc809TV/nX84UDlxXAqn+hXOmjJ5AAAAgQC3X6DV8qD9TSAyQa+sUx
DHPCZKbXo2xpC2T6kA2KYshm/UKYnnQ+wqko5ZmXP/8mKiFwWUYV5m3dQzCKo127xlRHMH
Nq7GuNqzLL90pQyk/ujRLMCMKqel0i4Ju3r3DK3xSgZHZhtJCOxHPbnS8pPSFdw+MdTyk8
tJcD1VEyz1MgAAAIEA1WoC1mUwKZvxYA18zpj8ITlXabeHQfSCexidK6V23oknhYg/eNDp
kmjEp/7F2zhWuwt/qqxQF/e0cJAN+dmM9+gmWCaYBHl3birgQQkRfEg7R1JhBRvI2W7XDO
9M/V2ngy5WqgOT/xvlyuZZBn0TA5pMU3sccCHQbOvksRXhM50AAACBAM6zBOeYld1XT845
0/NcbYsJzE780U7rraN5hCGIw/H70ymlOOothvmhocooZLxOwX4qLuZ68cqvSTHorDCs3w
G4vKs30nCFpW4UppIismoMGsVvGKBoLTpPxKhWrKUtd/ir0xFnri/Xbm5Xb3aAYZOpwoEI
GcQ3m5ALIV4uenrLAAAACXRlc3Qtb25seQE=
-----END OPENSSH PRIVATE KEY-----
";

    struct EnvVarGuard {
        key: &'static str,
        previous: Option<std::ffi::OsString>,
    }

    impl EnvVarGuard {
        fn set(key: &'static str, val: Option<&std::ffi::OsStr>) -> Self {
            let previous = std::env::var_os(key);
            match val {
                Some(v) => std::env::set_var(key, v),
                None => std::env::remove_var(key),
            }
            Self { key, previous }
        }
    }

    impl Drop for EnvVarGuard {
        fn drop(&mut self) {
            match &self.previous {
                Some(v) => std::env::set_var(self.key, v),
                None => std::env::remove_var(self.key),
            }
        }
    }

    #[derive(Clone)]
    struct SignObservation {
        algorithm: Algorithm,
        hash_flags: u32,
    }

    static NEXT_MOCK_AGENT_ID: std::sync::atomic::AtomicUsize =
        std::sync::atomic::AtomicUsize::new(0);

    /// 最小化 mock SSH Agent 服务端，支持 REQUEST_IDENTITIES (11) 与 SIGN_REQUEST (13)
    async fn spawn_mock_unix_agent(
        keys: Vec<PrivateKey>,
    ) -> (
        PathBuf,
        Arc<Mutex<Vec<SignObservation>>>,
        tokio::task::JoinHandle<()>,
    ) {
        let seq = NEXT_MOCK_AGENT_ID.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let sock_path = std::env::temp_dir().join(format!(
            "tiny-sql-mock-agent-{}-{}.sock",
            std::process::id(),
            seq
        ));
        let _ = std::fs::remove_file(&sock_path);
        let listener = UnixListener::bind(&sock_path).unwrap();
        let observations = Arc::new(Mutex::new(Vec::new()));
        let obs_clone = observations.clone();

        let handle = tokio::spawn(async move {
            loop {
                let Ok((mut stream, _)) = listener.accept().await else {
                    break;
                };
                let keys = keys.clone();
                let obs = obs_clone.clone();
                tokio::spawn(async move {
                    let mut len_buf = [0u8; 4];
                    while stream.read_exact(&mut len_buf).await.is_ok() {
                        let len = u32::from_be_bytes(len_buf) as usize;
                        let mut payload = vec![0u8; len];
                        if stream.read_exact(&mut payload).await.is_err() {
                            break;
                        }
                        let resp = handle_agent_message(&payload, &keys, &obs);
                        let resp_len = (resp.len() as u32).to_be_bytes();
                        if stream.write_all(&resp_len).await.is_err() {
                            break;
                        }
                        if stream.write_all(&resp).await.is_err() {
                            break;
                        }
                        let _ = stream.flush().await;
                    }
                });
            }
        });

        (sock_path, observations, handle)
    }

    fn handle_agent_message(
        payload: &[u8],
        keys: &[PrivateKey],
        observations: &Arc<Mutex<Vec<SignObservation>>>,
    ) -> Vec<u8> {
        const SSH_AGENT_FAILURE: u8 = 5;
        const SSH_AGENTC_REQUEST_IDENTITIES: u8 = 11;
        const SSH_AGENT_IDENTITIES_ANSWER: u8 = 12;
        const SSH_AGENTC_SIGN_REQUEST: u8 = 13;
        const SSH_AGENT_SIGN_RESPONSE: u8 = 14;

        let Some((&msg_type, mut reader)) = payload.split_first() else {
            return vec![SSH_AGENT_FAILURE];
        };

        let mut out = Vec::new();
        match msg_type {
            SSH_AGENTC_REQUEST_IDENTITIES => {
                SSH_AGENT_IDENTITIES_ANSWER.encode(&mut out).unwrap();
                (keys.len() as u32).encode(&mut out).unwrap();
                for key in keys {
                    let mut blob = Vec::new();
                    key.public_key().key_data().encode(&mut blob).unwrap();
                    blob.encode(&mut out).unwrap();
                    "mock-key".encode(&mut out).unwrap();
                }
            }
            SSH_AGENTC_SIGN_REQUEST => {
                let key_blob = Vec::<u8>::decode(&mut reader).unwrap();
                let data = Vec::<u8>::decode(&mut reader).unwrap();
                let flags = u32::decode(&mut reader).unwrap();

                let found = keys.iter().find(|k| {
                    let mut blob = Vec::new();
                    k.public_key().key_data().encode(&mut blob).unwrap();
                    blob == key_blob
                });
                let Some(private_key) = found else {
                    return vec![SSH_AGENT_FAILURE];
                };

                observations.lock().unwrap().push(SignObservation {
                    algorithm: private_key.algorithm(),
                    hash_flags: flags,
                });

                let hash_alg = match flags {
                    2 => Some(HashAlg::Sha256),
                    4 => Some(HashAlg::Sha512),
                    _ => None,
                };
                let with_alg = PrivateKeyWithHashAlg::new(Arc::new(private_key.clone()), hash_alg);
                let sig_bytes = match with_alg.key_data() {
                    russh::keys::ssh_key::private::KeypairData::Rsa(rsa_kp) => {
                        let Algorithm::Rsa { hash } = with_alg.algorithm() else {
                            unreachable!();
                        };
                        let sig = Signer::try_sign(&(rsa_kp, hash), &data).unwrap();
                        let mut encoded = Vec::new();
                        sig.encode(&mut encoded).unwrap();
                        encoded
                    }
                    other => {
                        let sig = Signer::try_sign(other, &data).unwrap();
                        let mut encoded = Vec::new();
                        sig.encode(&mut encoded).unwrap();
                        encoded
                    }
                };

                SSH_AGENT_SIGN_RESPONSE.encode(&mut out).unwrap();
                sig_bytes.encode(&mut out).unwrap();
            }
            _ => {
                SSH_AGENT_FAILURE.encode(&mut out).unwrap();
            }
        }
        out
    }

    #[derive(Clone)]
    struct MockSshServer {
        accepted_keys: Arc<Vec<PublicKey>>,
    }

    impl server::Server for MockSshServer {
        type Handler = Self;
        fn new_client(&mut self, _: Option<SocketAddr>) -> Self {
            self.clone()
        }
    }

    impl server::Handler for MockSshServer {
        type Error = russh::Error;

        async fn auth_publickey(
            &mut self,
            _user: &str,
            public_key: &PublicKey,
        ) -> Result<Auth, Self::Error> {
            let matched = self
                .accepted_keys
                .iter()
                .any(|k| k.key_data() == public_key.key_data());
            if matched {
                Ok(Auth::Accept)
            } else {
                Ok(Auth::Reject {
                    proceed_with_methods: None,
                    partial_success: false,
                })
            }
        }

        async fn channel_open_session(
            &mut self,
            _channel: russh::Channel<Msg>,
            _session: &mut Session,
        ) -> Result<bool, Self::Error> {
            Ok(true)
        }

        async fn channel_eof(
            &mut self,
            _channel: ChannelId,
            _session: &mut Session,
        ) -> Result<(), Self::Error> {
            Ok(())
        }
    }

    struct DummyClientHandler;

    impl client::Handler for DummyClientHandler {
        type Error = russh::Error;

        async fn check_server_key(
            &mut self,
            _server_public_key: &PublicKey,
        ) -> Result<bool, Self::Error> {
            Ok(true)
        }
    }

    async fn spawn_mock_ssh_server(
        accepted_keys: Vec<PublicKey>,
    ) -> (SocketAddr, tokio::task::JoinHandle<()>) {
        let config = Arc::new(server::Config {
            auth_rejection_time: std::time::Duration::from_millis(10),
            keys: vec![PrivateKey::random(&mut OsRng, Algorithm::Ed25519).unwrap()],
            ..Default::default()
        });
        let mut server = MockSshServer {
            accepted_keys: Arc::new(accepted_keys),
        };
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let task = tokio::spawn(async move {
            let mut clients: HashMap<usize, ()> = HashMap::new();
            let mut id = 0usize;
            while let Ok((stream, peer)) = listener.accept().await {
                let handler = server.new_client(Some(peer));
                let cfg = config.clone();
                clients.insert(id, ());
                id += 1;
                tokio::spawn(async move {
                    let _ = server::run_stream(cfg, stream, handler).await;
                });
            }
        });

        (addr, task)
    }

    #[tokio::test]
    async fn missing_ssh_auth_sock_returns_agent_unavailable() {
        let err = {
            let _guard = ENV_LOCK.lock().await;
            let _env = EnvVarGuard::set("SSH_AUTH_SOCK", None);
            AgentClient::connect_env()
                .await
                .map_err(|_| SshTunnelError::AgentUnavailable { hop_index: 2 })
                .err()
        };

        assert!(matches!(
            err,
            Some(SshTunnelError::AgentUnavailable { hop_index: 2 })
        ));
    }

    #[tokio::test]
    async fn ssh_tunnel_open_authenticates_via_ssh_auth_sock_env() {
        let ed_key = PrivateKey::random(&mut OsRng, Algorithm::Ed25519).unwrap();
        let (sock_path, observations, agent_task) =
            spawn_mock_unix_agent(vec![ed_key.clone()]).await;
        let (server_addr, server_task) =
            spawn_mock_ssh_server(vec![ed_key.public_key().clone()]).await;

        let tunnel = {
            let _guard = ENV_LOCK.lock().await;
            let _env = EnvVarGuard::set("SSH_AUTH_SOCK", Some(sock_path.as_os_str()));
            crate::open(
                &[crate::SshHop {
                    host: server_addr.ip().to_string(),
                    port: server_addr.port(),
                    username: "tester".to_string(),
                    auth: crate::SshAuth::Agent,
                }],
                "127.0.0.1",
                3306,
                &crate::TunnelContext::default(),
            )
            .await
            .unwrap()
        };

        assert_eq!(tunnel.local_addr().ip().to_string(), "127.0.0.1");
        assert_eq!(observations.lock().unwrap().len(), 1);

        drop(tunnel);
        agent_task.abort();
        server_task.abort();
        let _ = std::fs::remove_file(&sock_path);
    }

    #[tokio::test]
    async fn ed25519_agent_auth_uses_none_hash_alg_and_succeeds() {
        let ed_key = PrivateKey::random(&mut OsRng, Algorithm::Ed25519).unwrap();
        let (sock_path, observations, agent_task) =
            spawn_mock_unix_agent(vec![ed_key.clone()]).await;
        let (server_addr, server_task) =
            spawn_mock_ssh_server(vec![ed_key.public_key().clone()]).await;

        let session = client::connect(
            Arc::new(client::Config::default()),
            server_addr,
            DummyClientHandler,
        )
        .await
        .unwrap();

        let agent = AgentClient::connect_uds(&sock_path).await.unwrap();
        let _session = authenticate_with_agent_client(session, "tester".to_string(), 0, agent)
            .await
            .unwrap();

        let obs = observations.lock().unwrap();
        assert_eq!(obs.len(), 1);
        assert_eq!(obs[0].algorithm, Algorithm::Ed25519);
        assert_eq!(obs[0].hash_flags, 0, "Ed25519 必须传 hash_alg = None");

        agent_task.abort();
        server_task.abort();
        let _ = std::fs::remove_file(&sock_path);
    }

    #[tokio::test]
    async fn rsa_agent_auth_negotiates_rsa_hash_and_succeeds() {
        let rsa_key = PrivateKey::from_openssh(TEST_RSA_PRIVATE_KEY).unwrap();
        let (sock_path, observations, agent_task) =
            spawn_mock_unix_agent(vec![rsa_key.clone()]).await;
        let (server_addr, server_task) =
            spawn_mock_ssh_server(vec![rsa_key.public_key().clone()]).await;

        let session = client::connect(
            Arc::new(client::Config::default()),
            server_addr,
            DummyClientHandler,
        )
        .await
        .unwrap();

        let agent = AgentClient::connect_uds(&sock_path).await.unwrap();
        let _session = authenticate_with_agent_client(session, "tester".to_string(), 1, agent)
            .await
            .unwrap();

        let obs = observations.lock().unwrap();
        assert_eq!(obs.len(), 1);
        assert!(obs[0].algorithm.clone().is_rsa());
        assert!(
            obs[0].hash_flags == 2 || obs[0].hash_flags == 4,
            "RSA 应协商 sha2-256(2) 或 sha2-512(4)，实际 flags={}",
            obs[0].hash_flags
        );

        agent_task.abort();
        server_task.abort();
        let _ = std::fs::remove_file(&sock_path);
    }

    #[tokio::test]
    async fn empty_agent_or_rejected_keys_returns_auth_failed() {
        let (sock_path, _obs, agent_task) = spawn_mock_unix_agent(vec![]).await;
        let (server_addr, server_task) = spawn_mock_ssh_server(vec![]).await;

        let session = client::connect(
            Arc::new(client::Config::default()),
            server_addr,
            DummyClientHandler,
        )
        .await
        .unwrap();

        let agent = AgentClient::connect_uds(&sock_path).await.unwrap();
        let err =
            match authenticate_with_agent_client(session, "tester".to_string(), 3, agent).await {
                Ok(_) => panic!("空密钥 Agent 应返回 AuthFailed"),
                Err(err) => err,
            };
        assert!(matches!(err, SshTunnelError::AuthFailed { hop_index: 3 }));

        agent_task.abort();
        server_task.abort();
        let _ = std::fs::remove_file(&sock_path);
    }
}
