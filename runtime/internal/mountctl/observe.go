package mountctl

import (
	"context"
	"net"
	"net/http"
	"time"
)

type ObserveServer struct {
	url    string
	server *http.Server
}

const observePage = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Supadrive mount activity</title>
<style>
body { font: 14px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; margin: 24px; color: #1d1d1f; background: #fafafa; }
h1 { font-size: 18px; margin: 0 0 16px; }
.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(160px, 1fr)); gap: 12px; margin-bottom: 24px; }
.card { background: #fff; border: 1px solid #e5e5ea; border-radius: 8px; padding: 12px; }
.label { color: #6e6e73; font-size: 12px; }
.value { font-size: 20px; font-variant-numeric: tabular-nums; }
.cutoff { color: #b00020; font-weight: 600; }
table { width: 100%; border-collapse: collapse; background: #fff; border: 1px solid #e5e5ea; }
th, td { text-align: left; padding: 6px 10px; border-bottom: 1px solid #f0f0f5; font-variant-numeric: tabular-nums; }
th { color: #6e6e73; font-weight: 500; font-size: 12px; }
</style>
</head>
<body>
<h1 id="title">Supadrive mount</h1>
<p id="cutoff" class="cutoff" role="alert"></p>
<div class="grid" id="cards"></div>
<table aria-label="Recent activity">
<thead><tr><th scope="col">Time</th><th scope="col">Operation</th><th scope="col">Path</th><th scope="col">Bytes</th></tr></thead>
<tbody id="rows"></tbody>
</table>
<script>
const fmt = (n) => n >= 1048576 ? (n / 1048576).toFixed(1) + " MiB" : n >= 1024 ? (n / 1024).toFixed(1) + " KiB" : n + " B";
function cell(text) { const td = document.createElement("td"); td.textContent = text; return td; }
function card(label, value) {
  const div = document.createElement("div"); div.className = "card";
  const l = document.createElement("div"); l.className = "label"; l.textContent = label;
  const v = document.createElement("div"); v.className = "value"; v.textContent = value;
  div.append(l, v); return div;
}
async function refresh() {
  try {
    const res = await fetch("api/stats", { cache: "no-store" });
    const s = await res.json();
    document.getElementById("title").textContent = "Supadrive mount " + (s.mountpoint || "");
    document.getElementById("cutoff").textContent = s.access_cutoff ? "Access cut off: " + s.access_cutoff : "";
    document.getElementById("cards").replaceChildren(
      card("Pending uploads", fmt(s.pending_bytes || 0)),
      card("Pending operations", s.pending_ops || 0),
      card("Cache", fmt(s.cache_bytes || 0)),
      card("Open files", s.open_handles || 0),
      card("Reads", s.total_reads || 0),
      card("Writes", s.total_writes || 0),
      card("Revision", s.last_revision || 0));
    const rows = (s.recent_activity || []).slice().reverse().map((a) => {
      const tr = document.createElement("tr");
      tr.append(cell(new Date(a.timestamp).toLocaleTimeString()), cell(a.op), cell(a.path), cell(fmt(a.bytes)));
      return tr;
    });
    document.getElementById("rows").replaceChildren(...rows);
  } catch (err) {
    document.getElementById("cutoff").textContent = "Mount is not reachable";
  }
}
refresh();
setInterval(refresh, 1000);
</script>
</body>
</html>
`

func StartObserve(addr string, stats func() any) (*ObserveServer, error) {
	if addr == "" {
		addr = "127.0.0.1:0"
	}
	ln, err := net.Listen("tcp", addr)
	if err != nil {
		return nil, err
	}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /{$}", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		_, _ = w.Write([]byte(observePage))
	})
	mux.HandleFunc("GET /api/stats", func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, stats())
	})
	s := &ObserveServer{
		url:    "http://" + ln.Addr().String() + "/",
		server: &http.Server{Handler: mux, ReadHeaderTimeout: 5 * time.Second},
	}
	go func() { _ = s.server.Serve(ln) }()
	return s, nil
}

func (s *ObserveServer) URL() string {
	return s.url
}

func (s *ObserveServer) Close() error {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	return s.server.Shutdown(ctx)
}
