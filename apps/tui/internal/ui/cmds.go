package ui

import (
	"context"
	"encoding/json"
	"time"

	tea "charm.land/bubbletea/v2"

	"github.com/blueqwertz/ris-navigator/apps/tui/internal/rpc"
)

// Every bridge call runs in a tea.Cmd (its own goroutine), so the UI never blocks.

const callTimeout = 90 * time.Second

// resultMsg carries the raw result of one call to the handler that asked for it.
// pane is the reader that asked: the handler runs with that pane in front (split view), so
// an answer never lands on the other side.
type resultMsg struct {
	handle func(a *App, raw json.RawMessage, err error) tea.Cmd
	raw    json.RawMessage
	err    error
	pane   *pane
}

// call runs op and hands the result to handle (on the UI goroutine, inside Update).
func (a *App) call(op string, data any, handle func(a *App, raw json.RawMessage, err error) tea.Cmd) tea.Cmd {
	return a.callCtx(context.Background(), op, data, handle)
}

func (a *App) callCtx(ctx context.Context, op string, data any, handle func(a *App, raw json.RawMessage, err error) tea.Cmd) tea.Cmd {
	b, p := a.backend, a.pane
	return func() tea.Msg {
		c, cancel := context.WithTimeout(ctx, callTimeout)
		defer cancel()
		raw, err := b.Call(c, op, data, nil)
		return resultMsg{handle: handle, raw: raw, err: err, pane: p}
	}
}

// typed wraps a handler that wants T.
func typed[T any](f func(a *App, v T, err error) tea.Cmd) func(a *App, raw json.RawMessage, err error) tea.Cmd {
	return func(a *App, raw json.RawMessage, err error) tea.Cmd {
		var v T
		if err == nil {
			if e := json.Unmarshal(raw, &v); e != nil {
				err = e
			}
		}
		return f(a, v, err)
	}
}

// streamMsg is one notification (or the final result) of a streaming call.
type streamMsg struct {
	ch    chan tea.Msg
	inner tea.Msg
	pane  *pane
}

type streamEvent struct {
	handle func(a *App, raw json.RawMessage) tea.Cmd
	raw    json.RawMessage
}

// stream runs op; onEvent gets each notification, done the final result.
func (a *App) stream(ctx context.Context, op string, data any,
	onEvent func(a *App, raw json.RawMessage) tea.Cmd,
	done func(a *App, raw json.RawMessage, err error) tea.Cmd) tea.Cmd {
	b, p := a.backend, a.pane
	ch := make(chan tea.Msg, 256)
	go func() {
		c, cancel := context.WithTimeout(ctx, 10*time.Minute)
		defer cancel()
		raw, err := b.Call(c, op, data, func(ev json.RawMessage) {
			select {
			case ch <- streamEvent{onEvent, ev}:
			case <-c.Done():
			}
		})
		ch <- resultMsg{handle: done, raw: raw, err: err}
		close(ch)
	}()
	return waitStream(ch, p)
}

func waitStream(ch chan tea.Msg, p *pane) tea.Cmd {
	return func() tea.Msg {
		m, ok := <-ch
		if !ok {
			return nil
		}
		return streamMsg{ch, m, p}
	}
}

// ---------------------------------------------------------------------- toasts / ticks

type toastExpired struct{ id int }

type spinTick struct{}

func (a *App) spinCmd() tea.Cmd {
	return a.tick(90*time.Millisecond, func(time.Time) tea.Msg { return spinTick{} })
}

var spinFrames = []string{"⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"}

func errText(err error) string {
	if err == nil {
		return ""
	}
	if e, ok := err.(*rpc.Error); ok {
		if e.Type != "" && e.Type != "Exception" {
			return e.Type + ": " + e.Message
		}
		return e.Message
	}
	if err == context.DeadlineExceeded {
		return "Zeitüberschreitung – Server antwortet nicht."
	}
	return err.Error()
}
