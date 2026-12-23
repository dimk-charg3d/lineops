// Package telegram implements a slim Telegram Bot API long-polling client.
// It runs only when TELEGRAM_BOT_TOKEN is configured, avoiding heavy SVG/WASM
// renderers and static sticker packs.
package telegram

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"strings"
	"time"
)

// Config configures the optional Telegram bot loop.
type Config struct {
	Token   string
	BaseURL string // defaults to https://api.telegram.org
	Logger  *log.Logger
	OnText  func(chatID int64, text string) string
}

// Start runs long-polling until ctx is cancelled. If Token is empty, it returns nil immediately.
func Start(ctx context.Context, cfg Config) error {
	if strings.TrimSpace(cfg.Token) == "" {
		return nil
	}
	base := strings.TrimRight(cfg.BaseURL, "/")
	if base == "" {
		base = "https://api.telegram.org"
	}
	if cfg.Logger == nil {
		cfg.Logger = log.Default()
	}
	client := &http.Client{Timeout: 35 * time.Second}

	go func() {
		var offset int64
		for {
			if ctx.Err() != nil {
				return
			}
			updates, nextOffset, err := poll(ctx, client, base, cfg.Token, offset)
			if err != nil {
				if ctx.Err() != nil {
					return
				}
				cfg.Logger.Printf("telegram poll: %v", err)
				select {
				case <-ctx.Done():
					return
				case <-time.After(3 * time.Second):
				}
				continue
			}
			offset = nextOffset
			for _, u := range updates {
				if u.Message == nil || u.Message.Text == "" {
					continue
				}
				reply := FormatReply(u.Message.Text)
				if cfg.OnText != nil {
					if custom := cfg.OnText(u.Message.Chat.ID, u.Message.Text); custom != "" {
						reply = custom
					}
				}
				if reply != "" {
					_ = sendMessage(ctx, client, base, cfg.Token, u.Message.Chat.ID, reply)
				}
			}
		}
	}()
	return nil
}

// FormatReply handles basic stateless bot commands without hardcoded dates.
func FormatReply(text string) string {
	fields := strings.Fields(text)
	if len(fields) == 0 {
		return ""
	}
	cmd := strings.TrimSpace(fields[0])
	switch cmd {
	case "/start", "/help":
		return "LineOps Copilot: используйте /status для проверки смены."
	case "/status":
		return "Сервер LineOps активен (" + time.Now().UTC().Format("2006-01-02 15:04Z") + ")."
	default:
		return ""
	}
}

type tgUpdate struct {
	UpdateID int64 `json:"update_id"`
	Message  *struct {
		Chat struct {
			ID int64 `json:"id"`
		} `json:"chat"`
		Text string `json:"text"`
	} `json:"message"`
}

func poll(ctx context.Context, client *http.Client, base, token string, offset int64) ([]tgUpdate, int64, error) {
	url := fmt.Sprintf("%s/bot%s/getUpdates?timeout=25&offset=%d", base, token, offset)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return nil, offset, err
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil, offset, err
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 1024*1024))
	var out struct {
		OK     bool       `json:"ok"`
		Result []tgUpdate `json:"result"`
	}
	if err := json.Unmarshal(raw, &out); err != nil || !out.OK {
		return nil, offset, fmt.Errorf("bad response status=%d", resp.StatusCode)
	}
	next := offset
	for _, u := range out.Result {
		if u.UpdateID >= next {
			next = u.UpdateID + 1
		}
	}
	return out.Result, next, nil
}

func sendMessage(ctx context.Context, client *http.Client, base, token string, chatID int64, text string) error {
	body, _ := json.Marshal(map[string]any{"chat_id": chatID, "text": text})
	url := fmt.Sprintf("%s/bot%s/sendMessage", base, token)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	resp.Body.Close()
	return nil
}
