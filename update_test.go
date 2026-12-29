package main

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

func TestNewer(t *testing.T) {
	for _, c := range []struct {
		a, b string
		want bool
	}{{"1.1.1", "1.1.0", true}, {"1.10.0", "1.9.9", true}, {"1.1.0", "1.1.0", false}, {"1.0.9", "1.1.0", false}, {"", "1.0.0", false}, {"2.x.0", "1.0.0", false}} {
		if newer(c.a, c.b) != c.want {
			t.Errorf("newer(%q, %q) != %v", c.a, c.b, c.want)
		}
	}
}

func TestUpdate(t *testing.T) {
	bin := []byte("programa nuevo")
	sum := sha256.Sum256(bin)
	good := hex.EncodeToString(sum[:])
	for _, c := range []struct {
		name, version, sha string
		code               int
		want               string
	}{
		{"instala", "9.0.0", good, 200, "programa nuevo"},
		{"descarga alterada", "9.0.0", "00", 502, "programa viejo"},
		{"sin novedades", version, good, 409, "programa viejo"},
	} {
		t.Run(c.name, func(t *testing.T) {
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path == "/version.json" {
					fmt.Fprintf(w, `{"version":%q,"sha256":%q}`, c.version, c.sha)
					return
				}
				var buf bytes.Buffer
				z := zip.NewWriter(&buf)
				f, _ := z.Create("TFT-Ayudante.exe")
				f.Write(bin)
				z.Close()
				w.Write(buf.Bytes())
			}))
			defer srv.Close()
			defer func(old string) { updateBase = old }(updateBase)
			updateBase = srv.URL + "/"
			exe := filepath.Join(t.TempDir(), "app.exe")
			os.WriteFile(exe, []byte("programa viejo"), 0o755)
			restarted := make(chan bool, 1)
			u := &updater{exe: exe, client: srv.Client(), restart: func() { restarted <- true }}
			w := httptest.NewRecorder()
			u.serve(w, httptest.NewRequest("POST", "/api/update", nil))
			got, _ := os.ReadFile(exe)
			if w.Code != c.code || string(got) != c.want {
				t.Fatalf("código %d (%s), programa %q", w.Code, w.Body, got)
			}
			if _, err := os.Stat(exe + ".new"); err == nil {
				t.Error("queda el archivo temporal")
			}
			if c.code == 200 {
				<-restarted
				u.cleanOld()
				if _, err := os.Stat(exe + ".old"); err == nil {
					t.Error("queda el programa anterior")
				}
			}
		})
	}
}
