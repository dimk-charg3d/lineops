package store

import (
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// TestSQLiteExistingDBSmoke opens a copy of the Node-created database: the Go
// migrations must upgrade it in place, adding the 007 chat update columns
// without losing or rewriting the existing rows. The real data/lineops.db is
// never opened directly.
func TestSQLiteExistingDBSmoke(t *testing.T) {
	src := filepath.Join("..", "..", "..", "data", "lineops.db")
	if _, err := os.Stat(src); err != nil {
		t.Skipf("data/lineops.db is absent: %v", err)
	}
	dst := filepath.Join(t.TempDir(), "lineops.db")
	in, err := os.Open(src)
	if err != nil {
		t.Fatalf("open source db: %v", err)
	}
	defer in.Close()
	out, err := os.Create(dst)
	if err != nil {
		t.Fatalf("create db copy: %v", err)
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		t.Fatalf("copy db: %v", err)
	}
	if err := out.Close(); err != nil {
		t.Fatalf("close db copy: %v", err)
	}

	st, err := OpenSQLite(dst)
	if err != nil {
		t.Fatalf("OpenSQLite(existing): %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	s := st.(*sqliteStore)

	cols := columnNames(t, s, "chat_messages")
	for _, name := range []string{"edited", "edited_at", "deleted_for_everyone", "reactions"} {
		if !cols[name] {
			t.Errorf("chat_messages.%s missing after migration", name)
		}
	}
}

// TestPostgresMigrationLedger proves the Go runner shares Node's ledger: every
// Node migration 001..006 plus the Go-only 007 chat update is recorded. It
// needs a disposable PostgreSQL database in TEST_DATABASE_URL.
func TestPostgresMigrationLedger(t *testing.T) {
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("TEST_DATABASE_URL is not set")
	}
	st, err := OpenPostgres(dsn)
	if err != nil {
		t.Fatalf("OpenPostgres: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	s := st.(*postgresStore)

	rows, err := s.db.Query(`SELECT version FROM schema_migrations ORDER BY version`)
	if err != nil {
		t.Fatalf("read schema_migrations: %v", err)
	}
	defer rows.Close()
	applied := make([]string, 0)
	for rows.Next() {
		var version string
		if err := rows.Scan(&version); err != nil {
			t.Fatalf("scan version: %v", err)
		}
		applied = append(applied, version)
	}
	if err := rows.Err(); err != nil {
		t.Fatalf("read schema_migrations: %v", err)
	}
	for _, prefix := range []string{"001", "002", "003", "004", "005", "006", "007"} {
		found := false
		for _, version := range applied {
			if strings.HasPrefix(version, prefix) {
				found = true
				break
			}
		}
		if !found {
			t.Errorf("schema_migrations has no %s version; applied = %v", prefix, applied)
		}
	}
}
