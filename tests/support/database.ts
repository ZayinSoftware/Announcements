import { readFile } from "node:fs/promises";
import path from "node:path";
import type {
  ModuleDatabaseExecutor,
  ModuleDatabaseParameter,
  ModuleDatabaseQuery,
  ModuleDatabaseTransaction,
  ModuleDatabaseTransactionOptions,
  ModuleDatabaseValue,
} from "@ekklesia/module-database";
import { parseDrizzleMigrationJournal } from "@ekklesia/module-sdk";
import { PGlite, type Results } from "@electric-sql/pglite";

/**
 * A real PostgreSQL for the tests, running in this process, holding this module's own migrations and
 * reached the way the module reaches it on a server: through the Module Database ABI v1 executor.
 *
 * The executor treats values as Ekklesia's does (platform ADR 0050). Every parameter travels as text,
 * and anything the ABI does not carry, such as a `Date`, is refused. Results come back as positional
 * rows of PostgreSQL's own text, with only booleans, small integers and floats decoded.
 *
 * There is one connection, so transactions here run one after the other: what happens when two overlap
 * is not something these tests can show.
 */
export interface TestDatabase {
  readonly executor: ModuleDatabaseExecutor;
  /** Runs SQL directly, for a test that sets up or looks at rows the API does not show. */
  sql(text: string): Promise<readonly Record<string, unknown>[]>;
  close(): Promise<void>;
}

const migrations = path.join(import.meta.dirname, "../../drizzle");

export async function createTestDatabase(): Promise<TestDatabase> {
  const postgres = await PGlite.create();
  await postgres.exec("set timezone to 'UTC'; set datestyle to 'ISO, MDY'");
  const journal = parseDrizzleMigrationJournal(
    JSON.parse(await readFile(path.join(migrations, "meta/_journal.json"), "utf8")) as unknown,
  );
  for (const { tag } of journal.entries) {
    await postgres.exec(await readFile(path.join(migrations, `${tag}.sql`), "utf8"));
  }
  return {
    close: () => postgres.close(),
    executor: abiExecutor(postgres),
    sql: async (text) => (await postgres.query<Record<string, unknown>>(text)).rows,
  };
}

function encode(value: ModuleDatabaseParameter): string | null {
  if (value === null || typeof value === "string") {
    return value;
  }
  if (typeof value === "boolean" || typeof value === "number" || typeof value === "bigint") {
    return String(value);
  }
  throw new TypeError("The module sent a parameter that the Module Database ABI does not carry.");
}

const BOOLEAN = 16;
const NUMBERS = [21, 23, 26, 700, 701];

function decode(typeOid: number, text: unknown): ModuleDatabaseValue {
  if (typeof text !== "string") {
    return null;
  }
  if (typeOid === BOOLEAN) {
    return text === "t";
  }
  return NUMBERS.includes(typeOid) ? Number(text) : text;
}

/** For every type: the text as it is, instead of PGlite's own reading or writing of it. */
const asText = new Proxy({}, { get: () => (value: string) => value }) as Record<
  number,
  (value: string) => string
>;

type Connection = Pick<PGlite, "query">;

function abiTransaction(connection: Connection): ModuleDatabaseTransaction {
  const query = async ({ rowMode, text, values = [] }: ModuleDatabaseQuery) => {
    const result: Results<unknown[]> = await connection.query(text, values.map(encode), {
      parsers: asText,
      rowMode: "array",
      serializers: asText,
    });
    const fields = result.fields.map((field) => ({
      name: field.name,
      typeOid: field.dataTypeID,
    }));
    const rows = result.rows.map((row) =>
      (row as unknown[]).map((value, index) => decode(fields[index]?.typeOid ?? 0, value)),
    );
    return {
      command: result.command ?? "",
      fields,
      rowCount: rows.length > 0 ? rows.length : (result.affectedRows ?? 0),
      rows:
        rowMode === "array"
          ? rows
          : rows.map((row) =>
              Object.fromEntries(fields.map((field, index) => [field.name, row[index] ?? null])),
            ),
    };
  };
  return {
    abiVersion: 1,
    query: query as ModuleDatabaseTransaction["query"],
    savepoint: () => Promise.reject(new Error("Announcements does not use savepoints.")),
  };
}

function abiExecutor(postgres: PGlite): ModuleDatabaseExecutor {
  const { abiVersion, query } = abiTransaction(postgres);
  return Object.freeze({
    abiVersion,
    query,
    transaction: async <T>(
      run: (transaction: ModuleDatabaseTransaction) => Promise<T> | T,
      { isolation = "read committed", readOnly = false }: ModuleDatabaseTransactionOptions = {},
    ) =>
      postgres.transaction(async (transaction) => {
        await transaction.exec(
          `set transaction isolation level ${isolation}, ${readOnly ? "read only" : "read write"}`,
        );
        return run(abiTransaction(transaction));
      }),
  });
}

/**
 * An executor whose transactions see rows someone else added right after their first statement, as one
 * that sees every commit does on a busy server. With one connection here nobody else can commit in the
 * meantime, so the rows are added by the transaction itself, and go when it is undone.
 */
export function joined(
  executor: ModuleDatabaseExecutor,
  statements: readonly string[],
): ModuleDatabaseExecutor {
  return {
    ...executor,
    transaction: (run, options) =>
      executor.transaction((transaction) => {
        let waiting = statements;
        const query = async (sent: ModuleDatabaseQuery) => {
          const result = await transaction.query(sent);
          const now = waiting;
          waiting = [];
          for (const text of now) {
            await transaction.query({ text });
          }
          return result;
        };
        return run({ ...transaction, query: query as ModuleDatabaseTransaction["query"] });
      }, options),
  };
}

/**
 * An executor under which someone else commits a change right after the first statement of whatever
 * runs next, the way a busy server may: between two statements that do not share a transaction, or that
 * share one which sees every commit. A `repeatable read` transaction sees none, and here the change
 * then waits for its end.
 */
export function interrupted(
  executor: ModuleDatabaseExecutor,
  commit: () => Promise<unknown>,
): ModuleDatabaseExecutor {
  let committed = false;
  const once = async () => {
    if (!committed) {
      committed = true;
      await commit();
    }
  };
  // Statements sent side by side run one after the other, so the change lands between those too.
  let previous: Promise<unknown> = Promise.resolve();
  return {
    abiVersion: executor.abiVersion,
    query: ((query: ModuleDatabaseQuery) => {
      const answer = previous.then(async () => {
        const result = await executor.query(query);
        await once();
        return result;
      });
      previous = answer.catch(() => undefined);
      return answer;
    }) as ModuleDatabaseExecutor["query"],
    transaction: async (run, options) => {
      if (options?.isolation === undefined || options.isolation === "read committed") {
        throw new Error("Statements that belong together would see different moments.");
      }
      const result = await executor.transaction(run, options);
      await once();
      return result;
    },
  };
}
