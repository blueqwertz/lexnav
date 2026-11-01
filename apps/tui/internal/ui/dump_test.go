package ui

import (
	"fmt"
	"os"
	"testing"

	tea "charm.land/bubbletea/v2"
	"github.com/charmbracelet/x/ansi"
)

func TestDumpScreen(t *testing.T) {
	if os.Getenv("DUMP") == "" {
		t.Skip()
	}
	f := newFake()
	f.withStPO()
	a := newTestApp(f, 100, 30)
	drive(t, a, key("/"))
	typeText(func(m tea.Msg) { drive(t, a, m) }, "238 stpo")
	fmt.Println(ansi.Strip(a.Render()))
	drive(t, a, key("enter"))
	for i := 0; i < 12; i++ {
		drive(t, a, key("j"))
	}
	fmt.Println(ansi.Strip(a.Render()))
}
