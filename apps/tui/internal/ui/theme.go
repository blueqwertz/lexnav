package ui

import (
	"fmt"
	"math"
	"os"
	"strconv"
	"strings"
)

// Theme holds every colour the app uses (same palettes as the Textual app's theme.py, plus
// diff colours). All text styles are built from these, so light/dark switch everywhere.
type Theme struct {
	Name                       string
	Dark                       bool
	Fg                         string
	Muted                      string
	Bg                         string
	Surface                    string
	Panel                      string
	Primary                    string
	Accent                     string
	AccentText                 string
	Warning                    string
	Error                      string
	Success                    string
	Rz                         string
	Note                       string
	HlFg                       string
	Hl                         [5]string // 1..4
	Tabs                       [10]string
	BadgeFg                    string
	Badges                     map[string]string
	DelFg, DelBg, AddFg, AddBg string
	Select                     string // selection background in lists
}

var commonBadges = map[string]string{
	"badge-law": "#1864ab", "badge-dec": "#26773a", "badge-rs": "#4f7a0a", "badge-bgbl": "#b34700",
	"badge-rv": "#862e9c", "badge-findok": "#0b7285", "badge-bfg": "#086070", "badge-eu": "#364fc7",
	"badge-eucase": "#4c5fd5", "badge-ga": "#5c6bc0", "badge-com": "#5f3dc4", "badge-text": "#495057",
	"badge-project": "#c2410c", "badge-watch": "#a61e4d",
}

var DarkTheme = Theme{
	Name: "ris-dark", Dark: true,
	Fg: "#e6e6e6", Muted: "#9ba1a9", Bg: "#16181c", Surface: "#1e2127", Panel: "#262a31",
	Primary: "#4dabf7", Accent: "#ffa94d", AccentText: "#4dabf7", Warning: "#ffa94d",
	Error: "#ff6b6b", Success: "#51cf66", Rz: "#ff922b", Note: "#ffd43b", HlFg: "#101010",
	Hl: [5]string{"", "#ffd43b", "#69db7c", "#74c0fc", "#f783ac"},
	Tabs: [10]string{"#ff6b6b", "#4dabf7", "#51cf66", "#fcc419", "#cc5de8", "#22b8cf", "#ff922b",
		"#94d82d", "#f06595", "#748ffc"},
	BadgeFg: "#ffffff", Badges: commonBadges,
	DelFg: "#ffa8a8", DelBg: "#4a1f24", AddFg: "#b2f2bb", AddBg: "#1d3b26",
	Select: "#34507a",
}

var LightTheme = Theme{
	Name: "ris-light", Dark: false,
	Fg: "#1b1d21", Muted: "#5c6069", Bg: "#fbfaf7", Surface: "#f1efe9", Panel: "#e6e3dc",
	Primary: "#1864ab", Accent: "#c2410c", AccentText: "#1864ab", Warning: "#a35a00",
	Error: "#c92a2a", Success: "#2b8a3e", Rz: "#c2410c", Note: "#8a5300", HlFg: "#101010",
	Hl: [5]string{"", "#ffe066", "#b2f2bb", "#a5d8ff", "#fcc2d7"},
	Tabs: [10]string{"#c92a2a", "#1864ab", "#2b8a3e", "#8f6300", "#862e9c", "#0b7285", "#c2410c",
		"#4f7a0a", "#a61e4d", "#364fc7"},
	BadgeFg: "#ffffff", Badges: commonBadges,
	DelFg: "#a51d1d", DelBg: "#ffe3e3", AddFg: "#1e6b30", AddBg: "#d3f9d8",
	Select: "#c9dcf2",
}

// HlNames are the marker colour names shown in the UI.
var HlNames = [5]string{"", "gelb", "grün", "blau", "rosa"}

// BadgeColors maps a badge label (from the bridge) to its theme colour key.
var BadgeColors = map[string]string{
	"Gesetz": "badge-law", "§": "badge-law", "Entsch.": "badge-dec", "RS": "badge-rs",
	"BGBl": "badge-bgbl", "RV": "badge-rv", "Findok": "badge-findok", "BFG": "badge-bfg",
	"Richtl.": "badge-findok", "EU": "badge-eu", "EU-VO": "badge-eu", "EU-RL": "badge-eu",
	"Beschl.": "badge-eu", "EU-Vtr": "badge-eu", "EU-Empf": "badge-eu", "EU-kons": "badge-eu",
	"EuGH": "badge-eucase", "EuG": "badge-eucase", "GA": "badge-ga", "COM": "badge-com",
	"Volltext": "badge-text", "Projekt": "badge-project", "Fassung": "badge-text",
	"Watch": "badge-watch",
}

func (t Theme) Badge(label string) string {
	if k, ok := BadgeColors[label]; ok {
		return t.Badges[k]
	}
	return t.Badges["badge-text"]
}

func (t Theme) Tab(i int) string { return t.Tabs[((i%10)+10)%10] }

func (t Theme) HL(n int) string {
	if n < 1 || n > 4 {
		n = 1
	}
	return t.Hl[n]
}

// ---------------------------------------------------------------------- mode resolution

// ResolveMode: env (dark|light) > stored (dark|light) > COLORFGBG > detected > dark.
// Returns the mode and where it came from.
func ResolveMode(env, stored, colorfgbg, detected string) (string, string) {
	for _, c := range []struct{ v, src string }{{env, "RIS_NAVIGATOR_THEME"}, {stored, "gespeichert"}} {
		v := strings.ToLower(strings.TrimSpace(c.v))
		if v == "dark" || v == "light" {
			return v, c.src
		}
	}
	if m := FromColorFGBG(colorfgbg); m != "" {
		return m, "COLORFGBG"
	}
	if detected == "dark" || detected == "light" {
		return detected, "Terminal"
	}
	return "dark", "Standard"
}

// FromColorFGBG: COLORFGBG='15;0' (rxvt, Konsole …): last field is the background index.
func FromColorFGBG(v string) string {
	if v == "" {
		return ""
	}
	parts := strings.Split(v, ";")
	n, err := strconv.Atoi(strings.TrimSpace(parts[len(parts)-1]))
	if err != nil {
		return ""
	}
	if n == 7 || n == 15 || (n >= 9 && n <= 14) {
		return "light"
	}
	return "dark"
}

func envTheme() string { return os.Getenv("RIS_NAVIGATOR_THEME") }

// ---------------------------------------------------------------------- contrast

func hexRGB(h string) (float64, float64, float64) {
	h = strings.TrimPrefix(h, "#")
	if len(h) != 6 {
		return 0.5, 0.5, 0.5
	}
	v, _ := strconv.ParseUint(h, 16, 32)
	return float64(v>>16&0xff) / 255, float64(v>>8&0xff) / 255, float64(v&0xff) / 255
}

func luminance(h string) float64 {
	ch := func(c float64) float64 {
		if c <= 0.03928 {
			return c / 12.92
		}
		return math.Pow((c+0.055)/1.055, 2.4)
	}
	r, g, b := hexRGB(h)
	return 0.2126*ch(r) + 0.7152*ch(g) + 0.0722*ch(b)
}

// Contrast is the WCAG contrast ratio of two hex colours.
func Contrast(a, b string) float64 {
	la, lb := luminance(a), luminance(b)
	if la < lb {
		la, lb = lb, la
	}
	return (la + 0.05) / (lb + 0.05)
}

// sgrColor returns the SGR parameter for a truecolour hex (fg=true → 38, else 48).
func sgrColor(hex string, fg bool) string {
	r, g, b := hexRGB(hex)
	code := 48
	if fg {
		code = 38
	}
	return fmt.Sprintf("%d;2;%d;%d;%d", code, int(math.Round(r*255)), int(math.Round(g*255)), int(math.Round(b*255)))
}
