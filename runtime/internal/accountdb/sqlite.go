package accountdb

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"time"

	_ "modernc.org/sqlite"
)

type sqliteBackend struct {
	path string
}

func NewSQLite(path string) *Store {
	return NewWithBackend(sqliteBackend{path: path})
}

func (b sqliteBackend) Load() (Database, error) {
	conn, err := b.open()
	if err != nil {
		return Database{}, err
	}
	defer conn.Close()
	if err := ensureSQLiteSchema(conn); err != nil {
		return Database{}, err
	}

	db := normalizeDatabase(Database{})
	if err := loadSQLiteTable(conn, "account_users", "id", db.Users); err != nil {
		return Database{}, err
	}
	if err := loadSQLiteTable(conn, "account_teams", "id", db.Teams); err != nil {
		return Database{}, err
	}
	if err := loadSQLiteTable(conn, "account_memberships", "id", db.Memberships); err != nil {
		return Database{}, err
	}
	if err := loadSQLiteTable(conn, "account_workspaces", "id", db.Workspaces); err != nil {
		return Database{}, err
	}
	if err := loadSQLiteTable(conn, "account_file_spaces", "id", db.FileSpaces); err != nil {
		return Database{}, err
	}
	if err := loadSQLiteTable(conn, "account_invites", "token", db.Invites); err != nil {
		return Database{}, err
	}
	if err := loadSQLiteTable(conn, "account_devices", "id", db.Devices); err != nil {
		return Database{}, err
	}
	if err := loadSQLiteTable(conn, "account_login_codes", "id", db.LoginCodes); err != nil {
		return Database{}, err
	}
	if err := loadSQLiteTable(conn, "account_sessions", "token_hash", db.Sessions); err != nil {
		return Database{}, err
	}
	return normalizeDatabase(db), nil
}

func (b sqliteBackend) Save(state Database) error {
	conn, err := b.open()
	if err != nil {
		return err
	}
	defer conn.Close()
	if err := ensureSQLiteSchema(conn); err != nil {
		return err
	}
	tx, err := conn.Begin()
	if err != nil {
		return err
	}
	if err := saveSQLiteDatabase(tx, normalizeDatabase(state)); err != nil {
		_ = tx.Rollback()
		return err
	}
	return tx.Commit()
}

func (b sqliteBackend) open() (*sql.DB, error) {
	if b.path == "" {
		return nil, errors.New("sqlite account database path is required")
	}
	if err := os.MkdirAll(filepath.Dir(b.path), 0o700); err != nil {
		return nil, err
	}
	db, err := sql.Open("sqlite", b.path)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	if _, err := db.Exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;`); err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("configure sqlite account database: %w", err)
	}
	return db, nil
}

func ensureSQLiteSchema(db *sql.DB) error {
	_, err := db.Exec(`
CREATE TABLE IF NOT EXISTS account_users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  payload BLOB NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS account_teams (
  id TEXT PRIMARY KEY,
  payload BLOB NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS account_memberships (
  id TEXT PRIMARY KEY,
  team_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  payload BLOB NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS account_workspaces (
  id TEXT PRIMARY KEY,
  team_id TEXT NOT NULL,
  payload BLOB NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS account_file_spaces (
  id TEXT PRIMARY KEY,
  team_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  payload BLOB NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS account_invites (
  token TEXT PRIMARY KEY,
  team_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  email TEXT,
  payload BLOB NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS account_devices (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  team_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  payload BLOB NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(user_id, team_id, workspace_id, device_id)
);
CREATE TABLE IF NOT EXISTS account_login_codes (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  payload BLOB NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS account_sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  device_id TEXT,
  expires_at TEXT NOT NULL,
  payload BLOB NOT NULL,
  updated_at TEXT NOT NULL
)`)
	return err
}

func loadSQLiteTable[T any](db *sql.DB, table, keyColumn string, out map[string]T) error {
	rows, err := db.Query(`SELECT ` + keyColumn + `, payload FROM ` + table)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var id string
		var payload []byte
		if err := rows.Scan(&id, &payload); err != nil {
			return err
		}
		var value T
		if err := json.Unmarshal(payload, &value); err != nil {
			return fmt.Errorf("decode %s/%s: %w", table, id, err)
		}
		out[id] = value
	}
	return rows.Err()
}

func saveSQLiteDatabase(tx *sql.Tx, db Database) error {
	for _, table := range []string{
		"account_users",
		"account_teams",
		"account_memberships",
		"account_workspaces",
		"account_file_spaces",
		"account_invites",
		"account_devices",
		"account_login_codes",
		"account_sessions",
	} {
		if _, err := tx.Exec(`DELETE FROM ` + table); err != nil {
			return err
		}
	}
	for id, value := range db.Users {
		if err := insertSQLitePayload(tx, "account_users", []string{"id", "email", "payload", "updated_at"}, id, value.Email, value); err != nil {
			return err
		}
	}
	for id, value := range db.Teams {
		if err := insertSQLitePayload(tx, "account_teams", []string{"id", "payload", "updated_at"}, id, value); err != nil {
			return err
		}
	}
	for id, value := range db.Memberships {
		if err := insertSQLitePayload(tx, "account_memberships", []string{"id", "team_id", "user_id", "payload", "updated_at"}, id, value.TeamID, value.UserID, value); err != nil {
			return err
		}
	}
	for id, value := range db.Workspaces {
		if err := insertSQLitePayload(tx, "account_workspaces", []string{"id", "team_id", "payload", "updated_at"}, id, value.TeamID, value); err != nil {
			return err
		}
	}
	for id, value := range db.FileSpaces {
		if err := insertSQLitePayload(tx, "account_file_spaces", []string{"id", "team_id", "workspace_id", "payload", "updated_at"}, id, value.TeamID, value.WorkspaceID, value); err != nil {
			return err
		}
	}
	for token, value := range db.Invites {
		if err := insertSQLitePayload(tx, "account_invites", []string{"token", "team_id", "workspace_id", "email", "payload", "updated_at"}, token, value.TeamID, value.WorkspaceID, value.Email, value); err != nil {
			return err
		}
	}
	for id, value := range db.Devices {
		if err := insertSQLitePayload(tx, "account_devices", []string{"id", "user_id", "team_id", "workspace_id", "device_id", "payload", "updated_at"}, id, value.UserID, value.TeamID, value.WorkspaceID, value.DeviceID, value); err != nil {
			return err
		}
	}
	for id, value := range db.LoginCodes {
		if err := insertSQLitePayload(tx, "account_login_codes", []string{"id", "email", "expires_at", "used_at", "payload", "updated_at"}, id, value.Email, value.ExpiresAt, value.UsedAt, value); err != nil {
			return err
		}
	}
	for tokenHash, value := range db.Sessions {
		if err := insertSQLitePayload(tx, "account_sessions", []string{"token_hash", "user_id", "device_id", "expires_at", "payload", "updated_at"}, tokenHash, value.UserID, value.DeviceID, value.ExpiresAt, value); err != nil {
			return err
		}
	}
	return nil
}

func insertSQLitePayload(tx *sql.Tx, table string, columns []string, values ...any) error {
	payload, err := json.Marshal(values[len(values)-1])
	if err != nil {
		return err
	}
	args := append([]any{}, values[:len(values)-1]...)
	args = append(args, payload, time.Now().UTC().Format(time.RFC3339Nano))
	placeholders := make([]string, len(columns))
	for i := range placeholders {
		placeholders[i] = "?"
	}
	query := "INSERT INTO " + table + " (" + joinSQL(columns) + ") VALUES (" + joinSQL(placeholders) + ")"
	_, err = tx.Exec(query, args...)
	return err
}

func joinSQL(values []string) string {
	out := ""
	for i, value := range values {
		if i > 0 {
			out += ", "
		}
		out += value
	}
	return out
}
