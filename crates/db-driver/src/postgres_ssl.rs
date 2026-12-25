//! PostgreSQL SSL/TLS 模式与证书接线、连接错误分类。

use std::str::FromStr;

use sqlx::postgres::{PgConnectOptions, PgSslMode};

use crate::{DriverError, PostgresConnectSettings};

/// PostgreSQL SSL 模式。默认 `Disable` 以适配内网实例；需要 TLS 时由连接配置显式启用。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum PostgresTlsMode {
    #[default]
    Disable,
    Allow,
    Prefer,
    Require,
    VerifyCa,
    VerifyFull,
}

impl PostgresTlsMode {
    /// 转换为 `sqlx` 底层 `PgSslMode`。
    pub(crate) fn to_sqlx(self) -> PgSslMode {
        match self {
            Self::Disable => PgSslMode::Disable,
            Self::Allow => PgSslMode::Allow,
            Self::Prefer => PgSslMode::Prefer,
            Self::Require => PgSslMode::Require,
            Self::VerifyCa => PgSslMode::VerifyCa,
            Self::VerifyFull => PgSslMode::VerifyFull,
        }
    }
}

impl FromStr for PostgresTlsMode {
    type Err = DriverError;

    fn from_str(value: &str) -> Result<Self, Self::Err> {
        match value.trim() {
            "disabled" | "disable" => Ok(Self::Disable),
            "allow" => Ok(Self::Allow),
            "preferred" | "prefer" => Ok(Self::Prefer),
            "required" | "require" => Ok(Self::Require),
            "verify_ca" => Ok(Self::VerifyCa),
            "verify_identity" | "verify_full" => Ok(Self::VerifyFull),
            _ => Err(DriverError::ConnectFailed(format!(
                "invalid postgres ssl mode: {value}"
            ))),
        }
    }
}

fn non_empty_path(path: Option<&str>) -> Option<&str> {
    path.map(str::trim).filter(|p| !p.is_empty())
}

/// 将 SSL 模式与证书路径应用到 `PgConnectOptions`。
pub(crate) fn apply_postgres_tls_options(
    mut opts: PgConnectOptions,
    settings: &PostgresConnectSettings,
) -> PgConnectOptions {
    opts = opts.ssl_mode(settings.ssl_mode.to_sqlx());
    if let Some(path) = non_empty_path(settings.ssl_root_cert_path.as_deref()) {
        opts = opts.ssl_root_cert(path);
    }
    if let Some(path) = non_empty_path(settings.ssl_client_cert_path.as_deref()) {
        opts = opts.ssl_client_cert(path);
    }
    if let Some(path) = non_empty_path(settings.ssl_client_key_path.as_deref()) {
        opts = opts.ssl_client_key(path);
    }
    opts
}

/// PostgreSQL 连接失败按 SSL 模式细分出 TLS 专项 key：仅在 `ssl_mode != Disable`
/// 时分类，避免把普通网络/认证错误误报为 TLS 问题。原始错误文本只留在后端结构化字段。
pub(crate) fn classify_postgres_connect_error(
    detail: String,
    ssl_mode: PostgresTlsMode,
) -> DriverError {
    if matches!(ssl_mode, PostgresTlsMode::Disable) {
        return DriverError::ConnectFailed(detail);
    }
    let lower = detail.to_ascii_lowercase();
    const VERIFY_MARKERS: &[&str] = &[
        "certificate verify failed",
        "invalid peer certificate",
        "unknown ca",
        "unknown issuer",
        "certificate has expired",
        "certificate is not yet valid",
        "not valid for",
        "hostname mismatch",
        "cert expired",
        "self signed certificate",
        "self-signed certificate",
        "bad certificate",
        "invalid certificate",
    ];
    if VERIFY_MARKERS.iter().any(|m| lower.contains(m)) {
        return DriverError::TlsVerifyFailed(detail);
    }
    const HANDSHAKE_MARKERS: &[&str] = &["tls", "ssl", "handshake"];
    if HANDSHAKE_MARKERS.iter().any(|m| lower.contains(m)) {
        return DriverError::TlsHandshakeFailed(detail);
    }
    DriverError::ConnectFailed(detail)
}

/// 将 `connect_postgres_pool` 返回的连接错误按当前 SSL 模式重新分类为 TLS 专项 key。
pub(crate) fn reclassify_postgres_tls(
    error: DriverError,
    ssl_mode: PostgresTlsMode,
) -> DriverError {
    match error {
        DriverError::ConnectFailed(detail) => classify_postgres_connect_error(detail, ssl_mode),
        other => other,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn postgres_tls_mode_parses_frontend_and_native_values() {
        assert_eq!(
            "disabled".parse::<PostgresTlsMode>().unwrap(),
            PostgresTlsMode::Disable
        );
        assert_eq!(
            "disable".parse::<PostgresTlsMode>().unwrap(),
            PostgresTlsMode::Disable
        );
        assert_eq!(
            "allow".parse::<PostgresTlsMode>().unwrap(),
            PostgresTlsMode::Allow
        );
        assert_eq!(
            "preferred".parse::<PostgresTlsMode>().unwrap(),
            PostgresTlsMode::Prefer
        );
        assert_eq!(
            "prefer".parse::<PostgresTlsMode>().unwrap(),
            PostgresTlsMode::Prefer
        );
        assert_eq!(
            "required".parse::<PostgresTlsMode>().unwrap(),
            PostgresTlsMode::Require
        );
        assert_eq!(
            "require".parse::<PostgresTlsMode>().unwrap(),
            PostgresTlsMode::Require
        );
        assert_eq!(
            "verify_ca".parse::<PostgresTlsMode>().unwrap(),
            PostgresTlsMode::VerifyCa
        );
        assert_eq!(
            "verify_identity".parse::<PostgresTlsMode>().unwrap(),
            PostgresTlsMode::VerifyFull
        );
        assert_eq!(
            "verify_full".parse::<PostgresTlsMode>().unwrap(),
            PostgresTlsMode::VerifyFull
        );
        assert!("unknown".parse::<PostgresTlsMode>().is_err());
    }

    #[test]
    fn postgres_tls_mode_maps_to_sqlx() {
        assert!(matches!(
            PostgresTlsMode::Disable.to_sqlx(),
            PgSslMode::Disable
        ));
        assert!(matches!(PostgresTlsMode::Allow.to_sqlx(), PgSslMode::Allow));
        assert!(matches!(
            PostgresTlsMode::Prefer.to_sqlx(),
            PgSslMode::Prefer
        ));
        assert!(matches!(
            PostgresTlsMode::Require.to_sqlx(),
            PgSslMode::Require
        ));
        assert!(matches!(
            PostgresTlsMode::VerifyCa.to_sqlx(),
            PgSslMode::VerifyCa
        ));
        assert!(matches!(
            PostgresTlsMode::VerifyFull.to_sqlx(),
            PgSslMode::VerifyFull
        ));
    }

    #[test]
    fn apply_tls_options_wires_mode_and_ignores_blank_paths() {
        let base = PgConnectOptions::new_without_pgpass();
        let settings = PostgresConnectSettings {
            ssl_mode: PostgresTlsMode::VerifyFull,
            ssl_root_cert_path: Some("  /tmp/ca.pem  ".to_string()),
            ssl_client_cert_path: Some("   ".to_string()),
            ssl_client_key_path: None,
            connect_timeout: None,
        };
        let opts = apply_postgres_tls_options(base, &settings);
        let debug = format!("{opts:?}");
        assert!(debug.contains("VerifyFull"));
        assert!(debug.contains("/tmp/ca.pem"));
    }

    #[test]
    fn classify_connect_error_respects_ssl_mode() {
        // Disable 模式不分类 TLS 错误
        let err = classify_postgres_connect_error(
            "server does not support TLS".to_string(),
            PostgresTlsMode::Disable,
        );
        assert!(matches!(err, DriverError::ConnectFailed(_)));

        // 非 Disable 模式识别证书校验失败
        let err = classify_postgres_connect_error(
            "invalid peer certificate: UnknownIssuer".to_string(),
            PostgresTlsMode::VerifyFull,
        );
        assert!(matches!(err, DriverError::TlsVerifyFailed(_)));

        // 非 Disable 模式识别握手失败
        let err = classify_postgres_connect_error(
            "server does not support TLS".to_string(),
            PostgresTlsMode::Require,
        );
        assert!(matches!(err, DriverError::TlsHandshakeFailed(_)));

        // 普通网络错误保持 ConnectFailed
        let err = classify_postgres_connect_error(
            "connection refused".to_string(),
            PostgresTlsMode::Require,
        );
        assert!(matches!(err, DriverError::ConnectFailed(_)));
    }
}
