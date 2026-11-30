import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { existsSync, readFileSync } from 'node:fs';

/** Dev only: serve the built user guide at /guide.html (in production deploy.sh copies it next to index.html). */
const devGuide = {
  name: 'dev-guide',
  configureServer(server: { middlewares: { use: (fn: (req: { url?: string }, res: { setHeader: (k: string, v: string) => void; end: (b: Buffer) => void }, next: () => void) => void) => void } }) {
    server.middlewares.use((req, res, next) => {
      const file = 'docs/user-guide.html';
      if (req.url?.split('?')[0] !== '/guide.html' || !existsSync(file)) return next();
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(readFileSync(file));
    });
  },
};

export default defineConfig({
  plugins: [react(), devGuide],
  // Relative base: the build works from any sub-path (e.g. GitHub Pages) and from file servers.
  base: './',
  server: { host: true, port: 5173 },
  worker: { format: 'es' },
});
