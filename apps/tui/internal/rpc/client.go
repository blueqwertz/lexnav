package rpc

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"strconv"
	"sync"
)

// Protocol is the bridge protocol version this client speaks.
const Protocol = 1

// Backend is what the UI needs from the bridge. The process client implements it; tests use
// an in-memory fake. Call blocks until the result arrives, ctx is cancelled (→ cancel is sent)
// or the bridge dies. onEvent (may be nil) receives the request's notifications in order.
type Backend interface {
	Call(ctx context.Context, op string, data any, onEvent func(json.RawMessage)) (json.RawMessage, error)
}

// Error is an error reported by the bridge for one request.
type Error struct {
	Op      string
	Message string
	Type    string
}

func (e *Error) Error() string { return e.Message }

// ErrBridgeDown: the bridge process is gone (crash, missing uv, …).
var ErrBridgeDown = errors.New("Bridge nicht erreichbar")

type pending struct {
	reply   chan reply
	onEvent func(json.RawMessage)
}

type reply struct {
	result json.RawMessage
	err    error
}

// Client runs the bridge as a child process.
type Client struct {
	cmd     *exec.Cmd
	stdin   io.WriteCloser
	mu      sync.Mutex
	writeMu sync.Mutex
	next    int
	pending map[string]*pending
	dead    error
	stderr  *tailBuffer
	done    chan struct{}
	waitErr error
}

// Command builds the default bridge command: `uv run --project <repo> python -m ris_core.bridge`.
// RIS_BRIDGE overrides the whole command line (split on spaces), e.g. for a venv python.
func Command(repo string) *exec.Cmd {
	if v := os.Getenv("RIS_BRIDGE"); v != "" {
		parts := splitArgs(v)
		return exec.Command(parts[0], parts[1:]...)
	}
	return exec.Command("uv", "run", "--quiet", "--project", repo, "python", "-m", "ris_core.bridge")
}

func splitArgs(s string) []string {
	var out []string
	cur := ""
	quote := rune(0)
	for _, r := range s {
		switch {
		case quote != 0 && r == quote:
			quote = 0
		case quote == 0 && (r == '"' || r == '\''):
			quote = r
		case quote == 0 && r == ' ':
			if cur != "" {
				out = append(out, cur)
				cur = ""
			}
		default:
			cur += string(r)
		}
	}
	if cur != "" {
		out = append(out, cur)
	}
	return out
}

// Start launches cmd and reads its replies in the background.
func Start(cmd *exec.Cmd) (*Client, error) {
	c := &Client{cmd: cmd, pending: map[string]*pending{}, stderr: &tailBuffer{max: 8192},
		done: make(chan struct{})}
	in, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	out, err := cmd.StdoutPipe()
	if err != nil {
		return nil, err
	}
	cmd.Stderr = c.stderr
	if err := cmd.Start(); err != nil {
		return nil, fmt.Errorf("Bridge startet nicht (%s): %w", cmd.Path, err)
	}
	c.stdin = in
	go c.readLoop(out)
	return c, nil
}

// Stderr returns the last lines the bridge wrote to stderr (for error messages).
func (c *Client) Stderr() string { return c.stderr.String() }

// Close ends the bridge (stdin EOF lets it shut down cleanly).
func (c *Client) Close() error {
	_ = c.stdin.Close()
	<-c.done
	return c.waitErr
}

func (c *Client) readLoop(r io.Reader) {
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 0, 1<<20), 64<<20)
	for sc.Scan() {
		var env struct {
			ID        *string         `json:"id"`
			Result    json.RawMessage `json:"result"`
			Error     *string         `json:"error"`
			ErrorType string          `json:"error_type"`
			Event     json.RawMessage `json:"event"`
		}
		if err := json.Unmarshal(sc.Bytes(), &env); err != nil || env.ID == nil {
			continue
		}
		c.mu.Lock()
		p := c.pending[*env.ID]
		if p != nil && (env.Error != nil || env.Result != nil) {
			delete(c.pending, *env.ID)
		}
		c.mu.Unlock()
		if p == nil {
			continue
		}
		switch {
		case env.Error != nil:
			p.reply <- reply{err: &Error{Message: *env.Error, Type: env.ErrorType}}
		case env.Result != nil:
			p.reply <- reply{result: env.Result}
		case env.Event != nil && p.onEvent != nil:
			p.onEvent(env.Event)
		}
	}
	c.waitErr = c.cmd.Wait() // process gone: also flushes stderr
	c.mu.Lock()
	c.dead = ErrBridgeDown
	if msg := c.stderr.LastLine(); msg != "" {
		c.dead = fmt.Errorf("%w: %s", ErrBridgeDown, msg)
	}
	for id, p := range c.pending {
		p.reply <- reply{err: c.dead}
		delete(c.pending, id)
	}
	c.mu.Unlock()
	close(c.done)
}

func (c *Client) send(v any) error {
	b, err := json.Marshal(v)
	if err != nil {
		return err
	}
	c.writeMu.Lock()
	defer c.writeMu.Unlock()
	_, err = c.stdin.Write(append(b, '\n'))
	return err
}

func (c *Client) Call(ctx context.Context, op string, data any, onEvent func(json.RawMessage)) (json.RawMessage, error) {
	if data == nil {
		data = map[string]any{}
	}
	c.mu.Lock()
	if c.dead != nil {
		err := c.dead
		c.mu.Unlock()
		return nil, err
	}
	c.next++
	id := strconv.Itoa(c.next)
	p := &pending{reply: make(chan reply, 1), onEvent: onEvent}
	c.pending[id] = p
	c.mu.Unlock()
	if err := c.send(map[string]any{"id": id, "op": op, "data": data}); err != nil {
		c.mu.Lock()
		delete(c.pending, id)
		c.mu.Unlock()
		return nil, fmt.Errorf("%w: %v", ErrBridgeDown, err)
	}
	select {
	case r := <-p.reply:
		if e, ok := r.err.(*Error); ok {
			e.Op = op
		}
		return r.result, r.err
	case <-ctx.Done():
		c.mu.Lock()
		delete(c.pending, id)
		c.mu.Unlock()
		_ = c.send(map[string]any{"cancel": id})
		return nil, ctx.Err()
	}
}

// Decode calls op and unmarshals the result into T.
func Decode[T any](ctx context.Context, b Backend, op string, data any, onEvent func(json.RawMessage)) (T, error) {
	var out T
	raw, err := b.Call(ctx, op, data, onEvent)
	if err != nil {
		return out, err
	}
	if err := json.Unmarshal(raw, &out); err != nil {
		return out, fmt.Errorf("%s: Antwort unlesbar: %w", op, err)
	}
	return out, nil
}

type tailBuffer struct {
	mu  sync.Mutex
	buf []byte
	max int
}

func (t *tailBuffer) Write(p []byte) (int, error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.buf = append(t.buf, p...)
	if len(t.buf) > t.max {
		t.buf = t.buf[len(t.buf)-t.max:]
	}
	return len(p), nil
}

func (t *tailBuffer) String() string {
	t.mu.Lock()
	defer t.mu.Unlock()
	return string(t.buf)
}

func (t *tailBuffer) LastLine() string {
	s := bytes.TrimSpace([]byte(t.String()))
	if i := bytes.LastIndexByte(s, '\n'); i >= 0 {
		s = s[i+1:]
	}
	return string(s)
}
