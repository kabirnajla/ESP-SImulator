<div align="center">
<img width="1200" height="475" alt="GHBanner" src="https://ai.google.dev/static/site-assets/images/share-ais-513315318.png" />
</div>

# Run and deploy your AI Studio app

This contains everything you need to run your app locally.

View your app in AI Studio: https://ai.studio/apps/edf8e073-b580-4f8d-a53c-73e523961b75

## Run Locally

**Prerequisites:**  Node.js


1. Install dependencies:
   `npm install`
2. Copy `.env.example` to `.env.local` and configure any needed variables:
   - `GEMINI_API_KEY=` (optional)
   - `STATIC_EXPORT=false` / `NEXT_PUBLIC_STATIC_EXPORT=false` (set both to `true` for static export)
3. Run the app:
   `npm run dev`

## Deploy to Cloudflare Pages (Static Export)

- Build command: `npm run build` (with `STATIC_EXPORT=true` and `NEXT_PUBLIC_STATIC_EXPORT=true`), or `npm run build:cloudflare`
- Build output directory: `out`
- Optional: set `NEXT_PUBLIC_CPP_COMPILE_URL` to a Cloud Run endpoint built from `hal/arduino_esp32/Dockerfile.wasm` to enable remote C++ GCC/HAL compilation in static mode.

