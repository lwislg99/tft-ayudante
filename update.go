package main

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"
)

// version sube con cada programa publicado (la compara con descarga/version.json).
const version = "1.4.0"

// updateBase es la carpeta pública con version.json y el .zip. Es variable solo
// para poder probarlo; se cambia al compilar, nunca desde fuera del programa.
var updateBase = "https://raw.githubusercontent.com/lwislg99/tft-ayudante/main/descarga/"

const maxUpdate = 80 << 20

type release struct {
	Version string `json:"version"`
	SHA256  string `json:"sha256"` // del .exe
	Notes   string `json:"notes"`
}

type updater struct {
	mu      sync.Mutex
	exe     string
	client  *http.Client
	restart func() // cierra este programa y abre el nuevo
	checked time.Time
	last    release
	done    bool
}

func newUpdater(restart func()) *updater {
	exe, err := os.Executable()
	if err == nil {
		exe, err = filepath.EvalSymlinks(exe)
	}
	if err != nil {
		exe = ""
	}
	return &updater{exe: exe, client: &http.Client{Timeout: 3 * time.Minute}, restart: restart}
}

func (u *updater) get(name string, max int64) ([]byte, error) {
	res, err := u.client.Get(updateBase + name)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("respuesta %d", res.StatusCode)
	}
	b, err := io.ReadAll(io.LimitReader(res.Body, max+1))
	if err == nil && int64(len(b)) > max {
		err = errors.New("archivo demasiado grande")
	}
	return b, err
}

// latest consulta como mucho una vez cada 30 minutos.
func (u *updater) latest() (release, error) {
	if time.Since(u.checked) < 30*time.Minute {
		return u.last, nil
	}
	b, err := u.get("version.json", 64<<10)
	if err != nil {
		return release{}, err
	}
	var r release
	if err := json.Unmarshal(b, &r); err != nil {
		return release{}, err
	}
	u.last, u.checked = r, time.Now()
	return r, nil
}

// newer compara versiones del tipo 1.2.3; si alguna no es válida, dice que no.
func newer(a, b string) bool {
	pa, pb := strings.Split(a, "."), strings.Split(b, ".")
	if len(pa) != 3 || len(pb) != 3 {
		return false
	}
	diff := 0
	for i := range pa {
		x, e1 := strconv.Atoi(pa[i])
		y, e2 := strconv.Atoi(pb[i])
		if e1 != nil || e2 != nil {
			return false
		}
		if diff == 0 {
			diff = x - y
		}
	}
	return diff > 0
}

func (u *updater) serve(w http.ResponseWriter, r *http.Request) {
	u.mu.Lock()
	defer u.mu.Unlock()
	rel, err := u.latest()
	if r.Method != http.MethodPost {
		// Sin conexión o sin acceso no se molesta: simplemente no hay aviso.
		out := map[string]any{"version": version, "available": err == nil && newer(rel.Version, version)}
		if out["available"] == true {
			out["latest"], out["notes"] = rel.Version, rel.Notes
		}
		writeJSON(w, out)
		return
	}
	if u.done {
		http.Error(w, "La actualización ya está en marcha.", http.StatusConflict)
		return
	}
	if err == nil && !newer(rel.Version, version) {
		http.Error(w, "Ya tienes la última versión.", http.StatusConflict)
		return
	}
	if err == nil {
		err = u.install(rel)
	}
	if err != nil {
		u.checked = time.Time{}
		http.Error(w, "No se ha podido actualizar ("+err.Error()+"). Sigues con la versión de siempre; prueba dentro de unos minutos.", http.StatusBadGateway)
		return
	}
	u.done = true
	writeJSON(w, map[string]string{"version": rel.Version})
	go func() {
		time.Sleep(500 * time.Millisecond) // deja salir la respuesta
		u.restart()
	}()
}

// install descarga, comprueba y coloca el programa nuevo. Si algo falla, el
// actual se queda como estaba. Windows no deja borrar un .exe abierto, pero sí
// cambiarle el nombre: el viejo queda como .old y se borra en el arranque.
func (u *updater) install(rel release) error {
	if u.exe == "" {
		return errors.New("no encuentro el programa en el disco")
	}
	b, err := u.get("TFT-Ayudante.zip", maxUpdate)
	if err != nil {
		return err
	}
	z, err := zip.NewReader(bytes.NewReader(b), int64(len(b)))
	if err != nil {
		return err
	}
	f, err := z.Open("TFT-Ayudante.exe")
	if err != nil {
		return err
	}
	defer f.Close()
	bin, err := io.ReadAll(io.LimitReader(f, maxUpdate))
	if err != nil {
		return err
	}
	sum := sha256.Sum256(bin)
	if !strings.EqualFold(hex.EncodeToString(sum[:]), rel.SHA256) {
		return errors.New("la descarga no coincide con la publicada")
	}
	next, old := u.exe+".new", u.exe+".old"
	if err := os.WriteFile(next, bin, 0o755); err != nil {
		os.Remove(next)
		return fmt.Errorf("no se puede escribir en la carpeta del programa: %w", err)
	}
	os.Remove(old)
	if err := os.Rename(u.exe, old); err != nil {
		os.Remove(next)
		return err
	}
	if err := os.Rename(next, u.exe); err != nil {
		os.Remove(next)
		return errors.Join(err, os.Rename(old, u.exe))
	}
	return nil
}

// cleanOld borra el programa anterior, que puede tardar un momento en cerrarse.
func (u *updater) cleanOld() {
	for i := 0; i < 10 && u.exe != ""; i++ {
		if err := os.Remove(u.exe + ".old"); err == nil || os.IsNotExist(err) {
			return
		}
		time.Sleep(time.Second)
	}
}

// startNew abre el programa ya actualizado, en su propia ventana en Windows.
// La página sigue abierta y se recarga sola, así que no hace falta otra.
func (u *updater) startNew(args []string) error {
	cmd := exec.Command(u.exe, args...)
	if runtime.GOOS == "windows" {
		cmd = exec.Command("cmd", append([]string{"/c", "start", "TFT Ayudante", u.exe}, args...)...)
	} else {
		cmd.Stdout, cmd.Stderr = os.Stdout, os.Stderr
	}
	return cmd.Start()
}
