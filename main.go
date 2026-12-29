// TFT Ayudante: servidor local que sirve la interfaz, guarda en disco los datos
// del meta y las imágenes, y detecta si el cliente de TFT está abierto.
//
// Solo escucha en 127.0.0.1. No lee la memoria del juego ni modifica nada en él.
package main

import (
	"embed"
	"encoding/json"
	"flag"
	"fmt"
	"io/fs"
	"log"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"
)

//go:embed web
var webFS embed.FS

const appID = "tft-ayudante"

func main() {
	port := flag.Int("port", 7719, "puerto local")
	noOpen := flag.Bool("no-open", false, "no abrir el navegador al arrancar")
	dataDir := flag.String("data", defaultDataDir(), "carpeta de datos e imágenes")
	flag.Parse()

	addr := fmt.Sprintf("127.0.0.1:%d", *port)
	url := "http://" + addr + "/"

	ln, err := net.Listen("tcp", addr)
	if err != nil {
		// Si ya estaba abierto, basta con mostrar la ventana de nuevo.
		if alreadyRunning(url) {
			if !*noOpen {
				openApp(url)
			}
			return
		}
		fmt.Printf("El puerto %d está ocupado por otro programa.\nPrueba con otro, por ejemplo: -port 7720\n", *port)
		fmt.Println("Pulsa Intro para cerrar.")
		fmt.Scanln()
		os.Exit(1)
	}

	store := newStore(*dataDir)
	srv := &http.Server{ReadHeaderTimeout: 10 * time.Second}
	var up *updater
	up = newUpdater(func() {
		srv.Close() // libera el puerto para el programa nuevo
		if err := up.startNew([]string{"-no-open", "-port", strconv.Itoa(*port), "-data", *dataDir}); err != nil {
			fmt.Println("Actualizado, pero no se ha podido abrir solo. Vuelve a abrir el programa.")
			fmt.Scanln()
		}
		os.Exit(0)
	})
	go up.cleanOld()
	srv.Handler = newHandler(store, up, addr)

	fmt.Println("==============================================")
	fmt.Println("  TFT AYUDANTE "+version+" en marcha:", url)
	fmt.Println("  Deja esta ventana abierta mientras lo uses.")
	fmt.Println("  Para cerrarlo, cierra esta ventana.")
	fmt.Println("  Datos e imágenes:", *dataDir)
	fmt.Println("==============================================")
	if !*noOpen {
		go openApp(url)
	}
	if err := srv.Serve(ln); err != http.ErrServerClosed {
		log.Fatal(err)
	}
	select {} // se está actualizando: termina cuando arranca el nuevo
}

func newHandler(store *store, up *updater, addr string) http.Handler {
	mux := http.NewServeMux()
	sub, _ := fs.Sub(webFS, "web")
	static := http.FileServer(http.FS(sub))
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-cache")
		static.ServeHTTP(w, r)
	})
	mux.HandleFunc("/api/ping", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, map[string]string{"app": appID})
	})
	mux.HandleFunc("/api/update", up.serve)
	mux.HandleFunc("/api/data/", store.serveData)
	mux.HandleFunc("/img/", store.serveImage)
	ai := newAI()
	mux.HandleFunc("/api/ai/config", ai.serveConfig)
	mux.HandleFunc("/api/ai/advice", ai.serveAdvice)
	mux.HandleFunc("/api/ai/read", ai.serveRead)
	mux.HandleFunc("/api/client", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, readClientStatus())
	})

	// Otra web abierta en el navegador no debe poder usar este servidor
	// (rebinding DNS): solo se acepta el nombre local.
	allowed := map[string]bool{addr: true, strings.Replace(addr, "127.0.0.1", "localhost", 1): true}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !allowed[r.Host] {
			http.Error(w, "host no permitido", http.StatusForbidden)
			return
		}
		// Los POST guardan la clave, gastan saldo o actualizan el programa: otra web no puede enviar
		// JSON con esta cabecera sin permiso del servidor, que nunca lo da.
		post := r.Method == http.MethodPost && r.Header.Get("X-TFT-Ayudante") == "1" && (strings.HasPrefix(r.URL.Path, "/api/ai/") || r.URL.Path == "/api/update")
		if r.Method != http.MethodGet && r.Method != http.MethodHead && !post {
			http.Error(w, "método no permitido", http.StatusMethodNotAllowed)
			return
		}
		mux.ServeHTTP(w, r)
	})
}

func writeJSON(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	json.NewEncoder(w).Encode(v)
}

func defaultDataDir() string {
	base, err := os.UserCacheDir()
	if err != nil {
		base = "."
	}
	return filepath.Join(base, "TFT-Ayudante")
}

func alreadyRunning(url string) bool {
	c := http.Client{Timeout: 2 * time.Second}
	res, err := c.Get(url + "api/ping")
	if err != nil {
		return false
	}
	defer res.Body.Close()
	var v map[string]string
	return json.NewDecoder(res.Body).Decode(&v) == nil && v["app"] == appID
}

// openApp abre la interfaz como ventana propia (modo aplicación de Edge o
// Chrome) y, si no puede, en el navegador predeterminado.
func openApp(url string) {
	time.Sleep(200 * time.Millisecond)
	appArg := "--app=" + url
	var candidates []string
	switch runtime.GOOS {
	case "windows":
		for _, env := range []string{"ProgramFiles", "ProgramFiles(x86)", "LocalAppData"} {
			root := os.Getenv(env)
			if root == "" {
				continue
			}
			candidates = append(candidates,
				filepath.Join(root, `Google\Chrome\Application\chrome.exe`),
				filepath.Join(root, `Microsoft\Edge\Application\msedge.exe`))
		}
	case "darwin":
		candidates = []string{
			"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
			"/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
		}
	}
	for _, c := range candidates {
		if _, err := os.Stat(c); err == nil && exec.Command(c, appArg).Start() == nil {
			return
		}
	}
	switch runtime.GOOS {
	case "windows":
		exec.Command("rundll32", "url.dll,FileProtocolHandler", url).Start()
	case "darwin":
		exec.Command("open", url).Start()
	default:
		exec.Command("xdg-open", url).Start()
	}
}
