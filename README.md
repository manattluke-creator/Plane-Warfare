# Plane-Warfare
A lightweight 3D multiplayer aerial combat game.

Play: https://manattluke-creator.github.io/Plane-Warfare/

Built with Three.js, TypeScript and Vite. Targets school Chromebooks (4 GB RAM, integrated graphics): low-poly art, 30–60 FPS, initial download under 10 MB.

## Development

```sh
npm install
npm run dev       # dev server at http://localhost:5173/Plane-Warfare/
npm run build     # typecheck + production build into dist/
npm run preview   # serve the production build at http://localhost:4173/Plane-Warfare/
```

`dev` and `preview` listen on the local network (`--host`), so you can playtest from a Chromebook on the same Wi-Fi using the "Network" URL Vite prints. The FPS, draw-call and triangle counter in the bottom-left corner is the performance check.

Pushing to `main` deploys to GitHub Pages through `.github/workflows/deploy.yml`.
