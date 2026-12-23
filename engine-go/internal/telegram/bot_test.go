package telegram

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestFormatReplyAndPoll(t *testing.T) {
	if got := FormatReply("/start"); !strings.Contains(got, "LineOps Copilot") {
		t.Fatalf("/start reply = %q", got)
	}
	if got := FormatReply("/status"); strings.Contains(got, "2026-10-12") {
		t.Fatalf("/status contains hardcoded date: %q", got)
	}

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"ok":true,"result":[{"update_id":42,"message":{"chat":{"id":7},"text":"/start"}}]}`))
	}))
	defer srv.Close()

	updates, next, err := poll(t.Context(), srv.Client(), srv.URL, "tok", 0)
	if err != nil || len(updates) != 1 || next != 43 {
		t.Fatalf("poll = (%d, %d, %v)", len(updates), next, err)
	}
}

func TestFormatReplyEmptyText(t *testing.T) {
	for _, text := range []string{"", " ", "\n\t"} {
		if got := FormatReply(text); got != "" {
			t.Fatalf("FormatReply(%q) = %q, want empty", text, got)
		}
	}
}
