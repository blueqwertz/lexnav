// Command ris is the ris-navigator terminal app (Bubble Tea front end, ris_core bridge).
//
//	ris [--repo DIR] [--bridge "CMD ARGS"]
//
// The bridge runs as a child process: `uv run --project <repo> python -m ris_core.bridge`.
// <repo> is --repo, else $RIS_NAVIGATOR_REPO, else the directory containing packages/ris_core
// found upwards from the binary and from the working directory. --bridge / $RIS_BRIDGE
// replace the whole bridge command (e.g. "/path/.venv/bin/python -m ris_core.bridge").
package main

import (
	"flag"
	"fmt"
	"os"
	"path/filepath"

	tea "charm.land/bubbletea/v2"

	"github.com/blueqwertz/ris-navigator/apps/tui/internal/rpc"
	"github.com/blueqwertz/ris-navigator/apps/tui/internal/ui"
)

func findRepo(start string) string {
	dir := start
	for i := 0; i < 8 && dir != "" && dir != "/"; i++ {
		if st, err := os.Stat(filepath.Join(dir, "packages", "ris_core")); err == nil && st.IsDir() {
			return dir
		}
		dir = filepath.Dir(dir)
	}
	return ""
}

func main() {
	repo := flag.String("repo", os.Getenv("RIS_NAVIGATOR_REPO"), "ris-navigator checkout (uv workspace) for the bridge")
	bridge := flag.String("bridge", "", "bridge command line (overrides uv run …; also $RIS_BRIDGE)")
	flag.Parse()
	if *bridge != "" {
		os.Setenv("RIS_BRIDGE", *bridge)
	}
	if *repo == "" {
		if exe, err := os.Executable(); err == nil {
			if real, err := filepath.EvalSymlinks(exe); err == nil {
				exe = real
			}
			*repo = findRepo(filepath.Dir(exe))
		}
	}
	if *repo == "" {
		wd, _ := os.Getwd()
		*repo = findRepo(wd)
	}
	if *repo == "" && os.Getenv("RIS_BRIDGE") == "" {
		fmt.Fprintln(os.Stderr, "ris: Repo nicht gefunden – --repo DIR oder RIS_NAVIGATOR_REPO setzen (Verzeichnis mit packages/ris_core)")
		os.Exit(2)
	}
	client, err := rpc.Start(rpc.Command(*repo))
	if err != nil {
		fmt.Fprintln(os.Stderr, "ris:", err)
		os.Exit(1)
	}
	app := ui.New(ui.Options{Backend: client, ColorFGBG: os.Getenv("COLORFGBG"), EnvTheme: os.Getenv("RIS_NAVIGATOR_THEME")})
	_, runErr := tea.NewProgram(app).Run()
	_ = client.Close()
	if runErr != nil {
		fmt.Fprintln(os.Stderr, "ris:", runErr)
		os.Exit(1)
	}
}
