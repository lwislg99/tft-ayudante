package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"
)

const (
	compsAPI  = "https://api-hc.metatft.com/tft-comps-api/"
	lookupURL = "https://data.metatft.com/lookups/"
	imageURL  = "https://cdn.metatft.com/file/metatft/"
	userAgent = "Mozilla/5.0 (TFT-Ayudante; uso personal)"
)

var (
	reID    = regexp.MustCompile(`^[0-9]{1,12}$`)
	reSet   = regexp.MustCompile(`^TFTSet[0-9]{1,3}(_[0-9A-Za-z]{1,12})?$`)
	reLang  = regexp.MustCompile(`^[a-z]{2}_[a-z]{2}$`)
	reImage = regexp.MustCompile(`^(champions|items|traits|augments)/[a-z0-9_.-]{1,120}\.png$`)
)

type store struct {
	dir    string
	client *http.Client
	slots  chan struct{} // limita las descargas simultáneas
	mu     sync.Mutex
	locks  map[string]*sync.Mutex
}

func newStore(dir string) *store {
	return &store{
		dir:    dir,
		client: &http.Client{Timeout: 60 * time.Second},
		slots:  make(chan struct{}, 6),
		locks:  map[string]*sync.Mutex{},
	}
}

func (s *store) lock(key string) func() {
	s.mu.Lock()
	l := s.locks[key]
	if l == nil {
		l = &sync.Mutex{}
		s.locks[key] = l
	}
	s.mu.Unlock()
	l.Lock()
	return l.Unlock
}

var errNotFound = errors.New("no existe en el origen")

func (s *store) download(url string, limit int64) ([]byte, error) {
	s.slots <- struct{}{}
	defer func() { <-s.slots }()
	req, err := http.NewRequest(http.MethodGet, url, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", userAgent)
	res, err := s.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	if res.StatusCode == http.StatusNotFound {
		return nil, errNotFound
	}
	if res.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("respuesta %d", res.StatusCode)
	}
	b, err := io.ReadAll(io.LimitReader(res.Body, limit+1))
	if err == nil && int64(len(b)) > limit {
		err = errors.New("archivo demasiado grande")
	}
	return b, err
}

// cached devuelve el archivo guardado si es reciente; si no, lo descarga.
// Cuando falla la descarga, usa la última copia aunque sea antigua.
func (s *store) cached(name, url string, ttl time.Duration, limit int64, transform func([]byte) ([]byte, error)) (data []byte, saved time.Time, stale bool, err error) {
	defer s.lock(name)()
	path := filepath.Join(s.dir, filepath.FromSlash(name))
	info, statErr := os.Stat(path)
	if statErr == nil && (ttl == 0 || time.Since(info.ModTime()) < ttl) {
		if data, err = os.ReadFile(path); err == nil {
			return data, info.ModTime(), false, nil
		}
	}
	data, err = s.download(url, limit)
	if err == nil && transform != nil {
		data, err = transform(data)
	}
	if err != nil {
		if statErr == nil {
			if old, readErr := os.ReadFile(path); readErr == nil {
				return old, info.ModTime(), true, nil
			}
		}
		return nil, time.Time{}, false, err
	}
	// Se escribe aparte y se renombra para no dejar archivos a medias.
	if os.MkdirAll(filepath.Dir(path), 0o755) == nil {
		tmp := path + ".tmp"
		if os.WriteFile(tmp, data, 0o644) == nil {
			os.Rename(tmp, path)
		}
	}
	return data, time.Now(), false, nil
}

func validJSON(b []byte) ([]byte, error) {
	if !json.Valid(b) {
		return nil, errors.New("el origen no devolvió JSON")
	}
	return b, nil
}

// keepKeys conserva solo los campos de "results" que usa la interfaz.
func keepKeys(keys ...string) func([]byte) ([]byte, error) {
	return func(b []byte) ([]byte, error) {
		var full struct {
			Results map[string]json.RawMessage `json:"results"`
		}
		if err := json.Unmarshal(b, &full); err != nil {
			return nil, err
		}
		if len(full.Results) == 0 {
			return nil, errors.New("el origen no devolvió resultados")
		}
		out := map[string]json.RawMessage{}
		for _, k := range keys {
			if v, ok := full.Results[k]; ok {
				switch k {
				case "itemNames":
					v = onlyEmblems(v)
				case "options":
					v = lateOptions(v)
				}
				out[k] = v
			}
		}
		return json.Marshal(out)
	}
}

// onlyEmblems deja, de las estadísticas de objetos, solo las de los emblemas.
func onlyEmblems(raw json.RawMessage) json.RawMessage {
	var all []map[string]any
	if json.Unmarshal(raw, &all) != nil {
		return json.RawMessage("[]")
	}
	kept := []map[string]any{}
	for _, it := range all {
		if name, _ := it["itemNames"].(string); strings.HasSuffix(name, "_Emblem") {
			kept = append(kept, it)
		}
	}
	b, _ := json.Marshal(kept)
	return b
}

// lateOptions deja los tableros de nivel 8 a 10 vistos al menos 3 veces. La
// fuente los repite por combinación de atributos; se juntan en la interfaz.
func lateOptions(raw json.RawMessage) json.RawMessage {
	type board struct {
		Units string  `json:"units_list"`
		Avg   float64 `json:"avg"`
		Count int     `json:"count"`
	}
	var all map[string][]board
	if json.Unmarshal(raw, &all) != nil {
		return json.RawMessage("{}")
	}
	kept := map[string][]board{}
	for _, level := range []string{"8", "9", "10"} {
		for _, b := range all[level] {
			if b.Count >= 3 {
				kept[level] = append(kept[level], b)
			}
		}
	}
	b, _ := json.Marshal(kept)
	return b
}

// Rutas: comps, units, lookup/{set}/{idioma}, detail/{cluster}/{comp}
func (s *store) serveData(w http.ResponseWriter, r *http.Request) {
	parts := strings.Split(strings.TrimPrefix(r.URL.Path, "/api/data/"), "/")
	ttl := 50 * time.Minute // la interfaz pide datos cada hora
	if r.URL.Query().Get("refresh") == "1" {
		ttl = time.Minute
	}
	const mb = 1 << 20
	var (
		data  []byte
		saved time.Time
		stale bool
		err   error
	)
	switch {
	case len(parts) == 1 && parts[0] == "comps":
		data, saved, stale, err = s.cached("data/comps.json", compsAPI+"comps_data?queue=1100", ttl, 20*mb, validJSON)
	case len(parts) == 1 && parts[0] == "units":
		data, saved, stale, err = s.cached("data/units.json", compsAPI+"unit_items_processed", ttl, 20*mb, validJSON)
	case len(parts) == 3 && parts[0] == "lookup" && reSet.MatchString(parts[1]) && reLang.MatchString(parts[2]):
		name := parts[1] + "_latest_" + parts[2] + ".json"
		data, saved, stale, err = s.cached("data/"+name, lookupURL+name, 12*time.Hour, 40*mb, validJSON)
	case len(parts) == 3 && parts[0] == "detail" && reID.MatchString(parts[1]) && reID.MatchString(parts[2]):
		url := compsAPI + "comp_details?comp=" + parts[2] + "&cluster_id=" + parts[1]
		data, saved, stale, err = s.cached("data/detail-v4/"+parts[1]+"/"+parts[2]+".json", url, 6*time.Hour, 20*mb,
			keepKeys("early_options", "levels", "positioning", "final_levels", "rerolls", "unit_stats", "itemNames", "options"))
	default:
		http.NotFound(w, r)
		return
	}
	if err != nil {
		http.Error(w, "no se pudo descargar: "+err.Error(), http.StatusBadGateway)
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Saved-At", saved.UTC().Format(time.RFC3339))
	if stale {
		w.Header().Set("X-Stale", "1")
	}
	w.Write(data)
}

func isPNG(b []byte) ([]byte, error) {
	if !strings.HasPrefix(http.DetectContentType(b), "image/") {
		return nil, errNotFound
	}
	return b, nil
}

func (s *store) serveImage(w http.ResponseWriter, r *http.Request) {
	name := strings.TrimPrefix(r.URL.Path, "/img/")
	if !reImage.MatchString(name) || strings.Contains(name, "..") {
		http.NotFound(w, r)
		return
	}
	data, _, _, err := s.cached("img/"+name, imageURL+name, 0, 4<<20, isPNG)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", http.DetectContentType(data))
	w.Header().Set("Cache-Control", "public, max-age=604800")
	w.Write(data)
}
