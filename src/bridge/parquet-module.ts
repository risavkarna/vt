/**
 * A read-only Parquet virtual table module for Quereus (ADR-0010 amendment of 2026-12-15, issue
 * #852 first slice): the module contract, proven against Quereus 6.1.1 as pinned, with real
 * Parquet decoding left behind the adapter (`ParquetBridge`). No adapter ships yet: a Rust crate
 * or `apache-arrow` in JS is a separate pinned-dependency decision the amendment records as not
 * taken. This file is the one place in vt a Parquet reading depends on GotChoices' Quereus
 * virtual-table API, beside `quereus-storage.ts`.
 *
 * The contract as Quereus 6.1.1 actually has it (probed, not assumed from the issue sketch):
 * columns are declared in the DDL (`CREATE TABLE t (a integer, b text) USING parquet
 * (fileUri='...')`), planning is module-level (`getBestAccessPlan(db, tableInfo, request)`), there
 * is no plan-data field to carry (pushed filters arrive in `query()` as `FilterInfo` constraints
 * and args), and `connect()` may be called without a schema, so the module keeps its own registry
 * from `create()`. Writes are refused in `update()`; `destroy()` forgets the registration and
 * touches no file.
 *
 * @module
 */

import {
  Database,
  IndexConstraintOp,
  VirtualTable,
  type BestAccessPlanRequest,
  type BestAccessPlanResult,
  type FilterInfo,
  type Row,
  type SqlValue,
  type TableSchema,
  type UpdateArgs,
  type UpdateResult,
  type VirtualTableModule,
} from '@quereus/quereus';

export type { SqlValue } from '@quereus/quereus';

/** One pushed-down predicate, in the bridge adapter's terms. `IN` is not claimed yet. */
export interface ParquetFilter {
  readonly column: string;
  readonly op: '=' | '>' | '>=' | '<' | '<=';
  readonly values: readonly SqlValue[];
}

/**
 * Decodes Parquet files for the module: the schema a file has, and its rows under a column
 * projection and pushed filters. Rows come back aligned to `projectedColumns`, in Quereus'
 * `SqlValue` forms for the declared column types. The adapter owns format versions, schema
 * fingerprinting, and any network or object-store access its URI kind implies; the module owns
 * no file and opens nothing itself.
 */
export interface ParquetBridge {
  getSchema(fileUri: string): Promise<{
    readonly columns: readonly string[];
    readonly rowCount: number;
  }>;
  scan(
    fileUri: string,
    projectedColumns: readonly string[],
    filters: readonly ParquetFilter[],
  ): AsyncIterable<readonly SqlValue[]>;
}

/** Module arguments as the parser hands them over: keys arrive lowercased (`fileuri`). */
export interface ParquetConfig {
  readonly fileuri?: SqlValue;
  readonly fileUri?: SqlValue;
  readonly _readCommitted?: boolean;
}

const OP_OF: Readonly<Record<string, ParquetFilter['op']>> = {
  '=': '=',
  '>': '>',
  '>=': '>=',
  '<': '<',
  '<=': '<=',
};

const OPCODE_OF: Readonly<Partial<Record<IndexConstraintOp, ParquetFilter['op']>>> = {
  [IndexConstraintOp.EQ]: '=',
  [IndexConstraintOp.GT]: '>',
  [IndexConstraintOp.GE]: '>=',
  [IndexConstraintOp.LT]: '<',
  [IndexConstraintOp.LE]: '<=',
};

interface Registered {
  readonly fileUri: string;
  readonly columns: readonly string[];
  readonly rowCount: number;
}

const uriOf = (config: ParquetConfig): string => {
  const raw = config.fileuri ?? config.fileUri;
  if (typeof raw !== 'string' || raw === '') throw new Error('parquet table requires a fileUri');
  return raw;
};

/** A Quereus database with the parquet module registered under `name` (default `parquet`). */
export function openParquetDatabase(bridge: ParquetBridge, name = 'parquet'): Database {
  const db = new Database();
  db.registerModule(name, new ParquetModule(bridge));
  return db;
}

export class ParquetModule implements VirtualTableModule<ParquetTable, ParquetConfig> {
  private readonly tables = new Map<string, Registered>();

  constructor(private readonly bridge: ParquetBridge) {}

  private key(schemaName: string, tableName: string): string {
    return `${schemaName}.${tableName}`.toLowerCase();
  }

  private async register(
    schemaName: string,
    tableName: string,
    declared: readonly string[],
    fileUri: string,
  ): Promise<Registered> {
    const schema = await this.bridge.getSchema(fileUri);
    const same =
      schema.columns.length === declared.length &&
      schema.columns.every((c, i) => c === declared[i]);
    if (!same)
      throw new Error(
        `parquet file ${fileUri} has columns [${schema.columns.join(', ')}], ` +
          `the table declares [${declared.join(', ')}]`,
      );
    const reg: Registered = { fileUri, columns: [...declared], rowCount: schema.rowCount };
    this.tables.set(this.key(schemaName, tableName), reg);
    return reg;
  }

  async create(db: Database, tableSchema: TableSchema): Promise<ParquetTable> {
    const declared = tableSchema.columns.map((c) => c.name);
    const reg = await this.register(
      tableSchema.schemaName,
      tableSchema.name,
      declared,
      uriOf((tableSchema.vtabArgs ?? {}) as ParquetConfig),
    );
    return new ParquetTable(
      db,
      this,
      this.bridge,
      reg,
      tableSchema.schemaName,
      tableSchema.name,
      tableSchema,
    );
  }

  async connect(
    db: Database,
    _pAux: unknown,
    _moduleName: string,
    schemaName: string,
    tableName: string,
    options: ParquetConfig,
    tableSchema?: TableSchema,
  ): Promise<ParquetTable> {
    const reg =
      this.tables.get(this.key(schemaName, tableName)) ??
      (await this.register(
        schemaName,
        tableName,
        (tableSchema?.columns ?? []).map((c) => c.name),
        uriOf(options),
      ));
    return new ParquetTable(db, this, this.bridge, reg, schemaName, tableName, tableSchema);
  }

  async destroy(
    _db: Database,
    _pAux: unknown,
    _moduleName: string,
    schemaName: string,
    tableName: string,
  ): Promise<void> {
    this.tables.delete(this.key(schemaName, tableName));
  }

  getBestAccessPlan(
    _db: Database,
    tableInfo: TableSchema,
    request: BestAccessPlanRequest,
  ): BestAccessPlanResult {
    const reg = this.tables.get(this.key(tableInfo.schemaName, tableInfo.name));
    const handledFilters = request.filters.map(
      (f) => f.usable === true && OP_OF[f.op as string] !== undefined,
    );
    const rows = reg?.rowCount;
    return {
      handledFilters,
      cost: rows === undefined ? 1 : Math.max(1, rows * 0.01),
      rows,
    };
  }
}

class ParquetTable extends VirtualTable {
  constructor(
    db: Database,
    module: ParquetModule,
    private readonly bridge: ParquetBridge,
    private readonly reg: Registered,
    schemaName: string,
    tableName: string,
    schema?: TableSchema,
  ) {
    super(db, module, schemaName, tableName);
    if (schema !== undefined) this.tableSchema = schema;
  }

  async disconnect(): Promise<void> {}

  async *query(filterInfo: FilterInfo): AsyncIterable<Row> {
    const filters: ParquetFilter[] = [];
    for (const { constraint, argvIndex } of filterInfo.constraints) {
      const op = OPCODE_OF[constraint.op];
      const column = this.reg.columns[constraint.iColumn];
      if (op === undefined || column === undefined || argvIndex < 1) continue;
      filters.push({ column, op, values: [filterInfo.args[argvIndex - 1] ?? null] });
    }
    const projected =
      filterInfo.requiredColumns === undefined
        ? this.reg.columns
        : [...filterInfo.requiredColumns]
            .sort((a, b) => a - b)
            .map((i) => this.reg.columns[i] as string);
    const at = projected.map((name) => this.reg.columns.indexOf(name));
    for await (const values of this.bridge.scan(this.reg.fileUri, projected, filters)) {
      if (values.length !== projected.length)
        throw new Error(
          `parquet scan of ${this.reg.fileUri} returned ${values.length} values ` +
            `for ${projected.length} projected columns`,
        );
      const row: SqlValue[] = new Array(this.reg.columns.length).fill(null);
      at.forEach((col, i) => {
        row[col] = values[i] ?? null;
      });
      yield row;
    }
  }

  async update(_args: UpdateArgs): Promise<UpdateResult> {
    throw new Error(`parquet table "${this.tableName}" is read-only`);
  }
}
