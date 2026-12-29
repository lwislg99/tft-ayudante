package main

import (
	"crypto/tls"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

// clientStatus es lo único que se consulta del cliente de Riot: si está
// abierto y en qué fase está. No se leen ni tableros ni rivales.
type clientStatus struct {
	Connected bool   `json:"connected"`
	Phase     string `json:"phase"` // None, Lobby, Matchmaking, ReadyCheck, ChampSelect, InProgress, ...
	TFT       bool   `json:"tft"`
}

// El cliente usa un certificado propio en 127.0.0.1, por eso no se valida
// en estas peticiones locales (y solo en estas).
var lcuHTTP = &http.Client{
	Timeout:   3 * time.Second,
	Transport: &http.Transport{TLSClientConfig: &tls.Config{InsecureSkipVerify: true}},
}

func readClientStatus() clientStatus {
	for _, path := range lockfilePaths() {
		b, err := os.ReadFile(path)
		if err != nil {
			continue
		}
		// nombre:pid:puerto:contraseña:protocolo
		f := strings.Split(strings.TrimSpace(string(b)), ":")
		if len(f) != 5 {
			continue
		}
		var phase string
		if lcuGet(f[2], f[3], "/lol-gameflow/v1/gameflow-phase", &phase) != nil {
			continue
		}
		st := clientStatus{Connected: true, Phase: phase}
		if phase != "None" {
			var session struct {
				Map struct {
					GameMode string `json:"gameMode"`
				} `json:"map"`
			}
			if lcuGet(f[2], f[3], "/lol-gameflow/v1/session", &session) == nil {
				st.TFT = session.Map.GameMode == "TFT"
			}
		}
		return st
	}
	return clientStatus{}
}

func lcuGet(port, password, path string, out any) error {
	req, err := http.NewRequest(http.MethodGet, "https://127.0.0.1:"+port+path, nil)
	if err != nil {
		return err
	}
	req.SetBasicAuth("riot", password)
	res, err := lcuHTTP.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return os.ErrNotExist
	}
	return json.NewDecoder(io.LimitReader(res.Body, 4<<20)).Decode(out)
}

func lockfilePaths() []string {
	var dirs []string
	if d := os.Getenv("LEAGUE_PATH"); d != "" {
		dirs = append(dirs, d)
	}
	if runtime.GOOS == "darwin" {
		dirs = append(dirs, "/Applications/League of Legends.app/Contents/LoL")
	} else {
		// Riot apunta aquí dónde está instalado cada juego.
		installs := filepath.Join(os.Getenv("ProgramData"), "Riot Games", "RiotClientInstalls.json")
		if b, err := os.ReadFile(installs); err == nil {
			var v struct {
				Associated map[string]string `json:"associated_client"`
			}
			if json.Unmarshal(b, &v) == nil {
				for dir := range v.Associated {
					if strings.Contains(dir, "League of Legends") {
						dirs = append(dirs, filepath.FromSlash(dir))
					}
				}
			}
		}
		for _, drive := range []string{"C", "D", "E", "F"} {
			dirs = append(dirs, drive+`:\Riot Games\League of Legends`)
		}
	}
	paths := make([]string, len(dirs))
	for i, d := range dirs {
		paths[i] = filepath.Join(d, "lockfile")
	}
	return paths
}
