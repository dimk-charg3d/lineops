package httpapi

import (
	"sync"
	"time"
)

type loginLimiter struct {
	mu     sync.Mutex
	hits   map[string]*attemptWindow
	limit  int
	window time.Duration
	now    func() time.Time
}

type attemptWindow struct {
	start time.Time
	count int
}

// allow returns (retryAfterSeconds, true) when the attempt is permitted.
func (l *loginLimiter) allow(ip string) (int64, bool) {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := l.now()
	if l.hits == nil {
		l.hits = make(map[string]*attemptWindow)
	}
	for key, w := range l.hits {
		if now.Sub(w.start) >= l.window {
			delete(l.hits, key)
		}
	}
	w := l.hits[ip]
	if w == nil {
		w = &attemptWindow{start: now}
		l.hits[ip] = w
	}
	if w.count >= l.limit {
		retry := int64((l.window - now.Sub(w.start)).Seconds()) + 1
		if retry < 1 {
			retry = 1
		}
		return retry, false
	}
	w.count++
	return 0, true
}
