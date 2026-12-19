package main

import (
	"bytes"
	"encoding/json"
	"strings"
	"testing"
)

func TestRunBench(t *testing.T) {
	rep, err := runBench(t.TempDir(), 16, 2, 512, false)
	if err != nil {
		t.Fatalf("runBench: %v", err)
	}
	if len(rep.Phases) != 4 {
		t.Fatalf("expected 4 phases, got %d", len(rep.Phases))
	}
	want := []string{"create_async", "create_fsync", "read_seq", "read_rand"}
	for i, name := range want {
		if rep.Phases[i].Phase != name {
			t.Fatalf("phase %d: got %q want %q", i, rep.Phases[i].Phase, name)
		}
		if rep.Phases[i].Files != 16 || rep.Phases[i].OpsPerSec <= 0 {
			t.Fatalf("unexpected phase stats: %+v", rep.Phases[i])
		}
	}

	raw, err := json.Marshal(rep)
	if err != nil {
		t.Fatalf("json marshal: %v", err)
	}
	if !strings.Contains(string(raw), `"create_fsync"`) {
		t.Fatalf("json missing create_fsync: %s", raw)
	}

	var buf bytes.Buffer
	printTable(&buf, rep)
	if !strings.Contains(buf.String(), "OPS/S") {
		t.Fatalf("table missing header: %s", buf.String())
	}
}
