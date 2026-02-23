# Eshaan OS Hub

## Repository Layout

- `src/`: React app source (UI, features, services, policy, auth)
- `scripts/`: validation and compliance checks
- `working files/`: non-Hub assets and operational material
- `working files/deploy/`: deploy artifacts (server-side support services)
- `working files/docs/`: planning/context docs
- `working files/ops/`: infrastructure notes and runbooks
- `working files/ssh/`: deployment SSH keys used for droplet access

## Styling System

This project uses **Tailwind v4** with the Vite plugin (`@tailwindcss/vite`) and a CSS-first token setup.

- Tailwind is imported in `tokens.css` via `@import "tailwindcss"`.
- Tailwind config is explicitly present in `tailwind.config.js`.
- `tokens.css` is wired to that config via `@config "./tailwind.config.js";`.
- Theme tokens/utilities are defined in `tokens.css` with `@theme` and `@utility`.

## Root Files (intentional)

Core app/config files remain at root:

- `package.json`
- `vite.config.ts`
- `tailwind.config.js`
- `tsconfig*.json`
- `reset.css`, `globals.css`, `tokens.css`
- `index.html`

Generated files (`dist`, `node_modules`, `tsconfig.app.tsbuildinfo`) are build/runtime artifacts.

## Authentication (Keycloak)

- The hub uses Keycloak OIDC with PKCE through `keycloak-js`.
- Production build settings are read from `.env.production`:
  - `VITE_KEYCLOAK_URL=https://auth.eshaansood.org`
  - `VITE_KEYCLOAK_REALM=eshaan-os`
  - `VITE_KEYCLOAK_CLIENT_ID=eshaan-os-hub`
- After login, the UI loads session capabilities from server source-of-truth at `/api/hub/me`.

### Create an account

1. Open:
   `https://auth.eshaansood.org/realms/eshaan-os/protocol/openid-connect/registrations?client_id=eshaan-os-hub&response_type=code&scope=openid%20profile%20email&redirect_uri=https%3A%2F%2Feshaansood.org`
2. Register with email/password.
3. Sign in at `https://eshaansood.org`.
4. (Optional admin step) promote a user to `owner`/`admin`/`operator` in Keycloak realm `eshaan-os` for elevated capabilities.
