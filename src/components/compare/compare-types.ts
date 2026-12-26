// 双连接对比工作台共享类型、写入前二次核验与元数据加载 Hook（FR-220 / FR-261 / P0-02）

import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";

import { isReadOnly } from "@/lib/connection-meta";
import { preferredDatabase } from "@/lib/databases";
import {
  dbApi,
  type DatabaseMeta,
  type SchemaMeta,
  type StoredConnection,
} from "@/lib/tauri-api";
import type { OpenSessionInfo } from "@/stores/session-store";

/** 对比工作台顶层三模式：结构对比 / 数据对比 / 表数据拷贝 */
export type CompareMode = "schema" | "data" | "copy";

/** 单侧连接与库/Schema 选择状态 */
export interface SidePick {
  connectionId: string;
  database: string;
  schema: string;
}

export const EMPTY_SIDE_PICK: SidePick = {
  connectionId: "",
  database: "",
  schema: "",
};

/** 判断两侧是否指向同一个连接下的同一个库/Schema（PostgreSQL 需双方均已确定 schema） */
export function isSameSchemaScope(
  left: SidePick,
  right: SidePick,
  leftIsPg: boolean,
  rightIsPg: boolean,
): boolean {
  if (!left.connectionId || left.connectionId !== right.connectionId) return false;
  if (!left.database || left.database !== right.database) return false;
  if (leftIsPg !== rightIsPg) return false;
  if (leftIsPg) {
    if (!left.schema || !right.schema) return false;
    return left.schema === right.schema;
  }
  return true;
}

/**
 * 确认弹窗返回后再次校验写入目标会话、只读态与上下文代次（P0-02）：
 * 防止弹窗停留期间目标连接被断开、重连切换 sessionId、改为应用只读或对比/预览已过期。
 */
export function validateWriteTargetAfterConfirm(params: {
  targetConnectionId: string;
  expectedSessionId: string;
  expectedGen: number;
  currentGen: number;
  openSessions: OpenSessionInfo[];
  storedConnections: StoredConnection[];
}): string | null {
  if (params.currentGen !== params.expectedGen) {
    return "对比或预览上下文已变更，已中止写入，请重新核对后再执行。";
  }
  const session = params.openSessions.find(
    (item) => item.id === params.targetConnectionId,
  );
  if (!session) {
    return "目标连接已断开，已中止写入。";
  }
  if (session.sessionId !== params.expectedSessionId) {
    return "目标连接已重新建立会话，原快照已失效，请重新对比或预览后再执行。";
  }
  const stored = params.storedConnections.find(
    (item) => item.id === params.targetConnectionId,
  );
  if (isReadOnly(session.connection) || isReadOnly(stored)) {
    return "目标连接已设为应用只读，已拒绝写入。";
  }
  return null;
}

/**
 * 拉取单侧连接的库列表；连接变化时通过取消标记避免过期响应覆盖当前状态。
 * 尚未选库时自动落到 preferredDatabase（避开 SQLite temp），并通过回调触发代次失效。
 */
export function useSideDatabases(
  pick: SidePick,
  setDatabases: Dispatch<SetStateAction<DatabaseMeta[]>>,
  onAutoPickDatabase: (connectionId: string, database: string) => void,
) {
  const pickRef = useRef(pick);
  pickRef.current = pick;
  const onAutoPickRef = useRef(onAutoPickDatabase);
  onAutoPickRef.current = onAutoPickDatabase;

  useEffect(() => {
    const connectionId = pick.connectionId;
    if (!connectionId) {
      setDatabases([]);
      return;
    }
    let cancelled = false;
    void dbApi
      .listDatabases(connectionId)
      .then((databases) => {
        if (cancelled) return;
        setDatabases(databases);
        const current = pickRef.current;
        if (current.connectionId !== connectionId || current.database) return;
        const database = preferredDatabase(databases);
        if (database) {
          onAutoPickRef.current(connectionId, database);
        }
      })
      .catch(() => {
        if (!cancelled) setDatabases([]);
      });
    return () => {
      cancelled = true;
    };
  }, [pick.connectionId, setDatabases]);
}

/**
 * 拉取 PostgreSQL 单侧 Schema 列表：
 * - 以 loadedKey 精确追踪当前 (connectionId, database) 的加载态，消除首帧未置 loading 的竞态窗口；
 * - 自动选中默认 Schema 时通过 onAutoPickSchema 触发代次与快照失效（P0-02）。
 */
export function useSideSchemas(
  pick: SidePick,
  isPostgres: boolean,
  setSchemas: Dispatch<SetStateAction<SchemaMeta[]>>,
  onAutoPickSchema: (connectionId: string, database: string, schema: string) => void,
): { loading: boolean } {
  const pickRef = useRef(pick);
  pickRef.current = pick;
  const onAutoPickRef = useRef(onAutoPickSchema);
  onAutoPickRef.current = onAutoPickSchema;

  const scopeKey =
    isPostgres && pick.connectionId && pick.database
      ? `${pick.connectionId}\0${pick.database}`
      : "";
  const [loadedKey, setLoadedKey] = useState("");

  useEffect(() => {
    if (!scopeKey) {
      setSchemas([]);
      setLoadedKey("");
      return;
    }
    const { connectionId, database } = pickRef.current;
    let cancelled = false;
    void dbApi
      .listSchemas(connectionId, database)
      .then((schemas) => {
        if (cancelled) return;
        setSchemas(schemas);
        setLoadedKey(scopeKey);
        const current = pickRef.current;
        if (
          current.connectionId !== connectionId ||
          current.database !== database ||
          current.schema
        ) {
          return;
        }
        const def =
          schemas.find((s) => s.isDefault)?.name ?? schemas[0]?.name ?? "public";
        onAutoPickRef.current(connectionId, database, def);
      })
      .catch(() => {
        if (cancelled) return;
        setSchemas([]);
        setLoadedKey(scopeKey);
      });
    return () => {
      cancelled = true;
    };
  }, [scopeKey, setSchemas]);

  return { loading: Boolean(scopeKey) && loadedKey !== scopeKey };
}
