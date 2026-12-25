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

// slidingLimiter mirrors Node's slidingLimit() in server/app.mjs:542-557:
// hit counts an attempt and reports whether the window now exceeds max; over
// checks the limit without counting. Used for worker-code guessing, PIN misses
// and registration throttling.
type slidingLimiter struct {
	mu     sync.Mutex
	seen   map[string][]time.Time
	window time.Duration
	max    int
	now    func() time.Time
}

func newSlidingLimiter(window time.Duration, max int, now func() time.Time) *slidingLimiter {
	if now == nil {
		now = time.Now
	}
	return &slidingLimiter{seen: map[string][]time.Time{}, window: window, max: max, now: now}
}

func (l *slidingLimiter) freshLocked(key string, t time.Time) []time.Time {
	list := l.seen[key]
	kept := list[:0]
	for _, x := range list {
		if t.Sub(x) < l.window {
			kept = append(kept, x)
		}
	}
	if len(kept) == 0 {
		delete(l.seen, key)
		return nil
	}
	l.seen[key] = kept
	return kept
}

// hit counts one attempt and returns true when the count is over the limit.
func (l *slidingLimiter) hit(key string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.seen == nil {
		l.seen = map[string][]time.Time{}
	}
	t := l.now()
	list := append(l.freshLocked(key, t), t)
	l.seen[key] = list
	if len(l.seen) > 500 {
		for k := range l.seen {
			l.freshLocked(k, t)
		}
	}
	return len(list) > l.max
}

// over reports whether the key has already reached the limit.
func (l *slidingLimiter) over(key string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	return len(l.freshLocked(key, l.now())) >= l.max
}
