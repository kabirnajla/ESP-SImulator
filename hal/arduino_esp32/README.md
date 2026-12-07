# ESP32 Simulator — External Compile Server (Plug & Play)

This directory is a self-contained, zero-dependency production compile server that mirrors AI Studio's local `/api/health`, `/api/compile`, and `/api/compile-cpp` routes with 100% identical Request/Response JSON schemas and Arduino/ESP32 HAL behavior.

## Endpoints

- `GET /health` — Server readiness, `g++` availability, and supported board list
- `POST /compile` — 8-board C++ syntax & GPIO constraint check (`{ code, board }`)
- `POST /compile-cpp` — Real `g++` compilation + sandboxed Arduino/ESP32 HAL trace execution (`{ code, simConfig }`)

## Environment Variables (Server)

| Variable | Default | Description |
|---|---|---|
| `PORT` | `8080` | HTTP listen port |
| `ALLOWED_ORIGINS` | `*` | Comma-separated allowed browser origins (set to your Cloudflare Pages URL in production, e.g. `https://esp-sim.pages.dev`) |
| `COMPILE_TIMEOUT_MS` | `6000` | Max `g++` compile time in ms |
| `RUN_TIMEOUT_MS` | `2200` | Max HAL sandbox execution time in ms |
| `MAX_CONCURRENT_COMPILES` | `4` | Max parallel compile jobs before returning HTTP 429 |

## Deploy Commands

### Docker
```bash
docker build -f hal/arduino_esp32/Dockerfile -t esp32-compile-server hal/arduino_esp32
docker run --rm -p 8080:8080 \
  -e ALLOWED_ORIGINS="https://your-site.pages.dev" \
  esp32-compile-server
```

### Cloudflare Pages (Frontend)
1. Build command: `npm run build:static`
2. Output directory: `out`
3. Environment variable (only 1 required!):
   - `NEXT_PUBLIC_COMPILE_SERVER_URL=https://your-compile-server-domain.com`
