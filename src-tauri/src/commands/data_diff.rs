//! 小表主键级单向数据对比与勾选同步命令（FR-261c）。
//!
//! 安全护栏：
//! - `db_data_diff_compare` 强制同方言、显式主键、非二进制列与 1 万行上限；
//! - `db_data_diff_apply` 强制校验目标连接非只读（`reject_if_read_only`）、
//!   目标表列白名单与主键白名单，并在单事务内通过 `Driver::apply_table_edits` 执行参数化 DML。

use std::collections::{HashMap, HashSet};

use db_driver::{
    compare_table_data, is_opaque_cell_marker, is_opaque_declared_type, ColumnMeta, DataDiffError,
    DataDiffResult, Driver, DriverKind, MetadataScope, TableEdit,
};
use serde::Deserialize;
use tauri::State;
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

use crate::commands::copy::CopyEndpoint;
use crate::commands::query::{driver_of, reject_if_read_only, QueryCommandError};
use crate::state::{ActiveQuery, AppState};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DataDiffCompareInput {
    pub source: CopyEndpoint,
    pub dest: CopyEndpoint,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DataDiffApplyInput {
    pub dest: CopyEndpoint,
    pub pk_columns: Vec<String>,
    pub edits: Vec<TableEdit>,
}

fn scope_of(kind: DriverKind, endpoint: &CopyEndpoint) -> Result<MetadataScope, QueryCommandError> {
    match kind {
        DriverKind::MySql => Ok(MetadataScope::mysql(endpoint.database.trim())),
        DriverKind::PostgreSql => {
            let schema = endpoint
                .schema
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| QueryCommandError::from_key("error.driver.schema_required"))?;
            Ok(MetadataScope::postgresql(endpoint.database.trim(), schema))
        }
        DriverKind::Sqlite => Ok(MetadataScope::sqlite(endpoint.database.trim())),
    }
}

fn to_command_error(error: DataDiffError) -> QueryCommandError {
    match error {
        DataDiffError::Driver(driver_error) => QueryCommandError::from(driver_error),
        other => QueryCommandError::from_key(other.i18n_key()),
    }
}

/// 校验 `db_data_diff_apply` 的目标表列白名单、主键集合与非不透明列约束。
fn validate_apply_input(
    columns: &[ColumnMeta],
    pk_columns: &[String],
    edits: &[TableEdit],
) -> Result<(), QueryCommandError> {
    if pk_columns.is_empty() {
        return Err(QueryCommandError::from_key("error.driver.no_primary_key"));
    }

    let col_types: HashMap<&str, &str> = columns
        .iter()
        .map(|col| (col.name.as_str(), col.data_type.as_str()))
        .collect();

    let mut pk_set: HashSet<&str> = HashSet::with_capacity(pk_columns.len());
    for pk in pk_columns {
        let Some(data_type) = col_types.get(pk.as_str()).copied() else {
            return Err(QueryCommandError::from_key(
                "error.driver.invalid_identifier",
            ));
        };
        if is_opaque_declared_type(data_type) {
            return Err(QueryCommandError::from_key(
                "error.diff.unsupported_column_type",
            ));
        }
        if !pk_set.insert(pk.as_str()) {
            return Err(QueryCommandError::from_key("error.diff.pk_mismatch"));
        }
    }

    let validate_cell = |column: &str, value: Option<&str>| -> Result<(), QueryCommandError> {
        let Some(data_type) = col_types.get(column).copied() else {
            return Err(QueryCommandError::from_key(
                "error.driver.invalid_identifier",
            ));
        };
        if is_opaque_declared_type(data_type) || value.is_some_and(is_opaque_cell_marker) {
            return Err(QueryCommandError::from_key(
                "error.diff.unsupported_column_type",
            ));
        }
        Ok(())
    };

    let validate_pk_cells = |cells: &[db_driver::EditCell]| -> Result<(), QueryCommandError> {
        if cells.len() != pk_set.len() {
            return Err(QueryCommandError::from_key("error.diff.pk_mismatch"));
        }
        let mut seen = HashSet::with_capacity(cells.len());
        for cell in cells {
            validate_cell(&cell.column, cell.value.as_deref())?;
            if !pk_set.contains(cell.column.as_str()) || !seen.insert(cell.column.as_str()) {
                return Err(QueryCommandError::from_key("error.diff.pk_mismatch"));
            }
        }
        Ok(())
    };

    for edit in edits {
        match edit {
            TableEdit::Insert { values } => {
                if values.is_empty() {
                    return Err(QueryCommandError::from_key(
                        "error.driver.invalid_identifier",
                    ));
                }
                for cell in values {
                    validate_cell(&cell.column, cell.value.as_deref())?;
                }
            }
            TableEdit::Update { pk, changes } => {
                validate_pk_cells(pk)?;
                for cell in changes {
                    validate_cell(&cell.column, cell.value.as_deref())?;
                    if pk_set.contains(cell.column.as_str()) {
                        return Err(QueryCommandError::from_key("error.diff.pk_mismatch"));
                    }
                }
            }
            TableEdit::Delete { pk } => {
                validate_pk_cells(pk)?;
            }
        }
    }

    Ok(())
}

/// 对比源表与目标表的数据差异（FR-261c）。
#[tauri::command]
pub async fn db_data_diff_compare(
    state: State<'_, AppState>,
    input: DataDiffCompareInput,
) -> Result<DataDiffResult, QueryCommandError> {
    let source = driver_of(&state, &input.source.id)
        .await
        .map_err(QueryCommandError::from_key)?;
    let dest = driver_of(&state, &input.dest.id)
        .await
        .map_err(QueryCommandError::from_key)?;
    let source_kind = Driver::kind(&source);
    let dest_kind = Driver::kind(&dest);
    if source_kind != dest_kind {
        return Err(QueryCommandError::from_key("error.diff.cross_driver"));
    }

    let source_scope = scope_of(source_kind, &input.source)?;
    let dest_scope = scope_of(dest_kind, &input.dest)?;

    compare_table_data(
        &source,
        &source_scope,
        input.source.table.trim(),
        &dest,
        &dest_scope,
        input.dest.table.trim(),
        CancellationToken::new(),
    )
    .await
    .map_err(to_command_error)
}

/// 在单事务内把勾选的数据差异同步到目标表（FR-261c）。
#[tauri::command]
pub async fn db_data_diff_apply(
    state: State<'_, AppState>,
    input: DataDiffApplyInput,
) -> Result<db_driver::ApplyEditsResult, QueryCommandError> {
    reject_if_read_only(&state, &input.dest.id)?;
    let DataDiffApplyInput {
        dest,
        pk_columns,
        edits,
    } = input;
    if edits.is_empty() {
        return Ok(db_driver::ApplyEditsResult { applied: 0 });
    }

    let query_id = Uuid::new_v4().to_string();
    let (driver, token) = {
        let lifecycle = state.connection_lifecycle(&dest.id);
        let _lifecycle = lifecycle.lock().await;
        let driver = driver_of(&state, &dest.id)
            .await
            .map_err(QueryCommandError::from_key)?;
        let token = CancellationToken::new();
        state.queries.lock().await.insert(
            query_id.clone(),
            ActiveQuery {
                connection_id: dest.id.clone(),
                cancel_token: token.clone(),
            },
        );
        (driver, token)
    };

    let result = async {
        let kind = Driver::kind(&driver);
        let scope = scope_of(kind, &dest)?;
        let table = dest.table.trim();
        let columns = Driver::list_columns(&driver, &scope, table)
            .await
            .map_err(QueryCommandError::from)?;
        validate_apply_input(&columns, &pk_columns, &edits)?;
        Driver::apply_table_edits(&driver, &scope, table, &pk_columns, &edits, token)
            .await
            .map_err(QueryCommandError::from)
    }
    .await;

    state.queries.lock().await.remove(&query_id);
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use db_driver::EditCell;

    fn col(name: &str, data_type: &str) -> ColumnMeta {
        ColumnMeta {
            name: name.to_string(),
            data_type: data_type.to_string(),
            nullable: false,
            column_key: String::new(),
            default_value: None,
            comment: None,
            enum_values: None,
        }
    }

    fn cell(column: &str, value: Option<&str>) -> EditCell {
        EditCell {
            column: column.to_string(),
            value: value.map(str::to_string),
        }
    }

    #[test]
    fn validate_apply_input_rejects_unknown_columns_and_opaque_types() {
        let columns = vec![
            col("id", "integer"),
            col("name", "text"),
            col("raw", "bytea"),
        ];
        let pk = vec!["id".to_string()];

        // 合法变更通过
        assert!(validate_apply_input(
            &columns,
            &pk,
            &[TableEdit::Update {
                pk: vec![cell("id", Some("1"))],
                changes: vec![cell("name", Some("ok"))],
            }],
        )
        .is_ok());

        // 未知列被白名单拦截
        let err = validate_apply_input(
            &columns,
            &pk,
            &[TableEdit::Insert {
                values: vec![cell("id", Some("1")), cell("evil", Some("x"))],
            }],
        )
        .unwrap_err();
        assert_eq!(
            serde_json::to_value(err).unwrap()["key"],
            "error.driver.invalid_identifier"
        );

        // 二进制列被拦截
        let err = validate_apply_input(
            &columns,
            &pk,
            &[TableEdit::Update {
                pk: vec![cell("id", Some("1"))],
                changes: vec![cell("raw", Some("<4 bytes>"))],
            }],
        )
        .unwrap_err();
        assert_eq!(
            serde_json::to_value(err).unwrap()["key"],
            "error.diff.unsupported_column_type"
        );

        // 试图在 Update.changes 中修改 PK 被拦截
        let err = validate_apply_input(
            &columns,
            &pk,
            &[TableEdit::Update {
                pk: vec![cell("id", Some("1"))],
                changes: vec![cell("id", Some("2"))],
            }],
        )
        .unwrap_err();
        assert_eq!(
            serde_json::to_value(err).unwrap()["key"],
            "error.diff.pk_mismatch"
        );
    }
}
