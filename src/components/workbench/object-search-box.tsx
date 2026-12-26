"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { SearchIcon, XIcon } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import type {
  ColumnMeta,
  ConstraintMeta,
  DatabaseMeta,
  IndexMeta,
  SchemaMeta,
  TableMeta,
} from "@/lib/tauri-api";

export interface ObjectSearchBoxProps {
  databases: DatabaseMeta[];
  schemas: SchemaMeta[];
  tables: TableMeta[];
  columnsByTable: Record<string, ColumnMeta[]>;
  indexesByTable: Record<string, IndexMeta[]>;
  constraintsByTable: Record<string, ConstraintMeta[]>;
  onSelectDb: (db: string) => Promise<void>;
  onSelectSchema: (schema: string) => Promise<void>;
  onLocateTable: (table: string) => void;
}

interface ObjectSearchHit {
  key: string;
  kind: string;
  name: string;
  detail?: string;
  onPick: () => void;
}

/**
 * 数据库对象浮层即时搜索框（Apple HIG §3.3.1 / FR-241）：
 * 匹配结果以绝对定位毛玻璃浮层展示，彻底消除文档流推挤整棵对象树的跳动。
 */
export function ObjectSearchBox({
  databases,
  schemas,
  tables,
  columnsByTable,
  indexesByTable,
  constraintsByTable,
  onSelectDb,
  onSelectSchema,
  onLocateTable,
}: ObjectSearchBoxProps) {
  const [query, setQuery] = useState("");
  const [focused, setFocused] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function onPointerDown(event: PointerEvent) {
      if (boxRef.current && !boxRef.current.contains(event.target as Node)) {
        setFocused(false);
      }
    }
    window.addEventListener("pointerdown", onPointerDown);
    return () => window.removeEventListener("pointerdown", onPointerDown);
  }, []);

  const results = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return [];
    const hits: ObjectSearchHit[] = [];
    const includes = (value: string) => value.toLowerCase().includes(needle);
    const finish = () => {
      setQuery("");
      setFocused(false);
    };

    for (const db of databases) {
      if (includes(db.name)) {
        hits.push({
          key: `db:${db.name}`,
          kind: "数据库",
          name: db.name,
          onPick: () => {
            void onSelectDb(db.name);
            finish();
          },
        });
      }
    }
    for (const schema of schemas) {
      if (includes(schema.name)) {
        hits.push({
          key: `schema:${schema.name}`,
          kind: "Schema",
          name: schema.name,
          onPick: () => {
            void onSelectSchema(schema.name);
            finish();
          },
        });
      }
    }
    for (const table of tables) {
      if (includes(table.name)) {
        hits.push({
          key: `table:${table.name}`,
          kind: "表",
          name: table.name,
          detail: table.comment ?? undefined,
          onPick: () => {
            onLocateTable(table.name);
            finish();
          },
        });
      }
    }
    for (const [table, cols] of Object.entries(columnsByTable)) {
      for (const col of cols) {
        if (includes(col.name)) {
          hits.push({
            key: `col:${table}.${col.name}`,
            kind: "列",
            name: col.name,
            detail: table,
            onPick: () => {
              onLocateTable(table);
              finish();
            },
          });
        }
      }
    }
    for (const [table, items] of Object.entries(indexesByTable)) {
      for (const index of items) {
        if (includes(index.name)) {
          hits.push({
            key: `idx:${table}.${index.name}`,
            kind: "索引",
            name: index.name,
            detail: table,
            onPick: () => {
              onLocateTable(table);
              finish();
            },
          });
        }
      }
    }
    for (const [table, items] of Object.entries(constraintsByTable)) {
      for (const constraint of items) {
        if (includes(constraint.name)) {
          hits.push({
            key: `con:${table}.${constraint.name}`,
            kind: "约束",
            name: constraint.name,
            detail: table,
            onPick: () => {
              onLocateTable(table);
              finish();
            },
          });
        }
      }
    }
    return hits.slice(0, 50);
  }, [
    query,
    databases,
    schemas,
    tables,
    columnsByTable,
    indexesByTable,
    constraintsByTable,
    onSelectDb,
    onSelectSchema,
    onLocateTable,
  ]);

  const openPopover = focused && query.trim().length > 0;

  return (
    <div ref={boxRef} className="relative mb-1.5">
      <SearchIcon
        className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground"
        strokeWidth={1.75}
        aria-hidden="true"
      />
      <Input
        value={query}
        sizeVariant="sm"
        onFocus={() => setFocused(true)}
        onChange={(e) => {
          setQuery(e.target.value);
          setFocused(true);
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            setFocused(false);
            setQuery("");
          }
        }}
        placeholder="搜索表 / 列 / 索引 / 约束…"
        aria-label="搜索数据库对象"
        className="pr-6 pl-7"
      />
      {query && (
        <button
          type="button"
          onClick={() => setQuery("")}
          aria-label="清空对象搜索"
          className="absolute top-1/2 right-1 inline-flex size-5 -translate-y-1/2 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <XIcon className="size-3" strokeWidth={1.75} />
        </button>
      )}

      {openPopover && (
        <div className="surface-frosted absolute top-full right-0 left-0 z-30 mt-1 max-h-64 overflow-y-auto rounded-xl border border-border p-1 shadow-xl">
          <p className="px-2 py-1 text-[10px] text-muted-foreground">
            仅搜索已加载范围（最多 50 条）
          </p>
          {results.length === 0 ? (
            <p className="px-2 py-2 text-xs text-muted-foreground">无匹配对象</p>
          ) : (
            results.map((result) => (
              <button
                key={result.key}
                type="button"
                onClick={result.onPick}
                className="flex w-full items-center gap-1.5 rounded-lg px-2 py-1.5 text-left text-xs transition-colors hover:bg-accent"
              >
                <Badge variant="muted" size="xs">
                  {result.kind}
                </Badge>
                <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                  {result.name}
                </span>
                {result.detail && (
                  <span className="max-w-24 shrink-0 truncate text-[10px] text-muted-foreground">
                    {result.detail}
                  </span>
                )}
              </button>
            ))
          )}
        </div>
      )}
    </div>
  );
}
