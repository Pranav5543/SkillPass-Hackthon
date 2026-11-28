import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
// In development everything is proxied to the edge (nginx on :8080), exactly like production.
const edge = 'http://localhost:8080';
export default defineConfig({
  plugins: [react()],
  server: { port: 5173, proxy: { '/api': edge, '/v': edge, '/verify': edge, '/keys': edge, '/revocations.json': edge } },
});
