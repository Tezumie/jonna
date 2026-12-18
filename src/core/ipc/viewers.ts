// What the file viewers ask the backend (D472): an archive's list, a picture decoded for the web
// view, an SQLite file read, and where a large audio or video file plays from.
import { call } from "./invoke";

export interface ArchiveEntry {
  name: string;
  dir: boolean;
  /** Unpacked size; -1 when the archive doesn't say. */
  size: number;
  /** Packed size; -1 when entries aren't packed one by one. */
  compressed: number;
  modifiedMs: number | null;
  encrypted: boolean;
}

export interface ArchiveListing {
  /** "zip", "tar", "tar.gz", "gz", "7z", "rar"… */
  format: string;
  entries: ArchiveEntry[];
  /** Files in the archive, also past what `entries` holds. */
  files: number;
  unpacked: number;
  truncated: boolean;
  comment: string;
  packed: number;
}

export interface DecodedImage {
  /** A PNG or a JPEG. */
  bytes: Uint8Array;
  mime: string;
  /** The picture's own size (what is sent may be scaled down). */
  width: number;
  height: number;
  /** What is shown when it isn't the whole file ("The camera's embedded preview…"). */
  note: string | null;
}

export interface SqliteColumn {
  name: string;
  kind: string;
  primaryKey: boolean;
  notNull: boolean;
}

export interface SqliteTable {
  name: string;
  kind: "table" | "view";
  /** null when counting took too long. */
  rows: number | null;
  columns: SqliteColumn[];
}

export interface SqliteOverview {
  /** false: the file isn't an SQLite database (nothing else is set). */
  sqlite: boolean;
  tables: SqliteTable[];
  size: number;
  pageSize: number;
  encoding: string;
  userVersion: number;
}

/** null, a number, text, a big integer, a blob's size, or text that was cut. */
export type SqliteCell =
  | null
  | number
  | string
  | { int: string }
  | { blob: number }
  | { text: string; more: number };

export interface SqliteRows {
  columns: string[];
  rows: SqliteCell[][];
  /** Rows in the table; null for a query or when counting took too long. */
  total: number | null;
  /** There are more rows than were returned. */
  truncated: boolean;
}

/** Splits `viewer_image_preview`'s answer: a length, that much JSON, then the picture. */
export function splitDecodedImage(buffer: ArrayBuffer): DecodedImage {
  const view = new DataView(buffer);
  const headLength = view.getUint32(0, true);
  const head = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 4, headLength))) as {
    width: number;
    height: number;
    note: string | null;
  };
  const bytes = new Uint8Array(buffer, 4 + headLength);
  return {
    ...head,
    bytes,
    mime: bytes[0] === 0xff && bytes[1] === 0xd8 ? "image/jpeg" : "image/png",
  };
}

export const viewersIpc = {
  archiveList: (path: string): Promise<ArchiveListing> =>
    call<ArchiveListing>("viewer_archive_list", { path }),
  imagePreview: async (path: string): Promise<DecodedImage> =>
    splitDecodedImage(await call<ArrayBuffer>("viewer_image_preview", { path })),
  /**
   * Where a large audio or video file plays from, read from disk a part at a time. Only the
   * desktop app has it, for files on this computer: the call fails elsewhere.
   */
  mediaUrl: (path: string): Promise<string> => call<string>("viewer_media_url", { path }),
  sqliteOverview: (path: string): Promise<SqliteOverview> =>
    call<SqliteOverview>("viewer_sqlite_overview", { path }),
  sqliteRows: (
    path: string,
    table: string,
    o: { offset: number; limit: number; orderBy?: string; descending?: boolean },
  ): Promise<SqliteRows> =>
    call<SqliteRows>("viewer_sqlite_rows", {
      path,
      table,
      offset: o.offset,
      limit: o.limit,
      orderBy: o.orderBy ?? null,
      descending: o.descending ?? false,
    }),
  sqliteQuery: (path: string, sql: string, limit = 500): Promise<SqliteRows> =>
    call<SqliteRows>("viewer_sqlite_query", { path, sql, limit }),
};
