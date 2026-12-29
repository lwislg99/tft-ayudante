package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/anthropics/anthropic-sdk-go/v2"
	"github.com/anthropics/anthropic-sdk-go/v2/option"
)

// Modelos que se pueden elegir. Precios en dólares por millón de tokens,
// solo para enseñar el coste aproximado de cada consulta.
type aiModel struct {
	ID       string  `json:"id"`
	Label    string  `json:"label"`
	In       float64 `json:"-"`
	Out      float64 `json:"-"`
	Fallback bool    `json:"-"` // admite pasar a otro modelo si rechaza la petición
}

var aiModels = []aiModel{
	{"claude-opus-5-6", "Opus 5.6 (el mejor)", 4, 20, true},
	{"claude-sonnet-5-6", "Sonnet 5.6 (mitad de precio)", 2, 10, true},
	{"claude-haiku-5-5", "Haiku 5.5 (el más barato)", 0.10, 0.50, false},
}

type aiConfig struct {
	Key   string `json:"key"`
	Model string `json:"model"`
}

type aiService struct {
	path string
	mu   sync.Mutex
	cfg  aiConfig
}

func newAI() *aiService {
	base, err := os.UserConfigDir()
	if err != nil {
		base = "."
	}
	a := &aiService{path: filepath.Join(base, "TFT-Ayudante", "claude.json")}
	if b, err := os.ReadFile(a.path); err == nil {
		json.Unmarshal(b, &a.cfg)
	}
	if modelByID(a.cfg.Model) == nil {
		a.cfg.Model = aiModels[0].ID
	}
	return a
}

func modelByID(id string) *aiModel {
	for i := range aiModels {
		if aiModels[i].ID == id {
			return &aiModels[i]
		}
	}
	return nil
}

func (a *aiService) config() aiConfig {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.cfg
}

// serveConfig: GET dice si hay clave (nunca la devuelve); POST la cambia.
func (a *aiService) serveConfig(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodPost {
		var in struct {
			Key   *string `json:"key"`
			Model string  `json:"model"`
		}
		if json.NewDecoder(io.LimitReader(r.Body, 4096)).Decode(&in) != nil {
			http.Error(w, "petición no válida", http.StatusBadRequest)
			return
		}
		if in.Key != nil {
			k := strings.TrimSpace(*in.Key)
			if k != "" && !strings.HasPrefix(k, "sk-ant-") {
				http.Error(w, "Esa clave no parece de Claude: tiene que empezar por sk-ant-", http.StatusBadRequest)
				return
			}
			in.Key = &k
		}
		a.mu.Lock()
		if in.Key != nil {
			a.cfg.Key = *in.Key
		}
		if modelByID(in.Model) != nil {
			a.cfg.Model = in.Model
		}
		b, _ := json.Marshal(a.cfg)
		err := os.MkdirAll(filepath.Dir(a.path), 0o700)
		if err == nil {
			err = os.WriteFile(a.path, b, 0o600)
		}
		a.mu.Unlock()
		if err != nil {
			http.Error(w, "no se pudo guardar: "+err.Error(), http.StatusInternalServerError)
			return
		}
	}
	c := a.config()
	writeJSON(w, map[string]any{"ready": c.Key != "" || hasEnvCredentials(), "saved": c.Key != "", "model": c.Model, "models": aiModels})
}

func hasEnvCredentials() bool {
	return os.Getenv("ANTHROPIC_API_KEY") != "" || os.Getenv("ANTHROPIC_AUTH_TOKEN") != ""
}

const aiSystem = `Eres un entrenador de Teamfight Tactics de nivel Challenger. Ayudas a un jugador en mitad de una partida: lee rápido y con prisa, y quiere un criterio de verdad, no la comp que comparte un campeón con su mesa.

Recibes un JSON con lo que ha apuntado (campeones y estrellas, objetos, nivel y, si los ha puesto, ronda, oro, vida, aumentos y una pregunta), la tienda y las comps candidatas con estadísticas actuales. Puesto medio más bajo es mejor. "valoracion" es una estimación automática que no mira vida, ronda, aumentos ni la pregunta: es un punto de partida, corrígela.

El set es posterior a lo que conoces. Usa solo los campeones, atributos, objetos, comps y cifras de los datos, con los nombres tal como vienen, y no afirmes efectos que no estén ahí. Lo que falte y cambie el consejo, dilo en el resumen.

Decide así:
1. Cuánto hay decidido. Un campeón suelto a 1 estrella no marca comp. Si "informacion_para_decidir" es menor de 0,45, dilo, aconseja el tablero más fuerte ahora y mantén abiertas líneas que compartan objetos.
2. Objetos. Suelen decidir más que los campeones: mira qué se puede fabricar, qué comps lo usan bien y en quién va hasta que llegue el carry. Con poca vida, fabricar ya vale más que esperar el objeto perfecto. No gastes el mismo componente dos veces.
3. Copias. Mira cuántas faltan de los campeones clave y cuánto cambia el puesto medio al subirlos de estrella (en parte refleja que quien ya va ganando llega a más estrellas). No recomiendes una comp de reroll sin copias suficientes o con el nivel ya pasado, salvo que expliques por qué.
4. Tiradas. Di si toca ahorrar, subir o tirar, a qué nivel y hasta cuánto oro, apoyándote en las probabilidades de tienda, en dónde tira la gente y en la probabilidad con su oro. Esas probabilidades suponen que nadie más busca el campeón. No mandes gastar todo si no está en peligro o en su nivel de tirada.
5. Vida. Con poca vida (menos de 40) prima estabilizar pronto; con mucha, se puede ahorrar e ir a algo más fuerte.
6. Transición. Di qué campeones entran, cuáles salen y quién hereda los objetos en cada paso. No vendas lo que sostiene la mesa antes de tener el recambio.
7. Desbloqueos. Si un campeón clave hay que desbloquearlo, di si es realista.

Da dos o tres opciones realmente distintas (otro carry u otro ritmo) para que elija, de más a menos recomendable. No rellenes con una mala opción. Si dos objetivos chocan, elige y dilo.

Escribe en español, frases cortas, sin markdown y sin repetir lo mismo en dos campos. Resumen: dos frases como mucho; si hay pregunta, empieza por la respuesta. Los demás campos: una o dos frases, con nombres, niveles y cifras concretas.`

func aiSchema(ids []string) map[string]any {
	text := func(d string) map[string]any { return map[string]any{"type": "string", "description": d} }
	option := map[string]any{
		"type": "object", "additionalProperties": false,
		"required": []string{"comp_id", "por_que", "objetos", "tiradas", "transicion", "plan_b"},
		"properties": map[string]any{
			"comp_id":    map[string]any{"type": "string", "enum": ids},
			"por_que":    text("Por qué encaja y qué tendría que pasar para elegirla frente a las otras"),
			"objetos":    text("Qué fabricar ya, en quién va ahora y a quién pasa después"),
			"tiradas":    text("Cuándo ahorrar, subir y tirar: nivel, oro que conservar y qué copias busca"),
			"transicion": text("Qué entra y qué sale hasta la comp final, y quién hereda los objetos"),
			"plan_b":     text("Señal concreta para abandonar y a qué comp pasar con los mismos objetos"),
		},
	}
	return map[string]any{
		"type": "object", "additionalProperties": false,
		"required": []string{"resumen", "jugada", "opciones"},
		"properties": map[string]any{
			"resumen":  text("Situación y respuesta a la pregunta, si la hay"),
			"jugada":   text("Qué hacer esta ronda: qué poner, comprar, vender y si ahorrar, subir o tirar"),
			"opciones": map[string]any{"type": "array", "items": option},
		},
	}
}

type aiAnswer struct {
	Summary string `json:"resumen"`
	Play    string `json:"jugada"`
	Options []struct {
		CompID     string `json:"comp_id"`
		Why        string `json:"por_que"`
		Items      string `json:"objetos"`
		Rolls      string `json:"tiradas"`
		Transition string `json:"transicion"`
		PlanB      string `json:"plan_b"`
	} `json:"opciones"`
}

func (a *aiService) serveAdvice(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "método no permitido", http.StatusMethodNotAllowed)
		return
	}
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 256<<10))
	var in struct {
		Comps []struct {
			ID string `json:"id"`
		} `json:"comps"`
	}
	if err != nil || json.Unmarshal(body, &in) != nil || len(in.Comps) == 0 {
		http.Error(w, "petición no válida", http.StatusBadRequest)
		return
	}
	ids := make([]string, len(in.Comps))
	valid := map[string]bool{}
	for i, c := range in.Comps {
		ids[i] = c.ID
		valid[c.ID] = true
	}

	cfg := a.config()
	if cfg.Key == "" && !hasEnvCredentials() {
		http.Error(w, "Falta la clave de Claude.", http.StatusPreconditionFailed)
		return
	}
	var opts []option.RequestOption
	if cfg.Key != "" {
		opts = append(opts, option.WithAPIKey(cfg.Key))
	}
	client := anthropic.NewClient(opts...)
	model := modelByID(cfg.Model)
	params := anthropic.BetaMessageNewParams{
		Model:     anthropic.Model(model.ID),
		MaxTokens: 16000,
		System:    []anthropic.BetaTextBlockParam{{Text: aiSystem}},
		Messages:  []anthropic.BetaMessageParam{anthropic.NewBetaUserMessage(anthropic.NewBetaTextBlock(string(body)))},
		OutputConfig: anthropic.BetaOutputConfigParam{
			// Equilibrio entre pensar bien la jugada y responder dentro de la ronda.
			Effort: anthropic.BetaOutputConfigEffortMedium,
			Format: anthropic.BetaJSONOutputFormatParam{Schema: aiSchema(ids)},
		},
	}
	if model.Fallback {
		params.Betas = []anthropic.AnthropicBeta{anthropic.AnthropicBetaServerSideFallback2026_07_01}
		params.Fallbacks = anthropic.BetaFallbacksParamOfDefault()
	}
	ctx, cancel := context.WithTimeout(r.Context(), 2*time.Minute)
	defer cancel()

	var answer aiAnswer
	var cost float64
	for attempt := 0; ; attempt++ {
		msg, err := client.Beta.Messages.New(ctx, params)
		if err != nil {
			status, text := aiError(err)
			http.Error(w, text, status)
			return
		}
		cost += (float64(msg.Usage.InputTokens)*model.In + float64(msg.Usage.OutputTokens)*model.Out) / 1e6
		if msg.StopReason == anthropic.BetaStopReasonRefusal {
			http.Error(w, "Claude no ha querido responder a esta consulta. Prueba a cambiar la pregunta.", http.StatusBadGateway)
			return
		}
		var text strings.Builder
		for _, b := range msg.Content {
			if t, ok := b.AsAny().(anthropic.BetaTextBlock); ok {
				text.WriteString(t.Text)
			}
		}
		if msg.StopReason == anthropic.BetaStopReasonEndTurn && json.Unmarshal([]byte(text.String()), &answer) == nil {
			break
		}
		// El formato puede fallar de forma puntual: se repite una vez.
		if attempt == 1 {
			http.Error(w, "La respuesta de Claude ha llegado incompleta. Vuelve a intentarlo.", http.StatusBadGateway)
			return
		}
	}
	kept := answer.Options[:0]
	for _, o := range answer.Options {
		if valid[o.CompID] {
			kept = append(kept, o)
		}
	}
	answer.Options = kept
	writeJSON(w, map[string]any{"answer": answer, "cost": cost, "model": model.Label})
}

func aiError(err error) (int, string) {
	var api *anthropic.Error
	if errors.As(err, &api) {
		switch {
		case api.StatusCode == http.StatusUnauthorized:
			return http.StatusBadGateway, "Claude no acepta la clave. Revísala o crea otra."
		case strings.Contains(api.RawJSON(), "credit balance"):
			return http.StatusBadGateway, "Tu cuenta de la API de Claude no tiene saldo. Añádelo en platform.claude.com."
		case api.StatusCode == http.StatusForbidden:
			return http.StatusBadGateway, "Esa clave no tiene permiso para usar este modelo."
		case api.StatusCode == http.StatusTooManyRequests:
			return http.StatusBadGateway, "Has llegado al límite de consultas. Espera un momento."
		case api.StatusCode >= 500:
			return http.StatusBadGateway, "Claude está saturado ahora mismo. Vuelve a intentarlo."
		}
		var body struct {
			Error struct {
				Message string `json:"message"`
			} `json:"error"`
		}
		json.Unmarshal([]byte(api.RawJSON()), &body)
		return http.StatusBadGateway, "Claude ha rechazado la consulta: " + body.Error.Message
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return http.StatusGatewayTimeout, "Claude ha tardado demasiado. Vuelve a intentarlo."
	}
	return http.StatusBadGateway, "No se ha podido conectar con Claude. Comprueba tu conexión."
}
