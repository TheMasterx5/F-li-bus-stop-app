import { defineConfig } from 'vite';

export default defineConfig({
  build: { outDir: 'dist' },
  server: {
    port: 3000,
    open: true,
    proxy: {
      // Rule 1: Stop Monitoring (Time predictions)
      '/siri/sm': {
        target: 'https://data.foli.fi',
        changeOrigin: true,
        secure: false
      },
      // Rule 2: Vehicle Monitoring (Live GPS locations)
      '/siri/vm': {
        target: 'https://data.foli.fi',
        changeOrigin: true,
        secure: false
      }
    }
  }
});