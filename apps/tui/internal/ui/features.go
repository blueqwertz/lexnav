package ui

import (
	tea "charm.land/bubbletea/v2"

	"github.com/blueqwertz/ris-navigator/apps/tui/internal/rpc"
)

// Step 3/4 features (BGBl history, Fassungen, Judikatur, Watchlist) – filled in later commits.

func (a *App) watchCheck(force bool) tea.Cmd    { return nil }
func (a *App) watchToggle() tea.Cmd             { return a.toastCmd("", "Watchlist folgt", "info") }
func (a *App) openWatchlist() tea.Cmd           { return a.toastCmd("", "Watchlist folgt", "info") }
func (a *App) copyCitation() tea.Cmd            { return nil }
func (a *App) openFassungen() tea.Cmd           { return nil }
func (a *App) openJudikatur() tea.Cmd           { return nil }
func (a *App) openLawAt() tea.Cmd               { return nil }
func (a *App) openVersionHit(h rpc.Hit) tea.Cmd { return nil }
