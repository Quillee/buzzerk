import { defineConfig, devices } from '@playwright/test';

const LOCAL_PEER_ENV = {
  VITE_PEER_HOST: 'localhost',
  VITE_PEER_PORT: '9000',
  VITE_PEER_PATH: '/buzzerk',
  VITE_PEER_SECURE: 'false',
};

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  use: {
    baseURL: 'http://localhost:5173/buzzerk/',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: [
    {
      command: 'yarn dev --port 5173 --strictPort',
      url: 'http://localhost:5173/buzzerk/',
      reuseExistingServer: false,
      env: LOCAL_PEER_ENV,
    },
    {
      command: 'yarn peerserver',
      port: 9000,
      reuseExistingServer: false,
    },
  ],
});
