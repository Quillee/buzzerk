import { defineConfig, devices } from '@playwright/test';

const LOCAL_PEER_ENV = {
  VITE_PEER_HOST: 'localhost',
  VITE_PEER_PORT: '9000',
  VITE_PEER_PATH: '/buzzerk',
  VITE_PEER_SECURE: 'false',
};

const ACCESSIBILITY_SPEC = /accessibility\.spec\.ts$/;
const PHONE_GAME_SPEC = /phone-game\.spec\.ts$/;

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
    {
      name: 'phone-small-webkit',
      use: { ...devices['iPhone SE (3rd gen)'] },
      testMatch: [ACCESSIBILITY_SPEC],
    },
    {
      name: 'phone-large-webkit',
      use: { ...devices['iPhone 15 Pro Max'] },
      testMatch: [ACCESSIBILITY_SPEC],
    },
    {
      name: 'phone-android-chromium',
      use: { ...devices['Pixel 5'] },
      testMatch: [ACCESSIBILITY_SPEC, PHONE_GAME_SPEC],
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
