//! 小表主键级单向数据对比引擎（FR-261c）。
//!
//! 硬约束：
//! - 仅支持同方言对比（跨方言返回 `error.diff.cross_driver`）；
//! - 双方必须有显式主键且主键集合匹配（无主键 `error.driver.no_primary_key`，不匹配 `error.diff.pk_mismatch`）；
//! - `shared_columns` 非空且覆盖全部主键列；
//! - 拒绝二进制/不可解码不透明列（`BYTEA`/`BLOB`/`BINARY`/`VARBINARY`/`BIT` 或 `<N bytes>`/`<unsupported>`）；
//! - 强制单表上限 `DATA_DIFF_MAX_ROWS = 10_000`，同时检查 `total` 与 `has_next_page`（防 `COUNT(*)` 超时返回 `None` 时绕过）。

use std::collections::{BTreeMap, HashMap, HashSet};

use serde::{Deserialize, Serialize};
use tokio_util::sync::CancellationToken;

use crate::{
    ColumnMeta, ConstraintMeta, Driver, DriverError, DriverKind, MetadataScope, TableBrowseQuery,
    TableOrder,
};

/// Data Diff 单表最大行数上限（FR-261c）。
pub const DATA_DIFF_MAX_ROWS: usize = 10_000;

/// Data Diff 差异行类型。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DataDiffKind {
    /// 源表存在、目标表不存在 -> INSERT
    Added,
    /// 双方主键匹配、至少一共享列值不等 -> UPDATE
    Modified,
    /// 源表不存在、目标表存在 -> DELETE
    Deleted,
}

/// 单行主键对比结果。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DataDiffRow {
    /// 归一化主键元组 JSON 串，供前端勾选与定位
    pub key: String,
    pub kind: DataDiffKind,
    pub pk_values: Vec<Option<String>>,
    pub source_values: Option<Vec<Option<String>>>,
    pub dest_values: Option<Vec<Option<String>>>,
    /// 在 `shared_columns` 中发生变化的列下标
    pub changed_columns: Vec<usize>,
}

/// 主键级表数据对比结果。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DataDiffResult {
    /// 目标表规范主键列名（按目标表主键序）
    pub pk_columns: Vec<String>,
    /// 共享列名（按目标表列序）
    pub shared_columns: Vec<String>,
    pub source_total: usize,
    pub dest_total: usize,
    pub unchanged_count: usize,
    pub rows: Vec<DataDiffRow>,
}

/// Data Diff 专属错误，每个变体对应稳定前端 i18n key。
#[derive(Debug, thiserror::Error)]
pub enum DataDiffError {
    #[error("error.diff.cross_driver")]
    CrossDriver,
    #[error("error.diff.table_too_large")]
    TableTooLarge,
    #[error("error.diff.pk_mismatch")]
    PkMismatch,
    #[error("error.diff.no_shared_columns")]
    NoSharedColumns,
    #[error("error.diff.unsupported_column_type")]
    UnsupportedColumnType,
    #[error(transparent)]
    Driver(#[from] DriverError),
}

impl DataDiffError {
    /// 返回稳定前端 i18n key。
    pub fn i18n_key(&self) -> &'static str {
        match self {
            Self::CrossDriver => "error.diff.cross_driver",
            Self::TableTooLarge => "error.diff.table_too_large",
            Self::PkMismatch => "error.diff.pk_mismatch",
            Self::NoSharedColumns => "error.diff.no_shared_columns",
            Self::UnsupportedColumnType => "error.diff.unsupported_column_type",
            Self::Driver(err) => err.i18n_key(),
        }
    }
}

/// 按数据库方言规范化标识符（MySQL / SQLite 忽略 ASCII 大小写，PostgreSQL 精确匹配）。
pub fn ident_key(name: &str, kind: DriverKind) -> String {
    match kind {
        DriverKind::MySql | DriverKind::Sqlite => name.to_ascii_lowercase(),
        DriverKind::PostgreSql => name.to_string(),
    }
}

/// 判断列声明类型是否为不透明二进制类型（无法安全往返文本对比/回写）。
pub fn is_opaque_declared_type(data_type: &str) -> bool {
    let trimmed = data_type.trim();
    if trimmed.is_empty() {
        return false;
    }
    let base = trimmed
        .split(|c: char| c == '(' || c.is_whitespace())
        .next()
        .unwrap_or("")
        .to_ascii_uppercase();
    matches!(
        base.as_str(),
        "BYTEA" | "BLOB" | "TINYBLOB" | "MEDIUMBLOB" | "LONGBLOB" | "BINARY" | "VARBINARY" | "BIT"
    )
}

/// 判断单元格解码结果是否为不透明占位标记（`<N bytes>` 或 `<unsupported>`）。
pub fn is_opaque_cell_marker(value: &str) -> bool {
    if value == "<unsupported>" {
        return true;
    }
    if let Some(inner) = value
        .strip_prefix('<')
        .and_then(|s| s.strip_suffix(" bytes>"))
    {
        return !inner.is_empty() && inner.bytes().all(|b| b.is_ascii_digit());
    }
    false
}

/// 对齐后的双侧结构契约：目标侧主键/共享列及对应的源侧列名。
struct AlignedSchema {
    source_pk_columns: Vec<String>,
    dest_pk_columns: Vec<String>,
    source_shared_columns: Vec<String>,
    dest_shared_columns: Vec<String>,
}

fn primary_key_columns(constraints: &[ConstraintMeta]) -> Option<&[String]> {
    constraints
        .iter()
        .find(|c| c.constraint_type == "PRIMARY KEY" && !c.columns.is_empty())
        .map(|c| c.columns.as_slice())
}

fn align_schema(
    kind: DriverKind,
    source_cols: &[ColumnMeta],
    source_constraints: &[ConstraintMeta],
    dest_cols: &[ColumnMeta],
    dest_constraints: &[ConstraintMeta],
) -> Result<AlignedSchema, DataDiffError> {
    let source_pk = primary_key_columns(source_constraints)
        .ok_or(DataDiffError::Driver(DriverError::NoPrimaryKey))?;
    let dest_pk = primary_key_columns(dest_constraints)
        .ok_or(DataDiffError::Driver(DriverError::NoPrimaryKey))?;

    if source_pk.len() != dest_pk.len() {
        return Err(DataDiffError::PkMismatch);
    }

    // 按目标表主键顺序对齐源表主键（集合不一致或存在重复则拒绝）
    let mut source_pk_by_key: HashMap<String, &str> = HashMap::with_capacity(source_pk.len());
    for col in source_pk {
        let key = ident_key(col, kind);
        if source_pk_by_key.insert(key, col.as_str()).is_some() {
            return Err(DataDiffError::PkMismatch);
        }
    }
    let mut source_pk_columns = Vec::with_capacity(dest_pk.len());
    let mut dest_pk_keys = HashSet::with_capacity(dest_pk.len());
    for col in dest_pk {
        let key = ident_key(col, kind);
        if !dest_pk_keys.insert(key.clone()) {
            return Err(DataDiffError::PkMismatch);
        }
        let Some(src_name) = source_pk_by_key.get(&key) else {
            return Err(DataDiffError::PkMismatch);
        };
        source_pk_columns.push((*src_name).to_string());
    }
    let dest_pk_columns = dest_pk.to_vec();

    // 计算同名共享列（按目标表列顺序），并禁止不透明二进制列
    let source_by_key: HashMap<String, &ColumnMeta> = source_cols
        .iter()
        .map(|col| (ident_key(&col.name, kind), col))
        .collect();
    let mut seen_shared = HashSet::new();
    let mut source_shared_columns = Vec::new();
    let mut dest_shared_columns = Vec::new();

    for dst_col in dest_cols {
        let key = ident_key(&dst_col.name, kind);
        if !seen_shared.insert(key.clone()) {
            continue;
        }
        let Some(src_col) = source_by_key.get(&key) else {
            continue;
        };
        if is_opaque_declared_type(&src_col.data_type)
            || is_opaque_declared_type(&dst_col.data_type)
        {
            return Err(DataDiffError::UnsupportedColumnType);
        }
        source_shared_columns.push(src_col.name.clone());
        dest_shared_columns.push(dst_col.name.clone());
    }

    if dest_shared_columns.is_empty() {
        return Err(DataDiffError::NoSharedColumns);
    }

    // 共享列必须完整覆盖主键列
    let shared_keys: HashSet<String> = dest_shared_columns
        .iter()
        .map(|col| ident_key(col, kind))
        .collect();
    if !dest_pk_columns
        .iter()
        .all(|pk| shared_keys.contains(&ident_key(pk, kind)))
    {
        return Err(DataDiffError::PkMismatch);
    }

    Ok(AlignedSchema {
        source_pk_columns,
        dest_pk_columns,
        source_shared_columns,
        dest_shared_columns,
    })
}

fn column_positions(
    row_columns: &[String],
    target_columns: &[String],
    kind: DriverKind,
) -> Result<Vec<usize>, DataDiffError> {
    let mut pos_by_key: HashMap<String, usize> = HashMap::with_capacity(row_columns.len());
    for (idx, name) in row_columns.iter().enumerate() {
        pos_by_key.entry(ident_key(name, kind)).or_insert(idx);
    }
    target_columns
        .iter()
        .map(|name| {
            pos_by_key
                .get(&ident_key(name, kind))
                .copied()
                .ok_or(DataDiffError::Driver(DriverError::InvalidIdentifier))
        })
        .collect()
}

/// 按主键元组索引的共享列行映射。
type RowIndexMap = BTreeMap<Vec<Option<String>>, Vec<Option<String>>>;

fn index_rows_by_pk(
    row_columns: &[String],
    rows: &[Vec<Option<String>>],
    pk_columns: &[String],
    shared_columns: &[String],
    kind: DriverKind,
) -> Result<RowIndexMap, DataDiffError> {
    let pk_positions = column_positions(row_columns, pk_columns, kind)?;
    let shared_positions = column_positions(row_columns, shared_columns, kind)?;
    let mut map = BTreeMap::new();

    for row in rows {
        let mut pk_vals = Vec::with_capacity(pk_positions.len());
        for &pos in &pk_positions {
            let val = row.get(pos).cloned().flatten();
            if val.as_deref().is_some_and(is_opaque_cell_marker) {
                return Err(DataDiffError::UnsupportedColumnType);
            }
            pk_vals.push(val);
        }
        let mut shared_vals = Vec::with_capacity(shared_positions.len());
        for &pos in &shared_positions {
            let val = row.get(pos).cloned().flatten();
            if val.as_deref().is_some_and(is_opaque_cell_marker) {
                return Err(DataDiffError::UnsupportedColumnType);
            }
            shared_vals.push(val);
        }
        map.insert(pk_vals, shared_vals);
    }
    Ok(map)
}

fn encode_pk_key(pk_values: &[Option<String>]) -> String {
    let array: Vec<sqlx::types::JsonValue> = pk_values
        .iter()
        .map(|v| match v {
            Some(s) => sqlx::types::JsonValue::String(s.clone()),
            None => sqlx::types::JsonValue::Null,
        })
        .collect();
    sqlx::types::JsonValue::Array(array).to_string()
}

fn diff_row_maps(
    pk_columns: Vec<String>,
    shared_columns: Vec<String>,
    source_total: usize,
    dest_total: usize,
    source_map: &RowIndexMap,
    dest_map: &RowIndexMap,
) -> DataDiffResult {
    let mut unchanged_count = 0usize;
    let mut rows = Vec::new();

    for (pk_values, src_vals) in source_map {
        let key = encode_pk_key(pk_values);
        match dest_map.get(pk_values) {
            None => rows.push(DataDiffRow {
                key,
                kind: DataDiffKind::Added,
                pk_values: pk_values.clone(),
                source_values: Some(src_vals.clone()),
                dest_values: None,
                changed_columns: Vec::new(),
            }),
            Some(dst_vals) => {
                let changed_columns: Vec<usize> = src_vals
                    .iter()
                    .zip(dst_vals.iter())
                    .enumerate()
                    .filter_map(|(idx, (s, d))| if s != d { Some(idx) } else { None })
                    .collect();
                if changed_columns.is_empty() {
                    unchanged_count += 1;
                } else {
                    rows.push(DataDiffRow {
                        key,
                        kind: DataDiffKind::Modified,
                        pk_values: pk_values.clone(),
                        source_values: Some(src_vals.clone()),
                        dest_values: Some(dst_vals.clone()),
                        changed_columns,
                    });
                }
            }
        }
    }

    for (pk_values, dst_vals) in dest_map {
        if !source_map.contains_key(pk_values) {
            rows.push(DataDiffRow {
                key: encode_pk_key(pk_values),
                kind: DataDiffKind::Deleted,
                pk_values: pk_values.clone(),
                source_values: None,
                dest_values: Some(dst_vals.clone()),
                changed_columns: Vec::new(),
            });
        }
    }

    rows.sort_by(|a, b| a.pk_values.cmp(&b.pk_values));
    DataDiffResult {
        pk_columns,
        shared_columns,
        source_total,
        dest_total,
        unchanged_count,
        rows,
    }
}

/// 对比源表与目标表的数据差异（FR-261c）。
pub async fn compare_table_data(
    source: &dyn Driver,
    source_scope: &MetadataScope,
    source_table: &str,
    dest: &dyn Driver,
    dest_scope: &MetadataScope,
    dest_table: &str,
    cancel_token: CancellationToken,
) -> Result<DataDiffResult, DataDiffError> {
    if cancel_token.is_cancelled() {
        return Err(DataDiffError::Driver(DriverError::QueryCancelled));
    }
    let kind = source.kind();
    if kind != dest.kind() {
        return Err(DataDiffError::CrossDriver);
    }

    let (source_cols, source_constraints, dest_cols, dest_constraints) = tokio::try_join!(
        source.list_columns(source_scope, source_table),
        source.list_constraints(source_scope, source_table),
        dest.list_columns(dest_scope, dest_table),
        dest.list_constraints(dest_scope, dest_table),
    )?;

    let aligned = align_schema(
        kind,
        &source_cols,
        &source_constraints,
        &dest_cols,
        &dest_constraints,
    )?;

    let source_query = TableBrowseQuery {
        filters: Vec::new(),
        raw_where: None,
        order: Some(TableOrder {
            column: aligned.source_pk_columns[0].clone(),
            descending: false,
        }),
        limit: DATA_DIFF_MAX_ROWS,
        offset: 0,
        read_timeout: None,
    };
    let dest_query = TableBrowseQuery {
        filters: Vec::new(),
        raw_where: None,
        order: Some(TableOrder {
            column: aligned.dest_pk_columns[0].clone(),
            descending: false,
        }),
        limit: DATA_DIFF_MAX_ROWS,
        offset: 0,
        read_timeout: None,
    };

    let (source_page, dest_page) = tokio::try_join!(
        source.browse_table(
            source_scope,
            source_table,
            &source_query,
            cancel_token.clone()
        ),
        dest.browse_table(dest_scope, dest_table, &dest_query, cancel_token),
    )?;

    // 关键上限守卫：绝不单独信任可能因 5s COUNT(*) 超时而为 None 的 total
    if source_page
        .total
        .is_some_and(|t| t > DATA_DIFF_MAX_ROWS as u64)
        || source_page.has_next_page
        || dest_page
            .total
            .is_some_and(|t| t > DATA_DIFF_MAX_ROWS as u64)
        || dest_page.has_next_page
    {
        return Err(DataDiffError::TableTooLarge);
    }

    let source_map = index_rows_by_pk(
        &source_page.row_set.columns,
        &source_page.row_set.rows,
        &aligned.source_pk_columns,
        &aligned.source_shared_columns,
        kind,
    )?;
    let dest_map = index_rows_by_pk(
        &dest_page.row_set.columns,
        &dest_page.row_set.rows,
        &aligned.dest_pk_columns,
        &aligned.dest_shared_columns,
        kind,
    )?;

    Ok(diff_row_maps(
        aligned.dest_pk_columns,
        aligned.dest_shared_columns,
        source_page.row_set.rows.len(),
        dest_page.row_set.rows.len(),
        &source_map,
        &dest_map,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        ApplyEditsResult, BulkInsertResult, DatabaseMeta, DriverCloseFuture, DriverFuture,
        DriverSession, IndexMeta, MultiQueryResult, QueryOptions, RowSet, SchemaMeta,
        TableBrowseResult, TableEdit, TableMeta, TableOverview, TriggerMeta,
    };

    struct MockDriver {
        kind: DriverKind,
        columns: Vec<ColumnMeta>,
        constraints: Vec<ConstraintMeta>,
        browse_result: TableBrowseResult,
    }

    impl MockDriver {
        fn new(
            kind: DriverKind,
            columns: Vec<ColumnMeta>,
            constraints: Vec<ConstraintMeta>,
            browse_result: TableBrowseResult,
        ) -> Self {
            Self {
                kind,
                columns,
                constraints,
                browse_result,
            }
        }
    }

    impl Driver for MockDriver {
        fn kind(&self) -> DriverKind {
            self.kind
        }
        fn ping(&self) -> DriverFuture<'_, i64> {
            Box::pin(async { Ok(1) })
        }
        fn list_databases(&self) -> DriverFuture<'_, Vec<DatabaseMeta>> {
            Box::pin(async { Ok(vec![]) })
        }
        fn list_schemas<'a>(&'a self, _database: &'a str) -> DriverFuture<'a, Vec<SchemaMeta>> {
            Box::pin(async { Ok(vec![]) })
        }
        fn list_tables<'a>(
            &'a self,
            _scope: &'a MetadataScope,
        ) -> DriverFuture<'a, Vec<TableMeta>> {
            Box::pin(async { Ok(vec![]) })
        }
        fn list_columns<'a>(
            &'a self,
            _scope: &'a MetadataScope,
            _table: &'a str,
        ) -> DriverFuture<'a, Vec<ColumnMeta>> {
            let cols = self.columns.clone();
            Box::pin(async move { Ok(cols) })
        }
        fn list_indexes<'a>(
            &'a self,
            _scope: &'a MetadataScope,
            _table: &'a str,
        ) -> DriverFuture<'a, Vec<IndexMeta>> {
            Box::pin(async { Ok(vec![]) })
        }
        fn list_constraints<'a>(
            &'a self,
            _scope: &'a MetadataScope,
            _table: &'a str,
        ) -> DriverFuture<'a, Vec<ConstraintMeta>> {
            let cons = self.constraints.clone();
            Box::pin(async move { Ok(cons) })
        }
        fn get_view_definition<'a>(
            &'a self,
            _scope: &'a MetadataScope,
            _view: &'a str,
        ) -> DriverFuture<'a, Option<String>> {
            Box::pin(async { Ok(None) })
        }
        fn list_triggers<'a>(
            &'a self,
            _scope: &'a MetadataScope,
            _table: &'a str,
        ) -> DriverFuture<'a, Vec<TriggerMeta>> {
            Box::pin(async { Ok(vec![]) })
        }
        fn schema_overview<'a>(
            &'a self,
            _scope: &'a MetadataScope,
        ) -> DriverFuture<'a, Vec<TableOverview>> {
            Box::pin(async { Ok(vec![]) })
        }
        fn query<'a>(
            &'a self,
            _sql: &'a str,
            _options: QueryOptions,
            _cancel_token: CancellationToken,
        ) -> DriverFuture<'a, RowSet> {
            Box::pin(async { Err(DriverError::InvalidSql) })
        }
        fn begin_session(&self) -> DriverFuture<'_, Box<dyn DriverSession>> {
            Box::pin(async { Err(DriverError::InvalidSql) })
        }
        fn browse_table<'a>(
            &'a self,
            _scope: &'a MetadataScope,
            _table: &'a str,
            _query: &'a TableBrowseQuery,
            _cancel_token: CancellationToken,
        ) -> DriverFuture<'a, TableBrowseResult> {
            let res = self.browse_result.clone();
            Box::pin(async move { Ok(res) })
        }
        fn query_many<'a>(
            &'a self,
            _sql: &'a str,
            _options: QueryOptions,
            _cancel_token: CancellationToken,
        ) -> DriverFuture<'a, MultiQueryResult> {
            Box::pin(async { Err(DriverError::InvalidSql) })
        }
        fn apply_table_edits<'a>(
            &'a self,
            _scope: &'a MetadataScope,
            _table: &'a str,
            _pk_columns: &'a [String],
            _edits: &'a [TableEdit],
            _cancel_token: CancellationToken,
        ) -> DriverFuture<'a, ApplyEditsResult> {
            Box::pin(async { Ok(ApplyEditsResult { applied: 0 }) })
        }
        fn bulk_insert_rows<'a>(
            &'a self,
            _scope: &'a MetadataScope,
            _table: &'a str,
            _columns: &'a [String],
            _rows: &'a [Vec<Option<String>>],
            _transactional: bool,
            _cancel_token: CancellationToken,
        ) -> DriverFuture<'a, BulkInsertResult> {
            Box::pin(async {
                Ok(BulkInsertResult {
                    inserted: 0,
                    failed_rows: vec![],
                })
            })
        }
        fn close(&self) -> DriverCloseFuture<'_> {
            Box::pin(async {})
        }
    }

    fn col(name: &str, data_type: &str) -> ColumnMeta {
        ColumnMeta {
            name: name.to_string(),
            data_type: data_type.to_string(),
            nullable: true,
            column_key: String::new(),
            default_value: None,
            comment: None,
            enum_values: None,
        }
    }

    fn pk_constraint(cols: &[&str]) -> ConstraintMeta {
        ConstraintMeta {
            name: "PRIMARY".to_string(),
            constraint_type: "PRIMARY KEY".to_string(),
            columns: cols.iter().map(|s| (*s).to_string()).collect(),
            reference: None,
        }
    }

    fn page(
        columns: &[&str],
        rows: Vec<Vec<Option<&str>>>,
        total: Option<u64>,
        has_next_page: bool,
    ) -> TableBrowseResult {
        TableBrowseResult {
            row_set: RowSet {
                columns: columns.iter().map(|s| (*s).to_string()).collect(),
                rows: rows
                    .into_iter()
                    .map(|r| r.into_iter().map(|c| c.map(str::to_string)).collect())
                    .collect(),
                truncated: false,
            },
            total,
            has_next_page,
        }
    }

    #[tokio::test]
    async fn rejects_cross_driver_comparison() {
        let src = MockDriver::new(
            DriverKind::MySql,
            vec![col("id", "int")],
            vec![pk_constraint(&["id"])],
            page(&["id"], vec![], Some(0), false),
        );
        let dst = MockDriver::new(
            DriverKind::PostgreSql,
            vec![col("id", "integer")],
            vec![pk_constraint(&["id"])],
            page(&["id"], vec![], Some(0), false),
        );
        let err = compare_table_data(
            &src,
            &MetadataScope::mysql("db"),
            "t",
            &dst,
            &MetadataScope::postgresql("db", "public"),
            "t",
            CancellationToken::new(),
        )
        .await
        .unwrap_err();
        assert_eq!(err.i18n_key(), "error.diff.cross_driver");
    }

    #[tokio::test]
    async fn rejects_missing_primary_key_and_pk_mismatch() {
        let src_no_pk = MockDriver::new(
            DriverKind::Sqlite,
            vec![col("id", "INTEGER")],
            vec![],
            page(&["id"], vec![], Some(0), false),
        );
        let dst_pk = MockDriver::new(
            DriverKind::Sqlite,
            vec![col("id", "INTEGER")],
            vec![pk_constraint(&["id"])],
            page(&["id"], vec![], Some(0), false),
        );
        let err = compare_table_data(
            &src_no_pk,
            &MetadataScope::sqlite("main"),
            "t",
            &dst_pk,
            &MetadataScope::sqlite("main"),
            "t",
            CancellationToken::new(),
        )
        .await
        .unwrap_err();
        assert_eq!(err.i18n_key(), "error.driver.no_primary_key");

        let src_other_pk = MockDriver::new(
            DriverKind::PostgreSql,
            vec![col("id", "integer"), col("code", "text")],
            vec![pk_constraint(&["code"])],
            page(&["id", "code"], vec![], Some(0), false),
        );
        let dst_pg = MockDriver::new(
            DriverKind::PostgreSql,
            vec![col("id", "integer"), col("code", "text")],
            vec![pk_constraint(&["id"])],
            page(&["id", "code"], vec![], Some(0), false),
        );
        let err = compare_table_data(
            &src_other_pk,
            &MetadataScope::postgresql("db", "public"),
            "t",
            &dst_pg,
            &MetadataScope::postgresql("db", "public"),
            "t",
            CancellationToken::new(),
        )
        .await
        .unwrap_err();
        assert_eq!(err.i18n_key(), "error.diff.pk_mismatch");
    }

    #[tokio::test]
    async fn rejects_table_too_large_even_when_count_times_out_to_none() {
        let src = MockDriver::new(
            DriverKind::Sqlite,
            vec![col("id", "INTEGER")],
            vec![pk_constraint(&["id"])],
            // COUNT(*) 超时降级 total = None，但 has_next_page = true 必须拦截
            page(&["id"], vec![vec![Some("1")]], None, true),
        );
        let dst = MockDriver::new(
            DriverKind::Sqlite,
            vec![col("id", "INTEGER")],
            vec![pk_constraint(&["id"])],
            page(&["id"], vec![], Some(0), false),
        );
        let err = compare_table_data(
            &src,
            &MetadataScope::sqlite("main"),
            "t",
            &dst,
            &MetadataScope::sqlite("main"),
            "t",
            CancellationToken::new(),
        )
        .await
        .unwrap_err();
        assert_eq!(err.i18n_key(), "error.diff.table_too_large");

        // total > 10_000 也必须拦截
        let dst_large = MockDriver::new(
            DriverKind::Sqlite,
            vec![col("id", "INTEGER")],
            vec![pk_constraint(&["id"])],
            page(&["id"], vec![], Some(10_001), false),
        );
        let src_ok = MockDriver::new(
            DriverKind::Sqlite,
            vec![col("id", "INTEGER")],
            vec![pk_constraint(&["id"])],
            page(&["id"], vec![], Some(1), false),
        );
        let err = compare_table_data(
            &src_ok,
            &MetadataScope::sqlite("main"),
            "t",
            &dst_large,
            &MetadataScope::sqlite("main"),
            "t",
            CancellationToken::new(),
        )
        .await
        .unwrap_err();
        assert_eq!(err.i18n_key(), "error.diff.table_too_large");
    }

    #[tokio::test]
    async fn rejects_binary_declared_types_and_opaque_cell_markers() {
        let src_blob = MockDriver::new(
            DriverKind::PostgreSql,
            vec![col("id", "integer"), col("payload", "bytea")],
            vec![pk_constraint(&["id"])],
            page(&["id", "payload"], vec![], Some(0), false),
        );
        let dst_blob = MockDriver::new(
            DriverKind::PostgreSql,
            vec![col("id", "integer"), col("payload", "bytea")],
            vec![pk_constraint(&["id"])],
            page(&["id", "payload"], vec![], Some(0), false),
        );
        let err = compare_table_data(
            &src_blob,
            &MetadataScope::postgresql("db", "public"),
            "t",
            &dst_blob,
            &MetadataScope::postgresql("db", "public"),
            "t",
            CancellationToken::new(),
        )
        .await
        .unwrap_err();
        assert_eq!(err.i18n_key(), "error.diff.unsupported_column_type");

        // 动态类型单元格解码出 <16 bytes> 或 <unsupported> 也必须拦截
        let src_marker = MockDriver::new(
            DriverKind::Sqlite,
            vec![col("id", "INTEGER"), col("payload", "")],
            vec![pk_constraint(&["id"])],
            page(
                &["id", "payload"],
                vec![vec![Some("1"), Some("<16 bytes>")]],
                Some(1),
                false,
            ),
        );
        let dst_marker = MockDriver::new(
            DriverKind::Sqlite,
            vec![col("id", "INTEGER"), col("payload", "")],
            vec![pk_constraint(&["id"])],
            page(
                &["id", "payload"],
                vec![vec![Some("1"), Some("<16 bytes>")]],
                Some(1),
                false,
            ),
        );
        let err = compare_table_data(
            &src_marker,
            &MetadataScope::sqlite("main"),
            "t",
            &dst_marker,
            &MetadataScope::sqlite("main"),
            "t",
            CancellationToken::new(),
        )
        .await
        .unwrap_err();
        assert_eq!(err.i18n_key(), "error.diff.unsupported_column_type");
    }

    #[tokio::test]
    async fn compares_added_modified_deleted_distinguishes_null_empty_and_aligns_composite_pk() {
        // 源表复合主键顺序为 (b, a)、列顺序不同；目标表主键为 (a, b)
        let src = MockDriver::new(
            DriverKind::MySql,
            vec![
                col("b", "varchar(10)"),
                col("a", "int"),
                col("Note", "text"),
                col("src_only", "text"),
            ],
            vec![pk_constraint(&["b", "a"])],
            page(
                &["b", "a", "Note", "src_only"],
                vec![
                    vec![Some("k1"), Some("1"), Some(""), Some("x")],
                    vec![Some("k2"), Some("2"), Some("same"), Some("x")],
                    vec![Some("k3"), Some("3"), Some("new"), Some("x")],
                ],
                Some(3),
                false,
            ),
        );
        let dst = MockDriver::new(
            DriverKind::MySql,
            vec![
                col("a", "int"),
                col("b", "varchar(10)"),
                col("note", "text"),
                col("dst_only", "text"),
            ],
            vec![pk_constraint(&["a", "b"])],
            page(
                &["a", "b", "note", "dst_only"],
                vec![
                    vec![Some("1"), Some("k1"), None, Some("y")],
                    vec![Some("2"), Some("k2"), Some("same"), Some("y")],
                    vec![Some("4"), Some("k4"), Some("old"), Some("y")],
                ],
                Some(3),
                false,
            ),
        );

        let result = compare_table_data(
            &src,
            &MetadataScope::mysql("db1"),
            "t",
            &dst,
            &MetadataScope::mysql("db2"),
            "t",
            CancellationToken::new(),
        )
        .await
        .expect("对比应成功");

        assert_eq!(result.pk_columns, vec!["a", "b"]);
        assert_eq!(result.shared_columns, vec!["a", "b", "note"]);
        assert_eq!(result.source_total, 3);
        assert_eq!(result.dest_total, 3);
        assert_eq!(result.unchanged_count, 1);
        assert_eq!(result.rows.len(), 3);

        // (1, k1): "" vs NULL -> Modified on column index 2 ("note")
        assert_eq!(result.rows[0].kind, DataDiffKind::Modified);
        assert_eq!(result.rows[0].key, "[\"1\",\"k1\"]");
        assert_eq!(result.rows[0].changed_columns, vec![2]);

        // (3, k3): Added
        assert_eq!(result.rows[1].kind, DataDiffKind::Added);
        assert_eq!(result.rows[1].key, "[\"3\",\"k3\"]");

        // (4, k4): Deleted
        assert_eq!(result.rows[2].kind, DataDiffKind::Deleted);
        assert_eq!(result.rows[2].key, "[\"4\",\"k4\"]");
    }

    #[test]
    fn opaque_type_and_marker_helpers_handle_edge_cases() {
        assert!(is_opaque_declared_type("BYTEA"));
        assert!(is_opaque_declared_type("varbinary(64)"));
        assert!(is_opaque_declared_type("BIT(8)"));
        assert!(!is_opaque_declared_type("BIGINT"));
        assert!(!is_opaque_declared_type("varchar(255)"));
        assert!(!is_opaque_declared_type(""));

        assert!(is_opaque_cell_marker("<unsupported>"));
        assert!(is_opaque_cell_marker("<16 bytes>"));
        assert!(!is_opaque_cell_marker("<abc bytes>"));
        assert!(!is_opaque_cell_marker("normal text"));
    }
}
